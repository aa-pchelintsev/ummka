//! Runs only in the disposable release instrumentation APK.
use super::{AndroidCredentialStore, CredentialError, CredentialStore, Removal};
use crate::rest::TransportError;
use crate::sessions::{Account, AccountSessions, SessionToken};
use jni::errors::ThrowRuntimeExAndDefault;
use jni::objects::{JObject, JString};
use rusqlite::Connection;
use std::error::Error;

const BASE: &str = "https://vault.example.test/Team";
const PEER: &str = "https://vault.example.test/peers";
const RACE: &str = "https://vault.example.test/race";
const NEIGHBOR: &str = "https://vault.example.test/team";
const FIRST: &str = "Abc01234567890123456789012";
const SECOND: &str = "abc01234567890123456789012";

pub(crate) fn reject_commits(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch("CREATE TABLE fixture_parent (id INTEGER PRIMARY KEY);
        CREATE TABLE fixture_child (id INTEGER REFERENCES fixture_parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER fixture_refuse_update AFTER UPDATE ON sessions
          BEGIN INSERT INTO fixture_child VALUES (1); END;
        CREATE TRIGGER fixture_refuse_delete AFTER DELETE ON sessions
          BEGIN INSERT INTO fixture_child VALUES (1); END;")
}

pub(crate) fn allow_commits(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "DROP TRIGGER fixture_refuse_delete; DROP TRIGGER fixture_refuse_update;
        DROP TABLE fixture_child; DROP TABLE fixture_parent;",
    )
}

#[cfg(feature = "webview-check")]
pub(crate) fn reject_webview_account_removal(port: u16) -> Result<(), CredentialError> {
    let db = AndroidCredentialStore::for_app()?.connect()?;
    db.execute_batch(&format!(
        "CREATE TABLE webview_parent (id INTEGER PRIMARY KEY);
        CREATE TABLE webview_child (id INTEGER REFERENCES webview_parent(id) DEFERRABLE INITIALLY DEFERRED);
        CREATE TRIGGER webview_refuse_delete AFTER DELETE ON sessions
          WHEN OLD.installation = 'https://127.0.0.1:{port}/vault-refusal' AND OLD.user_id = '{FIRST}'
          BEGIN INSERT INTO webview_child VALUES (1); END;"
    ))?;
    Ok(())
}

fn run(phase: &str) -> Result<(), Box<dyn Error>> {
    let store = AndroidCredentialStore::for_app()?;
    if let Some((step, port)) = phase.split_once(':') {
        let base = format!("https://127.0.0.1:{}", port.parse::<u16>()?);
        let control = |action: &str| -> Result<(), Box<dyn Error>> {
            let client = crate::native_http::NativeHttp::new()?;
            let mut request = reqwest::Request::new(
                reqwest::Method::GET,
                format!("{base}/push-check/{action}").parse()?,
            );
            *request.timeout_mut() = Some(std::time::Duration::from_secs(5));
            let response = tauri::async_runtime::block_on(client.send(request))?;
            assert_eq!(response.status(), reqwest::StatusCode::NO_CONTENT);
            Ok(())
        };
        if matches!(step, "rollback" | "refusal") {
            let login = Account::new(&format!("{base}/north"), FIRST)?;
            let db = store.connect()?;
            reject_commits(&db)?;
            let result = store.save(&login, &SessionToken::new("next-login")?);
            allow_commits(&db)?;
            assert!(result.is_err());
            control(if step == "refusal" {
                "bound"
            } else {
                "deleted"
            })?;
            assert!(
                store
                    .read(&login)?
                    .is_some_and(|token| token.secret() == b"north")
            );
            return Ok(());
        }
        if matches!(
            step,
            "held" | "release" | "deleted" | "reject-probe" | "allow-probe" | "bound" | "enable"
        ) {
            return control(step);
        }
        if matches!(step, "replace" | "original") {
            let login = Account::new(&format!("{base}/south"), FIRST)?;
            let session = if step == "replace" {
                "replacement"
            } else {
                "south"
            };
            store.save(&login, &SessionToken::new(session)?)?;
            return Ok(());
        }
        if step == "interrupted" {
            // Simulate process death at the commit boundary, before retire().
            assert_eq!(
                store.connect()?.execute(
                    "DELETE FROM sessions WHERE installation=?1",
                    [format!("{base}/north")]
                )?,
                1
            );
            return Ok(());
        }
        if step == "marker" {
            let stopped = std::cell::Cell::new(false);
            let http = crate::native_http::NativeHttp::new()?;
            let login = Account::new(&format!("{base}/north"), FIRST)?;
            let session = SessionToken::new("north")?;
            let result = tauri::async_runtime::block_on(crate::mobile_push::update_if(
                &http,
                &login,
                &session,
                Some("cancelled"),
                Some(|| {
                    stopped.set(true);
                    true
                }),
                || stopped.get(),
            ));
            assert!(stopped.get() && result.is_err());
            return Ok(());
        }
        if matches!(step, "logout" | "cleanup") {
            let sessions = AccountSessions::for_application(String::new());
            tauri::async_runtime::block_on(async {
                // Simulate a stalled sync while logging out on a different installation.
                let _south = super::push::sync_lock(&format!("{base}/south"))
                    .write_owned()
                    .await;
                let connection = crate::rest::RestConnection::new(&format!("{base}/north"))?
                    .for_account(&sessions, FIRST)
                    .await?;
                if step == "cleanup" {
                    // Hold the local write past the logout deadline. The server
                    // accepts DELETE but refuses logout, so the login survives.
                    let db = store.connect().unwrap();
                    db.execute_batch("BEGIN IMMEDIATE").unwrap();
                    assert_eq!(
                        connection.sign_out(&sessions).await?,
                        crate::authentication::SignOut::Unconfirmed
                    );
                    let north = format!("{base}/north");
                    assert!(super::push::try_sync(&north).is_none());
                    db.execute_batch("ROLLBACK").unwrap();
                    let _ready = tokio::time::timeout(
                        std::time::Duration::from_secs(5),
                        super::push::sync_lock(&north).write_owned(),
                    )
                    .await
                    .unwrap();
                } else {
                    assert_eq!(
                        connection.sign_out(&sessions).await?,
                        crate::authentication::SignOut::SignedOut
                    );
                }
                Ok::<(), TransportError>(())
            })?;
            return Ok(());
        }
        if step == "stale" {
            let login = Account::new(&format!("{base}/north"), FIRST)?;
            let previous = SessionToken::new("north")?;
            let (snapshot, _) = super::push::cards(&login, &previous, None, &[])?;
            use crate::registry::{InstallationRegistry, RegistryError};
            let path = store.path.with_extension("push-selection");
            let registry = InstallationRegistry::open(&path)?;
            let south = format!("{base}/south");
            registry.connect(&south)?;
            registry.remember(login.installation())?;
            let select = || super::push::select(&registry, login.installation(), FIRST, &snapshot);
            select()?;
            assert_eq!(
                InstallationRegistry::read_selection(&path)?
                    .selected
                    .as_deref(),
                Some(login.installation())
            );
            registry.select(&south)?;
            let replacement = SessionToken::new("next-login")?;
            store.save(&login, &replacement)?;
            // The new login has not registered. Only the first session can retire its row.
            control("deleted")?;
            store.connect()?.execute(
                "UPDATE sessions SET push_id=?1 WHERE installation=?2",
                [&"f".repeat(64), login.installation()],
            )?;
            assert_eq!(select(), Err(RegistryError::UnknownInstallation));
            assert_eq!(
                InstallationRegistry::read_selection(&path)?.selected,
                Some(south)
            );
            drop(registry);
            std::fs::remove_file(path)?;
            let remove = ["p".repeat(26)];
            assert!(super::push::cards(&login, &previous, Some(&snapshot), &remove).is_err());
            assert!(super::push::cards(&login, &replacement, Some(&snapshot), &remove).is_err());
            store.save(&login, &previous)?;
            return Ok(());
        }
        for name in ["north", "south"] {
            let login = Account::new(&format!("{base}/{name}"), FIRST)?;
            match step {
                "push" => {
                    store.save(&login, &SessionToken::new(name)?)?;
                }
                "restore" => {
                    if name == "north" {
                        store.save(&login, &SessionToken::new(name)?)?;
                    }
                }
                "unpush" => store.remove(&login)?,
                _ => return Err("unknown push fixture phase".into()),
            }
        }
        return Ok(());
    }
    let first = Account::new(BASE, FIRST)?;
    let second = Account::new(PEER, SECOND)?;
    let neighbor = Account::new(NEIGHBOR, FIRST)?;
    let old = SessionToken::new("fixture-original-credential")?;
    let updated = SessionToken::new("fixture-rotated-credential")?;
    let peer = SessionToken::new("fixture-peer-credential")?;
    let verify = |a: &Account, token: &SessionToken| -> Result<(), CredentialError> {
        let loaded = store.read(a)?.ok_or(CredentialError::InvalidEntry)?;
        assert!(
            loaded.secret() == token.secret(),
            "wrong fixture credential"
        );
        Ok(())
    };
    let ciphertext = |db: &Connection| -> rusqlite::Result<Vec<u8>> {
        db.query_row(
            "SELECT sealed FROM sessions WHERE installation=?1 AND user_id=?2",
            [BASE, FIRST],
            |r| r.get(0),
        )
    };
    match phase {
        "seed" => {
            assert!(store.account_ids(BASE)?.is_empty());
            assert!(store.read(&first)?.is_none());
            store.remove(&first)?;
            store.save(&first, &old)?;
            assert_eq!(
                store.save(&Account::new(BASE, SECOND)?, &peer),
                Err(CredentialError::InstallationAccountConflict)
            );
            store.save(&second, &peer)?;
            store.save(&neighbor, &peer)?;
            independent_cold_restores()?;
            racing_writers(&store)?;
        }
        "reject" => {
            assert_eq!(store.account_ids(BASE)?, [FIRST]);
            assert_eq!(store.account_ids(PEER)?, [SECOND]);
            let winners = store.account_ids(RACE)?;
            assert_eq!(winners.len(), 1);
            let winner = Account::new(RACE, &winners[0])?;
            verify(&winner, &SessionToken::new(winner.user_id())?)?;
            store.remove(&winner)?;
            legacy_accounts(&store)?;
            assert_eq!(store.account_ids(NEIGHBOR)?, [FIRST]);
            verify(&first, &old)?;
            let mut db = store.connect()?;
            let initial = ciphertext(&db)?;
            let sessions =
                AccountSessions::with_store(|| Ok(Box::new(AndroidCredentialStore::for_app()?)));
            let stale = tauri::async_runtime::block_on(sessions.restore(BASE, FIRST))?;
            store.save(&first, &updated)?;
            tauri::async_runtime::block_on(async {
                assert!(matches!(
                    sessions.open_history(stale.clone()).await,
                    Err(TransportError::SessionUnavailable)
                ));
                assert!(stale.lifetime().is_cancelled());
                let current = sessions.restore(BASE, FIRST).await?;
                assert!(
                    sessions
                        .open_history(current)
                        .await?
                        .read(|_| Ok(()))
                        .is_ok()
                );
                Ok::<(), TransportError>(())
            })?;
            let rotated = ciphertext(&db)?;
            assert_ne!(&initial[..12], &rotated[..12]);
            reject_commits(&db)?;
            // Both statements succeed before the deferred constraint rejects COMMIT.
            for sql in [
                "UPDATE sessions SET sealed=sealed WHERE installation=?1 AND user_id=?2",
                "DELETE FROM sessions WHERE installation=?1 AND user_id=?2",
            ] {
                let tx = db.transaction()?;
                assert_eq!(tx.execute(sql, [BASE, FIRST])?, 1);
                assert_eq!(
                    tx.commit().unwrap_err().sqlite_extended_error_code(),
                    Some(rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY)
                );
            }
            assert_eq!(
                store.save(&first, &old),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                store.remove(&first),
                Err(CredentialError::StorageUnavailable)
            );
            assert_eq!(
                store.remove_matching(&first, &updated),
                Err(CredentialError::StorageUnavailable)
            );
            verify(&first, &updated)?;
            allow_commits(&db)?;
            // Copy a valid envelope to a different account and to a case-distinct installation.
            for a in [&second, &neighbor] {
                db.execute(
                    "UPDATE sessions SET sealed=?1 WHERE installation=?2 AND user_id=?3",
                    rusqlite::params![rotated, a.installation(), a.user_id()],
                )?;
                assert!(matches!(store.read(a), Err(CredentialError::InvalidEntry)));
                store.save(a, &peer)?;
            }
            let parent = store.path.parent().ok_or("missing fixture directory")?;
            for file in std::fs::read_dir(parent)? {
                let file = file?;
                if file
                    .file_name()
                    .to_string_lossy()
                    .starts_with("account-sessions.sqlite")
                {
                    let bytes = std::fs::read(file.path())?;
                    for secret in [&old, &updated, &peer] {
                        assert!(
                            !bytes
                                .windows(secret.secret().len())
                                .any(|s| s == secret.secret()),
                            "plaintext fixture in database"
                        );
                    }
                }
            }
        }
        "remove" => {
            assert_eq!(store.remove_matching(&first, &old)?, Removal::Superseded);
            verify(&first, &updated)?;
            verify(&second, &peer)?;
            verify(&neighbor, &peer)?;
            assert_eq!(store.remove_matching(&first, &updated)?, Removal::Removed);
            assert_eq!(store.remove_matching(&first, &updated)?, Removal::Removed);
        }
        "confirm" => {
            assert!(store.read(&first)?.is_none());
            assert!(store.account_ids(BASE)?.is_empty());
            assert_eq!(store.account_ids(PEER)?, [SECOND]);
            let next = Account::new(BASE, SECOND)?;
            store.save(&next, &peer)?;
            verify(&next, &peer)?;
            let sessions =
                AccountSessions::with_store(|| Ok(Box::new(AndroidCredentialStore::for_app()?)));
            let stale = tauri::async_runtime::block_on(sessions.restore(BASE, SECOND))?;
            store.remove(&next)?;
            store.save(&first, &old)?;
            tauri::async_runtime::block_on(async {
                assert!(matches!(
                    sessions.open_history(stale.clone()).await,
                    Err(TransportError::SessionUnavailable)
                ));
                assert!(stale.lifetime().is_cancelled());
                assert_eq!(
                    sessions.current_account_id(BASE).await?.as_deref(),
                    Some(FIRST)
                );
                let current = sessions.restore(BASE, FIRST).await?;
                assert!(
                    sessions
                        .open_history(current)
                        .await?
                        .read(|_| Ok(()))
                        .is_ok()
                );
                Ok::<(), TransportError>(())
            })?;
            verify(&first, &old)?;
            store.remove(&first)?;
            verify(&second, &peer)?;
            verify(&neighbor, &peer)?;
        }
        "missing_key" => {
            assert!(matches!(
                store.read(&second),
                Err(CredentialError::StorageUnavailable)
            ));
            assert_eq!(
                store.save(&first, &old),
                Err(CredentialError::StorageUnavailable)
            );
            store.remove(&second)?;
            store.remove(&neighbor)?;
        }
        _ => return Err("unknown vault fixture phase".into()),
    }
    Ok(())
}

// Keep A inside the session lifecycle operation after it has read a real Keystore
// entry. B must restore its own credential and bind its own history before A resumes.
fn independent_cold_restores() -> Result<(), Box<dyn Error>> {
    use std::{sync::Mutex, time::Duration};
    use tokio::sync::oneshot;

    let (started, reading) = oneshot::channel();
    let (release, gate) = std::sync::mpsc::channel();
    let first_open = Mutex::new(Some((started, gate)));
    let sessions = AccountSessions::with_store(move || {
        let store = AndroidCredentialStore::for_app()?;
        let hold = first_open.lock().unwrap().take();
        if let Some((started, gate)) = hold {
            let account = Account::new(BASE, FIRST).map_err(|_| CredentialError::InvalidEntry)?;
            store.read(&account)?.ok_or(CredentialError::InvalidEntry)?;
            started
                .send(())
                .map_err(|_| CredentialError::StorageUnavailable)?;
            gate.recv_timeout(Duration::from_secs(30))
                .map_err(|_| CredentialError::StorageUnavailable)?;
        }
        Ok(Box::new(store))
    });
    tauri::async_runtime::block_on(async {
        let saved = tauri::async_runtime::spawn({
            let sessions = sessions.clone();
            async move { sessions.restore(BASE, FIRST).await }
        });
        reading.await?;
        let linked = tokio::time::timeout(Duration::from_secs(10), async {
            let id = sessions
                .current_account_id(PEER)
                .await?
                .ok_or("missing link account")?;
            if id != SECOND {
                return Err("wrong link account".into());
            }
            let account = sessions.restore(PEER, &id).await?;
            sessions.open_history(account).await?;
            Ok::<(), Box<dyn Error>>(())
        })
        .await;
        release.send(())?;
        saved.await??;
        linked??;
        Ok(())
    })
}

fn racing_writers(store: &AndroidCredentialStore) -> Result<(), Box<dyn Error>> {
    let barrier = std::sync::Barrier::new(2);
    let save = |id| {
        let independent = AndroidCredentialStore::at_path(store.path.clone());
        let account = Account::new(RACE, id).unwrap();
        let token = SessionToken::new(id).unwrap();
        barrier.wait();
        independent.save(&account, &token)
    };
    let (first, second) = std::thread::scope(|scope| {
        let first = scope.spawn(|| save(FIRST));
        let second = save(SECOND);
        (first.join().unwrap(), second)
    });
    let conflict = Err(CredentialError::InstallationAccountConflict);
    assert!(matches!((&first, &second), (Ok(None), e) | (e, Ok(None)) if e == &conflict));
    let winner = if first.is_ok() { FIRST } else { SECOND };
    assert_eq!(store.account_ids(RACE)?, [winner]);
    Ok(())
}

fn legacy_accounts(store: &AndroidCredentialStore) -> Result<(), Box<dyn Error>> {
    let base = "https://vault.example.test/legacy";
    let first = Account::new(base, FIRST)?;
    let peer = Account::new(base, SECOND)?;
    let old = SessionToken::new("legacy-original")?;
    let next = SessionToken::new("replacement")?;
    store.save(&first, &old)?;
    let db = store.connect()?;
    let sealed = super::keystore::seal(
        &super::associated_data(&peer),
        peer.user_id().as_bytes(),
        false,
    )?;
    db.execute(
        "INSERT INTO sessions (installation,user_id,sealed) VALUES (?1,?2,?3)",
        rusqlite::params![base, SECOND, sealed],
    )?;
    assert_eq!(
        store.save(&first, &next),
        Err(CredentialError::InstallationAccountConflict)
    );
    assert_eq!(store.account_ids(base)?, [FIRST, SECOND]);
    assert_eq!(store.read(&first)?.unwrap().secret(), old.secret());
    assert_eq!(store.read(&peer)?.unwrap().secret(), SECOND.as_bytes());
    // A valid envelope from the same installation still belongs to its original user.
    db.execute(
        "UPDATE sessions SET sealed=?1 WHERE installation=?2 AND user_id=?3",
        rusqlite::params![sealed, base, FIRST],
    )?;
    assert!(matches!(
        store.read(&first),
        Err(CredentialError::InvalidEntry)
    ));
    store.remove(&peer)?;
    store.save(&first, &next)?;
    db.execute(
        "INSERT INTO sessions (installation,user_id,sealed) VALUES (?1,'malformed',?2)",
        rusqlite::params![base, sealed],
    )?;
    assert_eq!(store.save(&first, &old), Err(CredentialError::InvalidEntry));
    db.execute(
        "DELETE FROM sessions WHERE installation=?1 AND user_id='malformed'",
        [base],
    )?;
    assert_eq!(store.read(&first)?.unwrap().secret(), next.secret());
    store.remove(&first)?;
    Ok(())
}

#[jni::jni_mangle("muxx.ummka.HttpCheckInstrumentation")]
pub fn check_vault<'local>(
    mut env: jni::EnvUnowned<'local>,
    _: JObject<'local>,
    phase: JString<'local>,
) {
    env.with_env(|env| {
        if run(&phase.try_to_string(env)?).is_err() {
            env.throw_new(
                jni::jni_str!("java/lang/AssertionError"),
                jni::jni_str!("native credential check failed"),
            )?;
        }
        Ok::<(), jni::errors::Error>(())
    })
    .resolve::<ThrowRuntimeExAndDefault>();
}
