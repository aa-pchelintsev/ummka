//! Browser callbacks belong to a native presentation, including its cancellation and lifetime.
use super::{SignInError, browser::BrowserSignIn};
use crate::sessions::{Account, AccountSessions};
pub use crate::system_presentation::PresentationError;
use crate::system_presentation::Presentations;
use tauri::{AppHandle, Runtime, WebviewWindow};
use tokio::sync::oneshot;
use uuid::Uuid;

#[cfg(target_os = "android")]
mod android;
#[cfg(all(feature = "webview-check", target_os = "android"))]
pub(crate) mod android_check;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
pub(crate) mod checks;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;

#[derive(Debug, Eq, PartialEq)]
pub enum SystemSignInError {
    Browser(PresentationError),
    SignIn(SignInError),
}

type Returned = Result<String, PresentationError>;

static PRESENTATION: Presentations<String> = Presentations::new();

struct Owner<R: Runtime> {
    app: AppHandle<R>,
    id: Uuid,
}

impl<R: Runtime> Drop for Owner<R> {
    fn drop(&mut self) {
        if PRESENTATION.release(self.id) {
            dismiss(&self.app, self.id);
        }
    }
}

fn dismiss<R: Runtime>(_app: &AppHandle<R>, _id: Uuid) {
    #[cfg(target_os = "linux")]
    linux::dismiss(_app, _id);
    #[cfg(target_os = "macos")]
    macos::dismiss(_app, _id);
    #[cfg(target_os = "android")]
    android::dismiss(_app, _id);
}

pub(crate) fn cancel<R: Runtime>(app: &AppHandle<R>, id: Uuid) -> bool {
    let cancelled = PRESENTATION.deliver(id, Err(PresentationError::Cancelled));
    if cancelled {
        dismiss(app, id);
    }
    cancelled
}

pub(crate) fn owner_closed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(id) = PRESENTATION.waiting() {
        cancel(app, id);
    }
}

impl BrowserSignIn {
    /// The caller supplies a native window and a verified installation-bound attempt.
    pub(crate) async fn sign_in_using_system_browser<R: Runtime>(
        self,
        window: &WebviewWindow<R>,
        sessions: &AccountSessions,
        language: crate::entry_language::Language,
        on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
    ) -> Result<Account, SystemSignInError> {
        let url = self.browser_url();
        let (owner, receive) = reserve(window, on_reserved).map_err(SystemSignInError::Browser)?;
        #[cfg(target_os = "linux")]
        let receive = linux::while_checking(receive, self.check_linux_gitlab()).await?;
        #[cfg(not(target_os = "linux"))]
        let _ = language;
        let handoff = tauri::async_runtime::spawn(self.receive_callback(sessions.clone(), receive));
        if let Err(error) = open(
            window,
            owner.id,
            url,
            #[cfg(target_os = "linux")]
            language,
        )
        .await
        {
            PRESENTATION.deliver(owner.id, Err(error));
        }
        handoff
            .await
            .map_err(|_| SystemSignInError::SignIn(SignInError::Interrupted))?
    }

    // Register the consumer before the platform is allowed to deliver a grant.
    pub(crate) fn receive_callback(
        self,
        sessions: AccountSessions,
        receive: oneshot::Receiver<Returned>,
    ) -> impl Future<Output = Result<Account, SystemSignInError>> + Send + 'static {
        let action = async move {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            let received = tokio::select! {
                biased;
                received = receive => received,
                _ = super::history_reset::exiting() => return Err(SystemSignInError::Browser(PresentationError::Cancelled)),
            };
            #[cfg(not(any(target_os = "linux", target_os = "macos")))]
            let received = receive.await;
            let callback = received
                .unwrap_or(Err(PresentationError::Unavailable))
                .map_err(SystemSignInError::Browser)?;
            self.complete(&sessions, callback)
                .await
                .map_err(SystemSignInError::SignIn)
        };
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        let action = super::history_reset::track(action);
        action
    }
}

fn reserve<R: Runtime>(
    window: &WebviewWindow<R>,
    on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
) -> Result<(Owner<R>, oneshot::Receiver<Returned>), PresentationError> {
    use tauri::Manager;
    let (id, receive) = PRESENTATION.reserve()?;
    let owner = Owner {
        app: window.app_handle().clone(),
        id,
    };
    on_reserved(id)?;
    Ok((owner, receive))
}

#[cfg(all(
    feature = "webview-check",
    any(target_os = "android", target_os = "macos")
))]
async fn begin<R: Runtime>(
    window: &WebviewWindow<R>,
    url: reqwest::Url,
    on_reserved: impl FnOnce(Uuid) -> Result<(), PresentationError>,
) -> Result<(Owner<R>, oneshot::Receiver<Returned>), PresentationError> {
    let (owner, receive) = reserve(window, on_reserved)?;
    open(window, owner.id, url).await?;
    Ok((owner, receive))
}

#[cfg(target_os = "macos")]
use macos::open;

#[cfg(target_os = "android")]
use android::open;

#[cfg(target_os = "linux")]
use linux::open;

#[cfg(not(any(target_os = "macos", target_os = "android", target_os = "linux")))]
async fn open<R: Runtime>(
    _window: &WebviewWindow<R>,
    _id: Uuid,
    _url: reqwest::Url,
) -> Result<(), PresentationError> {
    Err(PresentationError::Unsupported)
}
