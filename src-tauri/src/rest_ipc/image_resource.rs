//! Internal URLs are scoped to a WebView, a signed connection, and one grant.
use super::image_resource_raster::{ImageFailure, PictureInfo, Raster, RasterSource};
use super::{
    exchange::{ExchangeError, Session},
    session,
};
use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::sync::Mutex;
use tauri::{
    Manager, Resource, ResourceId, Runtime, Webview,
    http::{Request, Response, StatusCode},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

mod emoji;
pub(super) use emoji::EmojiCache;

// A newer signed catalog page can correct an image miss from a lagging replica.
#[tauri::command]
pub(crate) async fn restore_listed_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    ids: Vec<String>,
) -> Result<(), ExchangeError> {
    if ids.len() > 200 || ids.iter().any(|id| !is_mattermost_id(id)) {
        return Err(ExchangeError::InvalidExchangeState);
    }
    let owner = session(&webview, rid)?;
    let state = owner
        .http
        .emoji_state()
        .ok_or(ExchangeError::UnknownConnection)?;
    let _guard = state.persistence.lock().await;
    let listed = ids.clone();
    owner
        .with_history(
            &webview.state::<crate::sessions::AccountSessions>(),
            move |history| history.restore_listed_emoji(&listed),
        )
        .await?;
    let mut missing = state.missing.lock().unwrap();
    for id in ids {
        missing.remove(&id);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn confirm_missing_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    id: String,
) -> Result<bool, ExchangeError> {
    let owner = session(&webview, rid)?;
    let source = ImageSource::Emoji { id: id.clone() };
    let route = source.route().ok_or(ExchangeError::InvalidExchangeState)?;
    let sessions = webview.state::<crate::sessions::AccountSessions>();
    // Only the signed missing-image error identifies a deleted ID. A name can
    // change and page offsets can shift while the picker reads the catalog.
    let verify = async {
        // Waiting for a fair slot is not evidence that the ID still exists.
        // Start the transfer deadline at admission and retry a stalled check once.
        for _ in 0..2 {
            let _permit = owner
                .emoji
                .transfers
                .acquire()
                .await
                .expect("open semaphore");
            let state = owner
                .http
                .emoji_state()
                .ok_or(ExchangeError::UnknownConnection)?;
            if let Some(ms) = state.retry_ms() {
                return Err(ExchangeError::EmojiRetryAfter(ms));
            }
            let fetch = request_image(&owner.http, &route, &source, ImageRead::CheckMissing);
            match tokio::time::timeout(emoji::BACKGROUND_TIMEOUT, fetch).await {
                Ok(Err(StatusCode::NOT_FOUND)) => return Ok(true),
                Ok(Ok(_)) => return Ok(false),
                Ok(Err(_)) => {
                    if let Some(ms) = state.retry_ms() {
                        return Err(ExchangeError::EmojiRetryAfter(ms));
                    }
                    break;
                }
                Err(_) => continue,
            }
        }
        Err(ExchangeError::Transport(
            crate::rest::TransportError::Network,
        ))
    };
    let missing = tokio::select! {
        _ = owner.lifetime.cancelled() => return Err(ExchangeError::Cancelled),
        result = verify => result?,
    };
    if missing {
        emoji::discard(&owner, &sessions, id).await?;
    } else if let Some(ms) = owner.http.emoji_state().and_then(|state| state.retry_ms()) {
        return Err(ExchangeError::EmojiRetryAfter(ms));
    }
    Ok(missing)
}

#[tauri::command]
pub(crate) async fn prefetch_emoji<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    id: String,
) -> Result<bool, ExchangeError> {
    let owner = session(&webview, rid)?;
    let source = ImageSource::Emoji { id: id.clone() };
    let route = source.route().ok_or(ExchangeError::InvalidExchangeState)?;
    let sessions = webview.state::<crate::sessions::AccountSessions>();
    let fetch = request_image(&owner.http, &route, &source, ImageRead::Prefetch);
    tokio::select! {
        biased;
        _ = owner.lifetime.cancelled() => Err(ExchangeError::Cancelled),
        result = emoji::read(&owner, &sessions, &id, true, fetch) => {
            if matches!(result, Err(StatusCode::NOT_FOUND)) {return Ok(true);}
            if let Some(ms) = owner.http.emoji_state().and_then(|state| state.retry_ms()) {
                return Err(ExchangeError::EmojiRetryAfter(ms));
            }
            result.map(|_| false).map_err(|_| ExchangeError::Transport(crate::rest::TransportError::Network))
        },
    }
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum ImageSource {
    Team { id: String, version: u64 },
    Profile { id: String, version: Option<i64> },
    Emoji { id: String },
}

impl ImageSource {
    fn route(&self) -> Option<String> {
        match self {
            Self::Team { id, version } => (is_mattermost_id(id)
                && (1..(1 << 53)).contains(version))
            .then(|| format!("teams/{id}/image?_={version}")),
            Self::Profile { id, version } => {
                let version = version.unwrap_or_default();
                if !is_mattermost_id(id) || version.unsigned_abs() >= 1 << 53 {
                    return None;
                }
                Some(if version == 0 {
                    format!("users/{id}/image")
                } else {
                    format!("users/{id}/image?_={version}")
                })
            }
            Self::Emoji { id } => is_mattermost_id(id).then(|| format!("emoji/{id}/image")),
        }
    }
}

#[derive(Clone, Deserialize)]
#[serde(untagged)]
pub(crate) enum RequestedImage {
    Remote(ImageSource),
    Raster(RasterSource),
}

enum Content {
    Remote { route: String, source: ImageSource },
    Raster(Raster),
}

#[derive(Default, Serialize, Clone, Copy)]
pub(crate) struct ImageResult {
    status: u16,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    withdrawn: bool,
    picture: Option<PictureInfo>,
}

#[derive(Default)]
struct ServedImage {
    result: ImageResult,
    card_digest: Option<[u8; 32]>,
}

impl ServedImage {
    fn record(
        &mut self,
        status: StatusCode,
        withdrawn: bool,
        picture: Option<PictureInfo>,
        digest: Option<[u8; 32]>,
    ) -> Result<(), StatusCode> {
        if let Some(first) = self.card_digest {
            // A failed refetch must not replace the metadata of an already decoded image.
            if status == StatusCode::OK && (digest != Some(first) || picture != self.result.picture)
            {
                return Err(StatusCode::CONFLICT);
            }
        } else {
            self.result = ImageResult {
                status: status.as_u16(),
                withdrawn,
                picture,
            };
            self.card_digest = digest;
        }
        Ok(())
    }
}

struct Grant {
    nonce: Uuid,
    content: Content,
    lifetime: CancellationToken,
    result: Mutex<ServedImage>,
}
impl Resource for Grant {}

struct FileSubscription(CancellationToken);
impl Resource for FileSubscription {}
impl Drop for FileSubscription {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

#[tauri::command]
pub(crate) fn watch_file_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    file: String,
    changes: tauri::ipc::Channel<crate::sessions::file_observations::FileAccess>,
) -> Result<(ResourceId, crate::sessions::file_observations::FileAccess), ExchangeError> {
    let owner = session(&webview, rid)?;
    if !is_mattermost_id(&file) {
        return Err(ExchangeError::InvalidExchangeState);
    }
    let mut access = owner
        .http
        .file_access(&file)
        .ok_or(ExchangeError::UnknownConnection)?;
    let initial = *access.borrow_and_update();
    let lifetime = owner.lifetime.child_token();
    let id = owner
        .open_resources()?
        .add(FileSubscription(lifetime.clone()));
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::select! {
                biased;
                _ = lifetime.cancelled() => break,
                changed = access.changed() => {
                    if changed.is_err() { break; }
                    let update = *access.borrow_and_update();
                    if changes.send(update).is_err() {
                        break;
                    }
                }
            }
        }
    });
    Ok((id, initial))
}

#[tauri::command]
pub(crate) fn unwatch_file_image<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    subscription: ResourceId,
) -> Result<(), ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .open_resources()?
        .take::<FileSubscription>(subscription)
        .map_err(|_| ExchangeError::UnknownExchange)?;
    Ok(())
}

#[tauri::command]
pub(crate) fn grant_image_source<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    source: RequestedImage,
) -> Result<String, ExchangeError> {
    let owner = session(&webview, rid)?;
    if owner.http.account().is_none() {
        return Err(ExchangeError::UnknownConnection);
    }
    let (content, lifetime) = match source {
        RequestedImage::Remote(source) => {
            let route = source.route().ok_or(ExchangeError::Transport(
                crate::rest::TransportError::OperationDenied,
            ))?;
            (
                Content::Remote { source, route },
                owner.lifetime.child_token(),
            )
        }
        RequestedImage::Raster(source) => {
            let (raster, lifetime) = source.bind(&owner)?;
            (Content::Raster(raster), lifetime)
        }
    };
    let nonce = Uuid::new_v4();
    let grant = owner.open_resources()?.add(Grant {
        nonce,
        content,
        lifetime,
        result: Default::default(),
    });
    Ok(format!("{rid}/{grant}/{nonce}"))
}

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(super) async fn original_for_save<R: Runtime>(
    view: &Webview<R>,
    owner: &Arc<Session>,
    path: &str,
) -> Option<(Vec<u8>, u32, CancellationToken)> {
    let (origin, grant) = resolve(view, path)?;
    if !Arc::ptr_eq(&origin, owner) || grant.lifetime.is_cancelled() {
        return None;
    }
    let Content::Raster(Raster::Card {
        observation, place, ..
    }) = &grant.content
    else {
        return None;
    };
    let picture = grant.result.lock().unwrap().result.picture?;
    let bytes = observation.deliver(*place, &grant.lifetime).await.ok()??;
    use sha2::{Digest, Sha256};
    if <[u8; 32]>::from(Sha256::digest(&bytes)) != picture.original_digest {
        return None;
    }
    Some((bytes, picture.format, grant.lifetime.clone()))
}

pub(super) fn address(path: &str) -> Option<(ResourceId, ResourceId, Uuid)> {
    let mut parts = path.split('/');
    let rid = parts.next()?.parse().ok()?;
    let grant = parts.next()?.parse().ok()?;
    let nonce = parts.next()?.parse().ok()?;
    (parts.next().is_none()).then_some((rid, grant, nonce))
}

#[tauri::command]
pub(crate) fn revoke_image_source<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Result<(), ExchangeError> {
    let (rid, id, nonce) = address(&path).ok_or(ExchangeError::UnknownExchange)?;
    let owner = session(&webview, rid)?;
    let mut resources = owner.open_resources()?;
    if let Ok(grant) = resources.get::<Grant>(id)
        && grant.nonce == nonce
    {
        grant.lifetime.cancel();
        let _ = resources.take::<Grant>(id);
    }
    Ok(())
}

fn failure(status: StatusCode) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header("Cache-Control", "no-store")
        .body(Vec::new())
        .unwrap()
}

fn resolve<R: Runtime>(view: &Webview<R>, path: &str) -> Option<(Arc<Session>, Arc<Grant>)> {
    let (rid, id, nonce) = address(path)?;
    let owner = session(view, rid).ok()?;
    let grant = owner.open_resources().ok()?.get::<Grant>(id).ok()?;
    (grant.nonce == nonce).then_some((owner, grant))
}

#[tauri::command]
pub(crate) fn image_source_result<R: Runtime>(
    webview: Webview<R>,
    path: String,
) -> Option<ImageResult> {
    let (_, grant) = resolve(&webview, &path)?;
    if grant.lifetime.is_cancelled() {
        return None;
    }
    Some(grant.result.lock().unwrap().result)
}

#[cfg(any(test, target_os = "android"))]
async fn before_deadline<T, E: From<StatusCode>>(
    deadline: tokio::time::Instant,
    cancel: &CancellationToken,
    work: impl std::future::Future<Output = Result<T, E>>,
) -> Result<T, E> {
    tokio::time::timeout_at(deadline, work)
        .await
        .unwrap_or_else(|_| {
            cancel.cancel();
            Err(StatusCode::GATEWAY_TIMEOUT.into())
        })
}

fn attachment_withdrawn(error: Option<ImageFailure>, handoff: bool, denied: bool) -> bool {
    match error {
        Some(error) => error == ImageFailure::Withdrawn,
        None => !handoff || denied,
    }
}

pub(crate) fn serve<R: Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    // Wry 0.57.3 gives Android custom-scheme handlers 30 seconds in total.
    #[cfg(target_os = "android")]
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(25);
    let resource = (|| {
        if ctx.webview_label() != "main"
            || request.method() != "GET"
            || request.uri().query().is_some()
        {
            return None;
        }
        let view = ctx.app_handle().get_webview_window(ctx.webview_label())?;
        resolve(view.as_ref(), request.uri().path().strip_prefix('/')?)
    })();
    let Some((owner, grant)) = resource else {
        responder.respond(failure(StatusCode::FORBIDDEN));
        return;
    };
    let app = ctx.app_handle().clone();
    let sessions = ctx
        .app_handle()
        .state::<crate::sessions::AccountSessions>()
        .inner()
        .clone();
    tauri::async_runtime::spawn(async move {
        let is_attachment = matches!(grant.content, Content::Raster(Raster::Attachment(_)));
        let access = match &grant.content {
            Content::Raster(Raster::Attachment(image)) => owner.http.file_access(&image.file_id),
            _ => None,
        };
        let request = grant.lifetime.child_token();
        let work = async {
            match &grant.content {
                Content::Remote {
                    route,
                    source: source @ ImageSource::Emoji { id },
                } => emoji::read(
                    &owner,
                    &sessions,
                    id,
                    false,
                    read_image(&owner.http, route, source),
                )
                .await
                .map(|response| (response.expect("foreground emoji"), None))
                .map_err(ImageFailure::from),
                Content::Remote { route, source } => read_image(&owner.http, route, source)
                    .await
                    .map(|response| (response, None))
                    .map_err(ImageFailure::from),
                Content::Raster(raster) => {
                    raster.read(&app, &owner.http, &sessions, &request).await
                }
            }
        };
        #[cfg(target_os = "android")]
        let work = before_deadline(deadline, &request, work);
        let response = tokio::select! {
            biased;
            _ = grant.lifetime.cancelled() => Err(ImageFailure::Status(StatusCode::FORBIDDEN)),
            response = work => response,
        };
        // Hash card pixels off the window thread; other image sources have no card metadata.
        let digest = response.as_ref().ok().and_then(|(response, picture)| {
            use sha2::{Digest, Sha256};
            picture.map(|_| <[u8; 32]>::from(Sha256::digest(response.body())))
        });
        let deliver = move || {
            let mut response = response;
            let handoff = response.as_mut().ok().and_then(|(response, _)| {
                let delivery = response
                    .extensions_mut()
                    .remove::<crate::sessions::image_delivery::ImageDelivery>()?;
                delivery.hold_response(response)
            });
            let withdrawn = is_attachment && response.is_ok() && handoff.is_none();
            let denied = access.as_ref().is_some_and(|state| state.borrow().denied);
            // Record the result of this request before masking unavailable bytes at handoff.
            let wait_for_recovery = is_attachment
                && attachment_withdrawn(
                    response.as_ref().err().copied(),
                    handoff.is_some(),
                    denied,
                );
            let generation = owner.http.hold_image_delivery();
            let live = owner.open_resources();
            let missing = match &grant.content {
                Content::Remote {
                    source: ImageSource::Emoji { id },
                    ..
                } => owner
                    .http
                    .emoji_state()
                    .is_some_and(|state| state.missing.lock().unwrap().contains(id)),
                _ => false,
            };
            let response = if withdrawn
                || denied
                || generation.is_none()
                || live.is_err()
                || grant.lifetime.is_cancelled()
            {
                Err(ImageFailure::Status(StatusCode::FORBIDDEN))
            } else if missing {
                Err(ImageFailure::Status(StatusCode::NOT_FOUND))
            } else {
                response
            };
            let (response, picture) =
                response.unwrap_or_else(|error| (failure(error.status()), None));
            let recorded = grant.result.lock().unwrap().record(
                response.status(),
                wait_for_recovery,
                picture,
                digest.filter(|_| picture.is_some()),
            );
            let response = match recorded {
                Ok(()) => response,
                Err(status) => failure(status),
            };
            responder.respond(response);
            // WKWebView consumes the response head before passing its bytes to the task.
            drop(handoff);
            drop(live);
            drop(generation);
        };
        // WKWebView and WebKitGTK finish the native response on the window thread.
        // Hold the file and session guards there until the response is handed off.
        #[cfg(any(target_os = "macos", target_os = "linux"))]
        let _ = app.run_on_main_thread(deliver);
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        deliver();
    });
}

#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(super) async fn check_signed_image(http: &crate::rest::RestConnection) {
    for version in 27..=31 {
        let source = ImageSource::Team {
            id: "t".repeat(26),
            version,
        };
        let response = read_image(http, &source.route().unwrap(), &source).await;
        match version {
            27 => {
                let response = response.unwrap();
                assert_eq!(
                    response.headers()["cache-control"],
                    "no-store, private, max-age=86400"
                );
                assert!(valid_png(response.body()));
            }
            28 | 29 => assert_eq!(response.unwrap_err(), StatusCode::CONFLICT),
            30 => assert_eq!(response.unwrap_err(), StatusCode::UNSUPPORTED_MEDIA_TYPE),
            31 => assert_eq!(response.unwrap_err(), StatusCode::FORBIDDEN),
            _ => unreachable!(),
        }
    }
    let profile = ImageSource::Profile {
        id: "p".repeat(26),
        version: Some(32),
    };
    let png = read_image(http, &profile.route().unwrap(), &profile)
        .await
        .unwrap();
    assert!(valid_png(png.body()));
    assert_eq!(png.headers()["cache-control"], "private");
    for (id, status) in [
        ("a", StatusCode::OK),
        ("b", StatusCode::UNSUPPORTED_MEDIA_TYPE),
        ("c", StatusCode::PAYLOAD_TOO_LARGE),
        ("d", StatusCode::NOT_FOUND),
        ("e", StatusCode::NOT_IMPLEMENTED),
        ("f", StatusCode::BAD_GATEWAY),
    ] {
        let source = ImageSource::Emoji { id: id.repeat(26) };
        let response = read_image(http, &source.route().unwrap(), &source).await;
        if status == StatusCode::OK {
            assert_eq!(response.unwrap().body(), png.body());
        } else {
            assert_eq!(response.unwrap_err(), status);
        }
    }
}

async fn read_image(
    http: &crate::rest::RestConnection,
    route: &str,
    source: &ImageSource,
) -> Result<Response<Vec<u8>>, StatusCode> {
    request_image(http, route, source, ImageRead::Display).await
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ImageRead {
    Display,
    Prefetch,
    CheckMissing,
}

async fn request_image(
    http: &crate::rest::RestConnection,
    route: &str,
    source: &ImageSource,
    mode: ImageRead,
) -> Result<Response<Vec<u8>>, StatusCode> {
    let account = http.account().ok_or(StatusCode::FORBIDDEN)?;
    let url = format!(
        "{}/api/v4/{}",
        account.installation().trim_end_matches('/'),
        route
    )
    .parse()
    .map_err(|_| StatusCode::BAD_REQUEST)?;
    let request = reqwest::Request::new(reqwest::Method::GET, url);
    let policy_request = request.try_clone().expect("bodyless request");
    let started = std::time::Instant::now();
    let raw = http
        .exchange(request, |mut raw, auth, _| {
            let safe = auth.is_some_and(|(_, token)| {
                [
                    "cache-control",
                    "expires",
                    "date",
                    "age",
                    "vary",
                    "etag",
                    "last-modified",
                ]
                .iter()
                .all(|name| {
                    raw.headers()
                        .get_all(*name)
                        .iter()
                        .all(|value| !token.appears_in(value.as_bytes()))
                })
            });
            if !safe {
                return Err(StatusCode::BAD_GATEWAY);
            }
            // Never allow a response with account cookies to become shareable.
            if raw.headers().contains_key("set-cookie") {
                raw.headers_mut().insert(
                    "cache-control",
                    tauri::http::HeaderValue::from_static("no-store"),
                );
            }
            Ok(raw)
        })
        .await
        .map_err(|_| StatusCode::BAD_GATEWAY)??;
    image_response(source, &policy_request, raw, started.elapsed(), mode).await
}

async fn image_response(
    source: &ImageSource,
    policy_request: &reqwest::Request,
    mut raw: reqwest::Response,
    delay: std::time::Duration,
    mode: ImageRead,
) -> Result<Response<Vec<u8>>, StatusCode> {
    // Only the signed Mattermost 404 below can retire an omitted ID.
    if mode == ImageRead::CheckMissing && raw.status() != StatusCode::NOT_FOUND {
        return if raw.status() == StatusCode::OK {
            Ok(Response::new(Vec::new()))
        } else {
            Err(StatusCode::BAD_GATEWAY)
        };
    }
    let expiry = matches!(source, ImageSource::Emoji { .. })
        .then(|| {
            crate::rest::card_image_delivery::CardImageCache::expires(policy_request, &raw, delay)
        })
        .flatten();
    if mode == ImageRead::Prefetch && expiry.is_none() && raw.status() != StatusCode::NOT_FOUND {
        // Drop the transport at headers. A visible reader must not wait for an unusable body.
        return Ok(Response::builder()
            .status(StatusCode::NO_CONTENT)
            .body(Vec::new())
            .unwrap());
    }
    if matches!(source, ImageSource::Emoji { .. })
        && matches!(
            raw.status(),
            StatusCode::NOT_FOUND | StatusCode::NOT_IMPLEMENTED
        )
    {
        let status = raw.status();
        let body = crate::native_http::bounded_body(&mut raw, 16 * 1024)
            .await
            .map_err(|_| StatusCode::BAD_GATEWAY)?;
        let error: serde_json::Value =
            serde_json::from_slice(&body).map_err(|_| StatusCode::BAD_GATEWAY)?;
        let expected = if status == StatusCode::NOT_FOUND {
            "app.emoji.get.no_result"
        } else {
            "api.emoji.disabled.app_error"
        };
        return Err(
            if error["id"].as_str() == Some(expected)
                && error["status_code"].as_u64() == Some(u64::from(status.as_u16()))
            {
                status
            } else {
                StatusCode::BAD_GATEWAY
            },
        );
    }
    if raw.status() != StatusCode::OK {
        return Err(if raw.status().is_client_error() {
            raw.status()
        } else {
            StatusCode::BAD_GATEWAY
        });
    }
    let mime = raw
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let limit = match source {
        ImageSource::Emoji { .. } if mode == ImageRead::Prefetch && emoji_mime(&mime) => {
            crate::history::emoji_cache::PREFETCH_LIMIT
        }
        ImageSource::Emoji { .. } if emoji_mime(&mime) => 16 * 1024 * 1024,
        ImageSource::Profile { .. } | ImageSource::Team { .. } if mime == "image/png" => {
            1024 * 1024
        }
        _ => return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE),
    };
    if let ImageSource::Team { version, .. } = source {
        let mut validators = raw.headers().get_all("etag").iter();
        if validators.next().and_then(|v| v.to_str().ok()) != Some(version.to_string().as_str())
            || validators.next().is_some()
        {
            return Err(StatusCode::CONFLICT);
        }
    }
    if raw.content_length().is_some_and(|n| n > limit as u64) {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    let mut response = Response::builder()
        .header("Content-Type", mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'");
    // Only the caching policy crosses into the WebView. No upstream cookies or tokens.
    for name in ["cache-control", "vary"] {
        let values = raw
            .headers()
            .get_all(name)
            .iter()
            .map(|v| v.to_str().map_err(|_| StatusCode::BAD_GATEWAY))
            .collect::<Result<Vec<_>, _>>()?;
        if !values.is_empty() {
            response = response.header(name, values.join(", "));
        }
    }
    for name in ["expires", "date", "age", "etag", "last-modified"] {
        for value in raw.headers().get_all(name) {
            response = response.header(name, value);
        }
    }
    use crate::native_http::{BoundedBodyError, bounded_body};
    let body = bounded_body(&mut raw, limit)
        .await
        .map_err(|error| match error {
            BoundedBodyError::TooLarge => StatusCode::PAYLOAD_TOO_LARGE,
            BoundedBodyError::Network => StatusCode::BAD_GATEWAY,
        })?;
    if body.is_empty() || (!matches!(source, ImageSource::Emoji { .. }) && !valid_png(&body)) {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    if let Some(expiry) = expiry {
        response = response.extension(expiry);
    }
    Ok(response.body(body).expect("validated response headers"))
}

fn emoji_mime(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/tiff"
    )
}

fn valid_png(body: &[u8]) -> bool {
    body.len() >= 33
        && body.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR")
        && [16, 20]
            .iter()
            .all(|i| (1..=512).contains(&u32::from_be_bytes(body[*i..*i + 4].try_into().unwrap())))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn card_result_keeps_its_first_decoded_representation_across_refetches() {
        let mut served = ServedImage::default();
        served
            .record(StatusCode::OK, false, None, Some([1; 32]))
            .unwrap();
        assert_eq!(
            served.record(StatusCode::OK, false, None, Some([2; 32])),
            Err(StatusCode::CONFLICT)
        );
        served
            .record(StatusCode::BAD_GATEWAY, false, None, None)
            .unwrap();
        assert_eq!(served.result.status, 200);
        served
            .record(StatusCode::OK, false, None, Some([1; 32]))
            .unwrap();
    }
    #[test]
    fn attachment_result_distinguishes_a_withdrawn_frame_from_its_own_refusal() {
        for (error, handoff, denied, expected) in [
            (None, false, false, true),
            (None, true, true, true),
            (Some(ImageFailure::Withdrawn), false, true, true),
            (Some(StatusCode::GONE.into()), false, true, false),
            (Some(StatusCode::FORBIDDEN.into()), false, true, false),
            (Some(StatusCode::UNAUTHORIZED.into()), false, true, false),
            (None, true, false, false),
        ] {
            let withdrawn = attachment_withdrawn(error, handoff, denied);
            assert_eq!(withdrawn, expected);
            let mut served = ServedImage::default();
            served
                .record(
                    error.map_or(StatusCode::OK, ImageFailure::status),
                    withdrawn,
                    None,
                    None,
                )
                .unwrap();
            let wire = serde_json::to_value(served.result).unwrap();
            assert_eq!(
                wire.get("withdrawn"),
                expected.then_some(&serde_json::Value::Bool(true))
            );
        }
    }

    #[tokio::test]
    async fn stalled_request_releases_its_turn_and_leaves_the_grant_retryable() {
        let grant = CancellationToken::new();
        let request = grant.child_token();
        let lock = tokio::sync::Mutex::new(());
        let work = async {
            let _reservation = lock.lock().await;
            std::future::pending::<Result<(), StatusCode>>().await
        };
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(5);
        assert_eq!(
            before_deadline(deadline, &request, work).await,
            Err(StatusCode::GATEWAY_TIMEOUT)
        );
        assert!(request.is_cancelled());
        assert!(!grant.is_cancelled());
        assert!(lock.try_lock().is_ok());
    }
    #[test]
    fn only_known_image_routes_and_exact_versions_are_admitted() {
        let id = "u".repeat(26);
        assert_eq!(
            ImageSource::Team {
                id: id.clone(),
                version: 1
            }
            .route(),
            Some(format!("teams/{id}/image?_=1"))
        );
        assert!(
            ImageSource::Profile {
                id: id.clone(),
                version: Some(1 << 53)
            }
            .route()
            .is_none()
        );
        assert!(
            ImageSource::Emoji {
                id: format!("../{id}")
            }
            .route()
            .is_none()
        );
        assert!(address("1/2/not-a-uuid").is_none());
        assert!(address(&format!("1/2/{}/extra", Uuid::new_v4())).is_none());
    }
    #[cfg(desktop)]
    #[test]
    fn source_is_scoped_to_its_window_and_revocation_cancels_active_reads() {
        use crate::sessions::fixture;
        use tauri::WebviewWindowBuilder;
        let app = crate::build(tauri::test::mock_builder(), crate::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let other = WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .unwrap();
        let base = "https://chat.example.test";
        let user = "a".repeat(26);
        let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
        tauri::async_runtime::block_on(sessions.activate(base, &user, "fixture-token")).unwrap();
        let anon = crate::rest::RestConnection::new(base).unwrap();
        let rid = main.resources_table().add(Session::new(anon));
        let source = RequestedImage::Remote(ImageSource::Team {
            id: "t".repeat(26),
            version: 3,
        });
        assert!(grant_image_source(main.as_ref().clone(), rid, source.clone()).is_err());
        let signed = tauri::async_runtime::block_on(
            crate::rest::RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user),
        )
        .unwrap();
        let rid = main.resources_table().add(Session::new(signed));
        let path = grant_image_source(main.as_ref().clone(), rid, source.clone()).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        assert!(resolve(other.as_ref(), &path).is_none());
        revoke_image_source(main.as_ref().clone(), path.clone()).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
        let path = grant_image_source(main.as_ref().clone(), rid, source).unwrap();
        let (_, active) = resolve(main.as_ref(), &path).unwrap();
        super::super::close_rest_connection(main.as_ref().clone(), rid).unwrap();
        assert!(active.lifetime.is_cancelled());
        assert!(resolve(main.as_ref(), &path).is_none());
    }
    #[test]
    fn checks_signature_and_limits_before_serving_a_profile_or_team_image() {
        let mut bytes = vec![0; 33];
        bytes[..16].copy_from_slice(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR");
        bytes[16..20].copy_from_slice(&512u32.to_be_bytes());
        bytes[20..24].copy_from_slice(&1u32.to_be_bytes());
        assert!(valid_png(&bytes));
        assert!(!valid_png(&bytes[..32]));
        bytes[19] = 1;
        assert!(!valid_png(&bytes));
    }
}

#[cfg(all(test, target_os = "linux"))]
mod linux_tests;
