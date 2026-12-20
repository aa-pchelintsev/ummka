pub mod card_image_delivery;
pub mod card_image_sources;
pub mod mobile_file_policy;

use crate::installation_url::{has_credentials, parse_canonical};
use crate::native_http::NativeHttp;
pub use crate::native_http::TransportError;
use crate::sessions::{
    Account, AccountSession, AccountSessions, SessionToken, is_credential_header,
};
use reqwest::header::CONTENT_TYPE;
use reqwest::{Request, Response, Url};
use serde::Deserialize;
use std::sync::{Arc, LazyLock};
use tokio_util::sync::CancellationToken;

pub(crate) mod account_notifications;
pub mod file_transfer;
pub mod file_upload;
pub mod original_cache;
#[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
pub(crate) mod team_icon;
pub(crate) mod video;
pub(crate) mod viewer_file;

// A direct post can carry up to 800,000 serialized property runes and an image
// metadata map with the original URLs as keys. Keep the complete read bounded.
const MAX_POST_BYTES: usize = 8 * 1024 * 1024;

// Shared by windows and reconnects for the lifetime of the signed account.
#[derive(Default)]
pub(crate) struct EmojiState {
    pub(crate) persistence: tokio::sync::Mutex<()>,
    pub(crate) cache_unwritable: std::sync::atomic::AtomicBool,
    pub(crate) missing: std::sync::Mutex<std::collections::HashSet<String>>,
    resume: std::sync::Mutex<Option<std::time::Instant>>,
}

impl EmojiState {
    fn observe_limit(&self, response: &Response, token: &SessionToken) {
        if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            let retry = response
                .headers()
                .get("retry-after")
                .filter(|value| !token.appears_in(value.as_bytes()))
                .and_then(|value| value.to_str().ok());
            self.defer_prefetch(retry);
        }
    }

    pub(crate) fn defer_prefetch(&self, retry: Option<&str>) {
        use std::time::{Duration, Instant, SystemTime};
        let delay = retry
            .and_then(|value| {
                value
                    .parse::<u64>()
                    .ok()
                    .map(Duration::from_secs)
                    .or_else(|| {
                        httpdate::parse_http_date(value)
                            .ok()?
                            .duration_since(SystemTime::now())
                            .ok()
                    })
            })
            .unwrap_or(Duration::from_secs(30))
            .max(Duration::from_secs(1));
        let now = Instant::now();
        let next = now
            .checked_add(delay)
            .unwrap_or(now + Duration::from_secs(86400));
        let mut resume = self.resume.lock().unwrap();
        *resume = Some(resume.map_or(next, |old| old.max(next)));
    }

    pub(crate) fn retry_ms(&self) -> Option<u64> {
        let delay = self
            .resume
            .lock()
            .unwrap()
            .as_ref()?
            .checked_duration_since(std::time::Instant::now())?;
        // A JS timer accepts a signed 32-bit delay. Recheck on wake for longer waits.
        Some(delay.as_millis().clamp(1, i32::MAX as u128) as u64)
    }
}

const PROFILE_WRITE_DEADLINE: std::time::Duration = std::time::Duration::from_secs(15);

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum BodyKind {
    Json,
    #[serde(rename = "postAction")]
    PostAction,
    #[serde(rename = "ownProfilePatch")]
    OwnProfilePatch,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ErrorBodyPolicy {
    #[default]
    PublicError,
    PreserveEmptyNotFound,
    ConfirmMutationRefusal,
}

#[derive(Deserialize)]
struct Operation<'a> {
    id: &'a str,
    method: &'a str,
    path: &'a str,
    body: Option<BodyKind>,
    #[serde(default, rename = "profileWrite")]
    profile_write: bool,
    #[serde(default, rename = "selfOnly")]
    self_only: bool,
    #[serde(default, rename = "noQuery")]
    no_query: bool,
    #[serde(default, rename = "errorBody")]
    error_body: ErrorBodyPolicy,
}

impl Operation<'_> {
    fn allows(&self, method: &reqwest::Method, route: &str) -> bool {
        if self.method != method.as_str() {
            return false;
        }
        let mut segments = route.split('/');
        for expected in self.path.split('/') {
            let Some(actual) = segments.next() else {
                return false;
            };
            let matched = match expected {
                "{user_id}" => actual == "me" || (!self.self_only && is_mattermost_id(actual)),
                "{other_user_id}"
                | "{team_id}"
                | "{channel_id}"
                | "{post_id}"
                | "{thread_id}"
                | "{file_id}"
                | "{bookmark_id}"
                | "{emoji_id}"
                | "{scheduled_post_id}" => is_mattermost_id(actual),
                "{action_id}" => {
                    !actual.is_empty()
                        && actual
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                }
                "{name}" | "{team_name}" | "{channel_name}" => {
                    (1..=64).contains(&actual.len())
                        && actual
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                }
                "{category_id}" => valid_category_id(actual),
                "{category}" => matches!(actual, "direct_channel_show" | "group_channel_show"),
                "{preference_name}" => is_mattermost_id(actual),
                "{timestamp}" => {
                    // The generated SDK passes Unix milliseconds as a JavaScript number.
                    const JS_MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;
                    actual.starts_with(|c: char| matches!(c, '1'..='9'))
                        && actual
                            .parse::<u64>()
                            .is_ok_and(|ms| ms <= JS_MAX_SAFE_INTEGER)
                }
                "{username}" => valid_profile_username(actual),
                "{email}" => valid_profile_email(actual),
                "{emoji_name}" => valid_emoji_name(actual),
                literal => actual == literal,
            };
            if !matched {
                return false;
            }
        }
        segments.next().is_none()
    }

    fn accepts_body(&self, request: &Request) -> bool {
        match self.body {
            None => request.body().is_none(),
            Some(BodyKind::Json) => request.body().is_some() && has_json_content_type(request),
            Some(BodyKind::PostAction) => {
                has_json_content_type(request)
                    && request
                        .body()
                        .and_then(reqwest::Body::as_bytes)
                        .is_some_and(valid_post_action)
            }
            Some(BodyKind::OwnProfilePatch) => {
                has_json_content_type(request)
                    && request
                        .body()
                        .and_then(reqwest::Body::as_bytes)
                        .is_some_and(valid_own_profile_patch)
            }
        }
    }
}

// A personal action also carries an opaque Mattermost cookie in its JSON
// body. Never accept callback URLs, context, or other integration formats.
fn valid_post_action(bytes: &[u8]) -> bool {
    fn nonempty<'de, D: serde::Deserializer<'de>>(input: D) -> Result<(), D::Error> {
        if String::deserialize(input)?.is_empty() {
            Err(serde::de::Error::custom("empty action field"))
        } else {
            Ok(())
        }
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Action {
        #[serde(default, deserialize_with = "nonempty", rename = "selected_option")]
        _selection: (),
        #[serde(default, deserialize_with = "nonempty", rename = "cookie")]
        _cookie: (),
    }

    // Serde also accepts positional arrays for structs. The endpoint requires an object.
    if !bytes.trim_ascii_start().starts_with(b"{") {
        return false;
    }
    serde_json::from_slice::<Action>(bytes).is_ok()
}

fn valid_own_profile_patch(bytes: &[u8]) -> bool {
    let Ok(serde_json::Value::Object(fields)) = serde_json::from_slice(bytes) else {
        return false;
    };
    if let Some(locale) = fields.get("locale") {
        return fields.len() == 1 && matches!(locale.as_str(), Some("en" | "ru"));
    }
    if let Some(timezone) = fields.get("timezone") {
        return timezone.is_object() && valid_own_timezone_patch(bytes);
    }
    !fields.is_empty()
        && fields.iter().all(|(name, value)| {
            matches!(
                name.as_str(),
                "first_name" | "last_name" | "nickname" | "position"
            ) && value.is_string()
        })
}

fn valid_own_timezone_patch(bytes: &[u8]) -> bool {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Patch<'a> {
        #[serde(borrow)]
        timezone: Timezone<'a>,
    }

    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields, rename_all = "camelCase")]
    struct Timezone<'a> {
        use_automatic_timezone: &'a str,
        automatic_timezone: &'a str,
        manual_timezone: &'a str,
    }

    // Deserialize the original JSON to reject duplicates as well as extra keys.
    let Ok(Patch { timezone }) = serde_json::from_slice::<Patch>(bytes) else {
        return false;
    };
    let automatic = timezone.automatic_timezone;
    let manual = timezone.manual_timezone;
    let selected = match timezone.use_automatic_timezone {
        "true" => automatic,
        "false" => manual,
        _ => return false,
    };
    !selected.is_empty()
        && [automatic, manual].into_iter().all(|zone| {
            zone.is_empty()
                || (zone.len() <= 128
                    && zone.split('/').all(|segment| {
                        segment.starts_with(|c: char| c.is_ascii_alphabetic())
                            && segment.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'+' | b'-')
                            })
                    }))
        })
}

// Built-in categories use {kind}_{userID}_{teamID}. Custom categories use a regular ID.
fn valid_category_id(id: &str) -> bool {
    if is_mattermost_id(id) {
        return true;
    }
    let mut parts = id.rsplitn(3, '_');
    matches!((parts.next(), parts.next(), parts.next()),
        (Some(team), Some(user), Some("favorites" | "channels" | "direct_messages"))
        if is_mattermost_id(team) && is_mattermost_id(user) && !id.bytes().any(|b| b.is_ascii_uppercase()))
}

// Mattermost emoji names are 1–64 ASCII bytes. A plus is encoded as %2B by the SDK.
fn valid_emoji_name(segment: &str) -> bool {
    let mut length = 0;
    for byte in percent_encoding::percent_decode_str(segment) {
        length += 1;
        if length > 64 || !(byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'-' | b'_')) {
            return false;
        }
    }
    length != 0
}

fn valid_profile_username(segment: &str) -> bool {
    let name = percent_encoding::percent_decode_str(segment).collect::<Vec<_>>();
    (1..=64).contains(&name.len())
        && name != b"."
        && name != b".."
        && name
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b':'))
}

fn valid_profile_email(segment: &str) -> bool {
    // Accept one mailbox path segment. Leave mailbox syntax and visibility to Mattermost.
    let Ok(email) = percent_encoding::percent_decode_str(segment).decode_utf8() else {
        return false;
    };
    let Some((local, domain)) = email.rsplit_once('@') else {
        return false;
    };
    if email.len() > 128
        || local.is_empty()
        || domain.is_empty()
        || domain.contains(['?', '#'])
        || email
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\'))
    {
        return false;
    }

    let bytes = email.as_bytes();
    let mut has_escape = false;
    let mut has_bare_percent = false;
    for (offset, byte) in bytes.iter().enumerate() {
        if *byte != b'%' {
            continue;
        }
        let in_local = offset < local.len();
        let Some(escape) = bytes
            .get(offset..offset + 3)
            .filter(|triplet| triplet[1..].iter().all(u8::is_ascii_hexdigit))
        else {
            has_bare_percent |= in_local;
            continue;
        };
        // Forward the original path. If a later component decodes again, these
        // literal escapes can only yield letters or digits, never delimiters.
        if !in_local
            || !percent_encoding::percent_decode(escape)
                .next()
                .is_some_and(|byte| byte.is_ascii_alphanumeric())
        {
            return false;
        }
        has_escape = true;
    }
    // A bare percent could form a new escape next to a decoded letter or digit.
    !(has_escape && has_bare_percent)
}

fn has_json_content_type(request: &Request) -> bool {
    let mut values = request.headers().get_all(CONTENT_TYPE).iter();
    let (Some(value), None) = (values.next(), values.next()) else {
        return false;
    };
    let Some(media) = value
        .to_str()
        .ok()
        .and_then(|text| text.parse::<mime::Mime>().ok())
    else {
        return false;
    };
    media == mime::APPLICATION_JSON
        || (media.essence_str() == "application/json"
            && media.params().eq([(mime::CHARSET, mime::UTF_8)]))
}

pub(crate) fn is_mattermost_id(value: &str) -> bool {
    value.len() == 26 && value.bytes().all(|c| c.is_ascii_alphanumeric())
}

static OPERATIONS: LazyLock<Vec<Operation<'static>>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../contracts/mattermost/operations.json"))
        .expect("the verified Mattermost operation catalog must be valid")
});

/// The same public operation is used before sign-in and by signed file checks.
/// The caller controls authorization, cancellation and timeouts.
pub(crate) fn client_config_request(base: &str) -> Request {
    let op = OPERATIONS
        .iter()
        .find(|op| op.id == "GetClientConfig")
        .expect("verified client configuration operation");
    let method = reqwest::Method::from_bytes(op.method.as_bytes()).expect("verified HTTP method");
    let mut url = Url::parse(&format!("{}{}", base.trim_end_matches('/'), op.path))
        .expect("canonical installation and verified client configuration path");
    url.query_pairs_mut().append_pair("format", "old");
    Request::new(method, url)
}

/// A pool whose requests are bound to the selected installation and REST contract.
pub struct RestConnection {
    card_image_cache: card_image_delivery::CardImageCache,
    base: Url,
    http: NativeHttp,
    account: Option<Arc<AccountSession>>,
    owner: CancellationToken,
}

impl RestConnection {
    /// Accepts the canonical base path produced by the frontend REST transport.
    pub fn new(base: &str) -> Result<Self, TransportError> {
        Self::with_client(base, NativeHttp::new)
    }

    pub(crate) fn with_client(
        base: &str,
        client: impl FnOnce() -> Result<NativeHttp, TransportError>,
    ) -> Result<Self, TransportError> {
        let url = parse_canonical(base).ok_or(TransportError::InvalidInstallation)?;
        Ok(Self {
            base: url,
            http: client()?,
            card_image_cache: Default::default(),
            account: None,
            owner: CancellationToken::new(),
        })
    }

    pub async fn for_account(
        mut self,
        sessions: &AccountSessions,
        user_id: &str,
    ) -> Result<Self, TransportError> {
        let session = sessions
            .restore(self.base.as_str().trim_end_matches('/'), user_id)
            .await?;
        self.owner = session.lifetime();
        self.account = Some(session);
        Ok(self)
    }

    /// Reuse this login and HTTP pool when work belongs to all its windows.
    pub(crate) fn for_login_work(&self) -> Option<Self> {
        let session = self.account.as_ref()?;
        Some(Self {
            base: self.base.clone(),
            http: self.http.clone(),
            card_image_cache: Default::default(),
            owner: session.lifetime(),
            account: Some(session.clone()),
        })
    }

    /// Open local history for the confirmed durable login bound to this connection.
    pub async fn open_history(
        &self,
        sessions: &AccountSessions,
    ) -> Result<crate::history::AccountHistory, TransportError> {
        let session = self
            .account
            .clone()
            .ok_or(TransportError::SessionUnavailable)?;
        sessions.open_history(session).await
    }

    /// Ask the selected installation to sign out the login bound to this connection.
    pub async fn sign_out(
        &self,
        sessions: &AccountSessions,
    ) -> Result<crate::authentication::SignOut, TransportError> {
        let session = self
            .account
            .clone()
            .ok_or(TransportError::SessionUnavailable)?;
        let auth = crate::authentication::NativeAuthentication::with_client(
            self.base.as_str().trim_end_matches('/'),
            || Ok(self.http.clone()),
        )?;
        auth.sign_out_account(sessions.clone(), session).await
    }

    /// Complete an explicit on-device sign-out for the login bound to this connection.
    pub async fn sign_out_on_device(
        &self,
        sessions: &AccountSessions,
    ) -> Result<crate::credentials::Removal, TransportError> {
        let session = self
            .account
            .clone()
            .ok_or(TransportError::SessionUnavailable)?;
        sessions.forget_current(session).await
    }

    /// Start a new event consumer bound to this login and an empty confirmed position.
    pub fn account_events(
        &self,
    ) -> Result<crate::realtime::AccountEvents<'_>, crate::realtime::EventConnectionError> {
        if self.account.is_none() {
            return Err(crate::realtime::EventConnectionError::SessionUnavailable);
        }
        Ok(crate::realtime::AccountEvents::new(self))
    }

    pub(crate) fn file_access(
        &self,
        id: &str,
    ) -> Option<tokio::sync::watch::Receiver<crate::sessions::file_observations::FileAccess>> {
        Some(self.account.as_ref()?.file_observations.subscribe(id))
    }

    pub(crate) fn observe_file_image(
        &self,
        id: &str,
    ) -> Option<crate::sessions::image_delivery::ImageDelivery> {
        Some(self.account.as_ref()?.image_deliveries.observe(id))
    }

    pub(crate) fn hold_image_delivery(&self) -> Option<impl Drop + '_> {
        self.account.as_ref()?.hold_image_delivery()
    }

    pub(crate) fn emoji_state(&self) -> Option<&EmojiState> {
        self.account.as_ref().map(|session| &session.emoji)
    }

    pub(crate) fn emoji_transfer(&self, id: &str) -> Option<Arc<tokio::sync::Mutex<()>>> {
        Some(
            self.account
                .as_ref()?
                .representation_transfer(format!("emoji/{id}")),
        )
    }

    #[cfg(target_os = "android")]
    pub(crate) fn push_session(&self) -> Option<&AccountSession> {
        self.account.as_deref()
    }

    pub(crate) fn account(&self) -> Option<&Account> {
        self.account.as_deref().map(AccountSession::account)
    }

    pub(crate) fn event_route(
        &self,
        address: &crate::realtime::ClientEventAddress,
    ) -> crate::realtime::EventRoute {
        address.route(&self.base)
    }

    /// Run one native event connection for the signed account. Dropping the caller's
    /// future or retiring this login closes the socket, including during the handshake.
    pub async fn with_event_stream<T>(
        &self,
        settings: crate::realtime::EventSettings<'_>,
        applied: Option<&crate::realtime::EventCursor>,
        consume: impl AsyncFnOnce(
            &mut crate::realtime::EventReader,
        ) -> Result<T, crate::realtime::EventConnectionError>,
    ) -> Result<T, crate::realtime::EventConnectionError> {
        self.with_event_reader(settings, applied, move |mut reader| async move {
            consume(&mut reader).await
        })
        .await
    }

    pub(crate) async fn with_event_reader<T, F>(
        &self,
        settings: crate::realtime::EventSettings<'_>,
        applied: Option<&crate::realtime::EventCursor>,
        consume: impl FnOnce(crate::realtime::EventReader) -> F,
    ) -> Result<T, crate::realtime::EventConnectionError>
    where
        F: Future<Output = Result<T, crate::realtime::EventConnectionError>>,
    {
        use crate::realtime::EventConnectionError;
        let account = self
            .account
            .as_ref()
            .ok_or(EventConnectionError::SessionUnavailable)?;
        let request = settings.request(&self.base, applied)?;
        account
            .dispatch(|token| async move {
                Ok(
                    match crate::realtime::EventReader::open(&self.http, request, &token).await {
                        Ok(reader) => consume(reader).await,
                        Err(error) => Err(error),
                    },
                )
            })
            .await
            .map_err(|_| EventConnectionError::SessionUnavailable)?
    }

    #[cfg(target_os = "android")]
    pub(crate) fn signed_lifetime(&self) -> Result<CancellationToken, TransportError> {
        self.account
            .as_ref()
            .filter(|_| !self.owner.is_cancelled())
            .map(|_| self.owner.child_token())
            .ok_or(TransportError::SessionUnavailable)
    }

    pub(crate) fn lifetime(&self) -> CancellationToken {
        self.owner.clone()
    }

    pub(crate) fn has_account(&self) -> bool {
        self.account.is_some()
    }

    async fn signed_post(&self, post: &str) -> Result<Response, TransportError> {
        if !self.has_account() {
            return Err(TransportError::SessionUnavailable);
        }
        let mut url = self.base.clone();
        url.path_segments_mut()
            .map_err(|_| TransportError::OutsideInstallation)?
            .pop_if_empty()
            .extend(["api", "v4", "posts", post]);
        self.send(Request::new(reqwest::Method::GET, url)).await
    }

    pub async fn send(&self, request: Request) -> Result<Response, TransportError> {
        self.exchange(request, |response, _, _| response).await
    }

    async fn send_signed(
        &self,
        request: Request,
        token: &SessionToken,
    ) -> Result<Response, TransportError> {
        let response = self.http.send(request).await?;
        if let Some(state) = self.emoji_state() {
            state.observe_limit(&response, token);
        }
        Ok(response)
    }

    pub(crate) async fn exchange<T>(
        &self,
        mut request: Request,
        receive: impl FnOnce(
            Response,
            Option<(&Arc<AccountSession>, &SessionToken)>,
            ErrorBodyPolicy,
        ) -> T,
    ) -> Result<T, TransportError> {
        let operation = self.checked_operation(&request)?;
        let policy = operation.error_body;
        let Some(account) = &self.account else {
            return Ok(receive(self.http.send(request).await?, None, policy));
        };
        if operation.profile_write {
            let response = self.send_own_profile_write(account, request).await?;
            return account
                .dispatch(
                    |token| async move { Ok(receive(response, Some((account, &token)), policy)) },
                )
                .await;
        }
        account
            .dispatch(|token| async move {
                token.authorize(&mut request);
                let response = self.send_signed(request, &token).await?;
                Ok(receive(response, Some((account, &token)), policy))
            })
            .await
    }

    async fn send_own_profile_write(
        &self,
        account: &Arc<AccountSession>,
        mut request: Request,
    ) -> Result<Response, TransportError> {
        let session_end = account.lifetime();
        let guard = tokio::select! {
            biased;
            _ = self.owner.cancelled() => return Err(TransportError::SessionUnavailable),
            _ = session_end.cancelled() => return Err(TransportError::SessionUnavailable),
            guard = account.profile_writes.clone().lock_owned() => guard,
        };
        // Once issued, a profile write can commit even if the editor closes. Keep the queue
        // owned by the native request until the server responds or its deadline expires.
        let http = self.http.clone();
        let account = account.clone();
        tokio::spawn(async move {
            let _guard = guard;
            let state = &account.emoji;
            account
                .dispatch(|token| async move {
                    token.authorize(&mut request);
                    let response = tokio::time::timeout(PROFILE_WRITE_DEADLINE, http.send(request))
                        .await
                        .map_err(|_| TransportError::Network)??;
                    state.observe_limit(&response, &token);
                    Ok(response)
                })
                .await
        })
        .await
        .map_err(|_| TransportError::OperationInterrupted)?
    }

    pub(crate) fn check_request(
        &self,
        request: &Request,
    ) -> Result<ErrorBodyPolicy, TransportError> {
        Ok(self.checked_operation(request)?.error_body)
    }

    fn checked_operation(
        &self,
        request: &Request,
    ) -> Result<&'static Operation<'static>, TransportError> {
        let url = request.url();
        if url.scheme() != self.base.scheme()
            || url.host() != self.base.host()
            || url.port_or_known_default() != self.base.port_or_known_default()
            || has_credentials(url)
            || url.fragment().is_some()
        {
            return Err(TransportError::OutsideInstallation);
        }
        let route = url
            .path()
            .strip_prefix(self.base.path().trim_end_matches('/'))
            .filter(|path| path.starts_with("/api/v4/"))
            .ok_or(TransportError::OutsideInstallation)?;
        if request.headers().keys().any(|header| {
            let name = header.as_str();
            is_credential_header(name)
                || matches!(name, "host" | "content-length" | "transfer-encoding")
        }) || url.query_pairs().any(|(name, _)| name == "access_token")
        {
            return Err(TransportError::OperationDenied);
        }
        let operation = OPERATIONS
            .iter()
            .find(|op| op.allows(request.method(), route))
            .ok_or(TransportError::OperationDenied)?;
        if (operation.self_only && self.account.is_none())
            || (operation.no_query && url.query().is_some())
            || !operation.accepts_body(request)
        {
            return Err(TransportError::OperationDenied);
        }
        Ok(operation)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn client_config_uses_the_verified_old_format_under_the_installation() {
        for base in [
            "https://chat.example.test/team",
            "https://chat.example.test/team/",
        ] {
            let request = client_config_request(base);
            assert_eq!(request.method(), reqwest::Method::GET);
            assert_eq!(
                request.url().as_str(),
                "https://chat.example.test/team/api/v4/config/client?format=old"
            );
            assert!(request.headers().is_empty());
            assert!(
                RestConnection::new("https://chat.example.test/team")
                    .unwrap()
                    .check_request(&request)
                    .is_ok()
            );
        }
    }

    #[test]
    fn channel_archiving_rejects_all_query_strings_and_requires_an_empty_request() {
        let base = "https://chat.example.test/mattermost";
        let connection = RestConnection::new(base).unwrap();
        let channel = "a".repeat(26);
        let path = format!("{base}/api/v4/channels/{channel}");
        for (suffix, allowed) in [
            ("", true),
            ("?", false),
            ("?permanent=false", false),
            ("?permanent=true", false),
            ("?extra=1", false),
            ("/delete", false),
        ] {
            let request = Request::new(
                reqwest::Method::DELETE,
                Url::parse(&format!("{path}{suffix}")).unwrap(),
            );
            assert_eq!(
                connection.check_request(&request).is_ok(),
                allowed,
                "{suffix}"
            );
        }
        for (method, url) in [
            (reqwest::Method::DELETE, path.clone()),
            (reqwest::Method::POST, format!("{path}/restore")),
        ] {
            let mut request = Request::new(method, Url::parse(&url).unwrap());
            connection.check_request(&request).unwrap();
            *request.body_mut() = Some("{}".into());
            assert!(matches!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            ));
        }
    }

    #[test]
    fn exact_profile_routes_accept_one_readable_identifier() {
        for (field, value, allowed) in [
            ("username", "local.name_1-2", true),
            ("username", "remote%3Ahost", true),
            ("email", "person%2Bchat%40example.test", true),
            ("email", "person%3F%23%40example.test", true),
            ("email", "person%2542%40example.test", true),
            ("email", "person%2542%2539%40example.test", true),
            ("email", "person%25qa%40example.test", true),
            ("email", "person%40example%2542.test", false),
            ("email", "person%40example.test%3Fextra", false),
            ("email", "person%40example.test%23extra", false),
            ("email", "person%253F%40example.test", false),
            ("email", "person%252%2546%40example.test", false),
            ("email", "person%25252F%40example.test", false),
            ("email", "person%40example.test%2Fextra", false),
            ("email", "person%40example.test%252Fextra", false),
            ("email", "%0Aperson%40example.test", false),
            ("email", "missing-domain%40", false),
            ("username", "..", false),
            ("username", "a%2Fb", false),
            ("username", "", false),
            ("username", &"a".repeat(65), false),
            (
                "email",
                &format!("{}%40example.test", "a".repeat(118)),
                false,
            ),
        ] {
            let path = format!("/api/v4/users/{field}/{value}");
            let permits = |m| OPERATIONS.iter().any(|op| op.allows(m, &path));
            assert_eq!(permits(&reqwest::Method::GET), allowed);
            assert!(!permits(&reqwest::Method::POST));
        }
    }

    #[test]
    fn custom_emoji_reads_allow_only_catalog_search_and_concrete_images() {
        use reqwest::Method;

        let base = "https://fixture.test/team/chat";
        let connection = RestConnection::new(base).unwrap();
        let id = "e".repeat(26);
        let allows = |method, route: &str, json: bool| {
            let mut request = Request::new(
                method,
                Url::parse(&format!("{base}/api/v4/emoji{route}")).unwrap(),
            );
            if json {
                request
                    .headers_mut()
                    .insert(CONTENT_TYPE, "application/json".parse().unwrap());
                *request.body_mut() = Some(r#"{"term":"wave","prefix_only":false}"#.into());
            }
            connection.check_request(&request).is_ok()
        };
        assert!(allows(Method::GET, "?page=1&per_page=20&sort=name", false));
        assert!(allows(Method::POST, "/search", true));
        assert!(!allows(Method::POST, "/search", false));
        assert!(!allows(Method::GET, "/search", false));
        assert!(!allows(Method::POST, "", true));
        assert!(allows(Method::GET, &format!("/{id}/image"), false));
        assert!(!allows(Method::DELETE, &format!("/{id}"), false));
        for bad in ["short", "me", "%2F", &"_".repeat(26)] {
            assert!(!allows(Method::GET, &format!("/{bad}/image"), false));
        }
    }

    #[test]
    fn bookmark_writes_match_the_method_and_concrete_identifiers() {
        use reqwest::Method;

        let collection = format!("/api/v4/channels/{}/bookmarks", "c".repeat(26));
        let item = format!("{collection}/{}", "b".repeat(26));
        let matches = |method, path: &str| OPERATIONS.iter().any(|op| op.allows(&method, path));
        assert!(matches(Method::POST, &collection));
        assert!(matches(Method::PATCH, &item));
        assert!(matches(Method::DELETE, &item));
        assert!(matches(Method::POST, &format!("{item}/sort_order")));
        assert!(!matches(Method::POST, &item));
        assert!(!matches(Method::DELETE, &collection));
        for bad in ["me", "sort_order", "short", &"_".repeat(26)] {
            assert!(!matches(Method::PATCH, &format!("{collection}/{bad}")));
            assert!(!matches(
                Method::POST,
                &format!("{collection}/{bad}/sort_order")
            ));
        }
    }

    #[test]
    fn personal_category_writes_accept_custom_and_builtin_ids() {
        let team = "t".repeat(26);
        let user = "u".repeat(26);
        let path = format!("/api/v4/users/me/teams/{team}/channels/categories");
        for category in [
            &team,
            &format!("direct_messages_{user}_{team}"),
            &format!("favorites_{user}_{team}"),
            &format!("channels_{user}_{team}"),
        ] {
            assert!(
                OPERATIONS
                    .iter()
                    .any(|op| op.allows(&reqwest::Method::PUT, &format!("{path}/{category}")))
            );
            assert!(
                OPERATIONS
                    .iter()
                    .any(|op| op.allows(&reqwest::Method::DELETE, &format!("{path}/{category}")))
            );
        }
        for category in [
            "short",
            "order",
            &format!("favorites_{user}_short"),
            &format!("prefix_channels_{user}_{team}"),
            &format!("direct_messages_{}_{team}", user.to_uppercase()),
        ] {
            assert!(
                !OPERATIONS
                    .iter()
                    .any(|op| op.allows(&reqwest::Method::DELETE, &format!("{path}/{category}")))
            );
        }
        for op in OPERATIONS
            .iter()
            .filter(|op| op.path.contains("/channels/categories") && op.method != "GET")
        {
            assert!(op.self_only);
        }
    }

    #[test]
    fn named_channel_requires_two_bounded_name_segments() {
        let get = reqwest::Method::GET;
        let route = |team: &str, channel: &str| {
            format!("/api/v4/teams/name/{team}/channels/name/{channel}")
        };
        let operation = OPERATIONS
            .iter()
            .find(|op| op.allows(&get, &route("team-a", "room_1")))
            .unwrap();
        let team_route = |team: &str| format!("/api/v4/teams/name/{team}");
        let team_operation = OPERATIONS
            .iter()
            .find(|op| op.allows(&get, &team_route("team-a")))
            .unwrap();
        let limit = "r".repeat(64);
        assert!(team_operation.allows(&get, &team_route(&limit)));
        assert!(!team_operation.allows(&reqwest::Method::POST, &team_route("team-a")));
        assert!(operation.allows(&get, &route(&limit, &limit)));
        assert!(!operation.allows(&reqwest::Method::POST, &route("team-a", "room_1")));
        for bad in ["", "two/names", "a%2Fb", "with.dot", "☃", &"a".repeat(65)] {
            assert!(!team_operation.allows(&get, &team_route(bad)), "{bad}");
            assert!(!operation.allows(&get, &route(bad, "room_1")), "{bad}");
            assert!(!operation.allows(&get, &route("team-a", bad)), "{bad}");
        }
    }

    #[tokio::test]
    async fn custom_status_writes_require_the_signed_me_route() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        for method in [reqwest::Method::PUT, reqwest::Method::DELETE] {
            for (route, allowed) in [
                ("/api/v4/users/me/status/custom".to_owned(), true),
                (format!("/api/v4/users/{user}/status/custom"), false),
                (
                    "/api/v4/users/me/status/custom?user_id=other".to_owned(),
                    false,
                ),
                ("/api/v4/users/me/status/custom/recent".to_owned(), false),
            ] {
                let mut request = Request::new(
                    method.clone(),
                    Url::parse(&format!("{base}{route}")).unwrap(),
                );
                if method == reqwest::Method::PUT {
                    request
                        .headers_mut()
                        .insert(CONTENT_TYPE, "application/json".parse().unwrap());
                    *request.body_mut() = Some(r#"{"emoji":"wave","text":""}"#.into());
                }
                assert_eq!(
                    signed.check_request(&request).is_ok(),
                    allowed,
                    "{method} {route}"
                );
                assert_eq!(
                    anonymous.check_request(&request),
                    Err(TransportError::OperationDenied)
                );
            }
        }
    }

    #[tokio::test]
    async fn timezones_only_allow_a_signed_get_without_query_or_body() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let url = Url::parse(&format!("{base}/api/v4/system/timezones")).unwrap();
        let mut request = Request::new(reqwest::Method::GET, url);
        signed.check_request(&request).unwrap();
        assert!(anonymous.check_request(&request).is_err());
        *request.method_mut() = reqwest::Method::POST;
        assert!(signed.check_request(&request).is_err());
        *request.method_mut() = reqwest::Method::GET;
        request.url_mut().set_query(Some("extra=true"));
        assert!(signed.check_request(&request).is_err());
        request.url_mut().set_query(None);
        *request.body_mut() = Some("{}".into());
        assert!(signed.check_request(&request).is_err());
    }

    #[tokio::test]
    async fn card_actions_require_a_signed_post_and_only_selection_or_cookie_fields() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let path = "/api/v4/posts/pppppppppppppppppppppppppp/actions/";
        let request = |id: &str, body: &str| {
            let mut request = Request::new(
                reqwest::Method::POST,
                Url::parse(&format!("{base}{path}{id}")).unwrap(),
            );
            request
                .headers_mut()
                .insert(CONTENT_TYPE, "application/json".parse().unwrap());
            *request.body_mut() = Some(reqwest::Body::from(body.to_owned()));
            request
        };
        for (id, body) in [
            ("1234", "{}"),
            ("1234", r#"{"cookie":"opaque"}"#),
            ("stage", r#"{"selected_option":"qa","cookie":"opaque"}"#),
            ("team_A-1", r#"{"selected_option":"Test 1"}"#),
        ] {
            let valid = request(id, body);
            assert!(signed.check_request(&valid).is_ok());
            assert_eq!(
                anonymous.check_request(&valid),
                Err(TransportError::OperationDenied)
            );
        }
        for id in ["", "a/b", "a%2Fb", "a?secret=1", "a%20b", "a.1"] {
            assert_eq!(
                signed.check_request(&request(id, "{}")),
                Err(TransportError::OperationDenied)
            );
        }
        for body in [
            "[]",
            r#"["qa"]"#,
            "null",
            r#"{"cookie":""}"#,
            r#"{"cookie":null}"#,
            r#"{"cookie":"one","cookie":"two"}"#,
            r#"{"cookie":"opaque","selected_option":""}"#,
            r#"{"cookie":"opaque","context":{}}"#,
            r#"{"integration_format":"mm_blocks"}"#,
            r#"{"selected_option":""}"#,
            r#"{"selected_option":1}"#,
            r#"{"selected_option":"a","selected_option":"b"}"#,
            r#"{"selected_option":"a","url":"https://example.test"}"#,
        ] {
            assert_eq!(
                signed.check_request(&request("ok", body)),
                Err(TransportError::OperationDenied)
            );
        }
    }

    #[tokio::test]
    async fn own_profile_patch_requires_the_signed_me_route_and_allowed_fields() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let request = |method, path: &str, content_type: &str, body: Option<&str>| {
            let mut request = Request::new(method, Url::parse(&format!("{base}{path}")).unwrap());
            request
                .headers_mut()
                .insert(CONTENT_TYPE, content_type.parse().unwrap());
            *request.body_mut() = body.map(|body| reqwest::Body::from(body.to_owned()));
            request
        };
        let path = "/api/v4/users/me/patch";
        let json = "application/json";
        let patch = r#"{"first_name":"","last_name":"Example","nickname":"Заря","position":""}"#;
        for body in [
            r#"{"position":"Engineer"}"#,
            patch,
            r#"{"locale":"ru"}"#,
            r#"{"locale":"en"}"#,
            r#"{"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"Etc/GMT+5","manualTimezone":""}}"#,
            r#"{"timezone":{"useAutomaticTimezone":"false","automaticTimezone":"","manualTimezone":"Asia/Kathmandu"}}"#,
        ] {
            let allowed = request(reqwest::Method::PUT, path, json, Some(body));
            assert!(signed.check_request(&allowed).is_ok());
            assert_eq!(
                anonymous.check_request(&allowed),
                Err(TransportError::OperationDenied)
            );
        }
        for body in [
            None,
            Some("{}"),
            Some("[]"),
            Some("null"),
            Some(r#"{"nickname":null}"#),
            Some(r#"{"position":true}"#),
            Some(r#"{"last_name":123}"#),
            Some(r#"{"first_name":[]}"#),
            Some(r#"{"email":"other@fixture.test","position":"Engineer"}"#),
            Some(r#"{"username":"other"}"#),
            Some(r#"{"roles":"system_admin"}"#),
            Some(r#"{"notify_props":{}}"#),
            Some(r#"{"locale":"es"}"#),
            Some(r#"{"locale":""}"#),
            Some(r#"{"locale":"en-AU"}"#),
            Some(r#"{"locale":null}"#),
            Some(r#"{"locale":"en","nickname":"Something"}"#),
            Some(r#"{"timezone":["true","UTC",""]}"#),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":true,"automaticTimezone":"UTC","manualTimezone":""}}"#,
            ),
            Some(r#"{"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"UTC"}}"#),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"UTC","manualTimezone":"","extra":"UTC"}}"#,
            ),
            Some(
                r#"{"timezone":{},"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"UTC","manualTimezone":""}}"#,
            ),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"UTC","manualTimezone":""},"locale":"en"}"#,
            ),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":"false","automaticTimezone":"UTC","manualTimezone":""}}"#,
            ),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":"false","automaticTimezone":"","manualTimezone":"+03:00"}}"#,
            ),
            Some(
                r#"{"timezone":{"useAutomaticTimezone":"true","automaticTimezone":"Europe/../UTC","manualTimezone":""}}"#,
            ),
            Some(r#"{"position":"Engineer"} trailing"#),
        ] {
            assert_eq!(
                signed.check_request(&request(reqwest::Method::PUT, path, json, body)),
                Err(TransportError::OperationDenied)
            );
        }
        for denied in [
            request(reqwest::Method::PUT, path, "text/plain", Some(patch)),
            request(reqwest::Method::PATCH, path, json, Some(patch)),
            request(reqwest::Method::PUT, &format!("{path}?"), json, Some(patch)),
            request(
                reqwest::Method::PUT,
                &format!("/api/v4/users/{user}/patch"),
                json,
                Some(patch),
            ),
            request(
                reqwest::Method::PUT,
                "/api/v4/users/%6de/patch",
                json,
                Some(patch),
            ),
        ] {
            assert_eq!(
                signed.check_request(&denied),
                Err(TransportError::OperationDenied)
            );
        }
    }

    #[tokio::test]
    async fn conversation_visibility_requires_the_signed_owner_and_an_exact_address() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let target = "t".repeat(26);
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let route = |owner: &str, category: &str, name: &str| {
            format!("{base}/api/v4/users/{owner}/preferences/{category}/name/{name}")
        };
        for category in ["direct_channel_show", "group_channel_show"] {
            let url = route("me", category, &target);
            let request = Request::new(reqwest::Method::GET, url.parse().unwrap());
            assert!(signed.check_request(&request).is_ok());
            assert_eq!(
                anonymous.check_request(&request),
                Err(TransportError::OperationDenied)
            );
        }

        let exact = route("me", "direct_channel_show", &target);
        let mut with_body = Request::new(reqwest::Method::GET, exact.parse().unwrap());
        *with_body.body_mut() = Some("{}".into());
        for request in [
            with_body,
            Request::new(reqwest::Method::PUT, exact.parse().unwrap()),
            Request::new(
                reqwest::Method::GET,
                format!("{exact}?x=0").parse().unwrap(),
            ),
            Request::new(
                reqwest::Method::GET,
                route(&user, "group_channel_show", &target).parse().unwrap(),
            ),
            Request::new(
                reqwest::Method::GET,
                route("me", "channel_open_time", &target).parse().unwrap(),
            ),
            Request::new(
                reqwest::Method::GET,
                route("me", "group_channel_show", "invalid")
                    .parse()
                    .unwrap(),
            ),
        ] {
            assert_eq!(
                signed.check_request(&request),
                Err(TransportError::OperationDenied)
            );
        }
    }

    #[test]
    fn file_metadata_requires_a_concrete_file_id_and_exact_route() {
        let base = "https://chat.example.test/team/chat";
        let connection = RestConnection::new(base).unwrap();
        let id = "f".repeat(26);
        for (method, route, allowed) in [
            (
                reqwest::Method::GET,
                format!("/api/v4/files/{id}/info"),
                true,
            ),
            (
                reqwest::Method::POST,
                format!("/api/v4/files/{id}/info"),
                false,
            ),
            (
                reqwest::Method::GET,
                format!("/api/v4/files/{id}/info/more"),
                false,
            ),
            (
                reqwest::Method::GET,
                "/api/v4/files/me/info".to_owned(),
                false,
            ),
        ] {
            let request = Request::new(method, Url::parse(&format!("{base}{route}")).unwrap());
            assert_eq!(
                connection.check_request(&request).is_ok(),
                allowed,
                "{route}"
            );
        }
    }

    #[test]
    fn file_reads_and_uploads_are_reserved_for_native_transfer() {
        let base = "https://fixture.test/team/chat";
        let connection = RestConnection::new(base).unwrap();
        #[derive(Deserialize)]
        struct NativeRoute<'a> {
            method: &'a str,
            path: &'a str,
        }
        let routes: Vec<NativeRoute<'_>> =
            serde_json::from_str(include_str!("../../contracts/mattermost/native-files.json"))
                .unwrap();
        let uploads: Vec<NativeRoute<'_>> = serde_json::from_str(include_str!(
            "../../contracts/mattermost/native-uploads.json"
        ))
        .unwrap();
        for route in routes.into_iter().chain(uploads) {
            let path = route
                .path
                .replace("{file_id}", &"f".repeat(26))
                .replace("{team_id}", &"t".repeat(26));
            let url = Url::parse(&format!("{base}{path}")).unwrap();
            let request = Request::new(route.method.parse().unwrap(), url);
            assert_eq!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            );
        }
    }

    #[test]
    fn reaction_deletion_requires_one_valid_decoded_name() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let post = "p".repeat(26);
        let prefix = format!("{base}/api/v4/users/me/posts/{post}/reactions/");
        let limit = "a".repeat(64);
        let over = "a".repeat(65);
        for (name, allowed) in [
            ("%2B1", true),
            ("%2b1", true),
            ("+1", true),
            ("-1", true),
            ("party_parrot", true),
            ("%41", true),
            (&limit, true),
            (&over, false),
            ("", false),
            ("two/names", false),
            ("two%2Fnames", false),
            ("%252B1", false),
            ("%", false),
            ("%20", false),
            ("a.b", false),
            ("%C3%A9", false),
        ] {
            let url = Url::parse(&format!("{prefix}{name}")).unwrap();
            assert_eq!(
                connection
                    .check_request(&Request::new(reqwest::Method::DELETE, url))
                    .is_ok(),
                allowed,
                "name {name}"
            );
        }
    }

    #[test]
    fn remote_dm_capability_requires_self_and_a_concrete_recipient() {
        let recipient = "p".repeat(26);
        let path =
            |owner: &str, peer: &str| format!("/api/v4/sharedchannels/users/{owner}/can_dm/{peer}");
        let method = reqwest::Method::GET;
        let route = path("me", &recipient);
        let operation = OPERATIONS
            .iter()
            .find(|op| op.allows(&method, &route))
            .unwrap();
        assert!(operation.self_only);
        assert!(!operation.allows(&method, &path(&"u".repeat(26), &recipient)));
        assert!(!operation.allows(&method, &path("me", "me")));
        assert!(!operation.allows(&method, &path("me", "short")));
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let request = Request::new(method, Url::parse(&format!("{base}{route}")).unwrap());
        assert_eq!(
            connection.check_request(&request),
            Err(TransportError::OperationDenied)
        );
    }

    #[test]
    fn followed_thread_observation_requires_a_signed_self_get_with_full_ids() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let team = "t".repeat(26);
        let root = "r".repeat(26);
        let route = format!("/api/v4/users/me/teams/{team}/threads/{root}");
        let get = reqwest::Method::GET;
        let operation = OPERATIONS
            .iter()
            .find(|op| op.allows(&get, &route))
            .unwrap();
        assert!(operation.self_only);
        assert!(!operation.allows(&reqwest::Method::PUT, &route));
        assert!(!operation.allows(&reqwest::Method::POST, &route));
        for invalid in [
            route.replace("/me/", &format!("/{root}/")),
            route.replace(&team, "short"),
            route.replace(&root, "short"),
            format!("{route}/extra"),
        ] {
            assert!(OPERATIONS.iter().all(|op| !op.allows(&get, &invalid)));
        }
        let url = Url::parse(&format!("{base}{route}?extended=true")).unwrap();
        let mut request = Request::new(get, url);
        assert!(operation.accepts_body(&request));
        assert_eq!(
            connection.check_request(&request),
            Err(TransportError::OperationDenied)
        );
        *request.body_mut() = Some("{}".into());
        assert!(!operation.accepts_body(&request));
    }

    #[test]
    fn thread_follow_requires_a_signed_self_route_and_an_empty_body() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let team = "t".repeat(26);
        let root = "r".repeat(26);
        let path = |user: &str, thread: &str| {
            format!("/api/v4/users/{user}/teams/{team}/threads/{thread}/following")
        };
        let route = path("me", &root);
        for method in [reqwest::Method::PUT, reqwest::Method::DELETE] {
            let operation = OPERATIONS
                .iter()
                .find(|op| op.allows(&method, &route))
                .unwrap();
            assert!(operation.self_only);
            assert!(!operation.allows(&method, &path(&"u".repeat(26), &root)));
            assert!(!operation.allows(&method, &path("me", "short")));
            let mut request = Request::new(method, Url::parse(&format!("{base}{route}")).unwrap());
            assert!(operation.accepts_body(&request));
            assert_eq!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            );
            *request.body_mut() = Some("{}".into());
            assert!(!operation.accepts_body(&request));
        }
    }

    #[test]
    fn thread_read_accepts_only_positive_exact_milliseconds_and_own_bodyless_puts() {
        let team = "t".repeat(26);
        let root = "r".repeat(26);
        let prefix = format!("/api/v4/users/me/teams/{team}/threads");
        let single = format!("{prefix}/{root}/read");
        let put = reqwest::Method::PUT;
        let supported = |route: &str| OPERATIONS.iter().find(|op| op.allows(&put, route));
        for time in ["1", "1700000000123", "9007199254740991"] {
            assert!(supported(&format!("{single}/{time}")).is_some(), "{time}");
        }
        for time in [
            "",
            "0",
            "-1",
            "+1",
            "01",
            "1.5",
            "1e3",
            "%31",
            "9007199254740992",
            "18446744073709551616",
        ] {
            assert!(supported(&format!("{single}/{time}")).is_none(), "{time}");
        }
        let connection = RestConnection::new("https://fixture.test/sub").unwrap();
        for route in [format!("{single}/1"), format!("{prefix}/read")] {
            let operation = supported(&route).unwrap();
            assert!(operation.self_only);
            assert!(!operation.allows(&reqwest::Method::POST, &route));
            assert!(!operation.allows(&put, &route.replace("/me/", &format!("/{root}/"))));
            assert!(!operation.allows(&put, &route.replace(&team, "short")));
            assert!(!operation.allows(&put, &format!("{route}/extra")));
            let url = Url::parse(&format!("https://fixture.test/sub{route}")).unwrap();
            let mut request = Request::new(put.clone(), url);
            assert!(operation.accepts_body(&request));
            assert_eq!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            );
            *request.body_mut() = Some("{}".into());
            assert!(!operation.accepts_body(&request));
        }
        assert!(supported(&format!("{prefix}/short/read/1")).is_none());
    }

    #[test]
    fn thread_unread_from_post_requires_a_signed_bodyless_post_with_valid_ids() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let team = "t".repeat(26);
        let root = "r".repeat(26);
        let prefix = format!("/api/v4/users/me/teams/{team}/threads/{root}/set_unread");
        let post = reqwest::Method::POST;
        for selected in [&root, &"p".repeat(26)] {
            let route = format!("{prefix}/{selected}");
            let operation = OPERATIONS
                .iter()
                .find(|op| op.allows(&post, &route))
                .unwrap();
            assert!(operation.self_only);
            assert!(!operation.allows(&reqwest::Method::PUT, &route));
            for invalid in [
                route.replace("/me/", &format!("/{root}/")),
                route.replace(&team, "short"),
                route.replace(&root, "short"),
                format!("{prefix}/short"),
            ] {
                assert!(!operation.allows(&post, &invalid));
            }
            let mut request =
                Request::new(post.clone(), Url::parse(&format!("{base}{route}")).unwrap());
            assert!(operation.accepts_body(&request));
            assert_eq!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            );
            *request.body_mut() = Some("{}".into());
            assert!(!operation.accepts_body(&request));
        }
    }

    #[tokio::test]
    async fn post_acknowledgements_require_the_signed_self_route_and_empty_write() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let post = "p".repeat(26);
        let route = format!("/api/v4/users/me/posts/{post}/ack");
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let request = |method, address: &str| Request::new(method, Url::parse(address).unwrap());
        use reqwest::Method as M;
        for method in [M::POST, M::DELETE] {
            let address = format!("{base}{route}");
            let mut valid = request(method.clone(), &address);
            assert!(signed.check_request(&valid).is_ok());
            assert_eq!(
                anonymous.check_request(&valid),
                Err(TransportError::OperationDenied)
            );
            *valid.body_mut() = Some("{}".into());
            assert_eq!(
                signed.check_request(&valid),
                Err(TransportError::OperationDenied)
            );
            for invalid in [
                format!("{base}{}", route.replace("/me/", &format!("/{user}/"))),
                format!("{base}{}", route.replace(&post, "short")),
                format!("{address}?unused=true"),
                format!("{address}/extra"),
            ] {
                assert_eq!(
                    signed.check_request(&request(method.clone(), &invalid)),
                    Err(TransportError::OperationDenied),
                );
            }
            assert_eq!(
                signed.check_request(&request(
                    method,
                    &format!("https://fixture.test/other{route}")
                )),
                Err(TransportError::OutsideInstallation),
            );
            assert_eq!(
                signed.check_request(&request(M::GET, &address)),
                Err(TransportError::OperationDenied),
            );
        }
    }

    #[tokio::test]
    async fn scheduled_posts_are_only_the_four_signed_installation_routes() {
        let base = "https://fixture.test/team/chat";
        let user = "u".repeat(26);
        let team = "t".repeat(26);
        let post = "p".repeat(26);
        let record = format!("/api/v4/posts/schedule/{post}");
        let list = format!("/api/v4/posts/scheduled/team/{team}?includeDirectChannels=true");
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "test-token").await.unwrap();
        let anonymous = RestConnection::new(base).unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&sessions, &user)
            .await
            .unwrap();
        let request = |method, route: &str, json: bool| {
            let mut request = Request::new(method, Url::parse(&format!("{base}{route}")).unwrap());
            if json {
                request
                    .headers_mut()
                    .insert(CONTENT_TYPE, "application/json".parse().unwrap());
                *request.body_mut() = Some("{}".into());
            }
            request
        };
        use reqwest::Method as M;
        for (method, route, json) in [
            (M::GET, list.as_str(), false),
            (M::POST, "/api/v4/posts/schedule", true),
            (M::PUT, record.as_str(), true),
            (M::DELETE, record.as_str(), false),
        ] {
            let valid = request(method.clone(), route, json);
            assert!(signed.check_request(&valid).is_ok());
            assert_eq!(
                anonymous.check_request(&valid),
                Err(TransportError::OperationDenied)
            );
            let wrong_body = request(method, route, !json);
            assert_eq!(
                signed.check_request(&wrong_body),
                Err(TransportError::OperationDenied)
            );
        }

        for invalid in [
            request(M::POST, &record, true),
            request(M::GET, &record, false),
            request(M::PUT, "/api/v4/posts/schedule/short", true),
            request(M::GET, "/api/v4/posts/scheduled/team/short", false),
            request(M::DELETE, &format!("{record}/extra"), false),
            request(M::PUT, &format!("{record}?unused=true"), true),
            request(M::GET, &format!("{list}&access_token=untrusted"), false),
        ] {
            assert_eq!(
                signed.check_request(&invalid),
                Err(TransportError::OperationDenied)
            );
        }
        let foreign = Request::new(
            M::GET,
            Url::parse(&format!("https://fixture.test/other{list}")).unwrap(),
        );
        assert_eq!(
            signed.check_request(&foreign),
            Err(TransportError::OutsideInstallation)
        );
    }

    #[test]
    fn synced_drafts_require_a_signed_self_route_and_exact_request() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let team = "t".repeat(26);
        let channel = "c".repeat(26);
        let root = "r".repeat(26);
        let channel_route = format!("/api/v4/users/me/channels/{channel}/drafts");
        for (method, route, json_body) in [
            (
                reqwest::Method::GET,
                format!("/api/v4/users/me/teams/{team}/drafts"),
                false,
            ),
            (reqwest::Method::POST, "/api/v4/drafts".to_owned(), true),
            (reqwest::Method::DELETE, channel_route.clone(), false),
            (
                reqwest::Method::DELETE,
                format!("{channel_route}/{root}"),
                false,
            ),
        ] {
            let operation = OPERATIONS
                .iter()
                .find(|op| op.allows(&method, &route))
                .unwrap();
            assert!(operation.self_only && operation.no_query);
            assert!(!operation.allows(&reqwest::Method::PUT, &route));
            assert!(!operation.allows(&method, &format!("{route}/extra")));
            if route.contains("/me/") {
                let foreign = route.replace("/me/", &format!("/{root}/"));
                assert!(OPERATIONS.iter().all(|op| !op.allows(&method, &foreign)));
            }
            let mut request = Request::new(method, Url::parse(&format!("{base}{route}")).unwrap());
            assert_eq!(operation.accepts_body(&request), !json_body);
            *request.body_mut() = Some("{}".into());
            request
                .headers_mut()
                .insert(CONTENT_TYPE, "application/json".parse().unwrap());
            assert_eq!(operation.accepts_body(&request), json_body);
            if !json_body {
                *request.body_mut() = None;
            }
            assert_eq!(
                connection.check_request(&request),
                Err(TransportError::OperationDenied)
            );
        }
    }

    #[test]
    fn personal_notification_changes_require_a_signed_connection_and_self_route() {
        let base = "https://fixture.test/sub";
        let connection = RestConnection::new(base).unwrap();
        let members = format!("/api/v4/channels/{}/members", "c".repeat(26));
        let route = format!("{members}/me/notify_props");
        let operation = OPERATIONS
            .iter()
            .find(|op| op.allows(&reqwest::Method::PUT, &route))
            .unwrap();
        assert!(operation.self_only);
        assert!(!operation.allows(&reqwest::Method::PATCH, &route));
        assert!(!operation.allows(&reqwest::Method::PUT, &format!("{route}/more")));
        assert!(!operation.allows(
            &reqwest::Method::PUT,
            &format!("{members}/{}/notify_props", "u".repeat(26))
        ));
        let mut request = Request::new(
            reqwest::Method::PUT,
            Url::parse(&format!("{base}{route}")).unwrap(),
        );
        *request.body_mut() = Some("{}".into());
        request
            .headers_mut()
            .insert(CONTENT_TYPE, "application/json".parse().unwrap());
        assert!(operation.accepts_body(&request));
        assert!(matches!(
            connection.check_request(&request),
            Err(TransportError::OperationDenied)
        ));
    }

    #[test]
    fn individual_membership_changes_match_only_exact_routes() {
        let base = "https://chat.example.test/team/chat";
        let connection = RestConnection::new(base).unwrap();
        let channel = "c".repeat(26);
        let user = "u".repeat(26);
        let members = format!("/api/v4/channels/{channel}/members");
        for (method, path, allowed) in [
            (reqwest::Method::POST, members.clone(), true),
            (reqwest::Method::DELETE, format!("{members}/{user}"), true),
            (reqwest::Method::DELETE, format!("{members}/"), false),
            (reqwest::Method::POST, format!("{members}/{user}"), false),
            (
                reqwest::Method::POST,
                "/api/v4/channels//members".into(),
                false,
            ),
        ] {
            let url = Url::parse(&format!("{base}{path}")).unwrap();
            let mut request = Request::new(method, url);
            if request.method() == reqwest::Method::POST {
                *request.body_mut() = Some(format!(r#"{{"user_id":"{user}"}}"#).into());
                request.headers_mut().insert(
                    CONTENT_TYPE,
                    reqwest::header::HeaderValue::from_static("application/json"),
                );
            }
            assert_eq!(
                connection.check_request(&request).is_ok(),
                allowed,
                "{path}"
            );
        }
    }

    #[test]
    fn reactions_are_read_by_post_id_in_the_selected_installation() {
        let base = "https://chat.example.test/team/chat";
        let connection = RestConnection::new(base).unwrap();
        let post = "p".repeat(26);
        for (method, path, allowed) in [
            (
                reqwest::Method::GET,
                format!("/api/v4/posts/{post}/reactions"),
                true,
            ),
            (
                reqwest::Method::DELETE,
                format!("/api/v4/posts/{post}/reactions"),
                false,
            ),
            (
                reqwest::Method::POST,
                format!("/api/v4/posts/{post}/reactions"),
                false,
            ),
            (
                reqwest::Method::GET,
                "/api/v4/posts/me/reactions".into(),
                false,
            ),
            (
                reqwest::Method::GET,
                format!("/api/v4/posts/{post}/reactions/"),
                false,
            ),
        ] {
            let url = Url::parse(&format!("{base}{path}")).unwrap();
            assert_eq!(
                connection.check_request(&Request::new(method, url)).is_ok(),
                allowed
            );
        }
    }

    #[test]
    fn command_picker_routes_are_scoped_to_the_installation_and_team() {
        let base = "https://chat.example.test/workspace";
        let connection = RestConnection::new(base).unwrap();
        let team = "t".repeat(26);
        let commands = format!("/api/v4/teams/{team}/commands");
        for (path, allowed) in [
            (format!("{commands}/autocomplete"), true),
            (
                format!("{commands}/autocomplete_suggestions?user_input=%2Fhe&channel_id={team}"),
                true,
            ),
            ("/api/v4/commands".to_owned(), false),
            (format!("/api/v4/commands/{team}"), false),
            (format!("{commands}/autocomplete/extra"), false),
        ] {
            let url = format!("{base}{path}").parse().unwrap();
            assert_eq!(
                connection
                    .check_request(&Request::new(reqwest::Method::GET, url))
                    .is_ok(),
                allowed
            );
        }
    }

    #[test]
    fn accepts_only_the_declared_json_media_type() {
        let connection = RestConnection::new("https://chat.example.test").unwrap();
        let url = "https://chat.example.test/api/v4/users/ids"
            .parse::<Url>()
            .unwrap();
        for (types, allowed) in [
            (vec!["application/json"], true),
            (vec!["Application/JSON; CHARSET=\"UTF-8\""], true),
            (vec![], false),
            (vec!["text/json"], false),
            (vec!["application/json; charset=us-ascii"], false),
            (vec!["application/json; version=1"], false),
            (vec!["application/json", "application/json"], false),
            (
                vec!["application/json; charset=utf-8; charset=utf-8"],
                false,
            ),
        ] {
            let mut request = Request::new(reqwest::Method::POST, url.clone());
            *request.body_mut() = Some(String::new().into());
            for ty in types {
                request
                    .headers_mut()
                    .append(CONTENT_TYPE, ty.parse().unwrap());
            }
            assert_eq!(connection.check_request(&request).is_ok(), allowed);
        }
    }

    #[test]
    fn accepts_canonical_frontend_addresses() {
        for base in [
            "https://chat.example.test",
            "https://chat.example.test:8443/Teams/Blue%20Sky//A%2FB",
            "http://[::1]:8065/a//b%2Fc",
        ] {
            let connection = RestConnection::new(base).expect("valid canonical installation");
            assert_eq!(connection.base.as_str().trim_end_matches('/'), base);
            let url = format!("{base}/api/v4/system/ping?use_rest_semantics=true")
                .parse()
                .unwrap();
            connection
                .check_request(&Request::new(reqwest::Method::GET, url))
                .unwrap();
        }
    }

    #[test]
    fn rejects_invalid_installations_before_creating_the_pool() {
        for base in [
            "",
            "/relative",
            "ftp://chat.example.test",
            "https:///chat",
            "https://CHAT.example.test",
            "https://chat.example.test:443",
            "https://chat.example.test/",
            "https://chat.example.test/team/",
            "https://user:private@chat.example.test",
            "https://@chat.example.test",
            "https://chat.example.test/?",
            "https://chat.example.test/#",
            "https://chat.example.test/?private=query",
            "https://chat.example.test/a%00b",
            " https://chat.example.test",
            "https://chat.example.test/a b",
            "https://chat.example.test:65536",
        ] {
            let Err(error) = RestConnection::with_client(base, || panic!("unexpected pool")) else {
                panic!("invalid installation accepted");
            };
            assert_eq!(error, TransportError::InvalidInstallation);
            assert_eq!(error.to_string(), "Invalid canonical Mattermost server URL");
            assert_eq!(format!("{error:?}"), "InvalidInstallation");
        }
    }
}
