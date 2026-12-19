use super::{
    RestConnection, TransportError, card_image_sources::CardImageError,
    file_transfer::FileRepresentation,
};
use crate::{
    history::AccountHistory,
    installation_url::has_credentials,
    native_http::{BoundedBodyError, NativeHttp, bounded_body},
};
use reqwest::{
    Method, Request, Response, StatusCode, Url,
    header::{COOKIE, HeaderValue, LOCATION},
};
use serde::Deserialize;
use std::{fmt, sync::Arc, time::Instant};
use tokio::sync::Mutex;

mod cache;
pub(crate) use cache::CardImageCache;

#[cfg(test)]
mod tests;

const MAX_IMAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_CONFIG_BYTES: usize = 1024 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub enum CardImageDeliveryError {
    Selection(CardImageError),
    Transport(TransportError),
    Cancelled,
    InvalidSource,
    InvalidConfiguration,
    Redirect,
    Status(u16),
    TooLarge,
    InvalidImage,
}

impl fmt::Display for CardImageDeliveryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Selection(cause) => cause.fmt(f),
            Self::Transport(cause) => cause.fmt(f),
            Self::Cancelled => f.write_str("Card image delivery cancelled"),
            Self::InvalidSource => f.write_str("Invalid card image source"),
            Self::InvalidConfiguration => f.write_str("Invalid Mattermost image proxy setting"),
            Self::Redirect => f.write_str("Unexpected card image redirect"),
            Self::Status(status) => write!(f, "Unexpected card image HTTP status ({status})"),
            Self::TooLarge => f.write_str("Card image exceeds its download limit"),
            Self::InvalidImage => f.write_str("Invalid card image response"),
        }
    }
}

impl std::error::Error for CardImageDeliveryError {}

impl From<CardImageError> for CardImageDeliveryError {
    fn from(error: CardImageError) -> Self {
        Self::Selection(error)
    }
}

impl From<TransportError> for CardImageDeliveryError {
    fn from(error: TransportError) -> Self {
        match error {
            TransportError::Redirect => Self::Redirect,
            error => Self::Transport(error),
        }
    }
}

enum Target {
    File(FileRepresentation, String),
    Plugin { url: Url, requires_proxy: bool },
    External(Url),
}

fn installation_route(base: &Url, ending: &[&str]) -> Url {
    let mut url = base.clone();
    url.path_segments_mut()
        .expect("the selected installation has an origin")
        .pop_if_empty()
        .extend(ending.iter().copied());
    url
}

fn proxy_route(base: &Url) -> Url {
    installation_route(base, &["api", "v4", "image"])
}

fn safe_http(url: &Url) -> bool {
    matches!(url.scheme(), "https" | "http")
        && url.host().is_some()
        && !has_credentials(url)
        && url.fragment().is_none()
}

fn exact_file(base: &Url, url: &Url) -> Option<Target> {
    let (representation, id) = FileRepresentation::at(base, url)?;
    Some(Target::File(representation, id.to_owned()))
}

fn image_path_segment(encoded: &str) -> Option<Vec<u8>> {
    let segment = percent_encoding::percent_decode_str(encoded).collect::<Vec<_>>();
    // Reject separators and dot segments even if an intermediary decodes the path.
    (!matches!(segment.as_slice(), b"" | b"." | b"..")
        && !segment
            .iter()
            .any(|byte| byte.is_ascii_control() || b"/\\%;?#".contains(byte)))
    .then_some(segment)
}

fn installation_path<'a>(base: &Url, url: &'a Url) -> Option<impl Iterator<Item = &'a str>> {
    if url.origin() != base.origin() {
        return None;
    }
    let mut segments = url.path_segments()?;
    for mount in base.path().trim_end_matches('/').split('/').skip(1) {
        let requested = image_path_segment(segments.next()?)?;
        if requested != image_path_segment(mount)? {
            return None;
        }
    }
    Some(segments)
}

fn plugin_image(base: &Url, url: &Url) -> bool {
    if url.scheme() != "https" || url.query_pairs().any(|(name, _)| name == "access_token") {
        return false;
    }
    let Some(mut path) = installation_path(base, url).map(Iterator::peekable) else {
        return false;
    };
    if path.next().and_then(image_path_segment).as_deref() != Some(b"plugins") {
        return false;
    }
    let Some(id) = path.next().and_then(image_path_segment) else {
        return false;
    };
    if !id
        .into_iter()
        .all(|byte| byte.is_ascii_alphanumeric() || b"._-".contains(&byte))
    {
        return false;
    }
    while let Some(segment) = path.next() {
        if segment.is_empty() && path.peek().is_none() {
            break;
        }
        if image_path_segment(segment).is_none() {
            return false;
        }
    }
    true
}

fn is_image_proxy(base: &Url, url: &Url) -> bool {
    installation_path(base, url).is_some_and(|path| {
        path.map(image_path_segment).eq([
            Some(b"api".to_vec()),
            Some(b"v4".to_vec()),
            Some(b"image".to_vec()),
        ])
    })
}

fn unambiguous_image_path(raw: &str) -> bool {
    // The URL parser removes dot segments, including percent-encoded ones.
    // Check both the original plugin reference and any wrapper before granting a cookie.
    let original = raw.split(['?', '#']).next().unwrap_or_default();
    raw.trim_ascii() == raw
        && !original
            .bytes()
            .any(|byte| byte == b'\\' || byte.is_ascii_control())
        && !original.split('/').any(|segment| {
            let decoded = percent_encoding::percent_decode_str(segment);
            decoded.clone().eq(b".".iter().copied()) || decoded.eq(b"..".iter().copied())
        })
}

fn local_target(
    base: &Url,
    url: Url,
    source: &str,
    wrapper: Option<&str>,
) -> Result<Target, CardImageDeliveryError> {
    if let Some(file) = exact_file(base, &url) {
        Ok(file)
    } else if plugin_image(base, &url)
        && unambiguous_image_path(source)
        && wrapper.is_none_or(unambiguous_image_path)
    {
        Ok(Target::Plugin {
            url,
            requires_proxy: false,
        })
    } else {
        Err(CardImageDeliveryError::InvalidSource)
    }
}

fn is_path_only(raw: &str) -> bool {
    !raw.starts_with('/')
        && !raw
            .split(['/', '?', '#'])
            .next()
            .unwrap_or_default()
            .contains(':')
}

fn image_url(base: &Url, raw: &str, from_proxy: bool) -> Result<Url, CardImageDeliveryError> {
    let url = if raw.starts_with('/') {
        base.join(raw)
    } else if from_proxy && is_path_only(raw) {
        // Mattermost resolves a path-only proxy argument from its origin.
        base.join("/").and_then(|origin| origin.join(raw))
    } else {
        Url::parse(raw)
    }
    .map_err(|_| CardImageDeliveryError::InvalidSource)?;
    safe_http(&url)
        .then_some(url)
        .ok_or(CardImageDeliveryError::InvalidSource)
}

fn selected_target(base: &Url, raw: &str) -> Result<Target, CardImageDeliveryError> {
    use CardImageDeliveryError::InvalidSource;
    let bare = is_path_only(raw);
    let url = image_url(base, raw, bare)?;
    if bare {
        return if plugin_image(base, &url) && unambiguous_image_path(raw) {
            Ok(Target::Plugin {
                url,
                requires_proxy: true,
            })
        } else {
            Err(InvalidSource)
        };
    }
    if url.origin() != base.origin() {
        return Ok(Target::External(url));
    }
    if url.path() != proxy_route(base).path() && !is_image_proxy(base, &url) {
        return local_target(base, url, raw, None);
    }
    let mut query = url.query_pairs();
    let (name, source) = query.next().ok_or(InvalidSource)?;
    if name != "url" || query.next().is_some() {
        return Err(InvalidSource);
    }
    let resolved = image_url(base, &source, true)?;
    if resolved.origin() != base.origin() {
        return Ok(Target::External(resolved));
    }
    local_target(base, resolved, &source, Some(raw))
}

fn camo_source(path: &[u8], source: &str) -> bool {
    fn nibble(byte: u8) -> Option<u8> {
        (byte as char).to_digit(16).map(|digit| digit as u8)
    }
    let mut segments = path.rsplit(|&byte| byte == b'/');
    let (Some(encoded), Some(digest)) = (segments.next(), segments.next()) else {
        return false;
    };
    digest.len() == 40
        && digest.iter().all(u8::is_ascii_hexdigit)
        && encoded.len() == source.len() * 2
        && encoded
            .chunks_exact(2)
            .zip(source.bytes())
            .all(|(hex, byte)| nibble(hex[0]).zip(nibble(hex[1])) == Some((byte >> 4, byte & 15)))
}

fn proxy_location(
    base: &Url,
    proxy: &Url,
    source: &Url,
    headers: &reqwest::header::HeaderMap,
) -> Result<Target, CardImageDeliveryError> {
    use CardImageDeliveryError::Redirect;
    let locations = headers.get_all(LOCATION);
    let mut locations = locations.iter();
    let location = locations.next().ok_or(Redirect)?;
    if locations.next().is_some() {
        return Err(Redirect);
    }
    let url = proxy
        .join(location.to_str().map_err(|_| Redirect)?)
        .map_err(|_| Redirect)?;
    if !safe_http(&url) || url.scheme() != "https" {
        return Err(Redirect);
    }
    if let Some(file) = exact_file(base, &url) {
        return Ok(file);
    }
    if url.query().is_some() || !camo_source(url.path().as_bytes(), source.as_str()) {
        return Err(Redirect);
    }
    Ok(Target::External(url))
}

#[derive(Deserialize)]
struct ProxyConfig {
    #[serde(rename = "HasImageProxy")]
    enabled: String,
}

async fn read_proxy_configuration(mut response: Response) -> Result<bool, CardImageDeliveryError> {
    if response.status() != StatusCode::OK {
        return Err(CardImageDeliveryError::Status(response.status().as_u16()));
    }
    let bytes = bounded_body(&mut response, MAX_CONFIG_BYTES)
        .await
        .map_err(|error| match error {
            BoundedBodyError::TooLarge => CardImageDeliveryError::InvalidConfiguration,
            BoundedBodyError::Network => TransportError::Network.into(),
        })?;
    image_proxy_enabled(&bytes)
}

fn image_proxy_enabled(document: &[u8]) -> Result<bool, CardImageDeliveryError> {
    use CardImageDeliveryError::InvalidConfiguration;
    // A struct can also be deserialized from an array. This API returns an object.
    if document.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return Err(InvalidConfiguration);
    }
    match serde_json::from_slice::<ProxyConfig>(document)
        .map_err(|_| InvalidConfiguration)?
        .enabled
        .as_str()
    {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(InvalidConfiguration),
    }
}

async fn image_bytes(mut response: Response) -> Result<Vec<u8>, CardImageDeliveryError> {
    let status = response.status();
    if status.is_redirection() {
        return Err(CardImageDeliveryError::Redirect);
    }
    if status != StatusCode::OK {
        return Err(CardImageDeliveryError::Status(status.as_u16()));
    }
    let bytes =
        bounded_body(&mut response, MAX_IMAGE_BYTES)
            .await
            .map_err(|cause| match cause {
                BoundedBodyError::TooLarge => CardImageDeliveryError::TooLarge,
                BoundedBodyError::Network => TransportError::Network.into(),
            })?;
    // The decoder owns image format and structural validation. Reject empty
    // responses and documents even if the upstream labels them as images.
    let head = bytes
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(&bytes)
        .trim_ascii_start();
    let wide_text = [b"\xff\xfe".as_slice(), b"\xfe\xff", b"\0\0\xfe\xff"]
        .iter()
        .any(|bom| head.starts_with(bom));
    if head.is_empty() || head.starts_with(b"<") || wide_text {
        return Err(CardImageDeliveryError::InvalidImage);
    }
    Ok(bytes)
}

pub(super) fn anonymous_client() -> Result<NativeHttp, TransportError> {
    // The HTTP build has no cookie store. This client is independent of the
    // installation pool and never receives a Mattermost account or credential.
    NativeHttp::with_policy(move |builder| builder.referer(false))
}

async fn anonymous_image(
    url: Url,
    client: impl FnOnce() -> Result<NativeHttp, TransportError>,
    cache: Option<&CardImageCache>,
) -> Result<DeliveredImage, CardImageDeliveryError> {
    if url.scheme() != "https" {
        return Err(CardImageDeliveryError::InvalidSource);
    }
    let request = Request::new(Method::GET, url.clone());
    if let Some(bytes) = cache.and_then(|cache| cache.get(&request)) {
        return Ok(DeliveredImage {
            bytes,
            cache_entry: None,
        });
    }
    let sent = Instant::now();
    let response = client()?.send(Request::new(Method::GET, url)).await?;
    DeliveredImage::read(request, response, cache, sent).await
}

pub(super) struct DeliveredImage {
    pub(super) bytes: Arc<Vec<u8>>,
    pub(super) cache_entry: Option<(Url, cache::ResponsePolicy)>,
}

impl DeliveredImage {
    async fn read(
        request: Request,
        response: Response,
        cache: Option<&CardImageCache>,
        sent: Instant,
    ) -> Result<Self, CardImageDeliveryError> {
        let cache_entry = cache
            .and_then(|_| CardImageCache::policy(&request, &response, sent.elapsed()))
            .map(|policy| (request.url().clone(), policy));
        Ok(Self {
            bytes: Arc::new(image_bytes(response).await?),
            cache_entry,
        })
    }
}

impl From<Vec<u8>> for DeliveredImage {
    fn from(bytes: Vec<u8>) -> Self {
        Self {
            bytes: Arc::new(bytes),
            cache_entry: None,
        }
    }
}

impl RestConnection {
    pub(super) async fn read_selected_image(
        self: &Arc<Self>,
        history: &Arc<Mutex<AccountHistory>>,
        raw: &str,
        anonymous: impl FnOnce() -> Result<NativeHttp, TransportError>,
        cache: Option<&CardImageCache>,
    ) -> Result<DeliveredImage, CardImageDeliveryError> {
        if self.account.is_none() || self.owner.is_cancelled() {
            return Err(TransportError::SessionUnavailable.into());
        }
        let external = match selected_target(&self.base, raw)? {
            Target::External(external) => external,
            local => {
                return self
                    .read_card_target(history, local, anonymous, cache)
                    .await;
            }
        };
        if !self.card_image_proxy_enabled().await? {
            return anonymous_image(external, anonymous, cache).await;
        }
        let mut proxy = proxy_route(&self.base);
        proxy
            .query_pairs_mut()
            .append_pair("url", external.as_str());
        let request = Request::new(Method::GET, proxy.clone());
        if let Some(bytes) = cache.and_then(|cache| cache.get(&request)) {
            return Ok(DeliveredImage {
                bytes,
                cache_entry: None,
            });
        }
        let sent = Instant::now();
        let response = self.request_card_proxy(proxy.clone()).await?;
        if response.status() != StatusCode::FOUND {
            return DeliveredImage::read(request, response, cache, sent).await;
        }
        let target = proxy_location(&self.base, &proxy, &external, response.headers())?;
        drop(response);
        self.read_card_target(history, target, anonymous, cache)
            .await
    }

    async fn card_image_proxy_enabled(&self) -> Result<bool, CardImageDeliveryError> {
        let request = super::client_config_request(self.base.as_str());
        read_proxy_configuration(self.send(request).await?).await
    }

    async fn read_card_target(
        self: &Arc<Self>,
        history: &Arc<Mutex<AccountHistory>>,
        target: Target,
        anonymous: impl FnOnce() -> Result<NativeHttp, TransportError>,
        cache: Option<&CardImageCache>,
    ) -> Result<DeliveredImage, CardImageDeliveryError> {
        let (mut request, file) = match target {
            Target::File(representation, id) => {
                let read = self.begin_file_read(&id, &self.owner).await?;
                (
                    representation.request(&self.base, &id)?,
                    Some((read, representation)),
                )
            }
            Target::Plugin {
                url,
                requires_proxy,
            } => {
                if requires_proxy && !self.card_image_proxy_enabled().await? {
                    return Err(CardImageDeliveryError::InvalidSource);
                }
                (Request::new(Method::GET, url), None)
            }
            Target::External(url) => return anonymous_image(url, anonymous, cache).await,
        };
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        account
            .dispatch(|token| async move {
                if file.is_none() {
                    let bytes = [b"MMAUTHTOKEN=", token.secret()].concat();
                    let mut cookie = HeaderValue::from_bytes(&bytes)
                        .map_err(|_| TransportError::InvalidSession)?;
                    cookie.set_sensitive(true);
                    request.headers_mut().insert(COOKIE, cookie);
                } else {
                    token.authorize(&mut request);
                }
                let response = self.send_signed(request, &token).await?;
                if let Some((read, representation)) = file {
                    let status = response.status();
                    if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
                        && let Some(cleaned) = read.refuse()
                    {
                        let cleanup = super::original_cache::withdraw_refused(
                            account, history, &read.id, cleaned,
                        );
                        cleanup
                            .await
                            .map_err(|_| TransportError::OperationInterrupted)?
                            .map_err(|_| TransportError::OperationInterrupted)?;
                    }
                    return Ok(image_bytes(response).await.and_then(|bytes| {
                        let image = DeliveredImage::from(bytes);
                        let rendition = (representation != FileRepresentation::Original)
                            .then(|| (representation, image.bytes.clone()));
                        if !self.confirm_external_image(read, history.clone(), rendition) {
                            return Err(CardImageDeliveryError::Cancelled);
                        }
                        Ok(image)
                    }));
                }
                Ok(image_bytes(response).await.map(Into::into))
            })
            .await?
    }

    async fn request_card_proxy(&self, proxy: Url) -> Result<Response, TransportError> {
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        if self.base.scheme() != "https" {
            return Err(TransportError::CleartextDenied);
        }
        let mut request = Request::new(Method::GET, proxy);
        account
            .dispatch(|token| async move {
                token.authorize(&mut request);
                // The pool still never follows redirects. Only this exact signed route
                // returns 302 to the caller for Camo or a separately checked file.
                let response = self
                    .http
                    .prepare(request)
                    .send()
                    .await
                    .map_err(|_| TransportError::Network)?;
                account.emoji.observe_limit(&response, &token);
                Ok(response)
            })
            .await
    }
}
