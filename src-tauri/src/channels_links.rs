use crate::sessions::Account;
use serde::Serialize;
use std::{collections::VecDeque, sync::Mutex};
use tauri::{AppHandle, Emitter, EventTarget, Manager, RunEvent, Runtime, State, Url};

#[derive(Clone, Serialize)]
pub(crate) struct Delivery {
    id: String,
    href: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    recipient: Option<Recipient>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Recipient {
    server_url: String,
    user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    push_snapshot: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct QueueHead {
    #[serde(flatten)]
    delivery: Delivery,
    waiting: usize,
}

#[derive(Default)]
struct Pending {
    links: VecDeque<Delivery>,
    last_id: u64,
}

#[derive(Default)]
pub(crate) struct ChannelsLinks(Mutex<Pending>);

fn canonical_link(url: &tauri::Url) -> Option<String> {
    const MAX_LINK_BYTES: usize = 8192;
    // Tauri delivers a parsed URL. Validate the address that can reach the router.
    let href = url.as_str();
    if href.len() > MAX_LINK_BYTES || href.contains("%00") {
        return None;
    }

    let https;
    let url = match url.scheme() {
        "https" => url,
        "ummka" if url.has_host() && !href.contains('\\') => {
            // Require an explicit authority before HTTPS parsing, where slashes are normalized.
            let target = href.strip_prefix("ummka://")?;
            https = tauri::Url::parse(&format!("https://{target}")).ok()?;
            &https
        }
        _ => return None,
    };
    let href = url.as_str();
    if !url.has_host()
        || url.path() == "/"
        || crate::installation_url::has_credentials(url)
        || url.query().is_some()
        || url.fragment().is_some()
        || href.len() > MAX_LINK_BYTES
    {
        return None;
    }
    Some(href.into())
}

impl ChannelsLinks {
    /// Accept only the address itself. Authentication callbacks with parameters never reach the view.
    fn offer(&self, url: &Url, account: Option<(&Account, Option<&str>)>) -> Result<bool, ()> {
        let Some(href) = canonical_link(url) else {
            return Ok(false);
        };
        let mut state = self.0.lock().expect("link inbox poisoned");
        if state.links.len() == 32 {
            return Err(());
        }
        state.last_id = state.last_id.checked_add(1).ok_or(())?;
        let id = state.last_id.to_string();
        state.links.push_back(Delivery {
            id,
            href,
            recipient: account.map(|(owner, snapshot)| Recipient {
                push_snapshot: snapshot.map(str::to_owned),
                server_url: owner.installation().to_owned(),
                user_id: owner.user_id().to_owned(),
            }),
        });
        Ok(true)
    }
}

/// Keep the queue available to a late subscriber. Only the main view gets a wakeup.
#[cfg_attr(
    not(any(
        test,
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios"
    )),
    expect(
        dead_code,
        reason = "The native link adapter has yet to be connected on this platform"
    )
)]
pub(crate) fn deliver<R: Runtime>(
    app: &AppHandle<R>,
    urls: impl IntoIterator<Item = Url>,
    account: Option<(&Account, Option<&str>)>,
    activate: impl FnOnce(),
) {
    let inbox = app.state::<ChannelsLinks>();
    let mut accepted = false;
    for url in urls {
        match inbox.offer(&url, account) {
            Ok(added) => accepted |= added,
            Err(()) => eprintln!("The external link inbox is full."),
        }
    }
    if accepted {
        activate();
        let _ = app.emit_to(EventTarget::webview("main"), "channels-link-available", ());
    }
}

// A system notification carries its original login even when the main window has switched accounts.
#[cfg(any(target_os = "macos", target_os = "linux", all(test, desktop)))]
pub(crate) fn open_notification<R: Runtime>(
    app: &AppHandle<R>,
    server: &str,
    user: &str,
    href: &str,
    activate: impl FnOnce(),
) {
    let Ok(owner) = Account::new(server, user) else {
        return;
    };
    let Ok(url) = Url::parse(href) else {
        return;
    };
    deliver(app, [url], Some((&owner, None)), activate);
}

pub(crate) fn receive<R: Runtime>(_app: &AppHandle<R>, _event: RunEvent) {
    #[cfg(any(target_os = "android", target_os = "macos", target_os = "ios"))]
    if let RunEvent::Opened { urls } = _event {
        deliver(_app, urls, None, || {
            #[cfg(target_os = "macos")]
            if let Some(window) = _app.get_webview_window("main")
                && matches!(window.is_minimized(), Ok(true))
            {
                // LaunchServices can activate the application and leave the window in the Dock.
                let _ = window.unminimize().and_then(|()| window.show());
            }
        });
    }
}

#[tauri::command]
pub(crate) fn pending_channels_link(inbox: State<'_, ChannelsLinks>) -> Option<QueueHead> {
    let state = inbox.0.lock().expect("link inbox poisoned");
    Some(QueueHead {
        delivery: state.links.front()?.clone(),
        waiting: state.links.len() - 1,
    })
}

#[tauri::command]
pub(crate) fn acknowledge_channels_link(inbox: State<'_, ChannelsLinks>, id: String) -> bool {
    let mut state = inbox.0.lock().expect("link inbox poisoned");
    if state.links.front().is_some_and(|link| link.id == id) {
        state.links.pop_front();
        #[cfg(feature = "webview-check")]
        if crate::webview_check_output::stdout_line(format_args!(
            "UMMKA_LINK_ACK {id} {}",
            std::process::id()
        ))
        .is_err()
        {
            std::process::exit(1);
        }
        true
    } else {
        false
    }
}

#[cfg(all(test, desktop))]
mod tests;
