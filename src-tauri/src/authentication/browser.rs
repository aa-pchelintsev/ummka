//! Handoff between the platform's active system authentication session and the native account.
use super::{AuthError, NativeAuthentication, SignInError};
use crate::installation_url::has_credentials;
use crate::models::SecretInput;
use crate::sessions::{Account, AccountSessions, SessionToken};
use reqwest::{Method, Url};

pub(super) const CALLBACK: &str = "io.github.muxx.ummka.auth://callback";
const MAX_CALLBACK_BYTES: usize = 16 * 1024;

#[derive(Clone, Copy, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BrowserProvider {
    GitLab,
    Google,
    Office365,
    OpenId,
    Saml,
}

/// Owned by one system browser authentication session. Destruction cancels the pending handoff.
pub struct BrowserSignIn {
    client: NativeAuthentication,
    provider: BrowserProvider,
}

struct ReturnedSession {
    token: SessionToken,
    csrf: SecretInput,
}

impl BrowserSignIn {
    pub fn new(client: NativeAuthentication, provider: BrowserProvider) -> Self {
        Self { client, provider }
    }

    #[cfg(target_os = "linux")]
    pub(super) async fn check_linux_gitlab(
        &self,
    ) -> Result<(), super::system_browser::SystemSignInError> {
        use super::system_browser::{PresentationError, SystemSignInError};
        if self.provider != BrowserProvider::GitLab {
            return Err(SystemSignInError::Browser(PresentationError::Unsupported));
        }
        let mut request = crate::rest::client_config_request(&self.client.base);
        *request.timeout_mut() = Some(super::AUTH_REQUEST_TIMEOUT);
        let response = self
            .client
            .send(request, |_| false)
            .await
            .map_err(|e| SystemSignInError::SignIn(SignInError::Authentication(e)))?;
        Self::verify_linux_gitlab_config(response).await
    }

    #[cfg(target_os = "linux")]
    async fn verify_linux_gitlab_config(
        response: reqwest::Response,
    ) -> Result<(), super::system_browser::SystemSignInError> {
        use super::system_browser::{PresentationError, SystemSignInError};
        #[derive(serde::Deserialize)]
        struct Config {
            #[serde(rename = "Version")]
            version: String,
            #[serde(rename = "EnableSignUpWithGitLab", default)]
            enabled: String,
        }
        let config = super::body::<Config>(response)
            .await
            .map_err(|e| SystemSignInError::SignIn(SignInError::Authentication(e)))?;
        if !matches!(config.version.as_str(), "10.10.3" | "12.1.0") || config.enabled != "true" {
            return Err(SystemSignInError::Browser(PresentationError::Unsupported));
        }
        Ok(())
    }

    pub fn browser_url(&self) -> Url {
        let route = match self.provider {
            BrowserProvider::GitLab => "/oauth/gitlab/mobile_login",
            BrowserProvider::Google => "/oauth/google/mobile_login",
            BrowserProvider::Office365 => "/oauth/office365/mobile_login",
            BrowserProvider::OpenId => "/oauth/openid/mobile_login",
            BrowserProvider::Saml => "/login/sso/saml",
        };
        let mut url = Url::parse(&format!("{}{route}", self.client.base))
            .expect("canonical installation and fixed sign-in route");
        if self.provider == BrowserProvider::Saml {
            url.query_pairs_mut().append_pair("action", "mobile");
        }
        url.query_pairs_mut().append_pair("redirect_to", CALLBACK);
        url
    }

    /// Only the reserved native presentation supplies a return address to this attempt.
    pub async fn complete(
        self,
        sessions: &AccountSessions,
        callback: String,
    ) -> Result<Account, SignInError> {
        let returned = returned_session(&self.client.base, &callback)
            .ok_or(SignInError::Authentication(AuthError::InvalidResponse))?;
        drop(callback);
        let sessions = sessions.clone();
        super::sign_in::finish_handoff(async move {
            // GetUser("me") uses the existing verified GetUser route. The destination always
            // comes from this attempt, including the installation's reverse-proxy prefix.
            let identity = async {
                let mut request = self.client.request_at(Method::GET, "/api/v4/users/me");
                returned.token.authorize(&mut request);
                let response = self
                    .client
                    .send(request, |bytes| {
                        returned.token.appears_in(bytes) || returned.csrf.appears_in(bytes)
                    })
                    .await?;
                self.client
                    .read_grant(response, returned.token.clone())
                    .await
            };
            let grant = self
                .client
                .identify_issued_session(&returned.token, identity)
                .await
                .map_err(SignInError::Authentication)?;
            self.client.activate_grant(&sessions, grant).await
        })
        .await
    }
}

#[cfg(target_os = "linux")]
pub(super) fn matches_issued_session(base: &str, callback: &str, issued: &[u8]) -> bool {
    returned_session(base, callback).is_some_and(|session| session.token.secret() == issued)
}

fn returned_session(base: &str, raw: &str) -> Option<ReturnedSession> {
    let (address, _) = raw.split_once('?')?;
    if raw.len() > MAX_CALLBACK_BYTES
        || address != CALLBACK
        || raw.contains('#')
        || raw
            .bytes()
            .any(|byte| byte.is_ascii_control() || byte == b' ')
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    let mut token = None;
    let mut csrf = None;
    let mut server = None;
    for (name, value) in url.query_pairs() {
        match name.as_ref() {
            "MMAUTHTOKEN" if token.is_none() => token = Some(SessionToken::new(&value).ok()?),
            "MMCSRF" if csrf.is_none() && !value.trim().is_empty() => {
                csrf = Some(SecretInput::new(value.into_owned()));
            }
            "srv" if server.is_none() => server = Some(Url::parse(&value).ok()?),
            "MMAUTHTOKEN" | "MMCSRF" | "srv" | "error" => return None,
            _ => {}
        }
    }
    if let Some(server) = server
        && (has_credentials(&server)
            || server.query().is_some()
            || server.fragment().is_some()
            || server.as_str().trim_end_matches('/') != base)
    {
        return None;
    }
    Some(ReturnedSession {
        token: token?,
        csrf: csrf?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client() -> NativeAuthentication {
        NativeAuthentication::new("https://chat.example.test/Team").unwrap()
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn linux_gitlab_requires_a_fresh_provider_flag_and_a_supported_version() {
        use crate::authentication::system_browser::{PresentationError, SystemSignInError};
        // Responses from /api/v4/config/client?format=old use string flags.
        for (version, enabled, allowed) in [
            ("10.10.3", Some("true"), true),
            ("12.1.0", Some("true"), true),
            ("12.1.0", None, false),
            ("12.1.0", Some("false"), false),
            ("12.1.1", Some("true"), false),
        ] {
            let mut body = serde_json::json!({"Version": version});
            if let Some(value) = enabled {
                body["EnableSignUpWithGitLab"] = value.into();
            }
            let response = tauri::http::Response::new(body.to_string()).into();
            let result = BrowserSignIn::verify_linux_gitlab_config(response).await;
            if allowed {
                result.unwrap();
            } else {
                assert_eq!(
                    result,
                    Err(SystemSignInError::Browser(PresentationError::Unsupported))
                );
            }
        }
    }

    #[test]
    fn starts_each_official_method_under_the_selected_installation() {
        for (provider, suffix) in [
            (BrowserProvider::GitLab, "/oauth/gitlab/mobile_login"),
            (BrowserProvider::Google, "/oauth/google/mobile_login"),
            (BrowserProvider::Office365, "/oauth/office365/mobile_login"),
            (BrowserProvider::OpenId, "/oauth/openid/mobile_login"),
            (BrowserProvider::Saml, "/login/sso/saml"),
        ] {
            let url = BrowserSignIn::new(client(), provider).browser_url();
            assert_eq!(
                url.origin().ascii_serialization(),
                "https://chat.example.test"
            );
            assert_eq!(url.path(), format!("/Team{suffix}"));
            let query: Vec<_> = url.query_pairs().collect();
            assert_eq!(query.last().unwrap().1, CALLBACK);
            assert_eq!(query.last().unwrap().0, "redirect_to");
            if provider == BrowserProvider::Saml {
                assert_eq!(query.len(), 2);
                assert_eq!(query[0], ("action".into(), "mobile".into()));
            } else {
                assert_eq!(query.len(), 1);
            }
        }
    }

    #[test]
    fn accepts_only_a_complete_grant_for_the_selected_installation() {
        let base = "https://chat.example.test/Team";
        let valid = format!("{CALLBACK}?MMAUTHTOKEN=test%2Bsession&MMCSRF=test-value");
        assert_eq!(
            returned_session(base, &valid).unwrap().token.secret(),
            b"test+session"
        );
        #[cfg(target_os = "linux")]
        {
            assert!(matches_issued_session(base, &valid, b"test+session"));
            assert!(!matches_issued_session(base, &valid, b""));
            assert!(!matches_issued_session(base, &valid, b"previous"));
        }
        let scoped = format!("{valid}&srv=https%3A%2F%2Fchat.example.test%3A443%2FTeam%2F");
        assert!(returned_session(base, &scoped).is_some());
        for extra in [
            "&srv=https://other.example",
            "&srv=https://chat.example.test/team",
            "&srv=https://user@chat.example.test/Team",
            "&srv=https://chat.example.test/Team?extra",
            "&srv=",
            "&srv=https://chat.example.test/Team&srv=https://chat.example.test/Team",
            "&MMAUTHTOKEN=second",
            "&MMCSRF=second",
            "&error=cancelled",
            "#fragment",
        ] {
            assert!(returned_session(base, &format!("{valid}{extra}")).is_none());
        }
        for invalid in [
            valid.replace("://callback", "://user@callback"),
            valid.replace("://callback", "://callback:12"),
            valid.replace("://callback", "://callback/path"),
            valid.replace("://callback", "://other"),
            valid.replace("io.github.muxx.ummka.auth", "https"),
            valid.replace("MMAUTHTOKEN=test%2Bsession", "MMAUTHTOKEN="),
            valid.replace("MMCSRF=test-value", "MMCSRF="),
            valid.replace("&MMCSRF=test-value", ""),
            valid.replace("test%2Bsession", "invalid%0Aheader"),
            format!("{valid}&padding={}", "x".repeat(MAX_CALLBACK_BYTES)),
        ] {
            assert!(returned_session(base, &invalid).is_none());
        }
    }
}
