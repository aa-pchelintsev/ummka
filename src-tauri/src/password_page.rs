use crate::entry_language::Language;
use crate::{
    authentication::{NativeAuthentication, form::PasswordForm},
    registry_ipc::read_installation_selection,
    sessions::AccountSessions,
};
use gtk::prelude::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{Manager, Runtime, Webview};
use tokio::sync::oneshot;

mod view;

static PAGES: crate::system_presentation::Presentations<()> =
    crate::system_presentation::Presentations::new();

struct Reservation(uuid::Uuid);
impl Drop for Reservation {
    fn drop(&mut self) {
        PAGES.release(self.0);
    }
}

#[tauri::command]
pub(super) fn dismiss_password_sign_in(request_id: uuid::Uuid) -> bool {
    PAGES.deliver(request_id, Ok(()))
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Appearance {
    System,
    Light,
    Dark,
}

#[derive(Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum LoginIdentifier {
    Email,
    Username,
    Ldap,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Presentation {
    server_url: String,
    initial_login: Option<String>,
    initial_message: Option<String>,
    site_name: String,
    login_label: String,
    appearance: Appearance,
    high_contrast: bool,
    keyboard_navigation: bool,
    password_identifiers: Vec<LoginIdentifier>,
    language: Language,
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(super) enum Outcome<T = crate::authentication::history_reset::Prompt> {
    Back,
    Cancelled,
    SignedIn { user_id: String },
    ResetRequired { prompt: T, login: String },
}

#[derive(Serialize)]
pub(super) struct PresentationResult {
    #[serde(flatten)]
    outcome: Outcome,
    keyboard_navigation: bool,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum OpenError {
    Registry,
    SelectionChanged,
    Unavailable,
    Busy,
}

#[tauri::command]
pub(super) async fn present_password_sign_in<R: Runtime>(
    webview: Webview<R>,
    presentation: Presentation,
    on_started: tauri::ipc::Channel<String>,
) -> Result<PresentationResult, OpenError> {
    let reset_owner = crate::authentication::history_reset::ResetOwner::begin(&webview);
    let selection = read_installation_selection(webview.app_handle().clone())
        .await
        .map_err(|_| OpenError::Registry)?;
    if selection.selected.as_deref() != Some(&presentation.server_url) {
        return Err(OpenError::SelectionChanged);
    }
    let client =
        NativeAuthentication::new(&presentation.server_url).map_err(|_| OpenError::Unavailable)?;
    let form = Arc::new(PasswordForm::new(
        client,
        webview.state::<AccountSessions>().inner().clone(),
    ));
    let window = webview
        .get_webview_window(webview.label())
        .ok_or(OpenError::Unavailable)?;
    let (id, mut dismissed) = PAGES.reserve().map_err(|_| OpenError::Busy)?;
    let owner = Reservation(id);
    on_started
        .send(id.to_string())
        .map_err(|_| OpenError::Unavailable)?;
    let (send, receive) = oneshot::channel();
    webview
        .run_on_main_thread(move || {
            gtk::glib::MainContext::default().spawn_local(async move {
                let result = async {
                    let container = window.default_vbox().map_err(|_| OpenError::Unavailable)?;
                    if dismissed.try_recv().is_ok() {
                        return Ok(PresentationResult {
                            outcome: Outcome::Cancelled,
                            keyboard_navigation: presentation.keyboard_navigation,
                        });
                    }
                    let previous: Vec<_> = container
                        .children()
                        .into_iter()
                        .filter(|w| w.is_visible())
                        .collect();
                    let page = view::Page::new(
                        presentation,
                        form,
                        &window.gtk_window().map_err(|_| OpenError::Unavailable)?,
                    )?;
                    container.pack_start(&page.root, true, true, 0);
                    for child in &previous {
                        child.hide();
                    }
                    let outcome = tokio::select! {
                        biased;
                        _ = &mut dismissed => Ok(Outcome::Cancelled),
                        value = page.present() => value,
                    };
                    let keyboard_navigation =
                        page.root.style_context().has_class("keyboard-navigation");
                    container.remove(&page.root);
                    for child in previous {
                        child.show();
                    }
                    let _ = window.with_webview(|web| {
                        web.inner().grab_focus();
                    });
                    outcome.and_then(|outcome| {
                        Ok(PresentationResult {
                            outcome: match outcome {
                                Outcome::SignedIn { user_id } => Outcome::SignedIn { user_id },
                                Outcome::Cancelled => Outcome::Cancelled,
                                Outcome::Back => Outcome::Back,
                                Outcome::ResetRequired { prompt, login } => {
                                    Outcome::ResetRequired {
                                        prompt: reset_owner
                                            .present(prompt)
                                            .ok_or(OpenError::Unavailable)?,
                                        login,
                                    }
                                }
                            },
                            keyboard_navigation,
                        })
                    })
                }
                .await;
                drop(owner);
                let _ = send.send(result);
            });
        })
        .map_err(|_| OpenError::Unavailable)?;
    receive.await.map_err(|_| OpenError::Unavailable)?
}
