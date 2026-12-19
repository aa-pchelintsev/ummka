//! Own-account notification writes. Mattermost replaces the complete string map.
use super::{RestConnection, TransportError};
use crate::{native_http::limited_body, sessions::SessionToken};
use reqwest::{Method, Request, StatusCode, Url, header::CONTENT_TYPE};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    content = "value",
    rename_all = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum NotificationChange {
    Desktop(Level),
    Push(Level),
    DesktopThreads(bool),
    PushThreads(bool),
    Channel(bool),
    Sound(Sound),
    EmailInterval(Interval),
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Level {
    All,
    Mention,
    None,
}

#[derive(Debug, Deserialize)]
pub(crate) enum Sound {
    Off,
    Bing,
    Crackle,
    Down,
    Hello,
    Ripple,
    Upstairs,
}

#[derive(Debug, Deserialize, Serialize, Copy, Clone)]
pub(crate) enum Interval {
    #[serde(rename = "0")]
    Never,
    #[serde(rename = "30")]
    Immediate,
    #[serde(rename = "900")]
    FifteenMinutes,
    #[serde(rename = "3600")]
    Hour,
}

type Properties = BTreeMap<String, String>;

impl NotificationChange {
    fn apply(self, props: &mut Properties) {
        use NotificationChange::*;
        let level = |level| match level {
            Level::All => "all",
            Level::Mention => "mention",
            Level::None => "none",
        };
        let threads = |all| if all { "all" } else { "mention" };
        let (key, value) = match self {
            Desktop(v) => ("desktop", level(v)),
            Push(v) => ("push", level(v)),
            DesktopThreads(v) => ("desktop_threads", threads(v)),
            PushThreads(v) => ("push_threads", threads(v)),
            Channel(v) => ("channel", if v { "true" } else { "false" }),
            EmailInterval(interval) => (
                "email",
                if matches!(interval, Interval::Never) {
                    "false"
                } else {
                    "true"
                },
            ),
            Sound(sound) => {
                let melody = match sound {
                    self::Sound::Off => None,
                    self::Sound::Bing => Some("Bing"),
                    self::Sound::Crackle => Some("Crackle"),
                    self::Sound::Down => Some("Down"),
                    self::Sound::Hello => Some("Hello"),
                    self::Sound::Ripple => Some("Ripple"),
                    self::Sound::Upstairs => Some("Upstairs"),
                };
                if let Some(name) = melody {
                    props.insert("desktop_notification_sound".into(), name.into());
                }
                (
                    "desktop_sound",
                    if melody.is_some() { "true" } else { "false" },
                )
            }
        };
        props.insert(key.into(), value.into());
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum NotificationError {
    InvalidNotificationResponse,
    ResponseDeadline,
    ProfileWriteUnconfirmed {
        cause: Box<NotificationError>,
    },
    EmailIntervalUnconfirmed {
        attempted: Interval,
        cause: Box<NotificationError>,
    },
    EmailIntervalStored {
        interval: Interval,
        cause: Box<NotificationError>,
    },
    #[serde(untagged)]
    Transport(TransportError),
    #[serde(untagged)]
    Server {
        status: u16,
    },
}

#[derive(Default)]
enum WriteProgress {
    #[default]
    Reading,
    ApplyingInterval(Interval),
    VerifiedInterval(Interval),
    ApplyingProfile(Option<Interval>),
}

impl WriteProgress {
    fn interrupted(self, cause: TransportError) -> NotificationError {
        let cause = NotificationError::Transport(cause);
        match self {
            Self::Reading => cause,
            Self::ApplyingInterval(attempted) => NotificationError::EmailIntervalUnconfirmed {
                attempted,
                cause: Box::new(cause),
            },
            Self::VerifiedInterval(interval) => NotificationError::EmailIntervalStored {
                interval,
                cause: Box::new(cause),
            },
            Self::ApplyingProfile(interval) => {
                let cause = cause.after_profile_put();
                if let Some(interval) = interval {
                    NotificationError::EmailIntervalStored {
                        interval,
                        cause: Box::new(cause),
                    }
                } else {
                    cause
                }
            }
        }
    }
}

impl NotificationError {
    fn after_profile_put(self) -> Self {
        match self {
            Self::Server { status: 400..=499 } if !matches!(self, Self::Server { status: 408 }) => {
                self
            }
            cause => Self::ProfileWriteUnconfirmed {
                cause: Box::new(cause),
            },
        }
    }
}

#[derive(Deserialize)]
struct Profile {
    id: String,
    notify_props: Properties,
}

fn put_json(url: Url, value: Value) -> Request {
    let mut request = Request::new(Method::PUT, url);
    request.headers_mut().insert(
        CONTENT_TYPE,
        reqwest::header::HeaderValue::from_static("application/json"),
    );
    *request.body_mut() = Some(value.to_string().into());
    request
}

// Go's strings.ToLower maps each scalar independently with unicode.ToLower.
// U+0130 uses the simple mapping "i"; Greek sigma does not depend on word position.
fn mention_key_lowercase(key: &str) -> String {
    key.chars()
        .map(|ch| match ch {
            // Go 1.24.3 and 1.26.10 use Unicode 15. Rust 1.95 uses Unicode 17.
            // These are all scalars whose simple lowercase mappings differ in the pinned tables.
            '\u{1C89}'
            | '\u{A7CB}'..='\u{A7CC}'
            | '\u{A7CE}'
            | '\u{A7D2}'
            | '\u{A7D4}'
            | '\u{A7DA}'
            | '\u{A7DC}'
            | '\u{10D50}'..='\u{10D65}'
            | '\u{16EA0}'..='\u{16EB8}' => ch,
            _ => ch
                .to_lowercase()
                .next()
                .expect("nonempty lowercase mapping"),
        })
        .collect()
}

impl RestConnection {
    async fn notify_document<T: DeserializeOwned>(
        &self,
        mut request: Request,
        token: &SessionToken,
    ) -> Result<T, NotificationError> {
        tokio::time::timeout(super::PROFILE_WRITE_DEADLINE, async {
            token.authorize(&mut request);
            let mut response = self
                .send_signed(request, token)
                .await
                .map_err(NotificationError::Transport)?;
            if response.status() != StatusCode::OK {
                return Err(NotificationError::Server {
                    status: response.status().as_u16(),
                });
            }
            let bytes = limited_body(&mut response, 1024 * 1024)
                .await
                .ok_or(NotificationError::InvalidNotificationResponse)?;
            if bytes.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
                return Err(NotificationError::InvalidNotificationResponse);
            }
            serde_json::from_slice(&bytes)
                .map_err(|_| NotificationError::InvalidNotificationResponse)
        })
        .await
        .map_err(|_| NotificationError::ResponseDeadline)?
    }

    async fn save_notification(
        &self,
        token: &SessionToken,
        account: &crate::sessions::Account,
        change: NotificationChange,
        progress: &mut WriteProgress,
    ) -> Result<Properties, NotificationError> {
        let own = format!("{}/api/v4/users/me", account.installation());
        let url = |suffix: &str| {
            Url::parse(&format!("{own}{suffix}"))
                .map_err(|_| NotificationError::Transport(TransportError::InvalidInstallation))
        };
        if let NotificationChange::EmailInterval(value) = change {
            let pref = json!({"user_id":account.user_id(),"category":"notifications","name":"email_interval","value":value});
            let unconfirmed = |cause| NotificationError::EmailIntervalUnconfirmed {
                attempted: value,
                cause: Box::new(cause),
            };
            *progress = WriteProgress::ApplyingInterval(value);
            let status: Value = self
                .notify_document(put_json(url("/preferences")?, json!([pref])), token)
                .await
                .map_err(|cause| match cause {
                    NotificationError::Server { status: 400..=499 }
                        if !matches!(cause, NotificationError::Server { status: 408 }) =>
                    {
                        cause
                    }
                    other => unconfirmed(other),
                })?;
            if status["status"] != "OK" {
                return Err(unconfirmed(NotificationError::InvalidNotificationResponse));
            }
            let saved: Value = self
                .notify_document(
                    Request::new(
                        Method::GET,
                        url("/preferences/notifications/name/email_interval")?,
                    ),
                    token,
                )
                .await
                .map_err(unconfirmed)?;
            if ["user_id", "category", "name", "value"]
                .iter()
                .any(|key| saved[key] != pref[key])
            {
                return Err(unconfirmed(NotificationError::InvalidNotificationResponse));
            }
            *progress = WriteProgress::VerifiedInterval(value);
        }
        let interval = match change {
            NotificationChange::EmailInterval(value) => Some(value),
            _ => None,
        };
        self.save_notification_profile(token, account, change, url, progress)
            .await
            .map_err(|cause| match interval {
                Some(interval) => NotificationError::EmailIntervalStored {
                    interval,
                    cause: Box::new(cause),
                },
                None => cause,
            })
    }

    async fn save_notification_profile(
        &self,
        token: &SessionToken,
        account: &crate::sessions::Account,
        change: NotificationChange,
        own_url: impl Fn(&str) -> Result<Url, NotificationError>,
        progress: &mut WriteProgress,
    ) -> Result<Properties, NotificationError> {
        let read = self.notify_document(Request::new(Method::GET, own_url("")?), token);
        let before: Profile = if matches!(change, NotificationChange::EmailInterval(_)) {
            // The interval is already stored. Its dependent profile write still belongs to this login.
            read.await?
        } else {
            tokio::select! {
                biased;
                _ = self.owner.cancelled() => return Err(NotificationError::Transport(TransportError::SessionUnavailable)),
                profile = read => profile?,
            }
        };
        if before.id != account.user_id() {
            return Err(NotificationError::InvalidNotificationResponse);
        }
        let mut expected = before.notify_props;
        *progress = WriteProgress::ApplyingProfile(match change {
            NotificationChange::EmailInterval(value) => Some(value),
            _ => None,
        });
        change.apply(&mut expected);
        let mut confirmed: Profile = self
            .notify_document(
                put_json(own_url("/patch")?, json!({"notify_props":expected})),
                token,
            )
            .await
            .map_err(NotificationError::after_profile_put)?;
        // PreUpdate normalizes mention_keys on both supported servers. 12.1 also trims whitespace.
        if let (Some(before), Some(after)) = (
            expected.get_mut("mention_keys"),
            confirmed.notify_props.get("mention_keys"),
        ) && before != after
            && [false, true].into_iter().any(|trim| {
                before
                    .split(',')
                    .map(|key| if trim { key.trim() } else { key })
                    .filter(|key| !key.is_empty())
                    .map(mention_key_lowercase)
                    .collect::<Vec<_>>()
                    .join(",")
                    == *after
            })
        {
            before.clone_from(after);
        }
        if confirmed.id != account.user_id() || confirmed.notify_props != expected {
            return Err(NotificationError::InvalidNotificationResponse.after_profile_put());
        }
        // Only fields consumed by the account form cross the WebView boundary.
        confirmed.notify_props.retain(|name, _| {
            matches!(
                name.as_str(),
                "desktop"
                    | "push"
                    | "desktop_sound"
                    | "desktop_notification_sound"
                    | "desktop_threads"
                    | "push_threads"
                    | "channel"
                    | "email"
                    | "first_name"
                    | "mention_keys"
            )
        });
        Ok(confirmed.notify_props)
    }

    pub(crate) async fn update_own_notification(
        &self,
        change: NotificationChange,
    ) -> Result<Properties, NotificationError> {
        let session = self.account.as_ref().ok_or(NotificationError::Transport(
            TransportError::SessionUnavailable,
        ))?;
        let mut progress = WriteProgress::default();
        let stage = &mut progress;
        session
            .dispatch(|token| async move {
                let _guard = tokio::select! {
                    biased;
                    _ = self.owner.cancelled() => return Err(TransportError::SessionUnavailable),
                    guard = session.profile_writes.lock() => guard,
                };
                // Once dispatched the server may commit even if this REST handle closes.
                // Account retirement is still authoritative via AccountSession::dispatch.
                Ok(self
                    .save_notification(&token, session.account(), change, stage)
                    .await)
            })
            .await
            .map_err(|error| progress.interrupted(error))?
    }
}

#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) async fn check_wire(
    client: &crate::native_http::NativeHttp,
    base: &str,
) -> Result<(), Box<dyn std::error::Error + Send + Sync>> {
    use crate::sessions::fixture::{TestVault, using};
    use std::sync::Arc;
    let site = format!("{base}/Notify%20Site");
    let user = "u".repeat(26);
    let account = using(Arc::new(TestVault::default()));
    account
        .activate(&site, &user, "fixture-notifications")
        .await?;
    let make = || RestConnection::with_client(&site, || Ok(client.clone()));
    let first = make()?.for_account(&account, &user).await?;
    let second = make()?.for_account(&account, &user).await?;
    assert!(matches!(
        first
            .update_own_notification(NotificationChange::Sound(Sound::Off))
            .await,
        Err(NotificationError::Server { status: 403 })
    ));
    let (a, b) = tokio::join!(
        first.update_own_notification(NotificationChange::Sound(Sound::Off)),
        second.update_own_notification(NotificationChange::Desktop(Level::None))
    );
    a.unwrap();
    b.unwrap();
    let fresh: Profile = serde_json::from_str(
        &first
            .send(Request::new(
                Method::GET,
                format!("{site}/api/v4/users/me").parse()?,
            ))
            .await?
            .text()
            .await?,
    )?;
    assert_eq!(
        fresh.notify_props,
        Properties::from([
            ("desktop".into(), "none".into()),
            ("desktop_sound".into(), "false".into()),
            ("desktop_notification_sound".into(), "Upstairs".into()),
            ("plugin.fixture".into(), "unchanged".into()),
            ("email".into(), "true".into()),
            ("mention_keys".into(), "ops,releases,i,οσ,Ɤ".into())
        ])
    );
    let unknown = first
        .update_own_notification(NotificationChange::EmailInterval(Interval::Never))
        .await
        .unwrap_err();
    assert!(
        matches!(unknown, NotificationError::EmailIntervalUnconfirmed {attempted:Interval::Never, ref cause} if matches!(**cause, NotificationError::Server {status:503}))
    );
    let partial = first
        .update_own_notification(NotificationChange::EmailInterval(Interval::Never))
        .await
        .unwrap_err();
    assert!(
        matches!(partial, NotificationError::EmailIntervalStored { interval:Interval::Never, ref cause } if matches!(**cause, NotificationError::Server{status:403}))
    );
    let before_retry: Profile = serde_json::from_str(
        &first
            .send(Request::new(
                Method::GET,
                format!("{site}/api/v4/users/me").parse()?,
            ))
            .await?
            .text()
            .await?,
    )?;
    assert_eq!(before_retry.notify_props["email"], "true");
    for (interval, flag) in [
        (Interval::Never, "false"),
        (Interval::FifteenMinutes, "true"),
    ] {
        let saved = first
            .update_own_notification(NotificationChange::EmailInterval(interval))
            .await
            .unwrap();
        assert_eq!(saved["email"], flag);
        assert!(!saved.contains_key("plugin.fixture"));
    }
    let control = |action: &str| {
        Request::new(
            Method::GET,
            format!("{site}/api/v4/users/me?gate={action}")
                .parse()
                .unwrap(),
        )
    };
    let closed = first.update_own_notification(NotificationChange::Push(Level::All));
    let after_close = async {
        second.send(control("received")).await.unwrap();
        first.lifetime().cancel();
        assert!(
            first
                .update_own_notification(NotificationChange::Channel(false))
                .await
                .is_err()
        );
        assert!(
            second
                .account
                .as_ref()
                .unwrap()
                .profile_writes
                .try_lock()
                .is_err()
        );
        let edit = second.send(put_json(
            format!("{site}/api/v4/users/me/patch").parse().unwrap(),
            json!({"nickname":"Desk"}),
        ));
        tokio::pin!(edit);
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), &mut edit)
                .await
                .is_err()
        );
        let next = second.update_own_notification(NotificationChange::Channel(true));
        let release = second.send(control("release"));
        let (patched, saved, released) = tokio::join!(edit, next, release);
        released.unwrap();
        assert_eq!(patched.unwrap().status(), StatusCode::OK);
        let saved = saved.unwrap();
        assert_eq!(saved["push"], "all");
        assert_eq!(saved["channel"], "true");
    };
    let (saved, ()) = tokio::join!(closed, after_close);
    assert_eq!(saved.unwrap()["push"], "all");
    let third = make()?.for_account(&account, &user).await?;
    let stalled = second.update_own_notification(NotificationChange::DesktopThreads(false));
    let successor = async {
        third.send(control("stalled")).await.unwrap();
        third
            .update_own_notification(NotificationChange::PushThreads(true))
            .await
            .unwrap()
    };
    let (timeout, saved) = tokio::join!(stalled, successor);
    assert!(
        matches!(timeout, Err(NotificationError::ProfileWriteUnconfirmed { ref cause }) if matches!(**cause,NotificationError::ResponseDeadline))
    );
    assert_eq!(saved["desktop_threads"], "mention");
    assert_eq!(saved["push_threads"], "all");
    third.send(control("arm-read")).await?;
    let reading = second.update_own_notification(NotificationChange::Channel(false));
    let cancel_read = async {
        third.send(control("reading")).await.unwrap();
        second.lifetime().cancel();
    };
    let (aborted, ()) = tokio::join!(reading, cancel_read);
    assert!(matches!(
        aborted,
        Err(NotificationError::Transport(
            TransportError::SessionUnavailable
        ))
    ));
    let latest = third
        .update_own_notification(NotificationChange::Push(Level::Mention))
        .await
        .unwrap();
    assert_eq!(latest["channel"], "true");
    third.send(control("cut-next")).await?;
    let disconnected = third
        .update_own_notification(NotificationChange::DesktopThreads(true))
        .await;
    assert!(matches!(
        disconnected,
        Err(NotificationError::ProfileWriteUnconfirmed { .. })
    ));
    let fourth = make()?.for_account(&account, &user).await?;
    fourth.send(control("delay-next")).await?;
    let late = third
        .update_own_notification(NotificationChange::Push(Level::None))
        .await;
    assert!(
        matches!(late, Err(NotificationError::ProfileWriteUnconfirmed {ref cause}) if matches!(**cause, NotificationError::ResponseDeadline))
    );
    let next = fourth
        .update_own_notification(NotificationChange::Channel(false))
        .await
        .unwrap();
    assert_eq!(next["channel"], "false");
    assert_eq!(next["desktop_threads"], "all");
    fourth.send(control("finish-late")).await?;
    let actual: Profile = serde_json::from_str(
        &fourth
            .send(Request::new(
                Method::GET,
                format!("{site}/api/v4/users/me").parse()?,
            ))
            .await?
            .text()
            .await?,
    )?;
    assert_eq!(actual.notify_props["push"], "none");
    assert_eq!(actual.notify_props["channel"], "true");
    let read_own = || {
        Request::new(
            Method::GET,
            format!("{site}/api/v4/users/me").parse().unwrap(),
        )
    };
    let fresh: Value = serde_json::from_str(&fourth.send(read_own()).await?.text().await?)?;
    assert_eq!(fresh["nickname"], "Desk");
    assert_eq!(fresh["notify_props"]["desktop_sound"], "false");

    fourth.send(control("interval-408")).await?;
    let result = fourth
        .update_own_notification(NotificationChange::EmailInterval(Interval::Never))
        .await;
    assert!(
        matches!(result, Err(NotificationError::EmailIntervalUnconfirmed { attempted: Interval::Never, ref cause }) if matches!(**cause, NotificationError::Server { status: 408 }))
    );

    let patch = |nickname| {
        put_json(
            format!("{site}/api/v4/users/me/patch").parse().unwrap(),
            json!({"nickname": nickname}),
        )
    };
    {
        // Drop the caller after the fixture has the PUT. Its task still owns the queue.
        let edit = fourth.send(patch("Paused"));
        tokio::pin!(edit);
        tokio::select! {
            result = &mut edit => panic!("unexpected early nickname response: {result:?}"),
            result = fourth.send(control("await-nickname")) => {result?;}
        }
    }
    let status_url: Url = format!("{site}/api/v4/users/me/status/custom").parse()?;
    let set = fourth.send(put_json(
        status_url.clone(),
        json!({"emoji": "wave", "text": "Queued"}),
    ));
    let clear = fourth.send(Request::new(Method::DELETE, status_url));
    tokio::pin!(set, clear);
    for pending in [&mut set, &mut clear] {
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(100), pending)
                .await
                .is_err()
        );
    }
    let next = fourth.update_own_notification(NotificationChange::Push(Level::Mention));
    tokio::pin!(next);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(100), &mut next)
            .await
            .is_err()
    );
    fourth.send(control("release-nickname")).await?;
    let (set, clear, next) = tokio::join!(set, clear, next);
    assert_eq!(set?.status(), StatusCode::OK);
    assert_eq!(clear?.status(), StatusCode::OK);
    assert_eq!(next.unwrap()["push"], "mention");
    let edit = fourth.send(patch("Stalled"));
    tokio::pin!(edit);
    tokio::select! {
        result = &mut edit => panic!("unexpected early nickname response: {result:?}"),
        result = fourth.send(control("await-stalled-nickname")) => {result?;}
    }
    let (timeout, saved) = tokio::join!(
        edit,
        fourth.update_own_notification(NotificationChange::Channel(true))
    );
    assert!(matches!(timeout, Err(TransportError::Network)));
    assert_eq!(saved.unwrap()["channel"], "true");

    fourth.send(control("retire-read")).await?;
    let partial =
        fourth.update_own_notification(NotificationChange::EmailInterval(Interval::Never));
    let retire = async {
        fourth.send(control("await-retirement")).await.unwrap();
        account.forget(&site, &user).await.unwrap();
    };
    let (result, ()) = tokio::join!(partial, retire);
    assert!(
        matches!(result, Err(NotificationError::EmailIntervalStored { interval: Interval::Never, ref cause }) if matches!(**cause, NotificationError::Transport(TransportError::SessionUnavailable)))
    );

    account
        .activate(&site, &user, "fixture-notifications")
        .await?;
    let next_login = make()?.for_account(&account, &user).await?;
    next_login.send(control("retire-put")).await?;
    let sending = next_login.update_own_notification(NotificationChange::Channel(false));
    let retire = async {
        next_login.send(control("await-retirement")).await.unwrap();
        account.forget(&site, &user).await.unwrap();
    };
    let (result, ()) = tokio::join!(sending, retire);
    assert!(
        matches!(result, Err(NotificationError::ProfileWriteUnconfirmed { ref cause }) if matches!(**cause, NotificationError::Transport(TransportError::SessionUnavailable)))
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn muting_keeps_the_selected_melody_and_unrelated_settings() {
        let mut props = Properties::from([("plugin.key".into(), "verbatim".into())]);
        NotificationChange::Sound(Sound::Ripple).apply(&mut props);
        NotificationChange::Sound(Sound::Off).apply(&mut props);
        assert_eq!(
            props,
            Properties::from([
                ("desktop_sound".into(), "false".into()),
                ("desktop_notification_sound".into(), "Ripple".into()),
                ("plugin.key".into(), "verbatim".into()),
            ])
        );
    }
    #[test]
    fn accepts_only_known_choices_for_the_signed_owner() {
        for invalid in [
            r#"{"kind":"desktop","value":"bad"}"#,
            r#"{"kind":"push","value":"all","userId":"another"}"#,
            r#"{"kind":"notify_props","value":{}}"#,
            r#"{"kind":"sound","value":"other"}"#,
        ] {
            assert!(serde_json::from_str::<NotificationChange>(invalid).is_err());
        }
    }
}
