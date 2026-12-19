use super::*;
use crate::{
    history::emoji_cache::{EmojiImage, now},
    sessions::AccountSessions,
};
use std::collections::VecDeque;
use tokio::sync::Semaphore;

const MEMORY_BYTES: usize = 12 * 1024 * 1024;

pub(in crate::rest_ipc) struct EmojiCache {
    transfers: Semaphore,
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

pub(super) async fn read(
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
    if let Ok(Some(image)) = owner
        .with_history(sessions, move |history| {
            history.cached_emoji(&key, !background)
        })
        .await
        && super::emoji_mime(&image.mime)
    {
        let response = (!background).then(|| cached_response(&image));
        if !background {
            cache.remember(id, Arc::new(image));
        }
        return Ok(response);
    }
    let _permit = cache.transfers.acquire().await.expect("open semaphore");
    let mut response = fetch.await?;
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
            .with_history(sessions, move |history| history.cache_emoji(&key, &saved))
            .await;
        cache.remember(id, image);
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
}
