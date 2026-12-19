//! Single bounded ranges of a signed attachment. Never buffer a full response from the server.
use super::{RestConnection, TransportError, file_transfer::FileRepresentation};
use crate::native_http::{BoundedBodyError, bounded_body};
use reqwest::{StatusCode, header};
use std::time::Duration;

pub(crate) const BLOCK: u64 = 512 * 1024;
pub(crate) const VIDEO_TIMEOUT: Duration = Duration::from_secs(30);

pub(crate) struct VideoBlock {
    pub start: u64,
    pub total: u64,
    pub bytes: Vec<u8>,
}

impl RestConnection {
    pub(crate) async fn video_block(
        &self,
        file: &str,
        start: u64,
    ) -> Result<VideoBlock, TransportError> {
        let end = start.saturating_add(BLOCK - 1);
        let mut request = FileRepresentation::Original.request(&self.base, file)?;
        *request.timeout_mut() = Some(VIDEO_TIMEOUT);
        request.headers_mut().insert(
            header::RANGE,
            format!("bytes={start}-{end}").parse().unwrap(),
        );
        request.headers_mut().insert(
            header::ACCEPT_ENCODING,
            header::HeaderValue::from_static("identity"),
        );
        self.account
            .as_ref()
            .ok_or(TransportError::SessionUnavailable)?
            .dispatch(|token| async move {
                token.authorize(&mut request);
                let mut response = self.send_signed(request, &token).await?;
                if response.status() == StatusCode::OK {
                    return Err(TransportError::RangeUnsupported);
                }
                if response.status() != StatusCode::PARTIAL_CONTENT {
                    return Err(TransportError::OperationDenied);
                }
                let reported = response
                    .headers()
                    .get(header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .ok_or(TransportError::OperationDenied)?;
                let total = reported
                    .rsplit_once('/')
                    .and_then(|(_, n)| n.parse::<u64>().ok())
                    .filter(|n| *n > start)
                    .ok_or(TransportError::OperationDenied)?;
                let last = end.min(total - 1);
                if reported != format!("bytes {start}-{last}/{total}") {
                    return Err(TransportError::OperationDenied);
                }
                let size = (last - start + 1) as usize;
                let bytes = bounded_body(&mut response, size)
                    .await
                    .map_err(|err| match err {
                        BoundedBodyError::Network => TransportError::Network,
                        BoundedBodyError::TooLarge => TransportError::OperationDenied,
                    })?;
                if bytes.len() != size {
                    return Err(TransportError::OperationDenied);
                }
                Ok(VideoBlock {
                    start,
                    total,
                    bytes,
                })
            })
            .await
    }
}
