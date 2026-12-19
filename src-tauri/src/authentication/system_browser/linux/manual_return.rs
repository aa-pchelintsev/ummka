//! Match a clicked private return to issuance in the main HTTP response of this attempt.
use super::{PresentationError, finish};
use crate::authentication::browser::{CALLBACK, matches_issued_session};
use crate::installation_url::has_credentials;
use gtk::gdk::{ModifierType, keys};
use gtk::prelude::*;
use reqwest::Url;
use sha2::{Digest, Sha256};
use std::cell::Cell;
use std::rc::Rc;
use uuid::Uuid;
use webkit2gtk::{
    LoadEvent, URIRequest, URIRequestExt, URIResponse, URIResponseExt, UserContentInjectedFrames,
    UserContentManagerExt, UserStyleLevel, UserStyleSheet, WebResourceExt, WebView, WebViewExt,
};

type State = [u8; 32];

fn unique_parameter(url: &Url, name: &str) -> Option<String> {
    let mut values = url.query_pairs().filter(|(key, _)| key == name);
    let value = values.next()?.1;
    (!value.is_empty() && values.next().is_none()).then(|| value.into_owned())
}

fn state(url: &Url) -> Option<State> {
    unique_parameter(url, "state").map(|value| Sha256::digest(value.as_bytes()).into())
}

fn issued(start: &Url, complete: &Url, from: &str, status: u32, target: &str) -> Option<State> {
    let url = Url::parse(target).ok()?;
    if status != 302
        || Url::parse(from).ok().as_ref() != Some(start)
        || url.scheme() != "https"
        || has_credentials(&url)
        || Url::parse(&unique_parameter(&url, "redirect_uri")?)
            .ok()
            .as_ref()
            != Some(complete)
    {
        return None;
    }
    state(&url)
}

fn attempt_return(complete: &Url, expected: Option<State>, address: &str) -> Option<Url> {
    let expected = expected?;
    let url = Url::parse(address).ok()?;
    (!has_credentials(&url)
        && url.origin() == complete.origin()
        && url.path() == complete.path()
        && url.fragment().is_none()
        && state(&url) == Some(expected))
    .then_some(url)
}

fn completion(complete: &Url, expected: Option<State>, status: u32, address: &str) -> bool {
    status == 200
        && attempt_return(complete, expected, address).is_some_and(|url| {
            unique_parameter(&url, "code").is_some()
                && !url.query_pairs().any(|(name, _)| name == "error")
        })
}

fn declined(complete: &Url, expected: Option<State>, address: &str) -> bool {
    attempt_return(complete, expected, address).is_some_and(|url| {
        unique_parameter(&url, "error").as_deref() == Some("access_denied")
            && !url.query_pairs().any(|(name, _)| name == "code")
    })
}

struct MainDocument {
    issuance: Option<gtk::glib::GString>,
}

impl MainDocument {
    fn current(web: &WebView, attempt: &ManualReturn) -> Option<Self> {
        let response = web.main_resource()?.response()?;
        let address = response.uri()?;
        if web.uri().as_deref() != Some(address.as_str()) {
            return None;
        }
        Self::from_response(attempt, &address, response.status_code(), || {
            response
                .http_headers()
                .and_then(|headers| headers.list("Token"))
        })
    }

    fn from_response(
        attempt: &ManualReturn,
        address: &str,
        status: u32,
        issuance: impl FnOnce() -> Option<gtk::glib::GString>,
    ) -> Option<Self> {
        let state = attempt.issued.get();
        // A successful start redirects. A 200 on that exact request is the
        // mobile error page, before OAuth state or a session can be issued.
        if state.is_none() && status == 200 && address == attempt.start.as_str() {
            return Some(Self { issuance: None });
        }
        completion(&attempt.complete, state, status, address).then(|| Self {
            issuance: issuance(),
        })
    }
}

fn exports_selection(key: keys::Key, modifiers: ModifierType) -> bool {
    use keys::constants as keyval;
    let key = key.to_lower();
    matches!(key, keyval::Copy | keyval::Cut)
        || (modifiers.contains(ModifierType::CONTROL_MASK)
            && matches!(
                key,
                keyval::c | keyval::x | keyval::Insert | keyval::KP_Insert
            ))
        || (modifiers.contains(ModifierType::SHIFT_MASK)
            && matches!(key, keyval::Delete | keyval::KP_Delete))
}

// The return link contains a live session. Prevent WebKit from starting a
// desktop drag or offering a clipboard action, while leaving activation native.
fn protect_return_page(web: &WebView, start: &Url, complete: &Url) {
    // WebKitGTK routes navigation from every frame to the same policy signal.
    // Keep only the main document interactive on the two server-owned return pages.
    let initial = format!("https://*{}*", start.path());
    let pattern = format!("https://*{}*", complete.path());
    web.user_content_manager().expect("WebKit view content manager").add_style_sheet(
        &UserStyleSheet::new(
            "iframe, frame, object, embed { display: none !important; }
             * { -webkit-user-drag: none !important; -webkit-user-select: none !important; user-select: none !important; }",
            UserContentInjectedFrames::TopFrame,
            UserStyleLevel::User,
            &[&initial, &pattern],
            &[],
        ),
    );
    let complete = complete.clone();
    let on_return = move |web: &WebView| {
        web.main_resource()
            .and_then(|resource| resource.uri())
            .and_then(|uri| Url::parse(&uri).ok())
            .is_some_and(|url| url.origin() == complete.origin() && url.path() == complete.path())
    };
    web.connect_context_menu(gtk::glib::clone!(
        #[strong]
        on_return,
        move |web, _, _, _| on_return(web)
    ));
    web.connect_key_press_event(move |web, event| {
        if exports_selection(event.keyval(), event.state()) && on_return(web) {
            gtk::glib::Propagation::Stop
        } else {
            gtk::glib::Propagation::Proceed
        }
    });
}

pub(super) struct ManualReturn {
    issued: Cell<Option<State>>,
    start: Url,
    complete: Url,
    base: String,
}

impl ManualReturn {
    pub(super) fn observe(
        web: &WebView,
        id: Uuid,
        start: Url,
        complete: Url,
        notice: gtk::Label,
    ) -> Rc<Self> {
        protect_return_page(web, &start, &complete);
        let base = start.join("../../").expect("fixed GitLab sign-in route");
        let pending = Rc::new(Self {
            start: start.clone(),
            issued: Cell::new(None),
            complete: complete.clone(),
            base: base.as_str().trim_end_matches('/').to_owned(),
        });
        let observer = pending.clone();
        let initial = Cell::new(true);
        let destination = complete.clone();
        web.connect_resource_load_started(move |_, resource, request| {
            if !initial.replace(false) || request.uri().as_deref() != Some(start.as_str()) {
                return;
            }
            let start = start.clone();
            let complete = destination.clone();
            let pending = observer.clone();
            // The first sent-request has no redirect response. The typed binding
            // declares that nullable WebKit argument as a mandatory reference.
            resource.connect_local("sent-request", false, move |values| {
                let request = values[1].get::<URIRequest>().ok()?;
                let redirect = values[2].get::<Option<URIResponse>>().ok()??;
                if pending.issued.get().is_none()
                    && let Some(value) = issued(
                        &start,
                        &complete,
                        &redirect.uri()?,
                        redirect.status_code(),
                        &request.uri()?,
                    )
                {
                    pending.issued.set(Some(value));
                }
                None
            });
        });

        let observer = pending.clone();
        let on_completion = Cell::new(false);
        web.connect_load_changed(move |web, event| {
            // The provider redirects the main frame to the completion URL.
            // Observe the denial before Mattermost redirects again to /error.
            if matches!(event, LoadEvent::Started | LoadEvent::Redirected)
                && web.uri().is_some_and(|address| {
                    declined(&observer.complete, observer.issued.get(), &address)
                })
            {
                finish(id, Err(PresentationError::Cancelled));
                return;
            }
            if event == LoadEvent::Committed {
                notice.hide();
                if on_completion.replace(false) {
                    finish(id, Err(PresentationError::Unavailable));
                    return;
                }
            } else if event != LoadEvent::Finished {
                return;
            }
            if let Some(response) = MainDocument::current(web, &observer) {
                on_completion.set(true);
                if response.issuance.is_some() {
                    notice.show();
                }
            }
        });
        pending
    }

    pub(super) fn decide(
        &self,
        web: &WebView,
        clicked: bool,
        raw: &str,
    ) -> Option<super::super::Returned> {
        self.clicked_return(clicked, raw, || MainDocument::current(web, self))
    }

    fn clicked_return(
        &self,
        clicked: bool,
        raw: &str,
        document: impl FnOnce() -> Option<MainDocument>,
    ) -> Option<super::super::Returned> {
        if !clicked {
            return None;
        }
        let page = document()?;
        if let Some(issued) = page.issuance {
            return (raw.split(['?', '#']).next() == Some(CALLBACK)
                && matches_issued_session(&self.base, raw, issued.as_bytes()))
            .then(|| Ok(raw.to_owned()));
        }
        // A refusal is already terminal. The configured SiteURL can differ
        // from the address the user entered. Never follow the back link.
        Url::parse(raw)
            .is_ok_and(|url| matches!(url.scheme(), "http" | "https"))
            .then_some(Err(PresentationError::Unavailable))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn completion_preserves_activation_and_paste_but_blocks_copy_shortcuts() {
        use keys::constants as key;
        let ctrl = ModifierType::CONTROL_MASK;
        for value in [key::c, key::C, key::x, key::Insert, key::KP_Insert] {
            assert!(exports_selection(value, ctrl));
        }
        assert!(exports_selection(key::Copy, ModifierType::empty()));
        assert!(exports_selection(key::Delete, ModifierType::SHIFT_MASK));
        assert!(!exports_selection(key::Return, ModifierType::empty()));
        assert!(!exports_selection(key::v, ctrl));
        assert!(!exports_selection(key::Insert, ModifierType::SHIFT_MASK));
    }

    #[test]
    fn completion_matches_the_first_server_redirect_and_its_state() {
        let start = Url::parse("https://chat.example.test/team/oauth/gitlab/mobile_login").unwrap();
        let complete = start.join("../../signup/gitlab/complete").unwrap();
        let mut provider = Url::parse("https://gitlab.example.test/oauth/authorize").unwrap();
        provider
            .query_pairs_mut()
            .append_pair("state", "attempt")
            .append_pair(
                "redirect_uri",
                "https://chat.example.test:443/team/signup/gitlab/complete",
            );
        let expected = issued(&start, &complete, start.as_str(), 302, provider.as_str()).unwrap();
        let mut returned = complete.clone();
        returned
            .query_pairs_mut()
            .append_pair("code", "test")
            .append_pair("state", "attempt");
        assert!(completion(
            &complete,
            Some(expected),
            200,
            returned.as_str()
        ));
        assert!(!completion(&complete, None, 200, returned.as_str()));
        assert!(issued(&start, &complete, start.as_str(), 200, provider.as_str()).is_none());
        returned
            .query_pairs_mut()
            .append_pair("error", "access_denied");
        assert!(!completion(
            &complete,
            Some(expected),
            200,
            returned.as_str()
        ));
    }
    #[test]
    fn only_a_denial_from_this_attempt_cancels_the_window() {
        let complete = Url::parse("https://chat.example.test/team/signup/gitlab/complete").unwrap();
        let state = Some(Sha256::digest(b"attempt").into());
        let refusal = format!("{complete}?error=access_denied&state=attempt");
        assert!(declined(&complete, state, &refusal));
        assert!(!declined(&complete, None, &refusal));
        assert!(!declined(
            &complete,
            state,
            &refusal.replace("attempt", "old")
        ));
        assert!(!declined(
            &complete,
            state,
            &refusal.replace("chat.", "other.")
        ));
        assert!(!declined(
            &complete,
            state,
            &refusal.replace("/team/", "/other/")
        ));
        assert!(!declined(
            &complete,
            state,
            &format!("{refusal}&code=unexpected")
        ));
        assert!(!declined(
            &complete,
            state,
            &format!("{refusal}&error=other")
        ));
        assert!(!completion(&complete, state, 200, &refusal));
    }

    #[test]
    fn an_initial_refusal_cannot_issue_a_session_or_match_a_provider_page() {
        let start = Url::parse(
            "https://chat.example.test/team/oauth/gitlab/mobile_login?redirect_to=fixture",
        )
        .unwrap();
        let attempt = ManualReturn {
            complete: start.join("../../signup/gitlab/complete").unwrap(),
            base: "https://chat.example.test/team".into(),
            start,
            issued: Cell::new(None),
        };
        let response = |url: &str, status| {
            MainDocument::from_response(&attempt, url, status, || panic!("no session at start"))
        };
        let address = attempt.start.as_str();
        assert!(response(address, 302).is_none());
        assert!(response("https://provider.example.test/login", 200).is_none());
        assert!(response(address.split('?').next().unwrap(), 200).is_none());
        for target in [
            attempt.base.as_str(),
            address,
            "https://public.example.test/team",
        ] {
            let activate =
                |clicked| attempt.clicked_return(clicked, target, || response(address, 200));
            assert_eq!(activate(false), None);
            assert_eq!(activate(true), Some(Err(PresentationError::Unavailable)));
        }
        attempt.issued.set(Some([1; 32]));
        assert!(response(address, 200).is_none());
    }

    #[test]
    fn only_a_selected_return_matching_the_issued_session_finishes_sign_in() {
        let base = "https://chat.example.test/team";
        let complete = Url::parse(&format!("{base}/signup/gitlab/complete")).unwrap();
        let returned = format!("{complete}?code=test&state=attempt");
        let attempt = ManualReturn {
            start: Url::parse(&format!("{base}/oauth/gitlab/mobile_login")).unwrap(),
            issued: Cell::new(Some(Sha256::digest(b"attempt").into())),
            complete,
            base: base.to_owned(),
        };
        let raw = format!(
            "{}?MMAUTHTOKEN=test-session&MMCSRF=test-csrf",
            crate::authentication::browser::CALLBACK
        );
        let decide = |clicked, value: Option<&str>| {
            attempt.clicked_return(clicked, &raw, || {
                MainDocument::from_response(&attempt, &returned, 200, || value.map(Into::into))
            })
        };
        assert_eq!(decide(true, Some("test-session")), Some(Ok(raw.clone())));
        assert_eq!(decide(true, None), None);
        assert_eq!(decide(true, Some("other")), None);
        assert_eq!(decide(false, Some("test-session")), None);

        // A failed exchange uses the same URL with HTTP 200 and no issuance.
        let error_link = |clicked, target| {
            attempt.clicked_return(clicked, target, || {
                MainDocument::from_response(&attempt, &returned, 200, || None)
            })
        };
        assert_eq!(
            error_link(true, base),
            Some(Err(PresentationError::Unavailable))
        );
        assert_eq!(
            error_link(true, returned.as_str()),
            Some(Err(PresentationError::Unavailable))
        );
        assert_eq!(error_link(false, returned.as_str()), None);
        assert_eq!(error_link(false, base), None);
        assert_eq!(
            error_link(true, "https://public.example.test/team"),
            Some(Err(PresentationError::Unavailable))
        );
    }
}

#[cfg(test)]
mod desktop_check;
