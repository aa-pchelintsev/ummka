use super::{
    RestConnection, TransportError,
    card_image_delivery::{CardImageDeliveryError, anonymous_client},
    is_mattermost_id,
};
use crate::history::{AccountHistory, CardImageVisibility, HistoryError};
use crate::native_http::{BoundedBodyError, NativeHttp, bounded_body};
use crate::sessions::AccountSessions;
use futures_util::future::{BoxFuture, FutureExt, Shared};
use reqwest::StatusCode;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fmt,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
mod raster;
#[cfg(test)]
mod tests;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub use raster::{CardImageRaster, CardImageRasterError};

const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum CardImageRole {
    AuthorIcon,
    Thumbnail,
    Image,
    FooterIcon,
    Markdown([u8; 32]),
}

const CARD_FIELDS: [(CardImageRole, &str); 4] = [
    (CardImageRole::AuthorIcon, "author_icon"),
    (CardImageRole::Thumbnail, "thumb_url"),
    (CardImageRole::Image, "image_url"),
    (CardImageRole::FooterIcon, "footer_icon"),
];

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CardImageDimensions {
    pub width: u64,
    pub height: u64,
}

#[derive(Clone, PartialEq, Eq)]
pub struct CardImageSource {
    pub url: String,
    pub dimensions: Option<CardImageDimensions>,
}

impl fmt::Debug for CardImageSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CardImageSource")
            .field("dimensions", &self.dimensions)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CardImagePlace {
    pub card: usize,
    pub role: CardImageRole,
}

type Card = [Option<CardImageSource>; CARD_FIELDS.len()];

// Each object in the projected attachment list reserves its position.
#[derive(Clone, PartialEq, Eq)]
struct SignedCardImages {
    cards: Vec<Card>,
    markdown: HashMap<[u8; 32], CardImageSource>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CardImageError {
    InvalidTarget,
    UnexpectedPost,
    VersionMismatch,
    Status(u16),
    Unavailable,
    Superseded,
    Transport(TransportError),
}

impl fmt::Display for CardImageError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidTarget => f.write_str("Invalid card image target"),
            Self::VersionMismatch => f.write_str("Signed post version has changed"),
            Self::UnexpectedPost => f.write_str("Invalid signed post response"),
            Self::Status(status) => write!(f, "Unexpected signed post HTTP status {status}"),
            Self::Unavailable => f.write_str("Post unavailable for card image selection"),
            Self::Superseded => f.write_str("Card image observation has changed"),
            Self::Transport(cause) => cause.fmt(f),
        }
    }
}

impl std::error::Error for CardImageError {}

impl From<TransportError> for CardImageError {
    fn from(error: TransportError) -> Self {
        Self::Transport(error)
    }
}

/// A native consumer's visible post, tied to one signed connection.
pub struct CardImageWindow {
    connection: Arc<RestConnection>,
    history: Arc<AsyncMutex<AccountHistory>>,
    channel_id: String,
    post_id: String,
    active: Mutex<Option<(i64, CancellationToken)>>,
}

/// Reuse this observation on redraw. Open a new one when the visible cards change.
pub struct CardImageObservation {
    window: Arc<CardImageWindow>,
    update_at: i64,
    lifetime: CancellationToken,
    confirmation: Mutex<Option<PendingConfirmation>>,
}

struct ConfirmedCardImages {
    visibility: CardImageVisibility,
    cards: SignedCardImages,
}

struct PendingConfirmation {
    ready: Shared<BoxFuture<'static, Result<Arc<ConfirmedCardImages>, CardImageError>>>,
    expired: Arc<AtomicBool>,
}

impl CardImageWindow {
    pub fn observe(
        self: &Arc<Self>,
        update_at: i64,
    ) -> Result<CardImageObservation, CardImageError> {
        if !u64::try_from(update_at).is_ok_and(|value| (1..=MAX_SAFE_INTEGER).contains(&value)) {
            return Err(CardImageError::InvalidTarget);
        }
        let mut active = self.active.lock().unwrap();
        if active
            .as_ref()
            .is_some_and(|(version, _)| update_at < *version)
        {
            return Err(CardImageError::Superseded);
        }
        let lifetime = self.connection.lifetime().child_token();
        if let Some((_, previous)) = active.replace((update_at, lifetime.clone())) {
            previous.cancel();
        }
        Ok(CardImageObservation {
            window: self.clone(),
            update_at,
            lifetime,
            confirmation: Mutex::default(),
        })
    }

    /// End the current observation when the target closes or becomes unavailable.
    pub fn invalidate(&self) {
        if let Some((_, lifetime)) = self.active.lock().unwrap().take() {
            lifetime.cancel();
        }
    }

    fn inactive(&self) -> CardImageError {
        if self.connection.owner.is_cancelled() {
            TransportError::SessionUnavailable.into()
        } else {
            CardImageError::Superseded
        }
    }

    async fn confirm(&self, update_at: i64) -> Result<Arc<ConfirmedCardImages>, CardImageError> {
        let visibility = self.visibility().await?;
        check_version(&visibility, update_at)?;
        let cards = self
            .connection
            .read_signed_card_images(&self.channel_id, &self.post_id, update_at)
            .await?;
        Ok(Arc::new(ConfirmedCardImages { visibility, cards }))
    }

    async fn visibility(&self) -> Result<CardImageVisibility, CardImageError> {
        let mut history = self.history.clone().lock_owned().await;
        let channel = self.channel_id.clone();
        let post = self.post_id.clone();
        tauri::async_runtime::spawn_blocking(move || history.card_image_visibility(&channel, &post))
            .await
            .map_err(|_| TransportError::HistoryStorageUnavailable)?
            .map_err(|error| match error {
                HistoryError::StaleOwner => TransportError::SessionUnavailable,
                _ => TransportError::HistoryStorageUnavailable,
            })
            .map_err(CardImageError::Transport)
    }
}

impl CardImageObservation {
    pub(crate) fn lifetime(&self) -> CancellationToken {
        self.lifetime.child_token()
    }

    /// Return sources in requested order using one GET for the entire observation.
    pub async fn select(
        &self,
        places: &[CardImagePlace],
    ) -> Result<Vec<Option<CardImageSource>>, CardImageError> {
        if places.is_empty() {
            return Ok(Vec::new());
        }
        tokio::select! {
            biased;
            _ = self.lifetime.cancelled() => Err(self.window.inactive()),
            result = self.confirmed_current() => {
                let confirmed = result?;
                Ok(places.iter().map(|place| confirmed.cards.at(*place).cloned()).collect())
            },
        }
    }

    /// Read one native image only while this signed observation still owns the place.
    pub async fn deliver(
        &self,
        place: CardImagePlace,
        cancel: &CancellationToken,
    ) -> Result<Option<Vec<u8>>, CardImageDeliveryError> {
        self.deliver_with(place, cancel, anonymous_client).await
    }

    async fn deliver_with(
        &self,
        place: CardImagePlace,
        cancel: &CancellationToken,
        anonymous: impl FnOnce() -> Result<NativeHttp, TransportError>,
    ) -> Result<Option<Vec<u8>>, CardImageDeliveryError> {
        self.read_place(place, cancel, anonymous, None)
            .await
            .map(|place| place.map(|image| Arc::unwrap_or_clone(image.bytes)))
    }

    async fn read_place(
        &self,
        place: CardImagePlace,
        cancel: &CancellationToken,
        anonymous: impl FnOnce() -> Result<NativeHttp, TransportError>,
        cache: Option<&super::card_image_delivery::CardImageCache>,
    ) -> Result<Option<super::card_image_delivery::DeliveredImage>, CardImageDeliveryError> {
        self.while_observed(cancel, CardImageDeliveryError::Cancelled, async {
            let confirmed = self.confirmed_current().await?;
            let Some(source) = confirmed.cards.at(place) else {
                return Ok(None);
            };
            let result = self
                .window
                .connection
                .read_selected_image(&self.window.history, &source.url, anonymous, cache)
                .await;
            self.confirmed_current().await?;
            result.map(Some)
        })
        .await
    }

    async fn while_observed<T, E: From<CardImageError>>(
        &self,
        cancel: &CancellationToken,
        cancelled: E,
        work: impl Future<Output = Result<T, E>>,
    ) -> Result<T, E> {
        tokio::select! {
            biased;
            _ = self.lifetime.cancelled() => Err(self.window.inactive().into()),
            _ = cancel.cancelled() => Err(cancelled),
            result = work => {
                if self.lifetime.is_cancelled() {
                    return Err(self.window.inactive().into());
                }
                if cancel.is_cancelled() {
                    return Err(cancelled);
                }
                result
            },
        }
    }

    async fn confirmed_current(&self) -> Result<Arc<ConfirmedCardImages>, CardImageError> {
        let pending = {
            let mut slot = self.confirmation.lock().unwrap();
            if slot
                .as_ref()
                .is_some_and(|pending| pending.expired.load(Ordering::Acquire))
            {
                slot.take();
            }
            slot.get_or_insert_with(|| {
                // The observation owns its signed GET even when its first role stops waiting.
                let window = self.window.clone();
                let lifetime = self.lifetime.clone();
                let update_at = self.update_at;
                let expired = Arc::new(AtomicBool::new(false));
                #[cfg(target_os = "android")]
                let mark_expired = expired.clone();
                let task = tauri::async_runtime::spawn(async move {
                    let lookup = window.confirm(update_at);
                    #[cfg(target_os = "android")]
                    let lookup = async {
                        // Allow the replacement before dropping the expired signed request.
                        tokio::pin!(lookup);
                        match tokio::time::timeout(std::time::Duration::from_secs(20), &mut lookup)
                            .await
                        {
                            Ok(result) => result,
                            Err(_) => {
                                mark_expired.store(true, Ordering::Release);
                                Err(CardImageError::Status(504))
                            }
                        }
                    };
                    tokio::select! {
                        biased;
                        _ = lifetime.cancelled() => Err(window.inactive()),
                        result = lookup => result,
                    }
                });
                let ready = async move {
                    task.await
                        .map_err(|_| TransportError::OperationInterrupted)?
                }
                .boxed()
                .shared();
                PendingConfirmation { ready, expired }
            })
            .ready
            .clone()
        };
        let confirmed = pending.await?;
        let before = &confirmed.visibility;
        let current = self.window.visibility().await?;
        if (before.post_version.is_some() && current.post_version.is_none())
            || (current.departed && !before.departed)
        {
            return Err(CardImageError::Unavailable);
        }
        // The deletion revision is shared by the channel, so a cold read needs fresh confirmation.
        if before.membership_revision != current.membership_revision
            || before.departed != current.departed
            || (current.post_version.is_none()
                && before.deletion_revision != current.deletion_revision)
        {
            return Err(CardImageError::Superseded);
        }
        check_version(&current, self.update_at)?;
        Ok(confirmed)
    }
}

fn check_version(visibility: &CardImageVisibility, update_at: i64) -> Result<(), CardImageError> {
    if visibility
        .post_version
        .is_some_and(|current| current > update_at)
    {
        return Err(CardImageError::VersionMismatch);
    }
    Ok(())
}

impl SignedCardImages {
    fn at(&self, place: CardImagePlace) -> Option<&CardImageSource> {
        if let CardImageRole::Markdown(digest) = place.role {
            return self.markdown.get(&digest);
        }
        let index = CARD_FIELDS
            .iter()
            .position(|(role, _)| *role == place.role)?;
        self.cards.get(place.card)?[index].as_ref()
    }
}

impl Drop for CardImageObservation {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

fn dimensions(value: &Value) -> Option<CardImageDimensions> {
    let dimension = |key| {
        value
            .get(key)?
            .as_u64()
            .filter(|value| (1..=MAX_SAFE_INTEGER).contains(value))
    };
    Some(CardImageDimensions {
        width: dimension("width")?,
        height: dimension("height")?,
    })
}

fn post_images(
    bytes: &[u8],
    channel_id: &str,
    post_id: &str,
    update_at: i64,
) -> Result<SignedCardImages, CardImageError> {
    let post: Value = serde_json::from_slice(bytes).map_err(|_| CardImageError::UnexpectedPost)?;
    if post["id"].as_str() != Some(post_id) || post["channel_id"].as_str() != Some(channel_id) {
        return Err(CardImageError::UnexpectedPost);
    }
    match post["delete_at"].as_i64() {
        Some(0) => {}
        Some(deleted) if deleted > 0 => return Err(CardImageError::Unavailable),
        _ => return Err(CardImageError::UnexpectedPost),
    }
    match post["update_at"].as_i64() {
        Some(version) if version == update_at => {}
        Some(version) if version > 0 => return Err(CardImageError::VersionMismatch),
        _ => return Err(CardImageError::UnexpectedPost),
    }
    let metadata = &post["metadata"];
    let images = &metadata["images"];
    let mut cards = Vec::new();
    if metadata["embeds"][0]["type"].as_str() == Some("message_attachment")
        && let Some(attachments) = post["props"]["attachments"].as_array()
    {
        for card in attachments.iter().filter(|value| value.is_object()) {
            cards.push(CARD_FIELDS.map(|(_, field)| {
                let url = card[field].as_str().filter(|url| !url.is_empty())?;
                Some(CardImageSource {
                    url: url.to_owned(),
                    dimensions: dimensions(&images[url]),
                })
            }));
        }
    }
    if post["props"]["remove_link_preview"] != "true" {
        let embed = &metadata["embeds"][0];
        let uri = match embed["type"].as_str() {
            Some("image") => embed["url"].as_str(),
            Some("opengraph") => embed["data"]["images"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|entry| {
                    let url = entry["secure_url"]
                        .as_str()
                        .filter(|v| !v.is_empty())
                        .or_else(|| entry["url"].as_str())?
                        .trim();
                    if url.is_empty() {
                        return None;
                    }
                    let dimension = |key: &str| {
                        entry[key]
                            .as_f64()
                            .or_else(|| entry[key].as_str().and_then(|v| v.parse().ok()))
                            .filter(|v| *v != 0.0)
                            .or_else(|| images[url][key].as_f64())
                            .unwrap_or(-1.0)
                    };
                    Some((
                        url,
                        (dimension("width") - 900.0).hypot(dimension("height") - 640.0),
                    ))
                })
                .min_by(|a, b| a.1.total_cmp(&b.1))
                .map(|(url, _)| url),
            _ => None,
        };
        if let Some(url) = uri.filter(|v| !v.is_empty()) {
            cards.push([
                None,
                None,
                Some(CardImageSource {
                    url: url.into(),
                    dimensions: dimensions(&images[url]),
                }),
                None,
            ]);
        }
    }
    // Inline images have no stable card index. Match the requested digest
    // against this signed post only, regardless of metadata key order.
    let mut markdown = HashMap::new();
    if let Some(entries) = images.as_object() {
        for (url, entry) in entries {
            if !url.is_empty() && entry.is_object() {
                markdown.insert(
                    Sha256::digest(url.as_bytes()).into(),
                    CardImageSource {
                        url: url.clone(),
                        dimensions: dimensions(entry),
                    },
                );
            }
        }
    }
    Ok(SignedCardImages { cards, markdown })
}

impl RestConnection {
    pub async fn card_image_window(
        self: &Arc<Self>,
        sessions: &AccountSessions,
        channel_id: &str,
        post_id: &str,
    ) -> Result<Arc<CardImageWindow>, CardImageError> {
        if !is_mattermost_id(channel_id) || !is_mattermost_id(post_id) {
            return Err(CardImageError::InvalidTarget);
        }
        let history = self.open_history(sessions).await?;
        Ok(Arc::new(CardImageWindow {
            connection: self.clone(),
            history: Arc::new(AsyncMutex::new(history)),
            channel_id: channel_id.to_owned(),
            post_id: post_id.to_owned(),
            active: Mutex::default(),
        }))
    }

    async fn read_signed_card_images(
        &self,
        channel_id: &str,
        post_id: &str,
        update_at: i64,
    ) -> Result<SignedCardImages, CardImageError> {
        if self.account.is_none() || self.owner.is_cancelled() {
            return Err(CardImageError::Transport(
                TransportError::SessionUnavailable,
            ));
        }
        let mut response = self
            .signed_post(post_id)
            .await
            .map_err(CardImageError::Transport)?;
        match response.status() {
            StatusCode::OK => {}
            StatusCode::FORBIDDEN | StatusCode::NOT_FOUND => {
                return Err(CardImageError::Unavailable);
            }
            StatusCode::UNAUTHORIZED => {
                return Err(CardImageError::Transport(
                    TransportError::SessionUnavailable,
                ));
            }
            status => return Err(CardImageError::Status(status.as_u16())),
        }
        let bytes = bounded_body(&mut response, super::MAX_POST_BYTES)
            .await
            .map_err(|error| match error {
                BoundedBodyError::TooLarge => CardImageError::UnexpectedPost,
                BoundedBodyError::Network => CardImageError::Transport(TransportError::Network),
            })?;
        post_images(&bytes, channel_id, post_id, update_at)
    }
}
