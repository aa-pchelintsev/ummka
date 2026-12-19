use super::{AndroidCredentialStore as Store, CredentialError, CredentialStore, keystore};
use crate::{
    mobile_push,
    native_http::NativeHttp,
    registry::{InstallationRegistry, RegistryError},
    sessions::{Account, SessionToken},
};
use jni::{
    EnvUnowned,
    errors::ThrowRuntimeExAndDefault,
    jni_mangle, jni_sig, jni_str,
    objects::{JObject, JString},
};
use rusqlite::{Connection, OptionalExtension};
use std::{
    collections::HashMap,
    sync::{Arc, LazyLock, Mutex, Weak},
};
use tauri::AppHandle;
use tokio::sync::{OwnedRwLockReadGuard, OwnedRwLockWriteGuard, RwLock as SyncLock};
use tokio_util::sync::CancellationToken;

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

#[derive(Default)]
pub(super) struct Registration {
    pub id: Option<String>,
    pending: bool,
}

impl Registration {
    pub fn needs_delete(&self) -> bool {
        self.pending || self.id.is_some()
    }
}

pub(super) fn registration(db: &Connection, a: &Account) -> Result<Registration, CredentialError> {
    Ok(db
        .query_row(
            "SELECT push_id,push_pending FROM sessions WHERE installation=?1 AND user_id=?2",
            [a.installation(), a.user_id()],
            |r| {
                Ok(Registration {
                    id: r.get(0)?,
                    pending: r.get(1)?,
                })
            },
        )
        .optional()?
        .unwrap_or_default())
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
    let state = registration(&tx, account)?;
    if !state.needs_delete() {
        return Ok(None);
    }
    let id = state.id;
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

// A queued tap must not switch workspaces after a new login. Keep the
// credential stable across selection, then recheck on the signed connection.
pub(crate) fn select(
    registry: &InstallationRegistry,
    base: &str,
    user: &str,
    expected: &str,
) -> Result<(), RegistryError> {
    let mut db = Store::for_app()
        .and_then(|store| store.connect())
        .map_err(|_| RegistryError::Storage)?;
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let matches = tx.query_row(
        "SELECT sealed,push_id FROM sessions WHERE installation=?1 AND user_id=?2 AND push_id IS NOT NULL",
        [base, user],
        |row| Ok(revision(&row.get::<_, Vec<u8>>(0)?, &row.get::<_, String>(1)?) == expected),
    ).optional()?;
    if matches != Some(true) {
        return Err(RegistryError::UnknownInstallation);
    }
    registry.select(base)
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

// Registration is exclusive. A new login may supersede a pending logout
// without waiting for its network response. Both exclude registration while
// retiring the old binding. Other installations are independent.
#[derive(Default)]
struct Slot {
    gate: Weak<SyncLock<()>>,
    active: Weak<CancellationToken>,
}

fn with_slot<T>(base: &str, action: impl FnOnce(Arc<SyncLock<()>>, &mut Slot) -> T) -> T {
    static LOCKS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Mutex::default);
    let mut locks = LOCKS.lock().expect("push lock registry poisoned");
    locks.retain(|_, slot| slot.gate.strong_count() > 0);
    let slot = locks.entry(base.to_owned()).or_default();
    let gate = slot.gate.upgrade().unwrap_or_else(|| {
        let gate = Arc::new(SyncLock::new(()));
        slot.gate = Arc::downgrade(&gate);
        gate
    });
    action(gate, slot)
}

pub(super) fn sync_lock(base: &str) -> Arc<SyncLock<()>> {
    with_slot(base, |gate, _| gate)
}

// Never queue an exclusive waiter behind sign-out. Tokio would then block
// a replacement reader until the old logout completed. The scheduler retries.
pub(crate) fn try_sync(base: &str) -> Option<(OwnedRwLockWriteGuard<()>, Arc<CancellationToken>)> {
    with_slot(base, |gate, slot| {
        let guard = gate.try_write_owned().ok()?;
        let cancel = Arc::new(CancellationToken::new());
        slot.active = Arc::downgrade(&cancel);
        Some((guard, cancel))
    })
}

// Cancel the current request before waiting for its guard. The conditional
// DELETE fences a PUT that the server might still be processing.
pub(crate) async fn before_logout(
    http: &NativeHttp,
    account: &Account,
    login: &SessionToken,
) -> Option<Arc<OwnedRwLockReadGuard<()>>> {
    use tokio::time::{Instant, timeout_at};
    let deadline = Instant::now() + std::time::Duration::from_secs(3);
    let gate = with_slot(account.installation(), |gate, slot| {
        if let Some(active) = slot.active.upgrade() {
            active.cancel();
        }
        gate
    });
    let guard = Arc::new(timeout_at(deadline, gate.read_owned()).await.ok()?);
    let a = account.clone();
    let t = login.clone();
    let _ = timeout_at(deadline, async {
        let Binding { id, sealed } = tauri::async_runtime::spawn_blocking(move || binding(&a, &t))
            .await
            .ok()?
            .ok()??;
        // The process may die after DELETE but before Mattermost revokes the login.
        retry();
        mobile_push::remove(http, account, login).await.ok()?;
        let a = account.clone();
        // Blocking work survives timeout. Retain the guard until the write
        // ends so a retry after unconfirmed logout cannot race this cleanup.
        let cleanup = guard.clone();
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _guard = cleanup;
            if let Ok(db) = Store::for_app().and_then(|store| store.connect())
                && mobile_push::record(&db, &a, &sealed, None) == Ok(true)
            {
                retire(id, None)
            }
        })
        .await;
        Some(())
    })
    .await;
    Some(guard)
}

pub(crate) fn retry() {
    let _ = keystore::login_changed();
}

// Called on the credential worker, outside any database transaction.
pub(super) fn remove_previous(account: &Account, login: &SessionToken) {
    // Persist recovery before DELETE. If the process dies before SQLite
    // commits the replacement, the job will rediscover the surviving login.
    // While this handoff is live, try_sync makes the job retry.
    retry();
    if let Ok(http) = NativeHttp::new() {
        tauri::async_runtime::block_on(async {
            let _ = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                mobile_push::remove(&http, account, login),
            )
            .await;
        });
    }
}

pub(super) fn retire(id: Option<String>, login: Option<(Account, SessionToken)>) {
    if let Some(id) = id {
        let _ = keystore::cards(&id, "*");
    }
    if let Some((a, token)) = login {
        tauri::async_runtime::spawn(async move {
            // The first PUT can still commit and lose its response after local
            // removal. Send DELETE only after that installation's request ends.
            let _guard = sync_lock(a.installation()).read_owned().await;
            let owner = a.clone();
            let current =
                tauri::async_runtime::spawn_blocking(move || Store::for_app()?.read(&owner)).await;
            if let Ok(Ok(login)) = current
                && login.is_none_or(|active| active.secret() != token.secret())
                && let Ok(http) = NativeHttp::new()
            {
                let _ = mobile_push::remove(&http, &a, &token).await;
            }
        });
    }
}

// One worker owns all token changes. Never hold a SQLite transaction across the network.
fn synchronize(
    token: Option<&str>,
    mut stopped: impl FnMut() -> bool,
) -> Result<bool, CredentialError> {
    let db = Store::for_app()?.connect()?;
    let rows = db
        .prepare("SELECT installation,user_id FROM sessions ORDER BY installation,user_id")?
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let http = NativeHttp::new().map_err(|_| CredentialError::StorageUnavailable)?;
    let mut success = true;
    for (base, user) in rows {
        if stopped() {
            return Ok(false);
        }
        let Ok(account) = Account::new(&base, &user) else {
            continue;
        };
        let Some((_guard, cancel)) = try_sync(&base) else {
            success = false;
            continue;
        };
        let Some((sealed, state)) = db.query_row(
            "SELECT sealed,push_id,push_pending FROM sessions WHERE installation=?1 AND user_id=?2",
            [&base, &user],
            |r| {
                let sealed: Vec<u8> = r.get(0)?;
                let state = Registration { id: r.get(1)?, pending: r.get(2)? };
                Ok((sealed, state))
            },
        ).optional()? else {
            continue;
        };
        if token.is_none() && !state.needs_delete() {
            continue;
        }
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
        // A failed probe on a fresh login has no side effects. Mark uncertainty
        // only after discovery succeeds, before sending the first PUT.
        let first_put = (!state.needs_delete())
            .then_some(|| mobile_push::begin(&db, &account, &sealed).unwrap_or(false));
        let send = mobile_push::update_if(&http, &account, &login, token, first_put, || {
            cancel.is_cancelled() || stopped()
        });
        let result = tauri::async_runtime::block_on(async {
            tokio::select! {
                biased;
                () = cancel.cancelled() => Err(()),
                result = send => result,
            }
        });
        let Ok(next) = result else {
            success = false;
            continue;
        };
        match mobile_push::record(&db, &account, &sealed, next.as_deref()) {
            Ok(true) => {
                if state.id != next {
                    retire(state.id, None)
                }
            }
            // Removal and replacement queue their own DELETE behind this lock.
            Ok(false) => {}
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
    stopped: JObject<'local>,
) -> bool {
    env.with_env(|env| {
        let value = token.try_to_string(env)?;
        Ok::<_, jni::errors::Error>(
            synchronize((!value.is_empty()).then_some(value.as_str()), || {
                env.call_method(&stopped, jni_str!("get"), jni_sig!(() -> boolean), &[])
                    .and_then(|v| v.z())
                    .unwrap_or(true)
            })
            .unwrap_or(false),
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

// Only a successful lookup proving absence can discard an existing card.
#[jni_mangle("muxx.ummka.PushAccounts")]
pub fn retired<'local>(
    mut env: EnvUnowned<'local>,
    _: JObject<'local>,
    id: JString<'local>,
) -> bool {
    env.with_env(|env| {
        let id = id.try_to_string(env)?;
        let missing = Store::for_app()
            .and_then(|store| store.connect())
            .and_then(|db| {
                Ok(db.query_row(
                    "SELECT NOT EXISTS(SELECT 1 FROM sessions WHERE push_id=?1)",
                    [id],
                    |r| r.get::<_, bool>(0),
                )?)
            });
        Ok::<_, jni::errors::Error>(missing == Ok(true))
    })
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
