use super::*;
use crate::{
    history::emoji_cache::{EmojiImage, now},
    sessions::AccountSessions,
};
use std::collections::VecDeque;
use tokio::sync::Semaphore;

pub(super) const BACKGROUND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const TRANSFER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const MEMORY_BYTES: usize = 12 * 1024 * 1024;

pub(in crate::rest_ipc) struct EmojiCache {
    pub(super) transfers: Semaphore,
    memory: Mutex<VecDeque<(String, Arc<EmojiImage>)>>,
}

impl Default for EmojiCache {
    fn default() -> Self {
        Self {
            transfers: Semaphore::new(6),
            memory: Mutex::default(),
        }
    }
}

impl EmojiCache {
    fn get(&self, id: &str) -> Option<Arc<EmojiImage>> {
        let mut entries = self.memory.lock().unwrap();
        let index = entries.iter().position(|(key, _)| key == id)?;
        let entry = entries.remove(index)?;
        if entry.1.expires <= now() {
            return None;
        }
        let image = entry.1.clone();
        entries.push_back(entry);
        Some(image)
    }

    fn remember(&self, id: &str, image: Arc<EmojiImage>) {
        if image.bytes.len() > MEMORY_BYTES {
            return;
        }
        let mut entries = self.memory.lock().unwrap();
        let mut size = image.bytes.len()
            + entries
                .iter()
                .map(|(_, image)| image.bytes.len())
                .sum::<usize>();
        while size > MEMORY_BYTES || entries.len() >= 1024 {
            let Some((_, old)) = entries.pop_front() else {
                break;
            };
            size -= old.bytes.len();
        }
        entries.push_back((id.to_owned(), image));
    }
}

fn cached_response(image: &EmojiImage) -> Response<Vec<u8>> {
    // The native cache owns expiry. Don't start a second freshness period in WebView.
    Response::builder()
        .header("Content-Type", &image.mime)
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Security-Policy", "sandbox; default-src 'none'")
        .header("Cache-Control", "no-store")
        .body(image.bytes.clone())
        .expect("validated emoji type")
}

pub(super) async fn discard(
    owner: &Session,
    sessions: &AccountSessions,
    id: String,
) -> Result<(), ExchangeError> {
    let transfer = owner
        .http
        .emoji_transfer(&id)
        .ok_or(ExchangeError::UnknownConnection)?;
    let _guard = transfer.lock().await;
    owner
        .emoji
        .memory
        .lock()
        .unwrap()
        .retain(|(key, _)| key != &id);
    owner
        .with_history(sessions, move |history| history.discard_emoji(&id))
        .await
}

pub(super) async fn read(
    owner: &Session,
    sessions: &AccountSessions,
    id: &str,
    background: bool,
    fetch: impl Future<Output = Result<Response<Vec<u8>>, StatusCode>>,
) -> Result<Option<Response<Vec<u8>>>, StatusCode> {
    let work = read_shared(owner, sessions, id, background, fetch);
    if background {
        tokio::time::timeout(BACKGROUND_TIMEOUT, work)
            .await
            .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?
    } else {
        work.await
    }
}

async fn read_shared(
    owner: &Session,
    sessions: &AccountSessions,
    id: &str,
    background: bool,
    fetch: impl Future<Output = Result<Response<Vec<u8>>, StatusCode>>,
) -> Result<Option<Response<Vec<u8>>>, StatusCode> {
    let transfer = owner.http.emoji_transfer(id).ok_or(StatusCode::FORBIDDEN)?;
    let _guard = transfer.lock().await;
    let cache = &owner.emoji;
    if let Some(image) = cache.get(id) {
        return Ok((!background).then(|| cached_response(&image)));
    }
    let key = id.to_owned();
    if background {
        if !owner
            .with_history(sessions, move |history| history.can_warm_emoji(&key))
            .await
            .unwrap_or(false)
        {
            return Ok(None);
        }
    } else if let Ok(Some(image)) = owner
        .with_history(sessions, move |history| history.cached_emoji(&key))
        .await
        && super::emoji_mime(&image.mime)
    {
        let response = cached_response(&image);
        cache.remember(id, Arc::new(image));
        return Ok(Some(response));
    }
    let permit = cache.transfers.acquire().await.expect("open semaphore");
    // A queued tile gets its own deadline once a network slot is available.
    let mut response = tokio::time::timeout(TRANSFER_TIMEOUT, fetch)
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)??;
    drop(permit);
    if let Some(expires) = response
        .extensions_mut()
        .remove::<std::time::SystemTime>()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .and_then(|delay| i64::try_from(delay.as_secs()).ok())
        .filter(|expires| *expires > now())
    {
        let image = Arc::new(EmojiImage {
            mime: response.headers()["content-type"]
                .to_str()
                .unwrap()
                .to_owned(),
            bytes: if background {
                std::mem::take(response.body_mut())
            } else {
                response.body().clone()
            },
            expires,
        });
        let saved = image.clone();
        let key = id.to_owned();
        let _ = owner
            .with_history(sessions, move |history| {
                history.cache_emoji(&key, &saved, background)
            })
            .await;
        if !background {
            cache.remember(id, image);
        }
    }
    Ok((!background).then_some(response))
}

#[cfg(all(test, desktop))]
mod tests {
    use super::*;
    use crate::{
        rest::RestConnection,
        sessions::fixture::{TestVault, using},
    };
    use std::time::{Duration, SystemTime};

    #[tokio::test]
    async fn concurrent_prefetch_and_tile_then_reopen_use_one_fetch() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://emoji.example.test";
        let user = "a".repeat(26);
        sessions
            .activate(site, &user, "emoji-fixture")
            .await
            .unwrap();
        let open = async || {
            Session::new(
                RestConnection::new(site)
                    .unwrap()
                    .for_account(&sessions, &user)
                    .await
                    .unwrap(),
            )
        };
        let id = "b".repeat(26);
        let owner = open().await;
        let fetch = async {
            tokio::task::yield_now().await;
            Ok(Response::builder()
                .header("Content-Type", "image/gif")
                .extension(SystemTime::now() + Duration::from_secs(60))
                .body(vec![1, 2, 3])
                .unwrap())
        };
        let offline = || async { Err(StatusCode::BAD_GATEWAY) };
        let (warm, tile) = tokio::join!(biased;
            read(&owner,&sessions,&id,true,fetch),
            read(&owner,&sessions,&id,false,offline())
        );
        assert!(warm.unwrap().is_none());
        assert_eq!(tile.unwrap().unwrap().body(), &[1, 2, 3]);
        drop(owner);
        let reopened = open().await;
        let tile = read(&reopened, &sessions, &id, false, offline())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(tile.body(), &[1, 2, 3]);
        assert_eq!(tile.headers()["content-type"], "image/gif");
        discard(&reopened, &sessions, id.clone()).await.unwrap();
        assert_eq!(
            read(&reopened, &sessions, &id, false, offline())
                .await
                .unwrap_err(),
            StatusCode::BAD_GATEWAY
        );
        let fresh = open().await;
        assert_eq!(
            read(&fresh, &sessions, &id, false, offline())
                .await
                .unwrap_err(),
            StatusCode::BAD_GATEWAY
        );
        let other = "c".repeat(26);
        let transient = async { Ok(Response::new(vec![4, 5, 6])) };
        read(&reopened, &sessions, &other, true, transient)
            .await
            .unwrap();
        assert_eq!(
            read(&reopened, &sessions, &other, false, offline())
                .await
                .unwrap_err(),
            StatusCode::BAD_GATEWAY
        );
    }

    #[tokio::test]
    async fn prefetch_and_omission_checks_skip_unneeded_bodies() {
        let request = reqwest::Request::new(
            reqwest::Method::GET,
            "https://chat.example/api/v4/emoji/a/image".parse().unwrap(),
        );
        let source = ImageSource::Emoji { id: "a".repeat(26) };
        for (mode, policy) in [
            (ImageRead::Prefetch, "no-store"),
            (ImageRead::CheckMissing, "no-store"),
            (ImageRead::CheckMissing, "private, max-age=600"),
        ] {
            let reply = tokio::time::timeout(
                Duration::from_secs(1),
                image_response(
                    &source,
                    &request,
                    stalled_body(policy),
                    Duration::ZERO,
                    mode,
                ),
            )
            .await
            .unwrap()
            .unwrap();
            assert!(reply.body().is_empty());
        }
        let missing = Response::builder()
            .status(StatusCode::NOT_FOUND)
            .body(reqwest::Body::from(
                r#"{"id":"app.emoji.get.no_result","status_code":404}"#,
            ))
            .unwrap()
            .into();
        assert_eq!(
            image_response(
                &source,
                &request,
                missing,
                Duration::ZERO,
                ImageRead::CheckMissing
            )
            .await
            .unwrap_err(),
            StatusCode::NOT_FOUND
        );
    }

    fn stalled_body(policy: &str) -> reqwest::Response {
        let body = reqwest::Body::wrap_stream(futures_util::stream::pending::<
            Result<Vec<u8>, std::io::Error>,
        >());
        Response::builder()
            .header("Cache-Control", policy)
            .header("content-type", "image/png")
            .body(body)
            .unwrap()
            .into()
    }

    #[tokio::test]
    async fn stalled_visible_images_release_all_slots_for_the_next_tile() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://stall.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let full = tokio::sync::Barrier::new(7);
        let stalled = futures_util::future::join_all((0..6).map(async |n| {
            let id = format!("{n:026}");
            let source = ImageSource::Emoji { id: id.clone() };
            let request = reqwest::Request::new(
                reqwest::Method::GET,
                "https://stall.example.test/api/v4/emoji/a/image"
                    .parse()
                    .unwrap(),
            );
            read(&owner, &sessions, &id, false, async {
                full.wait().await;
                image_response(
                    &source,
                    &request,
                    stalled_body("no-store"),
                    Duration::ZERO,
                    ImageRead::Display,
                )
                .await
            })
            .await
        }));
        let healthy = async {
            full.wait().await;
            assert_eq!(owner.emoji.transfers.available_permits(), 0);
            read(&owner, &sessions, &"b".repeat(26), false, async {
                Ok(Response::new(vec![1]))
            })
            .await
        };
        let (errors, tile) =
            tokio::time::timeout(TRANSFER_TIMEOUT + Duration::from_secs(5), async {
                tokio::join!(stalled, healthy)
            })
            .await
            .unwrap();
        for error in errors {
            assert_eq!(error.unwrap_err(), StatusCode::GATEWAY_TIMEOUT);
        }
        assert_eq!(tile.unwrap().unwrap().body(), &[1]);
        assert_eq!(owner.emoji.transfers.available_permits(), 6);
    }

    #[tokio::test]
    async fn stalled_cacheable_prefetch_releases_the_visible_reader() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://stall.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let request = reqwest::Request::new(
            reqwest::Method::GET,
            "https://stall.example.test/api/v4/emoji/a/image"
                .parse()
                .unwrap(),
        );
        let id = "b".repeat(26);
        let source = ImageSource::Emoji { id: id.clone() };
        let raw = stalled_body("private, max-age=600");
        let stalled = image_response(&source, &request, raw, Duration::ZERO, ImageRead::Prefetch);
        let (warm, tile) = tokio::join!(biased;
            read(&owner,&sessions,&id,true,stalled),
            read(&owner,&sessions,&id,false,async{Ok(Response::new(vec![1]))})
        );
        assert_eq!(warm.unwrap_err(), StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(tile.unwrap().unwrap().body(), &[1]);
    }

    #[tokio::test]
    async fn reopening_an_oversized_catalog_does_not_evict_the_fresh_prefix() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://large.example.test";
        let user = "a".repeat(26);
        sessions
            .activate(site, &user, "emoji-fixture")
            .await
            .unwrap();
        let mut gets = 0;
        for _ in 0..2 {
            let owner = Session::new(
                RestConnection::new(site)
                    .unwrap()
                    .for_account(&sessions, &user)
                    .await
                    .unwrap(),
            );
            for n in 0..600 {
                let fetch = async {
                    gets += 1;
                    Ok(Response::builder()
                        .header("Content-Type", "image/png")
                        .extension(SystemTime::now() + Duration::from_secs(300))
                        .body(vec![1; if n < 511 { 256 * 1024 } else { 300 * 1024 }])
                        .unwrap())
                };
                read(&owner, &sessions, &format!("{n:026}"), true, fetch)
                    .await
                    .unwrap();
            }
            // 256 KiB remain. No transfer starts for a 300 KiB candidate on either pass.
            assert_eq!(gets, 511);
        }
    }
}
