use super::*;
use crate::{
    history::emoji_cache::{EmojiImage, EmojiLookup, now},
    sessions::AccountSessions,
};
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use tokio::sync::Semaphore;

pub(super) const BACKGROUND_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);
const TRANSFER_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(10);
const MEMORY_BYTES: usize = 12 * 1024 * 1024;

pub(in crate::rest_ipc) struct EmojiCache {
    pub(in crate::rest_ipc) transfers: Semaphore,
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

// Reserve 10 seconds for the actual GET and leave time for delivery within
// Android's 25-second window. A 503 here means no request was sent.
struct Admission(tokio::time::Instant);

impl Admission {
    fn new() -> Self {
        Self(tokio::time::Instant::now() + std::time::Duration::from_secs(12))
    }

    async fn wait<T>(&self, work: impl Future<Output = T>) -> Result<T, StatusCode> {
        tokio::time::timeout_at(self.0, work)
            .await
            .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)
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
    if !owner
        .http
        .emoji_state()
        .ok_or(ExchangeError::UnknownConnection)?
        .missing
        .lock()
        .unwrap()
        .insert(id.clone())
    {
        return Ok(());
    }
    owner
        .emoji
        .memory
        .lock()
        .unwrap()
        .retain(|(key, _)| key != &id);
    // Hand off before yielding. Closing a grant or its window cannot cancel
    // persistence after the server has already confirmed a deletion.
    let login = owner
        .http
        .for_login_work()
        .ok_or(ExchangeError::UnknownConnection)?;
    let sessions = sessions.clone();
    let write = tauri::async_runtime::spawn(async move {
        let retry = Session::new(login);
        let mut delay = std::time::Duration::from_millis(100);
        loop {
            let Some(state) = retry.http.emoji_state() else {
                return;
            };
            let guard = state.persistence.lock().await;
            if !state.missing.lock().unwrap().contains(&id) {
                return;
            }
            let key = id.clone();
            if retry
                .with_history(&sessions, move |history| history.discard_emoji(&key))
                .await
                .is_ok()
            {
                break;
            }
            drop(guard);
            tokio::select! {
                _ = retry.lifetime.cancelled() => return,
                _ = tokio::time::sleep(delay) => {}
            }
            delay = (delay * 2).min(std::time::Duration::from_secs(30));
        }
    });
    let _ = tokio::time::timeout(std::time::Duration::from_secs(2), write).await;
    Ok(())
}

pub(super) async fn read(
    owner: &Session,
    sessions: &AccountSessions,
    id: &str,
    background: bool,
    fetch: impl Future<Output = Result<Response<Vec<u8>>, StatusCode>>,
) -> Result<Option<Response<Vec<u8>>>, StatusCode> {
    let transfer = owner.http.emoji_transfer(id).ok_or(StatusCode::FORBIDDEN)?;
    let admission = Admission::new();
    // A speculative request must never queue for a network slot with the
    // per-ID lock held. Yield to a tile already fetching that same ID.
    let cache = &owner.emoji;
    let reserved = if background {
        Some(cache.transfers.acquire().await.expect("open semaphore"))
    } else {
        None
    };
    let _guard = if background {
        let Ok(guard) = transfer.try_lock() else {
            return Ok(None);
        };
        guard
    } else {
        admission.wait(transfer.lock()).await?
    };
    let state = owner.http.emoji_state().ok_or(StatusCode::FORBIDDEN)?;
    if state.missing.lock().unwrap().contains(id) {
        return Err(StatusCode::NOT_FOUND);
    }
    if let Some(image) = cache.get(id) {
        return Ok((!background).then(|| cached_response(&image)));
    }
    let key = id.to_owned();
    if background {
        if state.retry_ms().is_some() {
            return Err(StatusCode::TOO_MANY_REQUESTS);
        }
        if state.cache_unwritable.load(Ordering::Relaxed)
            || !owner
                .with_history(sessions, move |history| history.can_warm_emoji(&key))
                .await
                .unwrap_or(false)
        {
            return Ok(None);
        }
    } else {
        match admission
            .wait(owner.with_history(sessions, move |history| history.cached_emoji(&key)))
            .await?
        {
            Ok(EmojiLookup::Deleted) => return Err(StatusCode::NOT_FOUND),
            Ok(EmojiLookup::Fresh(image)) if super::emoji_mime(&image.mime) => {
                let response = cached_response(&image);
                cache.remember(id, Arc::new(image));
                return Ok(Some(response));
            }
            _ => {}
        }
    }
    let permit = match reserved {
        Some(permit) => permit,
        None => admission
            .wait(cache.transfers.acquire())
            .await?
            .expect("open semaphore"),
    };
    if background && state.retry_ms().is_some() {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    // Give the signed GET its full deadline even on a cold history database.
    let timeout = if background {
        BACKGROUND_TIMEOUT
    } else {
        TRANSFER_TIMEOUT
    };
    let result = tokio::time::timeout(timeout, fetch)
        .await
        .map_err(|_| StatusCode::GATEWAY_TIMEOUT)?;
    drop(permit);
    if matches!(result, Err(StatusCode::NOT_FOUND)) {
        // image_response only returns 404 for a verified Mattermost missing ID.
        discard(owner, sessions, id.to_owned())
            .await
            .map_err(|_| StatusCode::FORBIDDEN)?;
    }
    let mut response = result?;
    if state.missing.lock().unwrap().contains(id) {
        return Err(StatusCode::NOT_FOUND);
    }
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
        let save = owner.with_history(sessions, move |history| {
            history.cache_emoji(&key, &saved, background)
        });
        if background {
            if save.await.is_err() {
                state.cache_unwritable.store(true, Ordering::Relaxed);
            }
        } else {
            cache.remember(id, image);
            // A successful foreground write can resume warming after a storage failure.
            let stored = tokio::time::timeout(std::time::Duration::from_secs(2), save).await;
            state
                .cache_unwritable
                .store(!matches!(stored, Ok(Ok(()))), Ordering::Relaxed);
        }
    }
    if state.missing.lock().unwrap().contains(id) {
        return Err(StatusCode::NOT_FOUND);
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
        let vault = Arc::new(TestVault::with_history(root.path().to_owned()));
        let sessions = using(vault.clone());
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
        let mut history = reopened.http.open_history(&sessions).await.unwrap();
        use crate::history::RecentEmoji;
        history
            .remember_recent_emoji(&RecentEmoji::Custom {
                id: id.clone(),
                name: "from_history".into(),
            })
            .unwrap();
        history
            .remember_recent_emoji(&RecentEmoji::Standard {
                name: "thumbsup".into(),
            })
            .unwrap();
        let db = history.emoji_cache_path();
        // Keep the rejection deterministic even on runners with privileged file access.
        rusqlite::Connection::open(&db).unwrap().execute_batch(
            "CREATE TRIGGER readonly BEFORE DELETE ON emoji BEGIN SELECT RAISE(ABORT,'readonly'); END;"
        ).unwrap();
        let mut permissions = db.metadata().unwrap().permissions();
        permissions.set_readonly(true);
        std::fs::set_permissions(&db, permissions).unwrap();
        discard(&reopened, &sessions, id.clone()).await.unwrap();
        // The rejected physical deletion left fresh bytes in the file.
        let raw = rusqlite::Connection::open_with_flags(
            history.emoji_cache_path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            raw.query_row("SELECT body FROM emoji WHERE id=?", [&id], |row| row
                .get::<_, Vec<u8>>(0))
                .unwrap(),
            vec![1, 2, 3]
        );
        let restarted = using(vault);
        let login = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&restarted, &user)
                .await
                .unwrap(),
        );
        let mut restored = login.http.open_history(&restarted).await.unwrap();
        assert!(matches!(
            restored.cached_emoji(&id).unwrap(),
            EmojiLookup::Deleted
        ));
        assert!(!restored.can_warm_emoji(&id).unwrap());
        assert_eq!(
            read(&login, &restarted, &id, false, async {
                Ok(Response::new(vec![7]))
            })
            .await
            .unwrap_err(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            read(&reopened, &sessions, &id, false, offline())
                .await
                .unwrap_err(),
            StatusCode::NOT_FOUND
        );
        let fresh = open().await;
        // A new connection can render Recent before any successful catalog read.
        assert_eq!(
            fresh
                .http
                .open_history(&sessions)
                .await
                .unwrap()
                .read_recent_emoji()
                .unwrap(),
            vec![RecentEmoji::Standard {
                name: "thumbsup".into()
            }]
        );
        assert_eq!(
            read(&fresh, &sessions, &id, false, offline())
                .await
                .unwrap_err(),
            StatusCode::NOT_FOUND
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
        reopened
            .http
            .emoji_state()
            .unwrap()
            .defer_prefetch(Some("45"));
        let state = fresh.http.emoji_state().unwrap();
        assert!(state.retry_ms().unwrap() > 40000);
        assert_eq!(
            read(&fresh, &sessions, &other, true, offline())
                .await
                .unwrap_err(),
            StatusCode::TOO_MANY_REQUESTS
        );
        let tile = read(&fresh, &sessions, &other, false, async {
            Ok(Response::new(vec![8]))
        })
        .await
        .unwrap()
        .unwrap();
        assert_eq!(tile.body(), &[8]);
    }

    #[tokio::test]
    async fn visible_emoji_deletion_retries_a_failed_history_write_across_reconnect() {
        let root = tempfile::tempdir().unwrap();
        let vault = Arc::new(TestVault::with_history(root.path().to_owned()));
        let sessions = using(vault.clone());
        let site = "https://deleted.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let id = "b".repeat(26);
        let mut history = owner.http.open_history(&sessions).await.unwrap();
        history
            .remember_recent_emoji(&crate::history::RecentEmoji::Custom {
                id: id.clone(),
                name: "gone".into(),
            })
            .unwrap();
        history.write(|tx|tx.execute_batch(
            "CREATE TRIGGER blocked BEFORE INSERT ON deleted_emoji BEGIN SELECT RAISE(ABORT,'busy'); END;"
        )).unwrap();
        let fetch = async { Err(StatusCode::NOT_FOUND) };
        {
            let result = read(&owner, &sessions, &id, false, fetch);
            tokio::pin!(result);
            // Drop the grant as soon as the miss becomes visible, before persistence finishes.
            tokio::select! {
                _ = &mut result => panic!("write should still be blocked"),
                _ = async {
                    while !owner.http.emoji_state().unwrap().missing.lock().unwrap().contains(&id) {
                        tokio::task::yield_now().await;
                    }
                } => {}
            }
        }
        assert!(
            owner
                .http
                .emoji_state()
                .unwrap()
                .missing
                .lock()
                .unwrap()
                .contains(&id)
        );
        assert_eq!(history.read_recent_emoji().unwrap().len(), 1);
        drop(owner);
        // Keep writes unavailable past the former final retry at 6.1 seconds.
        tokio::time::sleep(Duration::from_secs(7)).await;
        history
            .write(|tx| tx.execute_batch("DROP TRIGGER blocked"))
            .unwrap();
        tokio::time::timeout(Duration::from_secs(15), async {
            while !history.read_recent_emoji().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .unwrap();
        let restarted = using(vault);
        let login = RestConnection::new(site)
            .unwrap()
            .for_account(&restarted, &user)
            .await
            .unwrap();
        let mut reopened = login.open_history(&restarted).await.unwrap();
        assert!(reopened.read_recent_emoji().unwrap().is_empty());
        assert!(!reopened.can_warm_emoji(&id).unwrap());
        reopened
            .restore_listed_emoji(std::slice::from_ref(&id))
            .unwrap();
        assert!(reopened.can_warm_emoji(&id).unwrap());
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
        for mode in [
            ImageRead::CheckMissing,
            ImageRead::Prefetch,
            ImageRead::Display,
        ] {
            let missing = Response::builder()
                .status(StatusCode::NOT_FOUND)
                .body(reqwest::Body::from(
                    r#"{"id":"app.emoji.get.no_result","status_code":404}"#,
                ))
                .unwrap()
                .into();
            assert_eq!(
                image_response(&source, &request, missing, Duration::ZERO, mode)
                    .await
                    .unwrap_err(),
                StatusCode::NOT_FOUND
            );
        }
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

    #[tokio::test(start_paused = true)]
    async fn android_protocol_retries_waiting_tiles_behind_three_waves() {
        let cache = EmojiCache::default();
        let slots = &cache.transfers;
        let same_id = tokio::sync::Mutex::new(());
        let background = async {
            let _held = same_id.lock().await;
            tokio::time::sleep(BACKGROUND_TIMEOUT).await;
        };
        let wave = || async {
            let _all = slots.acquire_many(6).await.unwrap();
            tokio::time::sleep(Duration::from_secs(9)).await;
        };
        let mut gets = 0;
        let tile = async {
            for attempt in 0..3 {
                let cancel = CancellationToken::new();
                let deadline = tokio::time::Instant::now() + Duration::from_secs(25);
                let read = async {
                    let admission = Admission::new();
                    let _guard = admission.wait(same_id.lock()).await?;
                    admission
                        .wait(tokio::time::sleep(Duration::from_millis(500)))
                        .await?;
                    let _permit = admission.wait(slots.acquire()).await?.unwrap();
                    gets += 1;
                    tokio::time::sleep(Duration::from_millis(9500)).await;
                    Ok::<_, StatusCode>(Some(Response::new(vec![8])))
                };
                match before_deadline(deadline, &cancel, read).await {
                    Err(StatusCode::SERVICE_UNAVAILABLE) => assert!(!cancel.is_cancelled()),
                    Ok(Some(response)) => {
                        assert_eq!(attempt, 2);
                        assert_eq!(response.body(), &[8]);
                        return;
                    }
                    result => panic!("unexpected tile result: {result:?}"),
                }
            }
            panic!("healthy tile failed to load");
        };
        tokio::join!(biased; background,wave(),wave(),wave(),tile);
        assert_eq!(gets, 1);
    }

    #[tokio::test]
    async fn confirmed_deletion_wins_over_a_held_foreground_body() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://held.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let id = "b".repeat(26);
        let held = tokio::sync::Notify::new();
        let release = tokio::sync::Notify::new();
        let tile = read(&owner, &sessions, &id, false, async {
            held.notify_one();
            release.notified().await;
            Ok(Response::builder()
                .header("Content-Type", "image/png")
                .extension(SystemTime::now() + Duration::from_secs(60))
                .body(vec![7])
                .unwrap())
        });
        let remove = async {
            held.notified().await;
            discard(&owner, &sessions, id.clone()).await.unwrap();
            release.notify_one();
        };
        let (response, ()) = tokio::join!(tile, remove);
        assert_eq!(response.unwrap_err(), StatusCode::NOT_FOUND);
        assert!(owner.emoji.get(&id).is_none());
    }

    #[tokio::test]
    async fn unwritable_emoji_cache_pauses_prefetch_but_keeps_tiles_available() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://storage.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let fetch = || async {
            Ok(Response::builder()
                .header("Content-Type", "image/png")
                .extension(SystemTime::now() + Duration::from_secs(60))
                .body(vec![7])
                .unwrap())
        };
        read(&owner, &sessions, &"a".repeat(26), true, fetch())
            .await
            .unwrap();
        let history = owner.http.open_history(&sessions).await.unwrap();
        let db = rusqlite::Connection::open(history.emoji_cache_path()).unwrap();
        db.execute_batch("CREATE TRIGGER blocked BEFORE INSERT ON emoji BEGIN SELECT RAISE(ABORT,'readonly'); END;").unwrap();
        let mut gets = 0;
        for _ in 0..2 {
            for n in 0..10 {
                read(&owner, &sessions, &format!("{n:026}"), true, async {
                    gets += 1;
                    fetch().await
                })
                .await
                .unwrap();
            }
        }
        assert_eq!(gets, 1);
        let tile = read(&owner, &sessions, &"c".repeat(26), false, fetch())
            .await
            .unwrap()
            .unwrap();
        assert_eq!(tile.body(), &[7]);
        db.execute_batch("DROP TRIGGER blocked").unwrap();
        read(&owner, &sessions, &"d".repeat(26), false, fetch())
            .await
            .unwrap();
        read(&owner, &sessions, &"e".repeat(26), true, async {
            gets += 1;
            fetch().await
        })
        .await
        .unwrap();
        assert_eq!(gets, 2);
    }

    #[tokio::test]
    async fn queued_prefetch_yields_to_the_same_visible_emoji() {
        let root = tempfile::tempdir().unwrap();
        let sessions = using(Arc::new(TestVault::with_history(root.path().to_owned())));
        let site = "https://queue.example.test";
        let user = "a".repeat(26);
        sessions.activate(site, &user, "test").await.unwrap();
        let owner = Session::new(
            RestConnection::new(site)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let id = "b".repeat(26);
        let held = owner.emoji.transfers.acquire_many(6).await.unwrap();
        let warm = read(&owner, &sessions, &id, true, std::future::pending());
        let tile = read(&owner, &sessions, &id, false, async {
            Ok(Response::new(vec![8]))
        });
        let release = async {
            tokio::task::yield_now().await;
            drop(held);
        };
        let (warm, tile, ()) = tokio::join!(biased; warm,tile,release);
        assert!(warm.unwrap().is_none());
        assert_eq!(tile.unwrap().unwrap().body(), &[8]);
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
