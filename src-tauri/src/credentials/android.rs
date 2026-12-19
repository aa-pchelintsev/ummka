//! Android Keystore protects the key. SQLite commits the encrypted value and its account together.
mod keystore;
pub(crate) mod push;
pub(super) use keystore::revoke_viewers;

use super::{CredentialError, CredentialStore, Removal};
use crate::history::AccountHistory;
use crate::rest::is_mattermost_id;
use crate::sessions::{Account, SessionToken, validate_installation};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use std::path::{Path, PathBuf};

pub struct AndroidCredentialStore {
    path: PathBuf,
    cache: PathBuf,
}

impl From<rusqlite::Error> for CredentialError {
    fn from(_: rusqlite::Error) -> Self {
        Self::StorageUnavailable
    }
}

impl AndroidCredentialStore {
    pub fn for_app() -> Result<Self, CredentialError> {
        Ok(Self {
            path: keystore::database_path()?.into(),
            cache: keystore::cache_path()?.into(),
        })
    }

    #[cfg(feature = "native-http-check")]
    pub(crate) fn at_path(path: PathBuf) -> Self {
        Self {
            cache: path.with_extension("cache"),
            path,
        }
    }

    fn private_root(&self) -> Result<&Path, CredentialError> {
        self.path
            .parent()
            .ok_or(CredentialError::StorageUnavailable)
    }

    fn stored_ids(db: &Connection, installation: &str) -> Result<Vec<String>, CredentialError> {
        let mut statement =
            db.prepare("SELECT user_id FROM sessions WHERE installation=?1 ORDER BY user_id")?;
        let ids = statement
            .query_map([installation], |row| row.get(0))?
            .collect::<rusqlite::Result<Vec<String>>>()?;
        if ids.iter().any(|id| !is_mattermost_id(id)) {
            return Err(CredentialError::InvalidEntry);
        }
        Ok(ids)
    }

    fn read_token(
        db: &Connection,
        account: &Account,
    ) -> Result<Option<SessionToken>, CredentialError> {
        let value: Option<Vec<u8>> = db
            .query_row(
                "SELECT sealed FROM sessions WHERE installation=?1 AND user_id=?2",
                [account.installation(), account.user_id()],
                |row| row.get(0),
            )
            .optional()?;
        let Some(value) = value else { return Ok(None) };
        let token = keystore::open(&associated_data(account), &value)?
            .ok_or(CredentialError::InvalidEntry)?;
        let token = std::str::from_utf8(&token).map_err(|_| CredentialError::InvalidEntry)?;
        SessionToken::new(token)
            .map(Some)
            .map_err(|_| CredentialError::InvalidEntry)
    }

    fn remove_entry(
        &self,
        account: &Account,
        expected: Option<&SessionToken>,
    ) -> Result<Removal, CredentialError> {
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let present: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE installation=?1 AND user_id=?2)",
            [account.installation(), account.user_id()],
            |row| row.get(0),
        )?;
        if !present {
            return Ok(
                if expected.is_some() && !Self::stored_ids(&tx, account.installation())?.is_empty()
                {
                    Removal::Superseded
                } else {
                    Removal::Removed
                },
            );
        }
        if let Some(expected) = expected
            && Self::read_token(&tx, account)?
                .is_none_or(|current| current.secret() != expected.secret())
        {
            return Ok(Removal::Superseded);
        }
        let state = push::registration(&tx, account)?;
        let login = if state.needs_delete() {
            Self::read_token(&tx, account).ok().flatten()
        } else {
            None
        };
        super::files::remove(self.private_root()?, &self.cache, account)?;
        tx.execute(
            "DELETE FROM sessions WHERE installation=?1 AND user_id=?2",
            [account.installation(), account.user_id()],
        )?;
        tx.commit()?;
        push::retire(state.id, login.map(|token| (account.clone(), token)));
        Ok(Removal::Removed)
    }

    fn save_login(
        &self,
        db: &mut Connection,
        account: &Account,
        token: &SessionToken,
        same_session: bool,
    ) -> Result<(), CredentialError> {
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let ids = Self::stored_ids(&tx, account.installation())?;
        super::allow_account(account, &ids)?;
        super::files::prepare_login(self.private_root()?, &self.cache, account, !ids.is_empty())?;
        let empty = tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM sessions)", [], |r| {
            r.get(0)
        })?;
        let previous = push::registration(&tx, account)?;
        let sealed = keystore::seal(&associated_data(account), token.secret(), empty)?;
        tx.execute(
            "INSERT INTO sessions (installation, user_id, sealed) VALUES (?1, ?2, ?3)
                    ON CONFLICT(installation, user_id) DO UPDATE SET sealed=excluded.sealed,
                    push_id=CASE WHEN ?4 THEN sessions.push_id END,
                    push_pending=CASE WHEN ?4 THEN sessions.push_pending ELSE 0 END",
            params![
                account.installation(),
                account.user_id(),
                sealed,
                same_session
            ],
        )?;
        tx.commit()?;
        if !same_session {
            push::retire(previous.id, None);
        }
        Ok(())
    }

    fn connect(&self) -> Result<Connection, CredentialError> {
        let mut db = Connection::open(&self.path)?;
        db.pragma_update(None, "foreign_keys", true)?;
        let version = |db: &Connection| {
            db.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))
        };
        if version(&db)? == 0 {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            // Another process can finish creating the database while we wait for the writer lock.
            if version(&tx)? == 0 {
                let occupied: bool =
                    tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema)", [], |row| {
                        row.get(0)
                    })?;
                if occupied {
                    return Err(CredentialError::InvalidEntry);
                }
                tx.execute_batch(
                    "CREATE TABLE sessions (
                    installation TEXT NOT NULL, user_id TEXT NOT NULL, sealed BLOB NOT NULL,
                    PRIMARY KEY (installation, user_id)
                ) STRICT;
                PRAGMA user_version = 1;",
                )?;
            }
            tx.commit()?;
        }
        if version(&db)? == 1 {
            crate::mobile_push::migrate(&mut db)?;
        }
        if version(&db)? != 2 {
            return Err(CredentialError::InvalidEntry);
        }
        Ok(db)
    }
}

fn associated_data(account: &Account) -> Vec<u8> {
    [
        account.installation().as_bytes(),
        &[0],
        account.user_id().as_bytes(),
    ]
    .concat()
}

impl CredentialStore for AndroidCredentialStore {
    fn persist(
        &self,
        account: &Account,
        token: &SessionToken,
        _history: super::LoginHistory,
    ) -> Result<Option<[u8; 16]>, CredentialError> {
        // A worker already visiting another installation must never see the
        // new credential until the old session's bounded DELETE has finished.
        let lock = push::sync_lock(account.installation());
        let guard = lock.blocking_read();
        let mut db = self.connect()?;
        let mut same_session = false;
        let mut deferred = None;
        if push::registration(&db, account)?.needs_delete()
            && let Ok(Some(old)) = Self::read_token(&db, account)
        {
            same_session = old.secret() == token.secret();
            if !same_session {
                // Only remove a still-saved login if Android accepted durable
                // recovery. On refusal, wait until the replacement commits.
                if push::retry() {
                    push::remove_previous(account, &old);
                } else {
                    deferred = Some(old);
                }
            }
        }
        let saved = self.save_login(&mut db, account, token, same_session);
        if saved.is_ok()
            && let Some(old) = deferred
        {
            push::remove_previous(account, &old);
        }
        drop(guard);
        // A failed transaction can leave the original login signed in after
        // its remote registration was removed. Reconcile whichever row won.
        push::retry();
        saved.map(|()| None)
    }

    fn open_history(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<AccountHistory, CredentialError> {
        let mut db = self.connect()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        super::allow_account(account, &Self::stored_ids(&tx, account.installation())?)?;
        let history = super::bind_history(
            self.private_root()?,
            &self.cache,
            account,
            expected,
            Self::read_token(&tx, account)?,
        )?;
        tx.commit()?;
        Ok(history)
    }

    fn read(&self, account: &Account) -> Result<Option<SessionToken>, CredentialError> {
        Self::read_token(&self.connect()?, account)
    }

    fn account_ids(&self, installation: &str) -> Result<Vec<String>, CredentialError> {
        validate_installation(installation).map_err(|_| CredentialError::InvalidInstallation)?;
        Self::stored_ids(&self.connect()?, installation)
    }

    fn remove(&self, account: &Account) -> Result<(), CredentialError> {
        self.remove_entry(account, None).map(|_| ())
    }

    fn remove_matching(
        &self,
        account: &Account,
        expected: &SessionToken,
    ) -> Result<Removal, CredentialError> {
        self.remove_entry(account, Some(expected))
    }
}

#[cfg(feature = "native-http-check")]
pub(crate) mod checks;
