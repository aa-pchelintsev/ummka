//! The plugin has its own authenticated endpoint outside Mattermost REST v4.
#[cfg(target_os = "android")]
use crate::native_http::NativeHttp;
use crate::sessions::{Account, SessionToken};
use reqwest::{Method, Request, StatusCode, Url, header};
use rusqlite::{Connection, TransactionBehavior, params};
use std::time::Duration;

pub(crate) fn migrate(db: &mut Connection) -> rusqlite::Result<()> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if tx.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))? == 1 {
        tx.execute_batch(
            "ALTER TABLE sessions ADD COLUMN push_id TEXT;
             ALTER TABLE sessions ADD COLUMN push_pending INTEGER NOT NULL DEFAULT 0;
             CREATE UNIQUE INDEX push_owner ON sessions(push_id) WHERE push_id IS NOT NULL;
             PRAGMA user_version = 2;",
        )?;
    }
    tx.commit()
}

pub(crate) fn valid_registration(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}

// The encrypted record has a fresh nonce on every sign-in, even for the same account.
// Persist uncertainty before the first PUT. A process death or lost response
// must not look like a login that has never contacted the plugin.
pub(crate) fn begin(db: &Connection, account: &Account, sealed: &[u8]) -> rusqlite::Result<bool> {
    Ok(db.execute(
        "UPDATE sessions SET push_pending=1 WHERE installation=?1 AND user_id=?2 AND sealed=?3",
        params![account.installation(), account.user_id(), sealed],
    )? == 1)
}

pub(crate) fn record(
    db: &Connection,
    account: &Account,
    sealed: &[u8],
    id: Option<&str>,
) -> rusqlite::Result<bool> {
    Ok(db.execute(
        "UPDATE sessions SET push_id=?1,push_pending=0 WHERE installation=?2 AND user_id=?3 AND sealed=?4",
        params![id, account.installation(), account.user_id(), sealed],
    )? == 1)
}

fn probe(account: &Account, session: &SessionToken) -> Result<Request, ()> {
    let url = Url::parse(&format!(
        "{}/plugins/app.ummka.push/v1/device",
        account.installation()
    ))
    .map_err(|_| ())?;
    let mut request = Request::new(Method::GET, url);
    *request.timeout_mut() = Some(Duration::from_secs(8));
    session.authorize(&mut request);
    Ok(request)
}

fn mutation(
    mut request: Request,
    token: Option<&str>,
    headers: &header::HeaderMap,
) -> Result<Request, ()> {
    let mut values = headers.get_all(header::ETAG).iter();
    let tag = values.next().ok_or(())?;
    let value = tag.to_str().map_err(|_| ())?;
    let inner = value
        .strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .ok_or(())?;
    if values.next().is_some() || !valid_registration(inner) {
        return Err(());
    }
    request.headers_mut().insert(header::IF_MATCH, tag.clone());
    if let Some(token) = token {
        *request.method_mut() = Method::PUT;
        let body = serde_json::json!({"platform":"android","token":token});
        request.headers_mut().insert(
            header::CONTENT_TYPE,
            header::HeaderValue::from_static("application/json"),
        );
        *request.body_mut() = Some(body.to_string().into());
    } else {
        *request.method_mut() = Method::DELETE;
    }
    Ok(request)
}

#[cfg(target_os = "android")]
pub(crate) async fn remove(
    http: &NativeHttp,
    account: &Account,
    session: &SessionToken,
) -> Result<Option<String>, ()> {
    update_if(http, account, session, None, None::<fn() -> bool>, || false).await
}

// The installation lock covers the probe and mutation. A stopped job must not
// turn a completed GET into a write. Never rebase a stale PUT on a newer tag.
#[cfg(target_os = "android")]
pub(crate) async fn update_if(
    http: &NativeHttp,
    account: &Account,
    session: &SessionToken,
    token: Option<&str>,
    first_put: Option<impl Fn() -> bool>,
    mut stopped: impl FnMut() -> bool,
) -> Result<Option<String>, ()> {
    tokio::time::timeout(Duration::from_secs(8), async {
        for _ in 0..3 {
            if stopped() {
                return Err(());
            }
            let current = http.send(probe(account, session)?).await.map_err(|_| ())?;
            if current.status() != StatusCode::NO_CONTENT {
                return discovery(current.status(), first_put.is_some());
            }
            let change = mutation(probe(account, session)?, token, current.headers())?;
            if stopped()
                || first_put
                    .as_ref()
                    .is_some_and(|begin| !begin() || stopped())
            {
                return Err(());
            }
            let response = http.send(change).await.map_err(|_| ())?;
            // Another device or the old PUT can win between GET and DELETE.
            // Only a still-current removal may repeat under this lock.
            if response.status() == StatusCode::PRECONDITION_FAILED && token.is_none() {
                continue;
            }
            return registration(response.status(), response.headers(), token.is_some());
        }
        Err(())
    })
    .await
    .map_err(|_| ())?
}

// An unsupported plugin ends discovery for a fresh registration. It is not
// evidence that an existing binding has been removed.
fn discovery(status: StatusCode, first_put: bool) -> Result<Option<String>, ()> {
    match status {
        StatusCode::NOT_FOUND
        | StatusCode::UNAUTHORIZED
        | StatusCode::FORBIDDEN
        | StatusCode::METHOD_NOT_ALLOWED
            if first_put =>
        {
            Ok(None)
        }
        _ => Err(()),
    }
}

fn registration(
    status: StatusCode,
    headers: &header::HeaderMap,
    put: bool,
) -> Result<Option<String>, ()> {
    match status {
        StatusCode::NO_CONTENT if !put => Ok(None),
        StatusCode::NO_CONTENT => headers
            .get("ummka-push-registration")
            .and_then(|v| v.to_str().ok())
            .filter(|id| valid_registration(id))
            .map(|id| Some(id.to_owned()))
            .ok_or(()),
        _ => Err(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn account() -> Account {
        Account::new("https://chat.example.org/mm", "a1234567890123456789012345").unwrap()
    }
    #[test]
    fn only_the_plugin_receives_the_android_token() {
        let login = SessionToken::new("login").unwrap();
        let get = probe(&account(), &login).unwrap();
        assert_eq!(get.method(), Method::GET);
        assert!(get.body().is_none());
        let mut headers = header::HeaderMap::new();
        let tag = format!("\"{}\"", "a".repeat(64));
        headers.insert(header::ETAG, tag.parse().unwrap());
        let put = mutation(get, Some("install:1"), &headers).unwrap();
        assert_eq!(put.headers()[header::IF_MATCH], tag);
        assert_eq!(put.method(), Method::PUT);
        assert_eq!(
            put.url().as_str(),
            "https://chat.example.org/mm/plugins/app.ummka.push/v1/device"
        );
        assert_eq!(put.headers()[header::AUTHORIZATION], "Bearer login");
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(put.body().unwrap().as_bytes().unwrap())
                .unwrap(),
            serde_json::json!({"platform":"android","token":"install:1"})
        );
        let delete = mutation(probe(&account(), &login).unwrap(), None, &headers).unwrap();
        assert_eq!(delete.headers()[header::IF_MATCH], tag);
        assert_eq!(delete.method(), Method::DELETE);
        assert!(delete.body().is_none());
        assert_eq!(delete.url(), put.url());
        assert!(valid_registration(&"a".repeat(64)));
        for invalid in ["A".repeat(64), "1".repeat(63), "g".repeat(64)] {
            assert!(!valid_registration(&invalid));
        }
    }

    #[test]
    fn refuses_unconditional_or_ambiguous_writes() {
        let session = SessionToken::new("login").unwrap();
        let mut headers = header::HeaderMap::new();
        let attempt = |h: &header::HeaderMap| {
            mutation(probe(&account(), &session).unwrap(), Some("token"), h)
        };
        assert!(attempt(&headers).is_err());
        let tag = format!("\"{}\"", "c".repeat(64));
        for bad in ["*".to_owned(), format!("W/{tag}"), "f".repeat(64)] {
            headers.insert(header::ETAG, bad.parse().unwrap());
            assert!(attempt(&headers).is_err());
        }
        headers.insert(header::ETAG, tag.parse().unwrap());
        headers.append(header::ETAG, tag.parse().unwrap());
        assert!(attempt(&headers).is_err());
    }

    #[test]
    fn missing_plugins_are_terminal_but_temporary_errors_retry() {
        let mut headers = header::HeaderMap::new();
        assert_eq!(discovery(StatusCode::NOT_FOUND, true), Ok(None));
        for status in [
            StatusCode::NOT_FOUND,
            StatusCode::UNAUTHORIZED,
            StatusCode::FORBIDDEN,
            StatusCode::METHOD_NOT_ALLOWED,
        ] {
            assert_eq!(discovery(status, false), Err(()));
            assert_eq!(registration(status, &headers, true), Err(()));
            assert_eq!(registration(status, &headers, false), Err(()));
        }
        assert_eq!(
            registration(StatusCode::SERVICE_UNAVAILABLE, &headers, true),
            Err(())
        );
        assert_eq!(
            registration(StatusCode::NO_CONTENT, &headers, true),
            Err(())
        );
        assert_eq!(
            registration(StatusCode::NO_CONTENT, &headers, false),
            Ok(None)
        );
        let id = "f".repeat(64);
        headers.insert("ummka-push-registration", id.parse().unwrap());
        assert_eq!(
            registration(StatusCode::NO_CONTENT, &headers, true),
            Ok(Some(id))
        );
    }

    #[test]
    fn upgrades_populated_sessions_and_rejects_late_answers() {
        let a = account();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("sessions.sqlite");
        let mut db = Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE sessions(installation TEXT NOT NULL,user_id TEXT NOT NULL,sealed BLOB NOT NULL,PRIMARY KEY(installation,user_id)) STRICT;PRAGMA user_version=1;").unwrap();
        db.execute(
            "INSERT INTO sessions VALUES(?1,?2,X'01')",
            params![a.installation(), a.user_id()],
        )
        .unwrap();
        db.execute_batch("CREATE INDEX push_owner ON sessions(user_id);")
            .unwrap();
        assert!(migrate(&mut db).is_err());
        drop(db);
        let mut db = Connection::open(&file).unwrap();
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        db.execute_batch("DROP INDEX push_owner;").unwrap();
        migrate(&mut db).unwrap();
        drop(db);
        let mut db = Connection::open(&file).unwrap();
        migrate(&mut db).unwrap();
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        let plan: String = db
            .query_row(
                "EXPLAIN QUERY PLAN SELECT installation,user_id FROM sessions WHERE push_id=?1",
                ["unused"],
                |r| r.get(3),
            )
            .unwrap();
        assert!(plan.contains("push_owner"), "{plan}");
        let get = || {
            db.query_row("SELECT push_id FROM sessions", [], |r| {
                r.get::<_, Option<String>>(0)
            })
            .unwrap()
        };
        assert_eq!(get(), None);
        let id = "b".repeat(64);
        let pending = |db: &Connection| {
            db.query_row("SELECT push_pending FROM sessions", [], |row| {
                row.get::<_, bool>(0)
            })
            .unwrap()
        };
        assert!(!pending(&db));
        assert!(!begin(&db, &a, &[2]).unwrap());
        assert!(!pending(&db));
        assert!(begin(&db, &a, &[1]).unwrap());
        assert!(pending(&Connection::open(&file).unwrap()));
        assert!(record(&db, &a, &[1], Some(&id)).unwrap());
        assert!(!pending(&db));
        assert_eq!(get(), Some(id));
        db.execute_batch("UPDATE sessions SET sealed=X'02',push_id=NULL")
            .unwrap();
        assert!(!record(&db, &a, &[1], Some("stale")).unwrap());
        assert_eq!(get(), None);
        assert!(record(&db, &a, &[2], Some("current")).unwrap());
        db.execute_batch("DELETE FROM sessions").unwrap();
        assert!(!record(&db, &a, &[2], Some("late")).unwrap());
    }
}
