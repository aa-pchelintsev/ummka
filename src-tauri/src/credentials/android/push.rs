use super::{AndroidCredentialStore as Store, CredentialError, CredentialStore, keystore};
use crate::{
    mobile_push,
    native_http::NativeHttp,
    sessions::{Account, SessionToken},
};
use jni::{
    EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_mangle,
    objects::{JObject, JString},
};
use rusqlite::{Connection, OptionalExtension};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, Weak},
};
use tauri::AppHandle;
use tokio::sync::Mutex as SyncLock;

fn owner(id: &str) -> Option<(Account, String)> {
    if !mobile_push::valid_registration(id) {
        return None;
    }
    let db = Store::for_app().ok()?.connect().ok()?;
    let (base, user, sealed): (String, String, Vec<u8>) = db
        .query_row(
            "SELECT installation,user_id,sealed FROM sessions WHERE push_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .ok()?;
    Some((Account::new(&base, &user).ok()?, revision(&sealed, id)))
}

pub(super) fn registration(
    db: &Connection,
    a: &Account,
) -> Result<Option<String>, CredentialError> {
    Ok(db
        .query_row(
            "SELECT push_id FROM sessions WHERE installation=?1 AND user_id=?2",
            [a.installation(), a.user_id()],
            |r| r.get(0),
        )
        .optional()?
        .flatten())
}

// Carry the login through the blocking lookup. A later receipt must also match
// the exact encrypted session and registration observed when listing cards.
struct Binding {
    id: Option<String>,
    sealed: Vec<u8>,
}

fn binding(account: &Account, expected: &SessionToken) -> Result<Option<Binding>, CredentialError> {
    let mut db = Store::for_app()?.connect()?;
    let tx = db.transaction()?;
    let id = registration(&tx, account)?;
    if Store::read_token(&tx, account)?.is_none_or(|t| t.secret() != expected.secret()) {
        return Ok(None);
    }
    let sealed = tx.query_row(
        "SELECT sealed FROM sessions WHERE installation=?1 AND user_id=?2",
        [account.installation(), account.user_id()],
        |r| r.get(0),
    )?;
    Ok(Some(Binding { id, sealed }))
}

fn revision(sealed: &[u8], id: &str) -> String {
    use sha2::{Digest, Sha256};
    use std::fmt::Write;
    let mut revision = String::with_capacity(64);
    for byte in Sha256::new()
        .chain_update(sealed)
        .chain_update(id.as_bytes())
        .finalize()
    {
        write!(revision, "{byte:02x}").expect("writing to a string is infallible");
    }
    revision
}

pub(crate) fn cards(
    account: &Account,
    expected: &SessionToken,
    snapshot: Option<&str>,
    remove: &[String],
) -> Result<(String, Vec<String>), CredentialError> {
    let Some(Binding {
        id: Some(id),
        sealed,
    }) = binding(account, expected)?
    else {
        return Err(CredentialError::SessionUnavailable);
    };
    let revision = revision(&sealed, &id);
    if !remove.is_empty() && snapshot != Some(revision.as_str()) {
        return Err(CredentialError::SessionUnavailable);
    }
    if !remove.iter().all(|id| crate::rest::is_mattermost_id(id)) {
        return Err(CredentialError::InvalidEntry);
    }
    let posts = keystore::cards(&id, &remove.join(","))?;
    Ok((
        revision,
        posts
            .split(',')
            .filter(|post| crate::rest::is_mattermost_id(post))
            .map(str::to_owned)
            .collect(),
    ))
}

// Waiting for one installation must not delay logout on another one.
pub(super) fn sync_lock(base: &str) -> Arc<SyncLock<()>> {
    type Locks = HashMap<String, Weak<SyncLock<()>>>;
    static LOCKS: LazyLock<Mutex<Locks>> = LazyLock::new(Mutex::default);
    let mut locks = LOCKS.lock().expect("push lock registry poisoned");
    if let Some(lock) = locks.get(base).and_then(Weak::upgrade) {
        return lock;
    }
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(SyncLock::new(()));
    locks.insert(base.to_owned(), Arc::downgrade(&lock));
    lock
}

// The plugin requires a live session. Limit cleanup so an unavailable plugin
// cannot prevent logout. Serialize against token rotation through revocation.
pub(crate) async fn before_logout(
    http: &NativeHttp,
    account: &Account,
    login: &SessionToken,
) -> Option<tokio::sync::OwnedMutexGuard<()>> {
    let a = account.clone();
    let t = login.clone();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        let guard = sync_lock(account.installation()).lock_owned().await;
        let Binding { id, sealed } = tauri::async_runtime::spawn_blocking(move || binding(&a, &t))
            .await
            .ok()?
            .ok()??;
        if mobile_push::update(http, account, login, None)
            .await
            .is_ok()
        {
            let a = account.clone();
            let _ = tauri::async_runtime::spawn_blocking(move || {
                if let Some(id) = id
                    && let Ok(db) = Store::for_app().and_then(|store| store.connect())
                    && mobile_push::record(&db, &a, &sealed, None) == Ok(true)
                {
                    retire(id, None)
                }
            })
            .await;
        }
        Some(guard)
    })
    .await
    .ok()
    .flatten()
}

pub(crate) fn retry() {
    let _ = keystore::login_changed();
}

pub(super) fn retire(id: String, login: Option<(Account, SessionToken)>) {
    let _ = keystore::cards(&id, "*");
    if let Some((a, token)) = login {
        tauri::async_runtime::spawn(async move {
            if let Ok(http) = NativeHttp::new() {
                let _ = mobile_push::update(&http, &a, &token, None).await;
            }
        });
    }
}

// One worker owns all token changes. Never hold a SQLite transaction across the network.
fn synchronize(token: Option<&str>) -> Result<bool, CredentialError> {
    let db = Store::for_app()?.connect()?;
    let rows = db
        .prepare("SELECT installation,user_id,sealed,push_id FROM sessions")?
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Vec<u8>>(2)?,
                row.get::<_, Option<String>>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let http = NativeHttp::new().map_err(|_| CredentialError::StorageUnavailable)?;
    let mut success = true;
    for (base, user, sealed, old) in rows {
        // An interrupted PUT may have committed even if we have no ID yet.
        // DELETE is idempotent and identifies the registration by session.
        let lock = sync_lock(&base);
        let _guard = lock.blocking_lock();
        if !db.query_row("SELECT EXISTS(SELECT 1 FROM sessions WHERE installation=?1 AND user_id=?2 AND sealed=?3)",
            rusqlite::params![base,user,sealed], |r| r.get::<_,bool>(0))? {
            continue;
        }
        let Ok(account) = Account::new(&base, &user) else {
            continue;
        };
        let Ok(Some(raw)) = keystore::open(&super::associated_data(&account), &sealed) else {
            success = false;
            continue;
        };
        let Some(login) = std::str::from_utf8(&raw)
            .ok()
            .and_then(|s| SessionToken::new(s).ok())
        else {
            continue;
        };
        let send = mobile_push::update(&http, &account, &login, token);
        let Ok(next) = tauri::async_runtime::block_on(send) else {
            success = false;
            continue;
        };
        match mobile_push::record(&db, &account, &sealed, next.as_deref()) {
            Ok(true) => {
                if old != next
                    && let Some(id) = old
                {
                    retire(id, None)
                }
            }
            Ok(false) => {
                // A logout can win while PUT is in flight. Never unregister a replacement login.
                if next.is_some()
                    && Store::for_app()?
                        .read(&account)?
                        .is_none_or(|current| current.secret() != login.secret())
                {
                    let _ = tauri::async_runtime::block_on(mobile_push::update(
                        &http, &account, &login, None,
                    ));
                }
            }
            Err(_) => success = false,
        }
    }
    Ok(success)
}

#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn sync<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    token: JString<'local>,
) -> bool {
    env.with_env(|env| {
        let value = token.try_to_string(env)?;
        Ok::<_, jni::errors::Error>(
            synchronize((!value.is_empty()).then_some(value.as_str())).unwrap_or(false),
        )
    })
    .resolve::<ThrowRuntimeExAndDefault>()
}

#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn registered<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    id: JString<'local>,
) -> bool {
    env.with_env(|env| Ok::<_, jni::errors::Error>(owner(&id.try_to_string(env)?).is_some()))
        .resolve::<ThrowRuntimeExAndDefault>()
}

#[derive(Default)]
struct Launches {
    app: Option<AppHandle>,
    pending: Vec<(String, String)>,
}
static LAUNCHES: std::sync::LazyLock<Mutex<Launches>> = std::sync::LazyLock::new(Default::default);

fn deliver(app: AppHandle, id: String, post: String) {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some((a, snapshot)) = owner(&id)
            && crate::rest::is_mattermost_id(&post)
        {
            let href = format!("{}/_redirect/pl/{post}", a.installation());
            if let Ok(url) = tauri::Url::parse(&href) {
                crate::channels_links::deliver(&app, [url], Some((&a, Some(&snapshot))), || {});
            }
        }
    });
}

pub(crate) fn install(app: &AppHandle) {
    let mut state = LAUNCHES.lock().unwrap();
    state.app = Some(app.clone());
    for (id, post) in state.pending.drain(..) {
        deliver(app.clone(), id, post)
    }
}

#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn open<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    id: JString<'local>,
    post: JString<'local>,
) {
    env.with_env(|env| {
        let tap = (id.try_to_string(env)?, post.try_to_string(env)?);
        let mut state = LAUNCHES.lock().unwrap();
        if let Some(app) = &state.app {
            deliver(app.clone(), tap.0, tap.1)
        } else if state.pending.len() < 32 {
            state.pending.push(tap)
        }
        Ok::<_, jni::errors::Error>(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}
