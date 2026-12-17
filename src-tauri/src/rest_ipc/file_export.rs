mod cached;
#[cfg(all(test, feature = "native-http-check"))]
pub(super) mod checks;
mod destination;
#[cfg(all(test, target_os = "linux"))]
mod linux_checks;
#[cfg(target_os = "macos")]
mod panel;
#[cfg(target_os = "linux")]
#[path = "file_export/linux_panel.rs"]
mod panel;
#[cfg(all(target_os = "macos", feature = "webview-check"))]
pub(crate) mod panel_check;

use super::{exchange::ExchangeError, session};
use crate::sessions::AccountSessions;
use crate::{
    app_error::PublicError,
    rest::{
        TransportError,
        file_transfer::{FileRepresentation, FileTransferError},
        is_mattermost_id,
        original_cache::OriginalError,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};
use tauri::Manager;
use tauri::{Resource, ResourceId, Runtime, Webview};
use tokio_util::sync::CancellationToken;

struct Export {
    post: Option<String>,
    file: String,
    access: super::media::AttachmentOperation,
    started: AtomicBool,
}
impl Resource for Export {}

#[derive(Debug, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ExportError {
    Busy,
    Dialog,
    Destination,
    Unavailable,
    RefreshPost {
        channel: String,
    },
    Connection {
        cause: ExchangeError,
    },
    Transport {
        cause: TransportError,
    },
    Server {
        error: PublicError,
        history_limited: bool,
    },
    UnexpectedStatus {
        status: u16,
    },
}
impl From<ExchangeError> for ExportError {
    fn from(cause: ExchangeError) -> Self {
        Self::Connection { cause }
    }
}
impl From<TransportError> for ExportError {
    fn from(cause: TransportError) -> Self {
        Self::Transport { cause }
    }
}
impl From<OriginalError> for ExportError {
    fn from(error: OriginalError) -> Self {
        match error {
            OriginalError::Transport(cause) => cause.into(),
            OriginalError::Transfer(cause) => cause.into(),
            _ => Self::Unavailable,
        }
    }
}
impl From<FileTransferError> for ExportError {
    fn from(error: FileTransferError) -> Self {
        match error {
            FileTransferError::Transport(cause) => Self::Transport { cause },
            FileTransferError::Server {
                error,
                history_limited,
            } => Self::Server {
                error,
                history_limited,
            },
            FileTransferError::UnexpectedStatus(status) => Self::UnexpectedStatus { status },
            FileTransferError::Destination(_) => Self::Destination,
        }
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SaveResult {
    Missing,
    Saved,
    Cancelled,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Source {
    Server,
    Cache,
}

fn name_for_panel(name: Option<String>) -> Option<String> {
    name.filter(|value| {
        let trimmed = value.trim();
        !trimmed.is_empty()
            && trimmed != "."
            && trimmed != ".."
            && value.len() <= 255
            && !value
                .chars()
                .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':'))
    })
}

#[tauri::command]
pub(crate) fn prepare_file_export<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    file_id: String,
    post_id: Option<String>,
) -> Result<Option<ResourceId>, ExportError> {
    if !is_mattermost_id(&file_id) || post_id.as_deref().is_some_and(|p| !is_mattermost_id(p)) {
        return Err(TransportError::OperationDenied.into());
    }
    let account = session(&webview, rid)?;
    if !account.http.has_account() {
        return Err(TransportError::SessionUnavailable.into());
    }
    let Ok(mut resources) = account.open_resources() else {
        return Ok(None);
    };
    Ok(Some(resources.add(Export {
        post: post_id,
        file: file_id,
        access: super::media::AttachmentOperation::new(account.lifetime.child_token()),
        started: AtomicBool::new(false),
    })))
}

#[tauri::command]
pub(crate) fn cancel_file_export<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
) -> Result<(), ExportError> {
    let account = session(&webview, rid)?;
    if let Ok(request) = account.open_resources()?.take::<Export>(operation) {
        request.access.cancel.cancel();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn save_attachment<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    suggested_name: Option<String>,
    source: Source,
    online: bool,
) -> Result<SaveResult, ExportError> {
    let window = webview.window();
    let name = name_for_panel(suggested_name);
    save_with_picker(
        webview,
        rid,
        operation,
        source,
        online,
        async move |cancel| panel::choose(window, name, &cancel).await,
    )
    .await
}

async fn save_with_picker<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    source: Source,
    online: bool,
    choose: impl AsyncFnOnce(CancellationToken) -> Result<Option<destination::PickedFile>, ExportError>,
) -> Result<SaveResult, ExportError> {
    let account = session(&webview, rid)?;
    let request = {
        let Ok(resources) = account.open_resources() else {
            return Ok(SaveResult::Cancelled);
        };
        resources
            .get::<Export>(operation)
            .map_err(|_| ExchangeError::UnknownExchange)?
    };
    if request.started.swap(true, Ordering::AcqRel) {
        return Err(ExportError::Busy);
    }
    let attempt = async {
        if matches!(source, Source::Server) && !online {
            return Err(ExportError::Unavailable);
        }
        let sessions = webview.state::<AccountSessions>();
        let (proof, expected) = super::media::authorize_attachment(
            &account,
            &sessions,
            request.post.clone(),
            &request.file,
            online,
            &request.access,
            crate::history::AttachmentFormat::Original,
        )
        .await
        .map_err(|e| match e {
            super::media::Error::RefreshPost(channel) => ExportError::RefreshPost { channel },
            _ => ExportError::Unavailable,
        })?;
        let cache = account.http.original_cache(&sessions).await?;
        let cached = if matches!(source, Source::Cache) {
            let Some(file) = cache.open(&request.file).await? else {
                return Ok(SaveResult::Missing);
            };
            Some(file)
        } else {
            None
        };
        let Some(choice) = choose(request.access.cancel.clone()).await? else {
            return Ok(SaveResult::Cancelled);
        };
        if request.access.cancel.is_cancelled() {
            return Ok(SaveResult::Cancelled);
        }
        let mut output = open_destination(choice).await?;
        let mut server_read = None;
        let held = if let Some(file) = cached {
            let mut input = tokio::fs::File::from_std(file);
            if !cached::stage(&mut input, output.staging_stream(), &request.access.cancel).await? {
                return Ok(SaveResult::Cancelled);
            }
            Some(input.into_std().await)
        } else {
            let read = account
                .http
                .begin_file_read(&request.file, &request.access.cancel)
                .await?;
            let (_, bytes) = cache
                .write_to(
                    &read,
                    FileRepresentation::Original,
                    output.staging_stream(),
                    &request.access.cancel,
                    None,
                    |_, _| {},
                )
                .await?;
            server_read = Some((read, bytes));
            None
        };
        let history = cache.into_history();
        let mut locked = history.clone().lock_owned().await;
        let publication = server_read.clone();
        let owner = account.clone();
        let pending = request.clone();
        let saved = tokio::task::spawn_blocking(move || {
            locked
                .publish_attachment(&proof, &expected, held.as_ref(), || {
                    let resources = owner.open_resources()?;
                    if pending.access.cancel.is_cancelled()
                        || !resources
                            .get::<Export>(operation)
                            .is_ok_and(|r| Arc::ptr_eq(&r, &pending))
                    {
                        return Ok(SaveResult::Cancelled);
                    }
                    let Some(_generation) = owner.http.hold_image_delivery() else {
                        return Ok(SaveResult::Cancelled);
                    };
                    let _file = match publication.as_ref() {
                        Some((read, _)) => match read.publication_guard() {
                            Some(guard) => Some(guard),
                            None => return Ok(SaveResult::Cancelled),
                        },
                        None => None,
                    };
                    output.publish().map_err(|_| ExportError::Destination)?;
                    Ok(SaveResult::Saved)
                })
                .map_err(ExchangeError::from)?
                .unwrap_or(Err(ExportError::Unavailable))
        })
        .await
        .map_err(|_| ExportError::Destination)??;
        if matches!(saved, SaveResult::Saved)
            && let Some((read, bytes)) = server_read
            && bytes > 0
        {
            account.http.confirm_external_image(read, history, None);
        }
        Ok(saved)
    }
    .await;
    if matches!(attempt, Err(ExportError::RefreshPost { .. }))
        && !request.access.cancel.is_cancelled()
    {
        request.started.store(false, Ordering::Release);
        return attempt;
    }
    if let Ok(mut resources) = account.open_resources()
        && resources
            .get::<Export>(operation)
            .is_ok_and(|current| Arc::ptr_eq(&current, &request))
    {
        let _ = resources.take::<Export>(operation);
    }
    if request.access.cancel.is_cancelled() && !matches!(attempt, Ok(SaveResult::Saved)) {
        return Ok(SaveResult::Cancelled);
    }
    attempt
}

async fn open_destination(
    choice: destination::PickedFile,
) -> Result<destination::Destination, ExportError> {
    tokio::task::spawn_blocking(move || destination::Destination::open(choice))
        .await
        .map_err(|_| ExportError::Destination)?
        .map_err(|_| ExportError::Destination)
}

#[cfg(target_os = "linux")]
pub(crate) async fn save_bytes<R: Runtime>(
    window: tauri::Window<R>,
    name: &str,
    mut bytes: &[u8],
) -> Result<bool, ExportError> {
    let cancel = CancellationToken::new();
    let Some(choice) = panel::choose(window, Some(name.into()), &cancel).await? else {
        return Ok(false);
    };
    let mut output = open_destination(choice).await?;
    if !cached::stage(&mut bytes, output.staging_stream(), &cancel).await? {
        return Ok(false);
    }
    tokio::task::spawn_blocking(move || output.publish())
        .await
        .map_err(|_| ExportError::Destination)?
        .map_err(|_| ExportError::Destination)?;
    Ok(true)
}

pub(super) async fn save_media<R: Runtime>(
    window: tauri::Window<R>,
    mut input: Box<dyn tokio::io::AsyncRead + Send + Unpin>,
    name: String,
    cancel: &CancellationToken,
    account: &crate::rest::RestConnection,
) -> Result<(), super::media::Error> {
    use super::media::Error;
    use tokio::io::AsyncWriteExt;
    let Some(choice) = panel::choose(window, name_for_panel(Some(name)), cancel)
        .await
        .map_err(|_| Error::Unavailable)?
    else {
        return Err(Error::Cancelled);
    };
    let mut output = open_destination(choice)
        .await
        .map_err(|_| Error::Unavailable)?;
    tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(Error::Cancelled),
        result = async {
            tokio::io::copy(&mut input, output.staging_stream()).await?;
            output.staging_stream().flush().await
        } => result.map_err(|_| Error::Unavailable)?,
    }
    let _generation = account.hold_image_delivery().ok_or(Error::Cancelled)?;
    if cancel.is_cancelled() {
        return Err(Error::Cancelled);
    }
    output.publish().map_err(|_| Error::Unavailable)
}

#[cfg(test)]
pub(in crate::rest_ipc) async fn save_to<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: ResourceId,
    source: Source,
    online: bool,
    path: &std::path::Path,
) -> Result<SaveResult, ExportError> {
    save_with_picker(webview, rid, operation, source, online, async |_| {
        destination::PickedFile::for_test(path)
            .map(Some)
            .map_err(|_| ExportError::Destination)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        rest::RestConnection,
        rest_ipc::exchange::Session,
        sessions::fixture::{TestVault, using},
    };
    use std::sync::Arc;
    use tauri::test::mock_builder;
    use tauri::{Manager, WebviewWindowBuilder};

    #[tokio::test]
    async fn cancelling_one_signed_export_only_consumes_its_own_operation() {
        let app = crate::build(mock_builder(), crate::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let view: &Webview<_> = main.as_ref();
        let accounts = using(Arc::new(TestVault::default()));
        let user = "u".repeat(26);
        let mut connections = Vec::new();
        for base in ["https://first.example.test", "https://second.example.test"] {
            accounts
                .activate(base, &user, "local-file-test")
                .await
                .unwrap();
            let native = RestConnection::new(base)
                .unwrap()
                .for_account(&accounts, &user)
                .await
                .unwrap();
            let rid = view.resources_table().add(Session::new(native));
            let op = prepare_file_export(view.clone(), rid, "f".repeat(26), None)
                .unwrap()
                .unwrap();
            let held = session(view, rid)
                .unwrap()
                .open_resources()
                .unwrap()
                .get::<Export>(op)
                .unwrap();
            connections.push((rid, op, held));
        }
        let (one, op, first) = &connections[0];
        let (_, _, second) = &connections[1];
        assert!(prepare_file_export(view.clone(), *one, "bad".into(), None).is_err());
        cancel_file_export(view.clone(), *one, *op).unwrap();
        assert!(first.access.cancel.is_cancelled());
        assert!(!second.access.cancel.is_cancelled());
        assert!(
            session(view, *one)
                .unwrap()
                .open_resources()
                .unwrap()
                .get::<Export>(*op)
                .is_err()
        );
        super::super::close_rest_connection(view.clone(), connections[1].0).unwrap();
        assert!(second.access.cancel.is_cancelled());
    }

    #[test]
    fn suggestions_are_single_editable_file_names() {
        for name in [
            "",
            ".",
            "..",
            "  .. ",
            "a/b",
            "a\\b",
            "line\nfeed",
            "path:name",
        ] {
            assert_eq!(name_for_panel(Some(name.to_owned())), None);
        }
        assert_eq!(name_for_panel(Some("x".repeat(256))), None);
        assert_eq!(name_for_panel(None), None);
        assert_eq!(
            name_for_panel(Some("Прогноз за год.pdf".into())).as_deref(),
            Some("Прогноз за год.pdf")
        );
    }
    #[tokio::test]
    async fn retiring_a_registered_owner_ends_prepared_and_new_exports() {
        let app = crate::build(mock_builder(), crate::context()).unwrap();
        let main = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let view: &Webview<_> = main.as_ref();
        let accounts = using(Arc::new(TestVault::default()));
        let base = "https://retired-owner.example.test";
        let user = "u".repeat(26);
        let file = "f".repeat(26);
        accounts
            .activate(base, &user, "export-fixture")
            .await
            .unwrap();
        let signed = RestConnection::new(base)
            .unwrap()
            .for_account(&accounts, &user)
            .await
            .unwrap();
        let rid = view.resources_table().add(Session::new(signed));
        let operation = prepare_file_export(view.clone(), rid, file.clone(), None)
            .unwrap()
            .unwrap();
        assert!(matches!(
            save_attachment(
                view.clone(),
                rid,
                operation.wrapping_add(1),
                None,
                Source::Server,
                true
            )
            .await,
            Err(ExportError::Connection {
                cause: ExchangeError::UnknownExchange
            })
        ));

        // Keep the WebView resource registered. Another caller has forgotten this login.
        accounts.forget(base, &user).await.unwrap();
        assert!(session(view, rid).unwrap().lifetime.is_cancelled());
        assert!(
            prepare_file_export(view.clone(), rid, file.clone(), None)
                .unwrap()
                .is_none()
        );
        assert!(matches!(
            save_attachment(view.clone(), rid, operation, None, Source::Server, true).await,
            Ok(SaveResult::Cancelled)
        ));

        crate::rest_ipc::clear_connections(view);
        assert!(matches!(
            prepare_file_export(view.clone(), rid, file.clone(), None),
            Err(ExportError::Connection {
                cause: ExchangeError::UnknownConnection
            })
        ));
        let anonymous = view
            .resources_table()
            .add(Session::new(RestConnection::new(base).unwrap()));
        assert!(matches!(
            prepare_file_export(view.clone(), anonymous, file, None),
            Err(ExportError::Transport {
                cause: TransportError::SessionUnavailable
            })
        ));
    }
}
