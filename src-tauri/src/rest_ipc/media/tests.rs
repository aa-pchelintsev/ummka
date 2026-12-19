use super::*;
use crate::{
    device_document::{DocumentInfo, SelectedDocument},
    native_http::NativeHttp,
    rest::RestConnection,
    rest_ipc::{close_rest_connection, draft_files},
    sessions::fixture::{TestVault, using},
};
use serde_json::json;
use std::{future::ready, sync::Arc, time::Duration};
use tauri::{App, WebviewWindow, WebviewWindowBuilder, test::MockRuntime};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
};

const POST: &str = "pppppppppppppppppppppppppp";
const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const FILE: &str = "ffffffffffffffffffffffffff";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";

struct Fixture {
    _app: App<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
    rid: ResourceId,
    _directory: tempfile::TempDir,
}

impl Fixture {
    async fn new(base: &str, http: NativeHttp) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let accounts = using(Arc::new(TestVault::with_history(
            directory.path().to_owned(),
        )));
        accounts
            .activate(base, USER, "media-fixture")
            .await
            .unwrap();
        let connection = RestConnection::with_client(base, || Ok(http))
            .unwrap()
            .for_account(&accounts, USER)
            .await
            .unwrap();
        let app = tauri::test::mock_app();
        app.manage(accounts);
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let view: &Webview<_> = window.as_ref();
        let rid = view.resources_table().add(Session::new(connection));
        Self {
            _app: app,
            window,
            rid,
            _directory: directory,
        }
    }

    fn view(&self) -> Webview<MockRuntime> {
        self.window.as_ref().clone()
    }

    fn operation(&self) -> ResourceId {
        prepare_message_media(self.view(), self.rid).unwrap()
    }

    async fn read(&self, online: bool, operation: ResourceId) -> Result<String, Error> {
        read_message_document(
            self.view(),
            self.rid,
            operation,
            Some(POST.into()),
            FILE.into(),
            online,
            None,
        )
        .await
    }

    async fn confirm_reply(&self) {
        self.store_post(
            1,
            Some(ROOT),
            json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"table.csv"}]}),
        )
        .await;
    }

    async fn discover_post(&self, server: &Server, operation: ResourceId) {
        let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(self.read(true, operation), server.describe(POST))
        })
        .await
        .unwrap();
        assert!(matches!(read, Err(Error::RefreshPost(channel)) if channel == CHANNEL));
    }

    async fn observe_post(&self, version: i64, attached: bool) {
        let attachments = if attached {
            json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"table.csv"}]})
        } else {
            json!({"fileIds":[],"files":[]})
        };
        self.store_post(version, None, attachments).await;
    }

    async fn store_post(&self, version: i64, root: Option<&str>, attachments: serde_json::Value) {
        let post = serde_json::from_value(json!({
            "kind":"save","id":POST,"rootId":root,"channelId":CHANNEL,"userId":USER,
            "createAt":100,"updateAt":100+version,"editAt":0,"type":"","message":"",
            "hashtags":"","isPinned":false,"attachments":attachments
        }))
        .unwrap();
        session(&self.view(), self.rid)
            .unwrap()
            .with_history(&self.window.state::<AccountSessions>(), move |history| {
                let load = history.begin_channel_load(CHANNEL)?;
                history.apply_channel_events(load, vec![post], vec![], &[])?;
                Ok(())
            })
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn utf8_text_obeys_the_byte_limit_for_any_source() {
    let limit = "я".repeat(MAX_TEXT as usize / 2);
    assert_eq!(read_text(limit.as_bytes()).await.unwrap(), limit);
    for invalid in [format!("{limit}x").as_bytes(), &[0xff], b"a\0b"] {
        assert!(matches!(read_text(invalid).await, Err(Error::Unavailable)));
    }
}

#[tokio::test]
async fn local_markdown_is_read_through_its_draft_preview_until_closed() {
    let f = Fixture::new(
        "https://media.example.test",
        NativeHttp::with_policy(|builder| builder).unwrap(),
    )
    .await;
    let workspace = draft_files::open(&f.view(), f.rid).unwrap();
    let address = draft_files::DraftAddress::new(CHANNEL.into(), None).unwrap();
    let bytes = b"# Draft";
    let source = SelectedDocument::from_pasted_image(
        DocumentInfo {
            name: "notes.md".into(),
            size: Some(bytes.len() as u64),
            mime_type: None,
        },
        bytes.to_vec(),
    )
    .await
    .unwrap();
    let result = draft_files::add(
        &f.view(),
        f.rid,
        workspace,
        &address,
        MAX_TEXT,
        [ready(Ok(source))],
    )
    .await
    .unwrap();
    let [draft_files::AddResult::Added(file)] = result.as_slice() else {
        panic!("expected a draft file")
    };
    let preview = open_draft_preview(f.view(), f.rid, workspace, file.id).unwrap();
    let grant = preview.workspace.unwrap();
    let op = f.operation();
    let read = || {
        read_message_document(
            f.view(),
            f.rid,
            op,
            None,
            preview.id.clone(),
            false,
            Some(grant),
        )
    };
    assert_eq!(read().await.unwrap(), "# Draft");
    close_message_media(f.view(), f.rid, grant).unwrap();
    assert!(matches!(read().await, Err(Error::Unavailable)));
    close_message_media(f.view(), f.rid, op).unwrap();
    assert!(matches!(read().await, Err(Error::Cancelled)));
}

#[tokio::test]
async fn online_csv_uses_the_signed_original_and_reopens_offline_while_attached() {
    let (f, server) = network_fixture().await;
    f.observe_post(1, true).await;
    let op = f.operation();
    let transfer = async {
        respond(&mut server.original_request().await, "a,b\n").await;
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(f.read(true, op), transfer)
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap(), "a,b\n");
    drop(server);
    assert_eq!(f.read(false, op).await.unwrap(), "a,b\n");
    f.observe_post(2, false).await;
    assert!(matches!(f.read(false, op).await, Err(Error::Unavailable)));
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn desktop_export_rechecks_the_message_before_publishing_the_original() {
    use crate::rest_ipc::file_export::{self, ExportError, SaveResult, Source};
    use std::fs;
    let (f, server) = network_fixture().await;
    let folder = tempfile::tempdir().unwrap();
    let target = folder.path().join("Data.bin");
    fs::write(&target, b"existing").unwrap();
    let operation = || {
        file_export::prepare_file_export(f.view(), f.rid, FILE.into(), Some(POST.into()))
            .unwrap()
            .unwrap()
    };
    let save =
        |op, source, online| file_export::save_to(f.view(), f.rid, op, source, online, &target);
    let attached = json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"Data.bin"}]});

    // A cached payload initially has no corresponding post. One online opening
    // refreshes history, keeping the observation made by this same export.
    let owner = session(&f.view(), f.rid).unwrap();
    let cache = owner
        .http
        .original_cache(&f.window.state::<AccountSessions>())
        .await
        .unwrap();
    let cancellation = CancellationToken::new();
    let (cached, ()) = tokio::join!(cache.obtain(FILE, &cancellation), async {
        respond(&mut server.original_request().await, "cached bytes").await;
    });
    drop(cached.unwrap());
    assert!(matches!(
        save(operation(), Source::Cache, false).await,
        Err(ExportError::Unavailable)
    ));
    let op = operation();
    let (discovered, ()) = tokio::join!(save(op, Source::Cache, true), server.describe(POST));
    assert!(matches!(discovered, Err(ExportError::RefreshPost {channel}) if channel == CHANNEL));
    // Before attachment records existed, history could contain only the post itself.
    f.store_post(0, None, serde_json::Value::Null).await;
    assert!(matches!(
        save(operation(), Source::Cache, false).await,
        Err(ExportError::Unavailable)
    ));
    assert!(
        matches!(save(op, Source::Cache, true).await, Err(ExportError::RefreshPost {channel}) if channel == CHANNEL)
    );
    f.store_post(1, None, attached).await;
    assert!(matches!(
        save(op, Source::Cache, true).await,
        Ok(SaveResult::Saved)
    ));
    assert!(matches!(
        save(operation(), Source::Cache, false).await,
        Ok(SaveResult::Saved)
    ));
    assert_eq!(fs::read(&target).unwrap(), b"cached bytes");
    let (completed, ()) = tokio::join!(save(operation(), Source::Server, true), async {
        respond(&mut server.original_request().await, "new server bytes").await;
    });
    assert!(matches!(completed, Ok(SaveResult::Saved)));
    assert_eq!(fs::read(&target).unwrap(), b"new server bytes");

    let (revoked, ()) = tokio::join!(save(operation(), Source::Server, true), async {
        let mut stream = server.original_request().await;
        stream
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nx")
            .await
            .unwrap();
        f.observe_post(2, false).await;
        stream.write_all(b"y").await.unwrap();
        stream.shutdown().await.unwrap();
    });
    assert!(matches!(revoked, Err(ExportError::Unavailable)));
    assert!(matches!(
        save(operation(), Source::Cache, false).await,
        Err(ExportError::Unavailable)
    ));
    assert_eq!(fs::read(&target).unwrap(), b"new server bytes");
    assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[tokio::test]
async fn saving_a_recovered_file_refreshes_one_thumbnail_for_open_views() {
    use crate::{
        rest::file_transfer::FileRepresentation::Thumbnail,
        rest_ipc::file_export::{self, SaveResult, Source},
    };
    use std::io::Read;
    for (open_views, thumbnail) in [(0, ""), (2, "fresh thumbnail"), (1, "")] {
        let (f, server) = network_fixture().await;
        f.observe_post(1, true).await;
        let owner = session(&f.view(), f.rid).unwrap();
        let http = &owner.http;
        let second = http.for_login_work().unwrap();
        let cache = second
            .original_cache(&f.window.state::<AccountSessions>())
            .await
            .unwrap();
        let cancel = CancellationToken::new();
        drop(
            http.begin_file_read(FILE, &cancel)
                .await
                .unwrap()
                .refuse()
                .unwrap(),
        );
        let mut views = (0..open_views)
            .map(|_| second.file_access(FILE).unwrap())
            .collect::<Vec<_>>();
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("photo.jpg");
        let operation =
            file_export::prepare_file_export(f.view(), f.rid, FILE.into(), Some(POST.into()))
                .unwrap()
                .unwrap();
        let save = file_export::save_to(f.view(), f.rid, operation, Source::Server, true, &path);
        tokio::time::timeout(Duration::from_secs(8), async {
            let (result, ()) = tokio::join!(save, async {
                respond(&mut server.original_request().await, "exported original").await;
            });
            assert!(matches!(result, Ok(SaveResult::Saved)));
            assert_eq!(std::fs::read(&path).unwrap(), b"exported original");
            assert!(cache.open(FILE).await.unwrap().is_none());
            if !views.is_empty() {
                assert!(views.iter().all(|view| view.borrow().denied));
                let mut stream = server.request(&format!("files/{FILE}/thumbnail")).await;
                close_rest_connection(f.view(), f.rid).unwrap();
                respond(&mut stream, thumbnail).await;
                if !thumbnail.is_empty() {
                    for view in &mut views {
                        view.wait_for(|state| state.ready == Some(Thumbnail))
                            .await
                            .unwrap();
                    }
                    let mut bytes = String::new();
                    cache
                        .open_representation(FILE, Thumbnail)
                        .await
                        .unwrap()
                        .unwrap()
                        .read_to_string(&mut bytes)
                        .unwrap();
                    assert_eq!(bytes, thumbnail);
                }
            }
            assert!(
                tokio::time::timeout(Duration::from_millis(100), server.listener.accept())
                    .await
                    .is_err()
            );
            if !thumbnail.is_empty() {
                // A new online gallery asks for the preview even within the same login.
                drop(views);
                let request: crate::rest_ipc::image_pixels::ImageRequest =
                    serde_json::from_value(json!({
                        "fileId": FILE, "variant": "preview", "access": "obtain",
                        "maxWidth": 640, "maxHeight": 480,
                    }))
                    .unwrap();
                let (selected, ()) = tokio::join!(request.open(&second, &cache, &cancel), async {
                    respond(
                        &mut server.request(&format!("files/{FILE}/preview")).await,
                        "detailed preview",
                    )
                    .await;
                });
                let ((variant, mut preview), _) = selected.unwrap().unwrap();
                assert_eq!(
                    variant,
                    crate::rest::file_transfer::FileRepresentation::Preview
                );
                let mut bytes = String::new();
                preview.read_to_string(&mut bytes).unwrap();
                assert_eq!(bytes, "detailed preview");
            }
            if thumbnail.is_empty() {
                assert!(
                    cache
                        .open_representation(FILE, Thumbnail)
                        .await
                        .unwrap()
                        .is_none()
                );
            }
        })
        .await
        .unwrap();
    }
}

struct Server {
    listener: TcpListener,
    tls: tokio_rustls::TlsAcceptor,
}

async fn network_fixture() -> (Fixture, Server) {
    use tokio_rustls::rustls::{ServerConfig, pki_types::PrivatePkcs8KeyDer};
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
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("https://{}", listener.local_addr().unwrap());
    let ca = reqwest::Certificate::from_der(cert).unwrap();
    let client =
        NativeHttp::with_policy(move |builder| builder.no_proxy().tls_certs_only([ca.clone()]))
            .unwrap();
    (
        Fixture::new(&base, client).await,
        Server {
            listener,
            tls: Arc::new(tls).into(),
        },
    )
}

type Transfer = tokio_rustls::server::TlsStream<tokio::net::TcpStream>;

async fn respond(stream: &mut Transfer, body: &str) {
    let reply = format!(
        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(reply.as_bytes()).await.unwrap();
    stream.shutdown().await.unwrap();
}

impl Server {
    async fn request(&self, path: &str) -> Transfer {
        self.request_headers(path).await.0
    }

    async fn request_headers(&self, path: &str) -> (Transfer, String) {
        let (stream, headers) = self.get(&format!("/api/v4/{path}")).await;
        assert!(
            headers
                .to_ascii_lowercase()
                .contains("\r\nauthorization: bearer media-fixture\r\n")
        );
        (stream, headers)
    }

    async fn get(&self, path: &str) -> (Transfer, String) {
        let (stream, _) = self.listener.accept().await.unwrap();
        let mut input = BufReader::new(self.tls.accept(stream).await.unwrap());
        let mut request = String::new();
        while !request.ends_with("\r\n\r\n") {
            assert!(input.read_line(&mut request).await.unwrap() > 0);
        }
        assert!(request.starts_with(&format!("GET {path} HTTP/1.1\r\n")));
        (input.into_inner(), request)
    }

    async fn plugin_get(&self, route: &str) -> Transfer {
        let (socket, headers) = self.get(route).await;
        assert!(headers.lines().any(|line| {
            line.split_once(": ").is_some_and(|(name, value)| {
                name.eq_ignore_ascii_case("cookie") && value == "MMAUTHTOKEN=media-fixture"
            })
        }));
        assert!(!headers.to_ascii_lowercase().contains("\r\nauthorization:"));
        socket
    }

    async fn png(&self, route: &str, bytes: &[u8]) {
        let mut socket = self.plugin_get(route).await;
        let head = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        );
        socket.write_all(head.as_bytes()).await.unwrap();
        socket.write_all(bytes).await.unwrap();
        socket.shutdown().await.unwrap();
    }

    async fn describe(&self, post: &str) {
        let metadata = json!({"id":FILE,"post_id":post,"channel_id":CHANNEL,
                              "name":"notes.md","mime_type":"text/markdown"});
        respond(
            &mut self.request(&format!("files/{FILE}/info")).await,
            &metadata.to_string(),
        )
        .await;
    }

    async fn original_request(&self) -> Transfer {
        #[cfg(target_os = "android")]
        respond(
            &mut self.request("config/client?format=old").await,
            r#"{"EnableMobileFileDownload":"true"}"#,
        )
        .await;
        self.request(&format!("files/{FILE}")).await
    }
}

#[tokio::test]
async fn queued_preview_readers_receive_confirmed_bytes_and_an_empty_thumbnail_leaves_them_available()
 {
    use crate::rest::file_transfer::FileRepresentation::{Preview, Thumbnail};
    use std::io::Read;
    let (f, server) = network_fixture().await;
    let owner = session(&f.view(), f.rid).unwrap();
    let cache = owner
        .http
        .original_cache(&f.window.state::<AccountSessions>())
        .await
        .unwrap();
    let cancel = CancellationToken::new();
    let view = owner.http.file_access(FILE).unwrap();
    drop(
        owner
            .http
            .begin_file_read(FILE, &cancel)
            .await
            .unwrap()
            .refuse()
            .unwrap(),
    );
    let read = || async {
        let (mut file, receipt) = cache
            .obtain_image_read(FILE, Preview, &cancel)
            .await
            .unwrap();
        assert_eq!(view.borrow().ready, Some(Preview));
        assert!(receipt.publication_guard().is_some());
        let mut bytes = String::new();
        file.read_to_string(&mut bytes).unwrap();
        assert_eq!(bytes, "shared preview");
    };
    tokio::time::timeout(Duration::from_secs(8), async {
        tokio::join!(read(), read(), async {
            respond(
                &mut server.request(&format!("files/{FILE}/preview")).await,
                "shared preview",
            )
            .await;
        });
        let (empty, ()) = tokio::join!(
            cache.obtain_representation(FILE, Thumbnail, &cancel),
            async {
                respond(
                    &mut server.request(&format!("files/{FILE}/thumbnail")).await,
                    "",
                )
                .await;
            }
        );
        assert_eq!(empty.unwrap().metadata().unwrap().len(), 0);
        assert!(
            cache
                .open_representation(FILE, Thumbnail)
                .await
                .unwrap()
                .is_none()
        );
        let (variant, mut displayed) = cache
            .open_display_representation(FILE, Thumbnail)
            .await
            .unwrap()
            .unwrap();
        let mut bytes = String::new();
        assert_eq!(variant, Preview);
        displayed.read_to_string(&mut bytes).unwrap();
        assert_eq!(bytes, "shared preview");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn offline_preview_uses_the_retained_thumbnail_after_original_eviction() {
    use crate::rest::file_transfer::FileRepresentation::{Original, Preview, Thumbnail};
    use std::io::Read;
    let (f, server) = network_fixture().await;
    let owner = session(&f.view(), f.rid).unwrap();
    let accounts = f.window.state::<AccountSessions>();
    let cache = owner.http.original_cache(&accounts).await.unwrap();
    let cancel = CancellationToken::new();
    let observation = owner.http.file_access(FILE).unwrap();
    drop(
        owner
            .http
            .begin_file_read(FILE, &cancel)
            .await
            .unwrap()
            .refuse()
            .unwrap(),
    );
    tokio::time::timeout(Duration::from_secs(8), async {
        let (original, ()) = tokio::join!(cache.obtain(FILE, &cancel), async {
            respond(&mut server.original_request().await, "original photo").await;
        });
        drop(original.unwrap());
        let (thumbnail, ()) = tokio::join!(
            cache.obtain_representation(FILE, Thumbnail, &cancel),
            async {
                respond(
                    &mut server.request(&format!("files/{FILE}/thumbnail")).await,
                    "small photo",
                )
                .await;
            }
        );
        drop(thumbnail.unwrap());
        assert_eq!(observation.borrow().ready, Some(Original));
        owner
            .http
            .open_history(&accounts)
            .await
            .unwrap()
            .evict_original_for_check(FILE)
            .unwrap();
        let (variant, mut file) = cache
            .open_display_representation(FILE, Preview)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(variant, Thumbnail);
        let mut bytes = String::new();
        file.read_to_string(&mut bytes).unwrap();
        assert_eq!(bytes, "small photo");
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn waiting_attachment_views_share_the_signed_card_rendition() {
    use crate::rest::{
        card_image_sources::{CardImagePlace, CardImageRole},
        file_transfer::FileRepresentation::{Preview, Thumbnail},
    };
    use std::io::Read;
    let png = include_bytes!("../../../../scripts/native-http/fixtures/attachment-images/wide.png");
    for (count, variant, suffix) in [
        (2, Preview, "preview"),
        (2, Thumbnail, "thumbnail"),
        (0, Preview, "preview"),
    ] {
        let (f, server) = network_fixture().await;
        f.observe_post(1, false).await;
        let owner = session(&f.view(), f.rid).unwrap();
        let http = &owner.http;
        let accounts = f.window.state::<AccountSessions>();
        let cache = http.original_cache(&accounts).await.unwrap();
        let window = http
            .card_image_window(&accounts, CHANNEL, POST)
            .await
            .unwrap();
        let card = window.observe(101).unwrap();
        let cancel = CancellationToken::new();
        drop(
            http.begin_file_read(FILE, &cancel)
                .await
                .unwrap()
                .refuse()
                .unwrap(),
        );
        let mut views = (0..count)
            .map(|_| http.file_access(FILE).unwrap())
            .collect::<Vec<_>>();
        let route = format!("files/{FILE}/{suffix}");
        let post = json!({
            "id": POST, "channel_id": CHANNEL, "update_at": 101, "delete_at": 0,
            "props": {"attachments": [{"image_url": format!("/api/v4/{route}")}]},
            "metadata": {"embeds": [{"type":"message_attachment"}]}
        })
        .to_string();
        tokio::time::timeout(Duration::from_secs(8), async {
            let (image, ()) = tokio::join!(card.deliver(CardImagePlace { card:0, role:CardImageRole::Image }, &cancel), async {
                respond(&mut server.request(&format!("posts/{POST}")).await, &post).await;
                let mut stream = server.request(&route).await;
                stream.write_all(format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", png.len()).as_bytes()).await.unwrap();
                stream.write_all(png).await.unwrap();
                stream.shutdown().await.unwrap();
            });
            assert_eq!(image.unwrap().as_deref(), Some(png.as_slice()));
            for view in &mut views {
                view.wait_for(|state| !state.denied && state.ready == Some(variant)).await.unwrap();
            }
            if count > 0 {
                let mut bytes = Vec::new();
                cache.open_representation(FILE, variant).await.unwrap().unwrap().read_to_end(&mut bytes).unwrap();
                assert_eq!(bytes, png);
            } else {
                assert!(cache.open_representation(FILE, variant).await.unwrap().is_none());
            }
            assert!(cache.open(FILE).await.unwrap().is_none());
            assert!(tokio::time::timeout(Duration::from_millis(100), server.listener.accept()).await.is_err());
        }).await.unwrap();
    }
}

#[tokio::test]
async fn published_plugin_images_use_only_the_installation_cookie_and_refuse_redirects() {
    use crate::rest::{
        card_image_delivery::CardImageDeliveryError,
        card_image_sources::{CardImagePlace, CardImageRole},
    };

    let (f, server) = network_fixture().await;
    f.observe_post(1, false).await;
    let owner = session(&f.view(), f.rid).unwrap();
    let accounts = f.window.state::<AccountSessions>();
    let window = owner
        .http
        .card_image_window(&accounts, CHANNEL, POST)
        .await
        .unwrap();
    let observed = window.observe(101).unwrap();
    let chart = format!(
        "/plugins/com.mattermost.plugin-scrumer-retailcrm/api/v1/sprint/charts/{CHANNEL}/425/2026-12-09"
    );
    let hours = format!("{chart}/hours.png");
    let other = "/%70lugins/com.example.reports?style=compact";
    let redirect = "/plugins/com.example.reports/redirect";
    let base = format!("https://{}", server.listener.local_addr().unwrap());
    let mut proxy = reqwest::Url::parse(&format!("{base}/api/v4/image")).unwrap();
    proxy
        .query_pairs_mut()
        .append_pair("url", other.trim_start_matches('/'));
    let post = json!({
        "id": POST, "channel_id": CHANNEL, "update_at": 101, "delete_at": 0,
        "props": { "attachments": [ {"text": "Sprint"}, {"image_url": format!("{base}{hours}")}, {"image_url": proxy.as_str()}, {"image_url": redirect}, {"image_url": other.trim_start_matches('/')} ] },
        "metadata": { "embeds": [{ "type": "message_attachment" }] }
    }).to_string();
    let charts = [
        (
            hours.as_str(),
            include_bytes!("../../../../scripts/native-http/fixtures/attachment-images/wide.png")
                .as_slice(),
        ),
        (
            other,
            include_bytes!("../../../../scripts/native-http/fixtures/attachment-images/tall.png")
                .as_slice(),
        ),
    ];
    let send = async {
        respond(&mut server.request(&format!("posts/{POST}")).await, &post).await;
        for (route, bytes) in charts {
            server.png(route, bytes).await;
        }
        let mut socket = server.plugin_get(redirect).await;
        let response = format!(
            "HTTP/1.1 302 Found\r\nLocation: {other}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        socket.write_all(response.as_bytes()).await.unwrap();
        socket.shutdown().await.unwrap();

        let mut config = server.request("config/client?format=old").await;
        respond(&mut config, r#"{"HasImageProxy":"true"}"#).await;
        server.png(other, charts[1].1).await;
        let mut config = server.request("config/client?format=old").await;
        respond(&mut config, r#"{"HasImageProxy":"false"}"#).await;
    };
    let read = async {
        let cancel = CancellationToken::new();
        let image = |card| {
            observed.deliver(
                CardImagePlace {
                    card,
                    role: CardImageRole::Image,
                },
                &cancel,
            )
        };
        assert_eq!(image(0).await.unwrap(), None);
        for (index, (_, expected)) in charts.into_iter().enumerate() {
            assert_eq!(image(index + 1).await.unwrap().as_deref(), Some(expected));
        }
        assert!(matches!(
            image(3).await,
            Err(CardImageDeliveryError::Redirect)
        ));
        assert_eq!(image(4).await.unwrap().as_deref(), Some(charts[1].1));
        assert!(matches!(
            image(4).await,
            Err(CardImageDeliveryError::InvalidSource)
        ));
    };
    tokio::time::timeout(Duration::from_secs(8), async {
        tokio::join!(send, read);
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn standalone_document_needs_a_signed_descriptor_and_is_unavailable_offline_without_a_post() {
    let (f, server) = network_fixture().await;
    let op = f.operation();
    let read = |online| read_message_document(f.view(), f.rid, op, None, FILE.into(), online, None);
    let serve = async {
        server.describe("").await;
        respond(&mut server.original_request().await, "# Notes").await;
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(read(true), serve)
    })
    .await
    .unwrap();
    assert_eq!(result.unwrap(), "# Notes");
    drop(server);
    assert!(matches!(read(false).await, Err(Error::Unavailable)));
}

#[tokio::test]
async fn search_and_id_only_previews_require_stored_file_details_then_reopen_offline() {
    for id_only in [false, true] {
        let (f, server) = network_fixture().await;
        let open = f.operation();
        if id_only {
            f.store_post(1, Some(ROOT), json!({"fileIds":[FILE]})).await;
            assert!(
                matches!(f.read(true, open).await, Err(Error::RefreshPost(channel)) if channel == CHANNEL)
            );
        } else {
            f.discover_post(&server, open).await;
        }
        assert!(matches!(
            f.read(false, f.operation()).await,
            Err(Error::Unavailable)
        ));
        f.confirm_reply().await;
        let bytes = async {
            respond(&mut server.original_request().await, "a,b").await;
        };
        let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(f.read(true, open), bytes)
        })
        .await
        .unwrap();
        assert_eq!(read.unwrap(), "a,b");
        drop(server);
        assert_eq!(f.read(false, f.operation()).await.unwrap(), "a,b");
    }
}

#[tokio::test]
async fn pending_read_observes_attachment_removal_and_cancellation() {
    enum Change {
        RemoveAttachment,
        ClosePreview,
        CloseAccount,
    }
    for change in [
        Change::RemoveAttachment,
        Change::ClosePreview,
        Change::CloseAccount,
    ] {
        let (f, server) = network_fixture().await;
        f.observe_post(1, true).await;
        let op = f.operation();
        let read = f.read(true, op);
        tokio::pin!(read);
        let mut stream = tokio::select! {
            result = &mut read => panic!("read finished before transfer: {result:?}"),
            stream = tokio::time::timeout(Duration::from_secs(10), server.original_request()) => stream.unwrap(),
        };
        match change {
            Change::RemoveAttachment => {
                f.observe_post(2, false).await;
                respond(&mut stream, "x").await;
                assert!(matches!(read.await, Err(Error::Unavailable)));
            }
            Change::ClosePreview | Change::CloseAccount => {
                if matches!(change, Change::ClosePreview) {
                    close_message_media(f.view(), f.rid, op).unwrap();
                } else {
                    close_rest_connection(f.view(), f.rid).unwrap();
                }
                assert!(matches!(
                    tokio::time::timeout(Duration::from_secs(5), read)
                        .await
                        .unwrap(),
                    Err(Error::Cancelled)
                ));
            }
        }
    }
}

#[tokio::test]
async fn pending_text_reads_honor_channel_post_and_thread_revocations() {
    // A reply may be cached, or the file descriptor may be the only local evidence.
    for cached in [true, false] {
        for deleted in [None, Some(POST), Some(ROOT)] {
            let (f, server) = network_fixture().await;
            if cached {
                f.store_post(
                    1,
                    Some(ROOT),
                    json!({"fileIds":[FILE],
                    "files":[{"id":FILE,"name":"table.csv"}]}),
                )
                .await;
            }
            let operation = f.operation();
            if !cached {
                f.discover_post(&server, operation).await;
                f.confirm_reply().await;
            }
            let serve = async {
                let mut stream = server.original_request().await;
                session(&f.view(), f.rid)
                    .unwrap()
                    .with_history(
                        &f.window.state::<AccountSessions>(),
                        move |history| match deleted {
                            Some(post) => history.revoke_deleted_bodies(&[(
                                CHANNEL.into(),
                                post.into(),
                                true,
                            )]),
                            None => history.set_permalink_membership(CHANNEL, false),
                        },
                    )
                    .await
                    .unwrap();
                respond(&mut stream, "a,b").await;
            };
            let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
                tokio::join!(f.read(true, operation), serve)
            })
            .await
            .unwrap();
            assert!(matches!(read, Err(Error::Unavailable)));
            assert!(matches!(
                f.read(false, operation).await,
                Err(Error::Unavailable)
            ));
        }
    }
}

#[tokio::test]
async fn uncached_reply_honors_its_deleted_root_during_metadata_lookup_and_on_retry() {
    let (f, server) = network_fixture().await;
    let operation = f.operation();
    let serve = async {
        let mut metadata = server.request(&format!("files/{FILE}/info")).await;
        session(&f.view(), f.rid)
            .unwrap()
            .with_history(&f.window.state::<AccountSessions>(), |history| {
                history.revoke_deleted_bodies(&[(CHANNEL.into(), ROOT.into(), true)])
            })
            .await
            .unwrap();
        let info = json!({"id":FILE,"post_id":POST,"channel_id":CHANNEL,
                          "name":"notes.md","mime_type":"text/markdown"});
        respond(&mut metadata, &info.to_string()).await;
    };
    let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(f.read(true, operation), serve)
    })
    .await
    .unwrap();
    assert!(matches!(read, Err(Error::RefreshPost(channel)) if channel == CHANNEL));
    f.confirm_reply().await;
    assert!(matches!(
        f.read(true, operation).await,
        Err(Error::Unavailable)
    ));
    assert!(matches!(
        f.read(true, f.operation()).await,
        Err(Error::Unavailable)
    ));
}

#[tokio::test]
async fn signed_text_read_observes_a_new_body_denial_and_a_later_confirmed_post() {
    use crate::rest_ipc::history::{begin_channel_history_load, store_channel_history_changes};
    let (f, server) = network_fixture().await;
    let operation = f.operation();
    f.discover_post(&server, operation).await;
    f.confirm_reply().await;
    let serve = async {
        let mut original = server.original_request().await;
        let load = begin_channel_history_load(f.view(), f.rid, CHANNEL.into())
            .await
            .unwrap();
        store_channel_history_changes(
            f.view(),
            f.rid,
            load,
            json!([]),
            Some(vec![POST.into()]),
            None,
        )
        .await
        .unwrap();
        respond(&mut original, "a,b").await;
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(f.read(true, operation), serve)
    })
    .await
    .unwrap();
    assert!(matches!(result, Err(Error::Unavailable)));
    assert!(matches!(
        f.read(false, operation).await,
        Err(Error::Unavailable)
    ));
    let retry = f.operation();
    assert!(
        matches!(f.read(true, retry).await, Err(Error::RefreshPost(channel)) if channel == CHANNEL)
    );
    f.store_post(
        2,
        Some(ROOT),
        json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"table.csv"}]}),
    )
    .await;
    assert_eq!(f.read(false, retry).await.unwrap(), "a,b");
    assert!(matches!(
        f.read(true, operation).await,
        Err(Error::Unavailable)
    ));
}

#[tokio::test]
async fn signed_document_rechecks_the_current_attachment_and_ordered_history_limits() {
    use crate::rest_ipc::history::{begin_channel_history_load, store_channel_history_page};
    for change in ["remove", "channel", "thread", "older_boundary"] {
        let (f, server) = network_fixture().await;
        if change == "remove" {
            f.store_post(1, Some(ROOT), json!({"fileIds":[FILE]})).await;
        }
        let operation = f.operation();
        if change == "remove" {
            assert!(
                matches!(f.read(true, operation).await, Err(Error::RefreshPost(channel)) if channel == CHANNEL)
            );
        } else {
            f.discover_post(&server, operation).await;
        }
        f.confirm_reply().await;
        let serve = async {
            let mut original = server.original_request().await;
            if change == "remove" {
                f.store_post(2, Some(ROOT), json!({"fileIds":[],"files":[]}))
                    .await;
            } else {
                let load = begin_channel_history_load(f.view(), f.rid, CHANNEL.into())
                    .await
                    .unwrap();
                let source = if change == "thread" {
                    json!({"kind":"thread","rootId":ROOT})
                } else {
                    json!({"kind":"latest"})
                };
                let limit = if change == "older_boundary" { 50 } else { 150 };
                let page = json!({"channelId":CHANNEL,"collapsedThreads":false,"source":source,
                    "order":[],"changes":[],"firstInaccessiblePostTime":limit});
                store_channel_history_page(f.view(), f.rid, load, page)
                    .await
                    .unwrap();
            }
            respond(&mut original, "a,b").await;
        };
        let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(f.read(true, operation), serve)
        })
        .await
        .unwrap();
        if change == "older_boundary" {
            assert_eq!(read.unwrap(), "a,b");
        } else {
            assert!(matches!(read, Err(Error::Unavailable)), "{change}");
        }
    }
}

#[tokio::test]
async fn team_departure_revokes_pending_and_offline_private_channel_documents() {
    const TEAM: &str = "tttttttttttttttttttttttttt";
    let (f, server) = network_fixture().await;
    f.observe_post(1, true).await;
    let owner = session(&f.view(), f.rid).unwrap();
    let accounts = f.window.state::<AccountSessions>();
    owner.with_history(&accounts, |history| {
        let teams: Vec<crate::history::DirectoryTeam> = serde_json::from_value(json!([{"id":TEAM,"name":"source","displayName":"Source"}])).unwrap();
        let data = serde_json::from_value(json!({"channels":[{"id":CHANNEL,"kind":"P","name":"private",
            "displayName":"Private","header":"","purpose":"","deleteAt":0,"muted":false}],"categories":[]})).unwrap();
        let load = history.begin_team_directory_load()?;
        assert!(history.store_team_directory(load, &teams, None)?);
        let load = history.begin_sidebar_load(TEAM)?.unwrap();
        assert!(history.store_sidebar(load, &data)?);
        Ok(())
    }).await.unwrap();
    let op = f.operation();
    let serve = async {
        let mut original = server.original_request().await;
        owner
            .with_history(&accounts, |history| {
                assert!(history.remove_departed_team(TEAM)?.is_empty());
                Ok(())
            })
            .await
            .unwrap();
        respond(&mut original, "a,b").await;
    };
    let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
        tokio::join!(f.read(true, op), serve)
    })
    .await
    .unwrap();
    assert!(matches!(read, Err(Error::Unavailable)));
    // A cold roster refresh also removes the old sidebar.
    owner
        .with_history(&accounts, |history| {
            let load = history.begin_team_directory_load()?;
            assert!(history.store_team_directory(load, &[], None)?);
            Ok(())
        })
        .await
        .unwrap();
    assert!(matches!(f.read(false, op).await, Err(Error::Unavailable)));
    // Rejoining the team cannot restore an older cached post on its own.
    owner
        .with_history(&accounts, |history| {
            let teams: Vec<crate::history::DirectoryTeam> =
                serde_json::from_value(json!([{"id":TEAM,"name":"source","displayName":"Source"}]))
                    .unwrap();
            let load = history.begin_team_directory_load()?;
            assert!(history.store_team_directory(load, &teams, None)?);
            Ok(())
        })
        .await
        .unwrap();
    let op = f.operation();
    assert!(matches!(f.read(false, op).await, Err(Error::Unavailable)));
    assert!(
        matches!(f.read(true, op).await, Err(Error::RefreshPost(channel)) if channel == CHANNEL)
    );
    // The account client stores the complete signed post with its ordered history load.
    f.observe_post(2, true).await;
    assert_eq!(f.read(true, op).await.unwrap(), "a,b");
    assert_eq!(f.read(false, op).await.unwrap(), "a,b");
    owner
        .with_history(&accounts, |history| {
            history.remove_departed_team("oooooooooooooooooooooooooo")?;
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(f.read(false, op).await.unwrap(), "a,b");
}

#[tokio::test]
async fn moved_private_channel_documents_follow_the_new_team_after_sidebar_cleanup() {
    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
    for removed in [A, B] {
        let (f, server) = network_fixture().await;
        f.observe_post(1, true).await;
        let owner = session(&f.view(), f.rid).unwrap();
        let accounts = f.window.state::<AccountSessions>();
        owner.with_history(&accounts, |history| {
            let teams = serde_json::from_value::<Vec<crate::history::DirectoryTeam>>(json!([
                {"id":A,"name":"source","displayName":"Source"},{"id":B,"name":"destination","displayName":"Destination"}
            ])).unwrap();
            let load = history.begin_team_directory_load()?;
            assert!(history.store_team_directory(load,&teams,None)?);
            let data = serde_json::from_value(json!({"channels":[{"id":CHANNEL,"kind":"P","name":"private",
                "displayName":"Private","header":"","purpose":"","deleteAt":0,"muted":false}],"categories":[]})).unwrap();
            for team in [A,B] {
                let load = history.begin_sidebar_load(team)?.unwrap();
                assert!(history.store_sidebar(load,&data)?);
            }
            Ok(())
        }).await.unwrap();
        let op = f.operation();
        let transfer = async {
            let mut original = server.original_request().await;
            owner
                .with_history(&accounts, move |history| {
                    let mut teams = history.read_team_directory()?.unwrap().teams;
                    teams.retain(|t| t.id != removed);
                    let load = history.begin_team_directory_load()?;
                    assert!(history.store_team_directory(load, &teams, None)?);
                    assert!(history.read_sidebar(removed)?.is_none());
                    Ok(())
                })
                .await
                .unwrap();
            respond(&mut original, "a,b").await;
        };
        let (read, ()) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(f.read(true, op), transfer)
        })
        .await
        .unwrap();
        drop(server);
        let offline = f.read(false, op).await;
        if removed == A {
            assert_eq!(read.unwrap(), "a,b");
            assert_eq!(offline.unwrap(), "a,b");
        } else {
            assert!(matches!(read, Err(Error::Unavailable)));
            assert!(matches!(offline, Err(Error::Unavailable)));
        }
    }
}

#[tokio::test]
async fn video_seeks_with_signed_ranges_and_rechecks_access_to_buffered_bytes() {
    use crate::rest::video::BLOCK;
    use tauri::http::{StatusCode, header};
    let (f, server) = network_fixture().await;
    f.store_post(
        1,
        Some(ROOT),
        json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"screen.mp4","mimeType":"video/mp4"}]}),
    )
    .await;
    let size = 5 * BLOCK + 33;
    let serve = |start: u64, byte: u8| {
        let server = &server;
        async move {
            let (mut socket, request) = server.request_headers(&format!("files/{FILE}")).await;
            let end = start + BLOCK - 1;
            assert!(
                request
                    .to_ascii_lowercase()
                    .contains(&format!("\r\nrange: bytes={start}-{end}\r\n"))
            );
            let last = end.min(size - 1);
            let len = (last - start + 1) as usize;
            socket.write_all(format!("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{last}/{size}\r\nContent-Length: {len}\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            socket.write_all(&vec![byte; len]).await.unwrap();
            socket.shutdown().await.unwrap();
        }
    };
    let operation = f.operation();
    let file = serde_json::from_value(
        json!({"postId":POST,"fileId":FILE,"mime":"video/mp4","online":true}),
    )
    .unwrap();
    tokio::time::timeout(Duration::from_secs(10), async {
        let first = async {
            #[cfg(target_os = "android")]
            respond(
                &mut server.request("config/client?format=old").await,
                r#"{"EnableMobileFileDownload":"true"}"#,
            )
            .await;
            serve(0, b'A').await;
        };
        let (grant, ()) = tokio::join!(
            video::open_message_video(f.view(), f.rid, operation, file),
            first
        );
        let _grant = grant.unwrap();
        let owner = session(&f.view(), f.rid).unwrap();
        let action = owner
            .open_resources()
            .unwrap()
            .get::<MediaAction>(operation)
            .unwrap();
        let stream = action.video.get().unwrap();
        let accounts = f.window.state::<AccountSessions>();
        let read = |r| stream.read(&owner, &accounts, Some(r), false);
        let prefix = read("bytes=2-9").await.unwrap();
        assert_eq!(prefix.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(prefix.body(), b"AAAAAAAA");
        #[cfg(target_os = "linux")]
        {
            // WebKit can seek with an open-ended range. Both upstream blocks are cold.
            let start = 4 * BLOCK + 13;
            let player = reqwest::Client::builder().no_proxy().build().unwrap();
            let (received, first_part) = tokio::sync::oneshot::channel();
            let seek = async {
                let mut response = player.get(&_grant.url)
                    .header(header::RANGE, format!("bytes={start}-")).send().await.unwrap();
                assert_eq!(response.status(), StatusCode::PARTIAL_CONTENT);
                assert_eq!(response.headers()[header::CONTENT_RANGE], format!("bytes {start}-{}/{size}", size - 1));
                assert_eq!(response.content_length(), Some(size - start));
                let mut body = Vec::new();
                while body.len() < (BLOCK - 13) as usize {
                    body.extend_from_slice(&response.chunk().await.unwrap().expect("first upstream block"));
                }
                assert_eq!(body.len(), (BLOCK - 13) as usize);
                received.send(()).unwrap();
                while let Some(chunk) = response.chunk().await.unwrap() {
                    body.extend_from_slice(&chunk);
                }
                body
            };
            let (body, ()) = tokio::join!(seek, async {
                serve(4 * BLOCK, b'E').await;
                first_part.await.unwrap();
                serve(5 * BLOCK, b'Z').await;
            });
            assert_eq!(body.len() as u64, size - start);
            assert!(body[..(BLOCK - 13) as usize].iter().all(|&b| b == b'E'));
            assert_eq!(&body[(BLOCK - 13) as usize..], &[b'Z'; 33]);
        }
        let playback_range = format!("bytes={BLOCK}-{}", BLOCK + 7);
        let playback = read(&playback_range);
        tokio::pin!(playback);
        let path = format!("files/{FILE}");
        let (mut stalled, request) = tokio::select! {
            result = &mut playback => panic!("read completed without a server response: {result:?}"),
            incoming = server.request_headers(&path) => incoming,
        };
        assert!(request.to_ascii_lowercase().contains(&format!("range: bytes={BLOCK}-")));
        assert!(stream.status().reading_range);
        assert_eq!(stream.status().failure, None);
        let (tail, ()) = tokio::join!(read("bytes=-12"), serve(5 * BLOCK, b'Z'));
        respond(&mut stalled, "whole response").await;
        assert_eq!(playback.await.unwrap_err(), StatusCode::BAD_GATEWAY);
        // A prefetch for a different block completed while the failed seek was in flight.
        let tail = tail.unwrap();
        assert_eq!(
            tail.headers()[header::CONTENT_RANGE],
            format!("bytes {}-{}/{size}", size - 12, size - 1)
        );
        assert_eq!(tail.body(), b"ZZZZZZZZZZZZ");
        owner.with_history(&accounts, |history| {
            let load = history.begin_channel_load(CHANNEL)?;
            let unrelated = crate::history::PostChange::Remove {
                id: "xxxxxxxxxxxxxxxxxxxxxxxxxx".into(),
                channel_id: CHANNEL.into(),
            };
            history.apply_channel_events(load, vec![unrelated], vec![], &[])?;
            Ok(())
        }).await.unwrap();
        assert_eq!(read("bytes=-12").await.unwrap().body(), tail.body());
        assert_eq!(stream.status().failure, Some(video::VideoFailure::WholeFile));

        f.observe_post(2, false).await;
        assert_eq!(read("bytes=-12").await.unwrap_err(), StatusCode::FORBIDDEN);
        let closed = close_message_media(f.view(), f.rid, operation).unwrap().unwrap();
        assert_eq!(closed.failure, Some(video::VideoFailure::WholeFile));
        assert!(!closed.reading_range);
    })
    .await
    .unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn linux_video_streams_a_cached_movie_and_seeks_across_block_boundaries() {
    use crate::rest::video::BLOCK;
    use reqwest::{StatusCode, header};
    let (f, server) = network_fixture().await;
    f.store_post(
        1,
        None,
        json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"clip.mp4","mimeType":"video/mp4"}]}),
    )
    .await;
    let owner = session(&f.view(), f.rid).unwrap();
    let accounts = f.window.state::<AccountSessions>();
    let cache = owner.http.original_cache(&accounts).await.unwrap();
    let contents = "a".repeat(BLOCK as usize) + "tail";
    let cancel = CancellationToken::new();
    tokio::time::timeout(Duration::from_secs(10), async {
        let (file, ()) = tokio::join!(cache.obtain(FILE, &cancel), async {
            respond(&mut server.original_request().await, &contents).await;
        });
        drop(file.unwrap());
        let op = f.operation();
        let file = serde_json::from_value(
            json!({"postId":POST,"fileId":FILE,"mime":"video/mp4","online":false}),
        )
        .unwrap();
        let grant = video::open_message_video(f.view(), f.rid, op, file)
            .await
            .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let head = client.head(&grant.url).send().await.unwrap();
        assert_eq!(head.status(), StatusCode::OK);
        assert_eq!(
            head.headers()[header::CONTENT_LENGTH],
            contents.len().to_string()
        );
        assert!(head.bytes().await.unwrap().is_empty());
        let movie = client.get(&grant.url).send().await.unwrap();
        assert_eq!(movie.status(), StatusCode::OK);
        assert_eq!(movie.bytes().await.unwrap().as_ref(), contents.as_bytes());
        let sought = client
            .get(&grant.url)
            .header(header::RANGE, "bytes=-5")
            .send()
            .await
            .unwrap();
        assert_eq!(sought.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(sought.bytes().await.unwrap().as_ref(), b"atail");
        close_message_media(f.view(), f.rid, op).unwrap();
    })
    .await
    .unwrap();
}

#[cfg(target_os = "linux")]
#[tokio::test]
async fn playback_shutdown_releases_the_port_and_pending_transfer() {
    use crate::rest::video::BLOCK;
    enum End {
        Close,
        SignOut,
        RemoveAttachment { failed_transfer: bool },
    }
    async fn reply_block(socket: &mut Transfer, start: u64) {
        let last = start + BLOCK - 1;
        let size = 2 * BLOCK;
        let header = format!(
            "HTTP/1.1 206 Partial Content\r\nContent-Range: bytes {start}-{last}/{size}\r\nContent-Length: {BLOCK}\r\nConnection: close\r\n\r\n"
        );
        socket.write_all(header.as_bytes()).await.unwrap();
        socket.write_all(&vec![1; BLOCK as usize]).await.unwrap();
        socket.shutdown().await.unwrap();
    }
    for end in [
        End::Close,
        End::SignOut,
        End::RemoveAttachment {
            failed_transfer: false,
        },
        End::RemoveAttachment {
            failed_transfer: true,
        },
    ] {
        let (f, server) = network_fixture().await;
        let op = f.operation();
        f.store_post(1, None, json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"clip.mp4","mimeType":"video/mp4"}]})).await;
        let file = serde_json::from_value(
            json!({"postId":POST,"fileId":FILE,"mime":"video/mp4","online":true}),
        )
        .unwrap();
        tokio::time::timeout(Duration::from_secs(10), async {
            let path = format!("files/{FILE}");
            let (grant, ()) = tokio::join!(
                video::open_message_video(f.view(), f.rid, op, file),
                async { reply_block(&mut server.request(&path).await, 0).await }
            );
            let url = reqwest::Url::parse(&grant.unwrap().url).unwrap();
            let addr = (std::net::Ipv4Addr::LOCALHOST, url.port().unwrap());
            let player = reqwest::Client::builder().no_proxy().build().unwrap();
            let mut playback = player
                .get(url)
                .send()
                .await
                .unwrap()
                .error_for_status()
                .unwrap();
            let mut received = 0;
            while received < BLOCK {
                received += playback.chunk().await.unwrap().unwrap().len() as u64;
            }
            assert_eq!(received, BLOCK);
            let mut pending = server.request(&path).await;
            match end {
                End::Close => {
                    close_message_media(f.view(), f.rid, op).unwrap();
                }
                End::SignOut => {
                    let owner = session(&f.view(), f.rid).unwrap();
                    let account = owner.http.account().unwrap();
                    f.window
                        .state::<AccountSessions>()
                        .forget(account.installation(), USER)
                        .await
                        .unwrap();
                }
                End::RemoveAttachment { failed_transfer } => {
                    f.observe_post(2, false).await;
                    if failed_transfer {
                        pending.write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
                        pending.shutdown().await.unwrap();
                    } else {
                        reply_block(&mut pending, BLOCK).await;
                    }
                }
            }
            assert!(
                playback.chunk().await.is_err(),
                "unfinished movie must end with an interrupted body"
            );
            // Binding the same address proves the listener is gone without accessing a retired URL.
            loop {
                match TcpListener::bind(addr).await {
                    Ok(_) => break,
                    Err(error) if error.kind() == std::io::ErrorKind::AddrInUse => {
                        tokio::time::sleep(Duration::from_millis(10)).await
                    }
                    Err(error) => panic!("cannot check the released port: {error}"),
                }
            }
        })
        .await
        .unwrap();
    }
}

#[tokio::test]
async fn whole_video_response_reports_range_failure_without_reading_the_body() {
    let (f, server) = network_fixture().await;
    f.store_post(
        1,
        Some(ROOT),
        json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"screen.mp4","mimeType":"video/mp4"}]}),
    )
    .await;
    let file = serde_json::from_value(
        json!({"postId":POST,"fileId":FILE,"mime":"video/mp4","online":true}),
    )
    .unwrap();
    let (result, _open_socket) = tokio::time::timeout(Duration::from_secs(5), async {
        tokio::join!(
            video::open_video(f.view(), f.rid, f.operation(), file, false),
            async {
                let mut socket = server.request(&format!("files/{FILE}")).await;
                socket
                    .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6467404\r\n\r\n")
                    .await
                    .unwrap();
                socket.flush().await.unwrap();
                socket
            }
        )
    })
    .await
    .unwrap();
    assert!(matches!(
        result,
        Err(Error::Video(video::VideoFailure::WholeFile))
    ));
}

#[tokio::test]
async fn incomplete_first_video_range_returns_an_open_error() {
    check_stalled_video_open(false).await;
}

#[tokio::test]
async fn incomplete_android_video_policy_returns_an_open_error() {
    check_stalled_video_open(true).await;
}

async fn check_stalled_video_open(stall_policy: bool) {
    use crate::rest::video::VIDEO_TIMEOUT;
    let (f, server) = network_fixture().await;
    f.store_post(
        1,
        Some(ROOT),
        json!({"fileIds":[FILE],"files":[{"id":FILE,"name":"screen.mp4","mimeType":"video/mp4"}]}),
    )
    .await;
    let file = serde_json::from_value(
        json!({"postId":POST,"fileId":FILE,"mime":"video/mp4","online":true}),
    )
    .unwrap();
    let stalled = async {
        let mut socket = server.request("config/client?format=old").await;
        if stall_policy {
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 40\r\n\r\n{").await.unwrap();
        } else {
            respond(&mut socket, r#"{"EnableMobileFileDownload":"true"}"#).await;
            socket = server.request(&format!("files/{FILE}")).await;
            socket.write_all(b"HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 0-3/4\r\nContent-Length: 4\r\n\r\nx").await.unwrap();
        }
        socket.flush().await.unwrap();
        socket
    };
    let (opened, _held_socket) =
        tokio::time::timeout(VIDEO_TIMEOUT + Duration::from_secs(10), async {
            tokio::join!(
                video::open_video(f.view(), f.rid, f.operation(), file, true),
                stalled
            )
        })
        .await
        .expect("video preparation must time out while the server is still connected");
    if stall_policy {
        assert!(matches!(opened, Err(Error::Unavailable)));
    } else {
        assert!(matches!(
            opened,
            Err(Error::Video(video::VideoFailure::Network))
        ));
    }
}

#[tokio::test]
async fn emoji_prefetch_observes_signed_deletions_and_other_windows_profile_cooldown() {
    use crate::rest_ipc::{exchange::ExchangeError, image_resource::prefetch_emoji};
    let (f, server) = network_fixture().await;
    let owner = session(&f.view(), f.rid).unwrap();
    let other = f
        .view()
        .resources_table()
        .add(Session::new(owner.http.for_login_work().unwrap()));
    let missing = async {
        let mut socket = server.request(&format!("emoji/{POST}/image")).await;
        let body = r#"{"id":"app.emoji.get.no_result","status_code":404}"#;
        socket.write_all(format!(
            "HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()
        ).as_bytes()).await.unwrap();
        socket.shutdown().await.unwrap();
    };
    let (result, ()) = tokio::join!(prefetch_emoji(f.view(), other, POST.into()), missing);
    assert!(result.unwrap());
    assert!(
        owner
            .http
            .emoji_state()
            .unwrap()
            .missing
            .lock()
            .unwrap()
            .contains(POST)
    );
    let url = format!(
        "https://{}/api/v4/users/me/patch",
        server.listener.local_addr().unwrap()
    );
    let mut patch = reqwest::Request::new(reqwest::Method::PUT, url.parse().unwrap());
    patch
        .headers_mut()
        .insert("content-type", "application/json".parse().unwrap());
    *patch.body_mut() = Some(r#"{"position":"Engineer"}"#.into());
    let limit = async {
        let (socket, _) = server.listener.accept().await.unwrap();
        let mut input = BufReader::new(server.tls.accept(socket).await.unwrap());
        let mut request = String::new();
        while !request.ends_with("\r\n\r\n") {
            assert!(input.read_line(&mut request).await.unwrap() > 0);
        }
        assert!(request.starts_with("PUT /api/v4/users/me/patch "));
        input.get_mut().write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        input.get_mut().shutdown().await.unwrap();
    };
    let (result, ()) = tokio::join!(owner.http.send(patch), limit);
    assert_eq!(result.unwrap().status(), 429);
    assert!(matches!(
        prefetch_emoji(f.view(), other, FILE.into()).await,
        Err(ExchangeError::EmojiRetryAfter(60000..=120000))
    ));
}

#[tokio::test]
async fn signed_file_rate_limit_pauses_another_windows_emoji_prefetch() {
    use crate::rest::file_transfer::FileRepresentation;
    use crate::rest_ipc::{exchange::ExchangeError, image_resource::prefetch_emoji};
    let (f, server) = network_fixture().await;
    let owner = session(&f.view(), f.rid).unwrap();
    let other = f
        .view()
        .resources_table()
        .add(Session::new(owner.http.for_login_work().unwrap()));
    let limit = async {
        let mut socket = server.request(&format!("files/{FILE}/preview")).await;
        socket.write_all(b"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 120\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await.unwrap();
        socket.shutdown().await.unwrap();
    };
    let cancel = CancellationToken::new();
    let (result, ()) = tokio::join!(
        owner.http.write_attachment(
            FILE,
            FileRepresentation::Preview,
            tokio::io::sink(),
            &cancel
        ),
        limit
    );
    assert!(result.is_err());
    assert!(matches!(
        prefetch_emoji(f.view(), other, POST.into()).await,
        Err(ExchangeError::EmojiRetryAfter(60000..=120000))
    ));
}

#[tokio::test]
async fn omitted_emoji_is_checked_after_all_slots_were_busy_past_the_transfer_timeout() {
    use crate::rest_ipc::image_resource::confirm_missing_emoji;
    let (f, server) = network_fixture().await;
    let owner = session(&f.view(), f.rid).unwrap();
    let held = owner.emoji.transfers.acquire_many(6).await.unwrap();
    let release = async {
        tokio::time::sleep(Duration::from_secs(6)).await;
        drop(held);
        let mut socket = server.request(&format!("emoji/{POST}/image")).await;
        let body = r#"{"id":"app.emoji.get.no_result","status_code":404}"#;
        socket.write_all(format!(
            "HTTP/1.1 404 Not Found\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len()
        ).as_bytes()).await.unwrap();
        socket.shutdown().await.unwrap();
    };
    let (result, ()) = tokio::time::timeout(Duration::from_secs(20), async {
        tokio::join!(confirm_missing_emoji(f.view(), f.rid, POST.into()), release)
    })
    .await
    .unwrap();
    assert!(result.unwrap());
}
