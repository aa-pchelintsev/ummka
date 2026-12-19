use super::{RestConnection, TransportError, is_mattermost_id};
use crate::app_error::{self, PublicError};
use crate::sessions::SessionToken;
use reqwest::{Request, Response, StatusCode, Url};
use serde::Deserialize;
use std::{fmt, io, sync::LazyLock};
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio_util::sync::CancellationToken;

#[cfg(test)]
mod tests;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
pub enum FileRepresentation {
    #[serde(rename = "GetFile")]
    Original,
    #[serde(rename = "GetFileThumbnail")]
    Thumbnail,
    #[serde(rename = "GetFilePreview")]
    Preview,
}

#[derive(Deserialize)]
struct Route<'a> {
    id: FileRepresentation,
    method: &'a str,
    path: &'a str,
}

static ROUTES: LazyLock<[Route<'static>; 3]> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../contracts/mattermost/native-files.json"
    ))
    .expect("the verified native file catalog must be valid")
});

impl FileRepresentation {
    pub(super) fn request(self, base: &Url, id: &str) -> Result<Request, TransportError> {
        if !is_mattermost_id(id) {
            return Err(TransportError::OperationDenied);
        }
        let route = ROUTES
            .iter()
            .find(|route| route.id == self)
            .expect("the native catalog defines all three file representations");
        let mut url = base.clone();
        url.path_segments_mut()
            .expect("canonical installation has a host")
            .pop_if_empty()
            .extend(
                route
                    .path
                    .trim_start_matches('/')
                    .split('/')
                    .map(|segment| if segment == "{file_id}" { id } else { segment }),
            );
        Ok(Request::new(
            route.method.parse().expect("verified file method"),
            url,
        ))
    }

    pub(super) fn at<'a>(base: &Url, url: &'a Url) -> Option<(Self, &'a str)> {
        if base.origin() != url.origin() || url.query().is_some() {
            return None;
        }
        let path = url.path().strip_prefix(base.path().trim_end_matches('/'))?;
        ROUTES.iter().find_map(|route| {
            let (before, after) = route.path.split_once("{file_id}")?;
            let id = path.strip_prefix(before)?.strip_suffix(after)?;
            is_mattermost_id(id).then_some((route.id, id))
        })
    }
}

#[derive(Debug)]
pub enum FileTransferError {
    Transport(TransportError),
    Server {
        error: PublicError,
        history_limited: bool,
    },
    UnexpectedStatus(u16),
    Destination(io::Error),
}

pub(super) enum TransferEvent {
    Refused(tokio_util::sync::DropGuard),
    Progress(u64, Option<u64>),
}

impl fmt::Display for FileTransferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Transport(error) => error.fmt(f),
            Self::Server { error, .. } => {
                write!(f, "Attachment request returned HTTP {}", error.status_code)
            }
            Self::UnexpectedStatus(status) => write!(
                f,
                "Expected the complete attachment, received HTTP {status}"
            ),
            Self::Destination(_) => f.write_str("Could not write the attachment"),
        }
    }
}

impl std::error::Error for FileTransferError {}

impl From<TransportError> for FileTransferError {
    fn from(error: TransportError) -> Self {
        Self::Transport(error)
    }
}

impl RestConnection {
    pub(crate) async fn begin_file_read(
        &self,
        id: &str,
        cancel: &CancellationToken,
    ) -> Result<crate::sessions::file_observations::FileRead, TransportError> {
        if !is_mattermost_id(id) {
            return Err(TransportError::OperationDenied);
        }
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        let login = account.lifetime();
        tokio::select! {
            biased;
            _ = login.cancelled() => Err(TransportError::SessionUnavailable),
            _ = self.owner.cancelled() => Err(TransportError::OperationInterrupted),
            _ = cancel.cancelled() => Err(TransportError::OperationInterrupted),
            read = account.file_observations.begin(id) => Ok(read),
        }
    }

    /// Writes one complete account-scoped representation. Only a flushed destination
    /// is returned. The caller owns disposal of any partial external file on failure.
    pub async fn write_attachment<W: AsyncWrite + Unpin>(
        &self,
        id: &str,
        representation: FileRepresentation,
        destination: W,
        cancel: &CancellationToken,
    ) -> Result<(W, u64), FileTransferError> {
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        let read = self.begin_file_read(id, cancel).await?;
        let mut cleanup = None;
        let result = self
            .write_observed_attachment(&read, representation, destination, cancel, None, |event| {
                if let TransferEvent::Refused(cleaned) = event {
                    let session = account.clone();
                    let id = id.to_owned();
                    cleanup = Some(tauri::async_runtime::spawn_blocking(move || {
                        session.image_deliveries.withdraw(&id);
                        drop(cleaned);
                    }));
                }
            })
            .await;
        if let Some(cleanup) = cleanup {
            cleanup
                .await
                .map_err(|_| TransportError::OperationInterrupted)?;
        }
        let (file, bytes) = result?;
        if bytes > 0 && !read.publish(None) {
            return Err(TransportError::OperationInterrupted.into());
        }
        Ok((file, bytes))
    }

    pub(super) async fn write_observed_attachment<W: AsyncWrite + Unpin>(
        &self,
        read: &crate::sessions::file_observations::FileRead,
        representation: FileRepresentation,
        destination: W,
        cancel: &CancellationToken,
        max_bytes: Option<u64>,
        mut observe: impl FnMut(TransferEvent),
    ) -> Result<(W, u64), FileTransferError> {
        let account = self
            .account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?;
        let mut request = representation.request(&self.base, &read.id)?;
        account
            .dispatch(|token| async move {
                tokio::select! {
                    biased;
                    _ = self.owner.cancelled() => Err(TransportError::OperationInterrupted),
                    _ = cancel.cancelled() => Err(TransportError::OperationInterrupted),
                    result = async {
                        token.authorize(&mut request);
                        let response = self.send_signed(request, &token).await?;
                        if matches!(response.status(), StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
                            && let Some(cleaned) = read.refuse() {
                            observe(TransferEvent::Refused(cleaned));
                        }
                        write_response(response, &token, destination, max_bytes, |written, expected| observe(TransferEvent::Progress(written, expected))).await
                    } => Ok(result),
                }
            })
            .await?
    }
}

async fn write_response<W: AsyncWrite + Unpin>(
    mut response: Response,
    token: &SessionToken,
    mut destination: W,
    max_bytes: Option<u64>,
    mut progress: impl FnMut(u64, Option<u64>),
) -> Result<(W, u64), FileTransferError> {
    let status = response.status();
    if status.is_client_error() || status.is_server_error() {
        const NAME: &str = "first-inaccessible-file-time";
        let history_limited = response.headers().get_all(NAME).iter().any(|value| {
            app_error::retention_marker(status, NAME, value.as_bytes())
                && !token.appears_in(value.as_bytes())
        });
        let error = app_error::read(&mut response, |bytes| token.appears_in(bytes)).await;
        return Err(FileTransferError::Server {
            error,
            history_limited,
        });
    }
    if status != StatusCode::OK {
        return Err(FileTransferError::UnexpectedStatus(status.as_u16()));
    }
    let expected = response.content_length();
    let check_size = |size| {
        if max_bytes.is_some_and(|limit| size > limit) {
            Err(FileTransferError::Destination(
                io::ErrorKind::FileTooLarge.into(),
            ))
        } else {
            Ok(())
        }
    };
    if let Some(size) = expected {
        check_size(size)?;
    }
    let mut written = 0_u64;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| TransportError::Network)?
    {
        check_size(written.saturating_add(chunk.len() as u64))?;
        destination
            .write_all(&chunk)
            .await
            .map_err(FileTransferError::Destination)?;
        written += chunk.len() as u64;
        progress(written, expected);
    }
    if expected.is_some_and(|length| length != written) {
        return Err(TransportError::Network.into());
    }
    destination
        .flush()
        .await
        .map_err(FileTransferError::Destination)?;
    Ok((destination, written))
}
