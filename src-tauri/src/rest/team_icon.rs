use super::{
    RestConnection,
    file_upload::{SourceError, UploadProgress, stream_file, upload_route},
    is_mattermost_id,
};
use crate::{app_error, device_document::SelectedDocument, native_http::limited_body};
use futures_util::TryStreamExt;
use reqwest::{
    Body, Request, StatusCode,
    header::{CONTENT_LENGTH, CONTENT_TYPE},
    multipart,
};
use serde::{Deserialize, Serialize};
use std::{
    future::ready,
    io::{self, Cursor},
    sync::Arc,
};
use tokio::{
    io::AsyncReadExt,
    sync::{oneshot, watch},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum TeamIconWrite {
    Applied,
    Cancelled,
    Refused,
    TooLarge,
    Unauthorized,
    Unavailable,
    Unconfirmed,
    UnsupportedImage,
}

#[derive(Deserialize)]
struct Receipt {
    status: String,
}

fn image_format(header: &[u8; 8]) -> Option<(&'static str, &'static str)> {
    match header {
        b"\x89PNG\r\n\x1a\n" => Some(("image/png", "team-icon.png")),
        [0xFF, 0xD8, 0xFF, ..] => Some(("image/jpeg", "team-icon.jpg")),
        [b'B', b'M', ..] => Some(("image/bmp", "team-icon.bmp")),
        _ => None,
    }
}

fn bounded_multipart(form: multipart::Form, limit: u64) -> (String, Body, oneshot::Receiver<()>) {
    let content_type = format!("multipart/form-data; boundary={}", form.boundary());
    let (exceeded, result) = oneshot::channel();
    let mut exceeded = Some(exceeded);
    let mut total = 0_u64;
    let stream = form
        .into_stream()
        .map_err(io::Error::other)
        .and_then(move |chunk| {
            total = total.saturating_add(chunk.len() as u64);
            ready(if total > limit {
                if let Some(exceeded) = exceeded.take() {
                    let _ = exceeded.send(());
                }
                Err(io::ErrorKind::FileTooLarge.into())
            } else {
                Ok(chunk)
            })
        });
    (content_type, Body::wrap_stream(stream), result)
}

impl RestConnection {
    pub(crate) async fn upload_team_icon(
        &self,
        team_id: &str,
        max_bytes: u64,
        source: Arc<SelectedDocument>,
        cancel: &CancellationToken,
    ) -> TeamIconWrite {
        let Some(account) = self.account.as_ref() else {
            return TeamIconWrite::Unauthorized;
        };
        if !is_mattermost_id(team_id) {
            return TeamIconWrite::Unavailable;
        }
        if source.info().size.is_some_and(|size| size > max_bytes) {
            return TeamIconWrite::TooLarge;
        }
        let selected = async {
            let mut reader = source
                .open()
                .await
                .map_err(|_| TeamIconWrite::Unavailable)?;
            let mut header = [0; 8];
            match reader.read_exact(&mut header).await {
                Ok(_) => Ok((reader, header)),
                Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => {
                    Err(TeamIconWrite::UnsupportedImage)
                }
                Err(_) => Err(TeamIconWrite::Unavailable),
            }
        };
        let (reader, header) = match tokio::select! {
            biased;
            _ = cancel.cancelled() => return TeamIconWrite::Cancelled,
            _ = self.owner.cancelled() => return TeamIconWrite::Cancelled,
            selected = selected => selected,
        } {
            Ok(selected) => selected,
            Err(outcome) => return outcome,
        };
        let Some((mime, name)) = image_format(&header) else {
            return TeamIconWrite::UnsupportedImage;
        };
        let length = reader.length;
        let stop = cancel.child_token();
        let _stop_when_done = stop.clone().drop_guard();
        let (progress, _) = watch::channel(UploadProgress::Reading(0));
        let (body, mut consumed) = stream_file(
            Cursor::new(header).chain(reader),
            length,
            max_bytes,
            stop.clone(),
            progress,
        );
        let part = match length {
            Some(length) => multipart::Part::stream_with_length(body, length),
            None => multipart::Part::stream(body),
        }
        .file_name(name)
        .mime_str(mime)
        .expect("a supported team icon media type");
        let route = upload_route("SetTeamIcon");
        let mut url = self.base.clone();
        url.path_segments_mut()
            .expect("canonical installation")
            .pop_if_empty()
            .extend(
                route
                    .path
                    .trim_start_matches('/')
                    .split('/')
                    .map(|segment| {
                        if segment == "{team_id}" {
                            team_id
                        } else {
                            segment
                        }
                    }),
            );
        let builder = self.http.prepare(Request::new(
            route
                .method
                .parse()
                .expect("verified team icon upload method"),
            url,
        ));
        let form = multipart::Form::new().part("image", part);
        let (builder, mut framing_limit) = match length {
            Some(_) => (builder.multipart(form), None),
            None => {
                let (content_type, body, exceeded) = bounded_multipart(form, max_bytes);
                (
                    builder.header(CONTENT_TYPE, content_type).body(body),
                    Some(exceeded),
                )
            }
        };
        let Ok(mut request) = builder.build() else {
            return TeamIconWrite::Unavailable;
        };
        if request
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|length| length.to_str().ok()?.parse::<u64>().ok())
            .is_some_and(|length| length > max_bytes)
        {
            return TeamIconWrite::TooLarge;
        }
        tokio::select! {
            biased;
            _ = cancel.cancelled() => TeamIconWrite::Unconfirmed,
            _ = self.owner.cancelled() => TeamIconWrite::Unconfirmed,
            reply = account.dispatch(|token| async move {
                token.authorize(&mut request);
                let response = self.send_signed(request, &token).await;
                stop.cancel();
                if framing_limit.as_mut().is_some_and(|limit| limit.try_recv().is_ok()) {
                    return Ok(TeamIconWrite::TooLarge);
                }
                let completed = match consumed.try_recv() {
                    Ok(Err(SourceError::TooLarge)) => return Ok(TeamIconWrite::TooLarge),
                    Ok(Err(_)) => return Ok(TeamIconWrite::Unavailable),
                    Ok(Ok(())) => true,
                    Err(_) => false,
                };
                let Ok(mut response) = response else {
                    return Ok(TeamIconWrite::Unconfirmed);
                };
                Ok(match response.status() {
                    StatusCode::UNAUTHORIZED => TeamIconWrite::Unauthorized,
                    StatusCode::FORBIDDEN => TeamIconWrite::Refused,
                    StatusCode::PAYLOAD_TOO_LARGE => TeamIconWrite::TooLarge,
                    StatusCode::BAD_REQUEST => {
                        let (error, _) = app_error::read_with_presence(
                            &mut response,
                            true,
                            |bytes| token.appears_in(bytes),
                        ).await;
                        match error.id.as_deref() {
                            Some("api.team.set_team_icon.too_large.app_error") => TeamIconWrite::TooLarge,
                            Some(
                                "api.team.set_team_icon.check_image_limits.app_error"
                                | "api.team.set_team_icon.decode.app_error",
                            ) => TeamIconWrite::UnsupportedImage,
                            Some(
                                "api.team.set_team_icon.get_team.app_error"
                                | "api.team.set_team_icon.parse.app_error"
                                | "api.team.set_team_icon.no_file.app_error"
                                | "api.team.set_team_icon.array.app_error"
                                | "api.team.set_team_icon.open.app_error",
                            ) => TeamIconWrite::Refused,
                            _ => TeamIconWrite::Unconfirmed,
                        }
                    }
                    StatusCode::OK if completed => {
                        let confirmed = limited_body(&mut response, 4096)
                            .await
                            .and_then(|bytes| serde_json::from_slice::<Receipt>(&bytes).ok())
                            .is_some_and(|receipt| receipt.status == "OK");
                        if confirmed { TeamIconWrite::Applied } else { TeamIconWrite::Unconfirmed }
                    }
                    _ => TeamIconWrite::Unconfirmed,
                })
            }) => reply.unwrap_or(TeamIconWrite::Unauthorized),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn team_icon_multipart_metadata_uses_image_bytes() {
        assert_eq!(
            image_format(b"\x89PNG\r\n\x1a\n"),
            Some(("image/png", "team-icon.png"))
        );
        assert_eq!(
            image_format(b"\xff\xd8\xffstart"),
            Some(("image/jpeg", "team-icon.jpg"))
        );
        assert_eq!(
            image_format(b"BMheader"),
            Some(("image/bmp", "team-icon.bmp"))
        );
        assert_eq!(image_format(b"GIF89a00"), None);
    }

    #[cfg(not(target_os = "android"))]
    #[tokio::test]
    async fn uploads_one_signed_image_and_reports_size_failures() {
        use crate::{
            device_document::DocumentInfo,
            native_http::NativeHttp,
            sessions::fixture::{TestVault, using},
        };
        use tokio::{
            io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
            net::TcpListener,
        };
        use tokio_rustls::{
            TlsAcceptor,
            rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer},
        };

        let team_id = "t".repeat(26);
        let address = format!("/install/api/v4/teams/{team_id}/image");
        let image = b"\x89PNG\r\n\x1a\nfixture";
        let identity = rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let cert = identity.cert.der();
        let key = PrivatePkcs8KeyDer::from(identity.signing_key.serialize_der());
        let tls = ServerConfig::builder_with_provider(Arc::new(
            tokio_rustls::rustls::crypto::aws_lc_rs::default_provider(),
        ))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![cert.clone()], key.into())
        .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(tls));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("https://{}/install", listener.local_addr().unwrap());
        let fixture = tokio::spawn(async move {
            let saved = br#"{"status":"OK"}"#;
            let too_large =
                br#"{"id":"api.team.set_team_icon.too_large.app_error","status_code":400}"#;
            let dimensions = br#"{"id":"api.team.set_team_icon.check_image_limits.app_error","status_code":400}"#;
            let decode = br#"{"id":"api.team.set_team_icon.decode.app_error","status_code":400}"#;
            let missing_team =
                br#"{"id":"api.team.set_team_icon.get_team.app_error","status_code":400}"#;
            let malformed_form =
                br#"{"id":"api.team.set_team_icon.parse.app_error","status_code":400}"#;
            let ambiguous = br#"{"id":"api.team.team_icon.update.app_error","status_code":400}"#;
            for (status, receipt) in [
                ("200 OK", saved.as_slice()),
                ("400 Bad Request", too_large.as_slice()),
                ("400 Bad Request", dimensions.as_slice()),
                ("400 Bad Request", decode.as_slice()),
                ("400 Bad Request", missing_team.as_slice()),
                ("400 Bad Request", malformed_form.as_slice()),
                ("400 Bad Request", ambiguous.as_slice()),
                ("200 OK", saved.as_slice()),
            ] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = acceptor.accept(socket).await.unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                assert_eq!(line, format!("POST {address} HTTP/1.1\r\n"));
                let mut length = None;
                let mut chunked = false;
                let mut signed = false;
                loop {
                    line.clear();
                    assert!(reader.read_line(&mut line).await.unwrap() > 0);
                    if line == "\r\n" {
                        break;
                    }
                    let (header, value) = line.trim_end().split_once(": ").unwrap();
                    if header.eq_ignore_ascii_case("content-length") {
                        length = Some(value.parse::<usize>().unwrap());
                    }
                    if header.eq_ignore_ascii_case("transfer-encoding") {
                        chunked = value == "chunked";
                    }
                    if header.eq_ignore_ascii_case("authorization") {
                        signed = value == "Bearer team-icon-fixture-session";
                    }
                }
                assert!(signed);
                let mut body = Vec::new();
                if let Some(length) = length {
                    body.resize(length, 0);
                    reader.read_exact(&mut body).await.unwrap();
                } else {
                    assert!(chunked);
                    loop {
                        line.clear();
                        assert!(reader.read_line(&mut line).await.unwrap() > 0);
                        let length = usize::from_str_radix(line.trim_end(), 16).unwrap();
                        let start = body.len();
                        body.resize(start + length, 0);
                        reader.read_exact(&mut body[start..]).await.unwrap();
                        let mut end = [0; 2];
                        reader.read_exact(&mut end).await.unwrap();
                        assert_eq!(&end, b"\r\n");
                        if length == 0 {
                            break;
                        }
                    }
                }
                assert!(body.windows(image.len()).any(|part| part == image));
                let form = String::from_utf8_lossy(&body).to_ascii_lowercase();
                assert!(form.contains("name=\"image\"; filename=\"team-icon.png\""));
                assert!(form.contains("content-type: image/png"));
                assert_eq!(form.matches("content-disposition:").count(), 1);
                socket
                    .write_all(
                        format!(
                            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            receipt.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                socket.write_all(receipt).await.unwrap();
            }
            for known_length in [false, false, true] {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = acceptor.accept(socket).await.unwrap();
                let mut incomplete = Vec::new();
                let _ = socket.read_to_end(&mut incomplete).await;
                // A short source can abort before the client flushes HTTP headers.
                // If it sent a length, the peer must have received fewer bytes.
                if known_length
                    && let Some(end_of_headers) =
                        incomplete.windows(4).position(|bytes| bytes == b"\r\n\r\n")
                {
                    let headers = String::from_utf8_lossy(&incomplete[..end_of_headers]);
                    let declared = headers
                        .lines()
                        .find_map(|line| {
                            let (name, value) = line.split_once(": ")?;
                            name.eq_ignore_ascii_case("content-length")
                                .then(|| value.parse::<usize>().unwrap())
                        })
                        .unwrap();
                    assert!(incomplete.len() - end_of_headers - 4 < declared);
                }
            }
        });
        let accounts = using(Arc::new(TestVault::default()));
        let signed_user = "a".repeat(26);
        accounts
            .activate(&base, &signed_user, "team-icon-fixture-session")
            .await
            .unwrap();
        let ca = reqwest::Certificate::from_der(cert).unwrap();
        let connection = RestConnection::with_client(&base, || {
            NativeHttp::with_policy(move |builder| builder.no_proxy().tls_certs_only([ca.clone()]))
        })
        .unwrap()
        .for_account(&accounts, &signed_user)
        .await
        .unwrap();
        let choose = |size| {
            SelectedDocument::from_pasted_image(
                DocumentInfo {
                    name: "chosen.png".into(),
                    size,
                    mime_type: None,
                },
                image.to_vec(),
            )
        };
        let cancel = CancellationToken::new();
        for bytes in [b"".as_slice(), b"\x89PNG".as_slice()] {
            let selected = SelectedDocument::from_pasted_image(
                DocumentInfo {
                    name: "truncated.png".into(),
                    size: Some(bytes.len() as u64),
                    mime_type: None,
                },
                bytes.to_vec(),
            )
            .await
            .unwrap();
            assert_eq!(
                connection
                    .upload_team_icon(&team_id, 4096, selected, &cancel)
                    .await,
                TeamIconWrite::UnsupportedImage,
            );
        }
        let size = image.len() as u64;
        let known = choose(Some(size)).await.unwrap();
        assert_eq!(
            connection
                .upload_team_icon(&team_id, size, known.clone(), &cancel)
                .await,
            TeamIconWrite::TooLarge,
        );
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, known.clone(), &cancel)
                .await,
            TeamIconWrite::Applied,
        );
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, known.clone(), &cancel)
                .await,
            TeamIconWrite::TooLarge,
        );
        for expected in [
            TeamIconWrite::UnsupportedImage,
            TeamIconWrite::UnsupportedImage,
            TeamIconWrite::Refused,
            TeamIconWrite::Refused,
            TeamIconWrite::Unconfirmed,
        ] {
            assert_eq!(
                connection
                    .upload_team_icon(&team_id, 4096, known.clone(), &cancel)
                    .await,
                expected,
            );
        }
        let unknown = choose(None).await.unwrap();
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, unknown.clone(), &cancel)
                .await,
            TeamIconWrite::Applied,
        );
        for limit in [size - 1, size] {
            let result = tokio::time::timeout(
                std::time::Duration::from_secs(3),
                connection.upload_team_icon(&team_id, limit, unknown.clone(), &cancel),
            )
            .await
            .unwrap();
            assert_eq!(result, TeamIconWrite::TooLarge);
        }
        let prematurely_ended = choose(Some(size + 10)).await.unwrap();
        assert_eq!(
            connection
                .upload_team_icon(&team_id, 4096, prematurely_ended, &cancel)
                .await,
            TeamIconWrite::Unavailable,
        );
        tokio::time::timeout(std::time::Duration::from_secs(3), fixture)
            .await
            .unwrap()
            .unwrap();
    }
}
