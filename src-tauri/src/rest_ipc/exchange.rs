use super::response::{self, ResponseBody, ResponseHead};
use crate::{
    rest::{RestConnection, TransportError},
    sessions::AccountSessions,
};
use reqwest::{
    Method, Request, Url,
    header::{HeaderName, HeaderValue},
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{Resource, ResourceId, ResourceTable};
use tokio::sync::Mutex as AsyncMutex;
use tokio_util::sync::CancellationToken;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ExchangeError {
    UnknownConnection,
    UnknownExchange,
    UnknownMembershipChange,
    UnknownHistoryLoad,
    UnknownDirectoryLoad,
    InvalidDirectory,
    InvalidHistoryRequest,
    InvalidExchangeState,
    EventStreamFailed,
    Cancelled,
    SupersededPreference,
    EmojiRetryAfter(u64),
    #[serde(untagged)]
    Transport(TransportError),
}

enum Phase {
    Prepared,
    Body(ResponseBody),
}

struct Exchange {
    // A guard held across the await represents the sending or reading stage.
    phase: AsyncMutex<Phase>,
    cancel: CancellationToken,
    composer_preference_reservation: Option<ResourceId>,
}
impl Resource for Exchange {}

pub(super) struct Session {
    pub(super) http: Arc<RestConnection>,
    pub(super) emoji: super::image_resource::EmojiCache,
    resources: Mutex<ResourceTable>,
    pub(super) events: Mutex<super::events::WindowEvents>,
    // A new observer resumes only after the previous reader releases its committed position.
    pub(super) event_position: AsyncMutex<Option<crate::realtime::EventCursor>>,
    pub(super) membership_position: Mutex<Option<crate::realtime::EventCursor>>,
    pub(super) history: super::history::LocalHistory,
    pub(super) lifetime: CancellationToken,
}

impl Resource for Session {
    fn close(self: Arc<Self>) {
        let mut active = self.resources.lock().unwrap();
        self.lifetime.cancel();
        *active = ResourceTable::default();
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.lifetime.cancel();
    }
}

impl Session {
    pub(super) fn new(http: RestConnection) -> Self {
        let lifetime = http.lifetime();
        Self {
            http: Arc::new(http),
            emoji: Default::default(),
            resources: Mutex::default(),
            events: Mutex::default(),
            event_position: AsyncMutex::default(),
            membership_position: Mutex::default(),
            history: super::history::LocalHistory::new(),
            lifetime,
        }
    }

    /// Owned pending operations are consumed once, never borrowed.
    pub(super) fn take_pending<T: Resource>(
        &self,
        id: ResourceId,
        missing: ExchangeError,
    ) -> Result<T, ExchangeError> {
        self.open_resources()?
            .take::<T>(id)
            .ok()
            .and_then(Arc::into_inner)
            .ok_or(missing)
    }

    pub(super) fn open_resources(
        &self,
    ) -> Result<std::sync::MutexGuard<'_, ResourceTable>, ExchangeError> {
        let active = self.resources.lock().unwrap();
        if self.lifetime.is_cancelled() {
            return Err(ExchangeError::UnknownConnection);
        }
        Ok(active)
    }

    /// Release a retained result if the parent login retires before the WebView closes.
    pub(super) fn retain_until_retired<T: Resource>(
        self: &Arc<Self>,
        resource: T,
        released: CancellationToken,
    ) -> Result<ResourceId, ExchangeError> {
        let id = self.open_resources()?.add(resource);
        let owner = Arc::downgrade(self);
        let lifetime = self.lifetime.clone();
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                _ = released.cancelled() => {},
                _ = lifetime.cancelled() => {
                    if let Some(owner) = owner.upgrade() {
                        let _ = owner.resources.lock().unwrap().take::<T>(id);
                    }
                }
            }
        });
        Ok(id)
    }

    pub(super) fn prepare(
        &self,
        composer_preference_reservation: Option<ResourceId>,
    ) -> Result<ResourceId, ExchangeError> {
        let mut active = self.open_resources()?;
        Ok(active.add(Exchange {
            phase: AsyncMutex::new(Phase::Prepared),
            cancel: self.lifetime.child_token(),
            composer_preference_reservation,
        }))
    }

    pub(super) fn finish_if_open<T>(
        &self,
        value: Result<T, ExchangeError>,
    ) -> Result<T, ExchangeError> {
        let _guard = self.resources.lock().unwrap();
        if self.lifetime.is_cancelled() {
            return Err(ExchangeError::Cancelled);
        }
        value
    }

    fn exchange(&self, id: ResourceId) -> Result<Arc<Exchange>, ExchangeError> {
        let active = self.resources.lock().unwrap();
        if self.lifetime.is_cancelled() {
            return Err(ExchangeError::UnknownConnection);
        }
        active
            .get::<Exchange>(id)
            .map_err(|_| ExchangeError::UnknownExchange)
    }

    pub(super) fn cancel(&self, id: ResourceId) -> Result<(), ExchangeError> {
        let mut active = self.resources.lock().unwrap();
        if self.lifetime.is_cancelled() {
            return Err(ExchangeError::UnknownConnection);
        }
        let exchange = active
            .take::<Exchange>(id)
            .map_err(|_| ExchangeError::UnknownExchange)?;
        exchange.cancel.cancel();
        Ok(())
    }

    // Commit completion under the same lock used by explicit cancellation and owner cleanup.
    fn complete<T>(
        &self,
        id: ResourceId,
        exchange: &Arc<Exchange>,
        result: Result<T, ExchangeError>,
        terminal: bool,
    ) -> Result<T, ExchangeError> {
        let mut active = self.resources.lock().unwrap();
        if self.lifetime.is_cancelled()
            || !active
                .get::<Exchange>(id)
                .is_ok_and(|entry| Arc::ptr_eq(&entry, exchange))
        {
            return Err(ExchangeError::Cancelled);
        }
        if terminal || result.is_err() {
            // Another caller may already hold an Arc while waiting to acquire this exchange.
            active
                .take::<Exchange>(id)
                .expect("registered exchange")
                .cancel
                .cancel();
        }
        result
    }

    pub(super) async fn send(
        &self,
        id: ResourceId,
        method: &str,
        url: &str,
        headers: Vec<(String, String)>,
        body: Option<String>,
        sessions: &AccountSessions,
    ) -> Result<ResponseHead, ExchangeError> {
        let exchange = self.exchange(id)?;
        let mut phase = exchange
            .phase
            .try_lock()
            .map_err(|_| ExchangeError::InvalidExchangeState)?;
        if !matches!(*phase, Phase::Prepared) {
            return Err(ExchangeError::InvalidExchangeState);
        }
        let request = async {
            let request = request(method, url, headers, body).map_err(ExchangeError::Transport)?;
            if let Some(reservation) = exchange.composer_preference_reservation {
                self.http
                    .check_request(&request)
                    .map_err(ExchangeError::Transport)?;
                self.authorize_recent_schedule_send(
                    sessions,
                    reservation,
                    &request,
                    &exchange.cancel,
                )
                .await?;
            }
            self.http
                .exchange(request, response::split)
                .await
                .map_err(ExchangeError::Transport)
        };
        let result = tokio::select! {
            biased;
            _ = exchange.cancel.cancelled() => return Err(ExchangeError::Cancelled),
            result = request => result,
        };
        let terminal = result.as_ref().is_ok_and(|(head, _)| !head.has_body);
        let (head, body) = self.complete(id, &exchange, result, terminal)?;
        if head.has_body {
            *phase = Phase::Body(body);
        }
        Ok(head)
    }

    #[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
    pub(super) async fn choose_team_icon<R: tauri::Runtime>(
        &self,
        window: &tauri::WebviewWindow<R>,
        id: ResourceId,
        team_id: &str,
        max_bytes: u64,
    ) -> Result<crate::rest::team_icon::TeamIconWrite, ExchangeError> {
        use crate::{device_document::picker, rest::team_icon::TeamIconWrite};

        let exchange = self.exchange(id)?;
        let phase = exchange
            .phase
            .try_lock()
            .map_err(|_| ExchangeError::InvalidExchangeState)?;
        if !matches!(*phase, Phase::Prepared) || exchange.composer_preference_reservation.is_some()
        {
            return Err(ExchangeError::InvalidExchangeState);
        }
        if !self.http.has_account() || !crate::rest::is_mattermost_id(team_id) {
            return self.complete(
                id,
                &exchange,
                Err(ExchangeError::Transport(TransportError::OperationDenied)),
                true,
            );
        }
        let cancel = &exchange.cancel;
        let select = async {
            let mut selected = match picker::pick(window, picker::SelectionMode::One, cancel).await
            {
                Ok(selected) => selected,
                Err(picker::PresentationError::Cancelled) => return TeamIconWrite::Cancelled,
                Err(_) => return TeamIconWrite::Unavailable,
            };
            let Some(picked) = selected.pop() else {
                return TeamIconWrite::Unavailable;
            };
            let Ok(source) = picked.into_source().await else {
                return TeamIconWrite::Unavailable;
            };
            self.http
                .upload_team_icon(team_id, max_bytes, source, cancel)
                .await
        };
        let outcome = tokio::select! {
            biased;
            _ = cancel.cancelled() => Err(ExchangeError::Cancelled),
            outcome = select => Ok(outcome),
        };
        self.complete(id, &exchange, outcome, true)
    }

    pub(super) async fn read(&self, id: ResourceId) -> Result<Vec<u8>, ExchangeError> {
        let exchange = self.exchange(id)?;
        let mut phase = exchange
            .phase
            .try_lock()
            .map_err(|_| ExchangeError::InvalidExchangeState)?;
        let Phase::Body(response) = &mut *phase else {
            return Err(ExchangeError::InvalidExchangeState);
        };
        let result = tokio::select! {
            biased;
            _ = exchange.cancel.cancelled() => return Err(ExchangeError::Cancelled),
            result = response.next() => result,
        };
        let eof = result.as_ref().is_ok_and(Vec::is_empty);
        self.complete(id, &exchange, result.map_err(ExchangeError::Transport), eof)
    }
}

fn request(
    method: &str,
    url: &str,
    headers: Vec<(String, String)>,
    body: Option<String>,
) -> Result<Request, TransportError> {
    let method =
        Method::from_bytes(method.as_bytes()).map_err(|_| TransportError::OperationDenied)?;
    let url = Url::parse(url).map_err(|_| TransportError::OutsideInstallation)?;
    let mut request = Request::new(method, url);
    for (name, value) in headers {
        let name =
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| TransportError::OperationDenied)?;
        let bytes = value
            .chars()
            .map(|c| u8::try_from(u32::from(c)))
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| TransportError::OperationDenied)?;
        let value = HeaderValue::from_bytes(&bytes).map_err(|_| TransportError::OperationDenied)?;
        request.headers_mut().append(name, value);
    }
    *request.body_mut() = body.map(Into::into);
    Ok(request)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::oneshot;

    #[test]
    fn request_body_preserves_absence_empty_text_and_original_utf8_bytes() {
        for text in [None, Some(""), Some("\u{feff}  [\"Привет 👋\"]\n")] {
            let req = request(
                "POST",
                "https://fixture.invalid/api/v4/users/ids",
                vec![],
                text.map(str::to_owned),
            )
            .unwrap();
            assert_eq!(
                req.body().and_then(reqwest::Body::as_bytes),
                text.map(str::as_bytes)
            );
        }
    }

    #[tokio::test]
    async fn cleanup_wins_over_a_late_completion() {
        let session = Arc::new(Session::new(
            RestConnection::new("https://chat.example.test").unwrap(),
        ));
        let id = session.prepare(None).unwrap();
        let held = session.exchange(id).unwrap();
        let (ready, started) = oneshot::channel();
        let (release, wait) = oneshot::channel();
        let owner = session.clone();
        let late = tokio::spawn(async move {
            ready.send(()).unwrap();
            wait.await.unwrap();
            owner.complete(id, &held, Ok(()), false)
        });
        started.await.unwrap();
        session.clone().close();
        release.send(()).unwrap();
        assert_eq!(late.await.unwrap(), Err(ExchangeError::Cancelled));
        assert_eq!(session.prepare(None), Err(ExchangeError::UnknownConnection));
        assert_eq!(session.resources.lock().unwrap().names().count(), 0);
    }

    #[test]
    fn a_terminal_result_invalidates_handles_already_looked_up_by_another_caller() {
        let owner = Session::new(RestConnection::new("https://chat.example.test").unwrap());
        let id = owner.prepare(None).unwrap();
        let held = owner.exchange(id).unwrap();
        owner.complete(id, &held, Ok(()), true).unwrap();
        assert!(held.cancel.is_cancelled());
        assert_eq!(owner.cancel(id), Err(ExchangeError::UnknownExchange));
    }
}
