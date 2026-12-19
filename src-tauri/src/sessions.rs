use crate::credentials::{CredentialError, CredentialStore, Removal};
use crate::installation_url::parse_canonical;
use crate::rest::{TransportError, is_mattermost_id};
use reqwest::header::HeaderValue;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, Weak};
use tokio::sync::RwLock;
use tokio_util::sync::CancellationToken;

pub(crate) fn contains_secret(bytes: &[u8], secret: &[u8]) -> bool {
    !secret.is_empty() && bytes.windows(secret.len()).any(|part| part == secret)
}

pub(crate) fn is_credential_header(name: &str) -> bool {
    matches!(
        name,
        "authorization"
            | "proxy-authorization"
            | "token"
            | "cookie"
            | "cookie2"
            | "set-cookie"
            | "set-cookie2"
            | "x-cloud-token"
            | "x-remotecluster-token"
    )
}

#[derive(Clone, Eq, Hash, PartialEq)]
pub struct Account {
    installation: String,
    user_id: String,
}

impl Account {
    pub fn new(base: &str, user_id: &str) -> Result<Self, TransportError> {
        validate_installation(base)?;
        if !is_mattermost_id(user_id) {
            return Err(TransportError::InvalidAccount);
        }
        Ok(Self {
            installation: base.to_owned(),
            user_id: user_id.to_owned(),
        })
    }

    pub fn installation(&self) -> &str {
        &self.installation
    }

    pub fn user_id(&self) -> &str {
        &self.user_id
    }
}

pub(crate) fn validate_installation(base: &str) -> Result<(), TransportError> {
    let url = parse_canonical(base).ok_or(TransportError::InvalidInstallation)?;
    if url.scheme() != "https" {
        return Err(TransportError::CleartextDenied);
    }
    Ok(())
}

#[derive(Clone)]
pub struct SessionToken {
    authorization: HeaderValue,
    pub(crate) history_generation: Option<[u8; 16]>,
}

impl SessionToken {
    pub fn new(raw: &str) -> Result<Self, TransportError> {
        let unpadded = raw.trim_end_matches('=');
        if unpadded.is_empty()
            || !unpadded
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"-._~+/".contains(&c))
        {
            return Err(TransportError::InvalidSession);
        }
        let mut header = HeaderValue::from_str(&format!("Bearer {raw}"))
            .map_err(|_| TransportError::InvalidSession)?;
        header.set_sensitive(true);
        Ok(Self {
            authorization: header,
            history_generation: None,
        })
    }

    pub(crate) fn authorize(&self, request: &mut reqwest::Request) {
        request
            .headers_mut()
            .insert(reqwest::header::AUTHORIZATION, self.authorization.clone());
    }

    pub(crate) fn appears_in(&self, bytes: &[u8]) -> bool {
        contains_secret(bytes, self.secret())
    }

    pub(crate) fn secret(&self) -> &[u8] {
        &self.authorization.as_bytes()[b"Bearer ".len()..]
    }
}

pub(crate) mod file_observations;
pub(crate) mod image_delivery;

pub(crate) struct AccountSession {
    pub(crate) file_observations: file_observations::FileObservations,
    pub(crate) image_deliveries: image_delivery::ImageDeliveries,
    pub(crate) profile_writes: Arc<tokio::sync::Mutex<()>>,
    pub(crate) emoji: crate::rest::EmojiState,
    representation_transfers: Mutex<HashMap<String, Weak<tokio::sync::Mutex<()>>>>,
    account: Account,
    history_generation: Option<[u8; 16]>,
    token: RwLock<Option<SessionToken>>,
    end: CancellationToken,
}

impl AccountSession {
    pub(crate) fn hold_image_delivery(&self) -> Option<impl Drop + '_> {
        // Retirement is the only token writer. Do not wait on the WebView thread.
        let guard = self.token.try_read().ok()?;
        (guard.is_some() && !self.end.is_cancelled()).then_some(guard)
    }

    pub(crate) fn representation_transfer(&self, key: String) -> Arc<tokio::sync::Mutex<()>> {
        let mut transfers = self.representation_transfers.lock().unwrap();
        transfers.retain(|_, lock| lock.strong_count() > 0);
        let entry = transfers.entry(key).or_default();
        if let Some(lock) = entry.upgrade() {
            return lock;
        }
        let lock = Arc::new(tokio::sync::Mutex::new(()));
        *entry = Arc::downgrade(&lock);
        lock
    }

    pub(crate) fn account(&self) -> &Account {
        &self.account
    }

    pub(crate) fn lifetime(&self) -> CancellationToken {
        self.end.child_token()
    }

    pub(crate) async fn dispatch<T, F>(
        &self,
        send: impl FnOnce(SessionToken) -> F,
    ) -> Result<T, TransportError>
    where
        F: Future<Output = Result<T, TransportError>>,
    {
        let guard = self.token.read().await;
        let token = guard.as_ref().ok_or(TransportError::SessionUnavailable)?;
        // Retirement cancels the exchange and waits for this read guard before returning.
        tokio::select! {
            biased;
            _ = self.end.cancelled() => Err(TransportError::SessionUnavailable),
            result = async { send(token.clone()).await } => result,
        }
    }
}

/// Native state for one application. Each installation serializes lifecycle changes and restoration.
/// Requests on an active account use only that session's in-memory generation.
#[derive(Clone)]
pub struct AccountSessions(Arc<SessionState>);

struct SessionState {
    entries: Mutex<HashMap<Account, Arc<AccountSession>>>,
    changes: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    open_store: Box<dyn Fn() -> Result<Box<dyn CredentialStore>, CredentialError> + Send + Sync>,
}

impl SessionState {
    fn lifecycle_lock(&self, installation: String) -> Arc<Mutex<()>> {
        let mut changes = self.changes.lock().unwrap();
        changes.retain(|_, lock| lock.strong_count() > 0);
        let entry = changes.entry(installation).or_default();
        if let Some(lock) = entry.upgrade() {
            return lock;
        }
        let lock = Arc::new(Mutex::new(()));
        *entry = Arc::downgrade(&lock);
        lock
    }

    fn active(&self, account: &Account) -> Option<Arc<AccountSession>> {
        self.entries.lock().unwrap().get(account).cloned()
    }

    // Called on a blocking worker under the lifecycle lock, after a confirmed storage operation.
    fn replace(&self, account: Account, next: Option<Arc<AccountSession>>) {
        let previous = {
            let mut entries = self.entries.lock().unwrap();
            let previous = match next {
                Some(session) => entries.insert(account, session),
                None => entries.remove(&account),
            };
            if let Some(session) = &previous {
                session.end.cancel();
            }
            previous
        };
        if let Some(session) = previous {
            session.token.blocking_write().take();
        }
    }
}

impl AccountSession {
    fn new(account: Account, token: SessionToken) -> Arc<Self> {
        Arc::new(Self {
            account,
            profile_writes: Default::default(),
            emoji: Default::default(),
            representation_transfers: Mutex::default(),
            file_observations: Default::default(),
            image_deliveries: Default::default(),
            history_generation: token.history_generation,
            token: RwLock::new(Some(token)),
            end: CancellationToken::new(),
        })
    }
}

impl AccountSessions {
    pub fn for_application(application_id: String) -> Self {
        Self::with_store(move || crate::credentials::for_application(&application_id))
    }

    pub(crate) fn with_store(
        open_store: impl Fn() -> Result<Box<dyn CredentialStore>, CredentialError>
        + Send
        + Sync
        + 'static,
    ) -> Self {
        Self(Arc::new(SessionState {
            entries: Mutex::new(HashMap::new()),
            changes: Mutex::default(),
            open_store: Box::new(open_store),
        }))
    }

    async fn change<T: Send + 'static, E: From<CredentialError> + Send + 'static>(
        &self,
        installation: String,
        action: impl FnOnce(&SessionState) -> Result<T, E> + Send + 'static,
    ) -> Result<T, E> {
        let state = self.0.clone();
        // Dropping the IPC waiter cannot interrupt a committed change before retirement.
        tauri::async_runtime::spawn_blocking(move || {
            let lock = state.lifecycle_lock(installation);
            let _guard = lock.lock().unwrap();
            action(&state)
        })
        .await
        .map_err(|_| CredentialError::StorageUnavailable)?
    }

    /// Accept only the result of a verified native login. No renderer command takes a token.
    pub async fn activate(
        &self,
        base: &str,
        user_id: &str,
        raw: &str,
    ) -> Result<(), TransportError> {
        self.activate_verified(
            Account::new(base, user_id)?,
            SessionToken::new(raw)?,
            crate::credentials::LoginHistory::KEEP,
        )
        .await
        .map_err(Into::into)
    }

    pub(crate) async fn activate_verified(
        &self,
        account: Account,
        mut token: SessionToken,
        history: crate::credentials::LoginHistory,
    ) -> Result<(), CredentialError> {
        self.change(account.installation().to_owned(), move |state| {
            let store = (state.open_store)()?;
            token.history_generation = store.persist(&account, &token, history)?;
            let next = AccountSession::new(account.clone(), token);
            state.replace(account, Some(next));
            Ok(())
        })
        .await
    }

    pub(crate) async fn open_history(
        &self,
        session: Arc<AccountSession>,
    ) -> Result<crate::history::AccountHistory, TransportError> {
        self.change(session.account.installation().to_owned(), move |state| {
            if !state
                .active(&session.account)
                .is_some_and(|current| Arc::ptr_eq(&current, &session))
            {
                return Err(TransportError::SessionUnavailable);
            }
            let history = {
                let guard = session.token.blocking_read();
                let token = guard.as_ref().ok_or(TransportError::SessionUnavailable)?;
                (state.open_store)()?.open_history(&session.account, token)
            };
            match history {
                Err(
                    CredentialError::SessionUnavailable
                    | CredentialError::InstallationAccountConflict,
                ) => {
                    // This handle no longer owns the stored login, even if the user was replaced.
                    state.replace(session.account.clone(), None);
                    Err(TransportError::SessionUnavailable)
                }
                result => Ok(result?),
            }
        })
        .await
    }

    pub async fn forget(&self, base: &str, user_id: &str) -> Result<(), TransportError> {
        let account = Account::new(base, user_id)?;
        self.change(account.installation().to_owned(), move |state| {
            (state.open_store)()?.remove(&account)?;
            state.replace(account, None);
            Ok(())
        })
        .await
    }

    pub(crate) async fn has_retired_cleanup(
        &self,
        session: Arc<AccountSession>,
    ) -> Result<bool, TransportError> {
        let Some(generation) = session.history_generation else {
            return Ok(false);
        };
        self.change(session.account.installation().to_owned(), move |state| {
            if state.active(&session.account).is_some() {
                return Ok(false);
            }
            Ok((state.open_store)()?.has_retired_cleanup(&session.account, generation)?)
        })
        .await
    }

    pub(crate) async fn forget_current(
        &self,
        session: Arc<AccountSession>,
    ) -> Result<Removal, TransportError> {
        self.change(session.account.installation().to_owned(), move |state| {
            let account = &session.account;
            let active = state.active(account);
            if active.is_none()
                && let Some(generation) = session.history_generation
            {
                // A failed history open may already have cleared this connection's bearer token.
                return Ok((state.open_store)()?.remove_retired(account, generation)?);
            }
            if !active.is_some_and(|current| Arc::ptr_eq(&current, &session)) {
                return Ok(Removal::Superseded);
            }
            let result = {
                let guard = session.token.blocking_read();
                let token = guard.as_ref().ok_or(TransportError::SessionUnavailable)?;
                (state.open_store)()?.remove_matching(account, token)?
            };
            // A different process may have replaced the durable entry. Retire only our stale copy.
            state.replace(account.clone(), None);
            Ok(result)
        })
        .await
    }

    /// Return the locally restorable account without opening an HTTP connection.
    pub async fn current_account_id(&self, base: &str) -> Result<Option<String>, TransportError> {
        validate_installation(base)?;
        let base = base.to_owned();
        self.change(base.clone(), move |state| {
            Ok((state.open_store)()?.current_account_id(&base)?)
        })
        .await
    }

    pub async fn account_ids(&self, base: &str) -> Result<Vec<String>, TransportError> {
        validate_installation(base)?;
        let base = base.to_owned();
        self.change(base.clone(), move |state| {
            Ok((state.open_store)()?.account_ids(&base)?)
        })
        .await
    }

    pub(crate) async fn restore(
        &self,
        base: &str,
        user_id: &str,
    ) -> Result<Arc<AccountSession>, TransportError> {
        let account = Account::new(base, user_id)?;
        if let Some(session) = self.0.active(&account) {
            return Ok(session);
        }
        self.change(account.installation().to_owned(), move |state| {
            if let Some(session) = state.active(&account) {
                return Ok(session);
            }
            let token = (state.open_store)()?
                .read(&account)?
                .ok_or(TransportError::SessionUnavailable)?;
            let session = AccountSession::new(account.clone(), token);
            state.replace(account, Some(session.clone()));
            Ok(session)
        })
        .await
    }
}

#[cfg(any(
    test,
    feature = "webview-check",
    all(feature = "native-http-check", target_os = "android")
))]
pub(crate) mod fixture;

#[cfg(test)]
mod tests;
