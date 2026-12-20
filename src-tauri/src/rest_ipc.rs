#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) mod attachment_check;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
pub(crate) mod card_image;
pub(crate) mod command_catalog;
pub(crate) mod composer_preferences;
pub(crate) mod delivery;
pub(crate) mod directory;
pub mod draft_files;
#[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
mod draft_image;
pub(crate) mod drafts;
pub(crate) mod events;
mod exchange;
#[cfg(any(target_os = "macos", target_os = "linux"))]
pub(crate) mod file_export;
pub(crate) mod history;
#[cfg(all(
    feature = "webview-check",
    any(
        target_os = "macos",
        all(feature = "native-http-check", target_os = "android")
    )
))]
mod history_check;
pub(crate) mod image_pixels;
pub(crate) mod image_resource;
mod image_resource_raster;
#[cfg(target_os = "linux")]
pub(crate) mod linux_notifications;
#[cfg(target_os = "macos")]
pub(crate) mod mac_notifications;
pub(crate) mod media;
pub(crate) mod membership;
#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) mod mobile_file_policy_check;
#[cfg(any(target_os = "linux", target_os = "macos"))]
pub(crate) mod notification;
pub(crate) mod original_acquisition;
#[cfg(target_os = "android")]
pub(crate) mod original_viewer;
pub(crate) mod pdf;
pub(crate) mod profiles;
pub(crate) mod recent_emoji;
mod response;
pub(crate) mod schedule;
#[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
mod selected_file;
pub(crate) mod server_drafts;
pub(crate) mod settings;
pub(crate) mod sidebar;
pub(crate) mod team_roles;
pub(crate) mod visibility;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
mod window_check;

use crate::rest::{RestConnection, TransportError};
use crate::sessions::AccountSessions;
use exchange::{ExchangeError, Session};
use response::ResponseHead;
use tauri::ipc::Response;
use tauri::{Manager, Resource, ResourceId, Runtime, Webview, WindowEvent};

pub(crate) fn watch_window<R: Runtime>(webview: &Webview<R>) {
    // Tauri removes the WebView from its registry before delivering Destroyed.
    let owner = webview.clone();
    webview.window().on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            clear_connections(&owner);
        }
    });
}

struct PendingAccountOpen;
impl Resource for PendingAccountOpen {}

#[tauri::command]
pub(crate) async fn open_rest_connection<R: Runtime>(
    webview: Webview<R>,
    base_path: String,
    user_id: Option<String>,
) -> Result<ResourceId, TransportError> {
    let transport = open_transport(&base_path)?;
    let Some(id) = user_id else {
        return Ok(webview.resources_table().add(Session::new(transport)));
    };
    // Navigation and window destruction can retire a pending Keychain/Keystore lookup.
    let pending = webview.resources_table().add(PendingAccountOpen);
    let restored = transport
        .for_account(&webview.state::<AccountSessions>(), &id)
        .await;
    let mut table = webview.resources_table();
    table
        .take::<PendingAccountOpen>(pending)
        .map_err(|_| TransportError::SessionUnavailable)?;
    Ok(table.add(Session::new(restored?)))
}

#[tauri::command]
pub(crate) async fn get_current_account_id<R: Runtime>(
    webview: Webview<R>,
    server_url: String,
) -> Result<Option<String>, TransportError> {
    webview
        .state::<AccountSessions>()
        .current_account_id(&server_url)
        .await
}

#[tauri::command]
pub(crate) async fn list_account_ids<R: Runtime>(
    webview: Webview<R>,
    server_url: String,
) -> Result<Vec<String>, TransportError> {
    webview
        .state::<AccountSessions>()
        .account_ids(&server_url)
        .await
}

#[tauri::command]
pub(crate) async fn forget_local_account<R: Runtime>(
    webview: Webview<R>,
    server_url: String,
    user_id: String,
) -> Result<(), TransportError> {
    webview
        .state::<AccountSessions>()
        .forget(&server_url, &user_id)
        .await
}

#[cfg(not(all(feature = "webview-check", target_os = "macos")))]
fn open_transport(base: &str) -> Result<RestConnection, TransportError> {
    RestConnection::new(base)
}

#[cfg(all(feature = "webview-check", target_os = "macos"))]
fn open_transport(base: &str) -> Result<RestConnection, TransportError> {
    use crate::native_http::NativeHttp;
    RestConnection::with_client(base, || {
        let path = std::env::var_os("UMMKA_HTTP_TEST_CA").ok_or(TransportError::Network)?;
        let pem = std::fs::read(path).map_err(|_| TransportError::Network)?;
        let ca = reqwest::Certificate::from_pem(&pem).map_err(|_| TransportError::Network)?;
        NativeHttp::with_policy(move |builder| builder.tls_certs_merge([ca.clone()]))
    })
}

#[tauri::command]
pub(crate) fn close_rest_connection<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<(), ExchangeError> {
    webview
        .resources_table()
        .take::<Session>(rid)
        .map(Resource::close)
        .map_err(|_| ExchangeError::UnknownConnection)
}

fn session<R: Runtime>(
    view: &Webview<R>,
    connection: ResourceId,
) -> Result<std::sync::Arc<Session>, ExchangeError> {
    view.resources_table()
        .get::<Session>(connection)
        .map_err(|_| ExchangeError::UnknownConnection)
}

#[tauri::command]
pub(crate) async fn sign_out_account<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<crate::authentication::SignOut, ExchangeError> {
    session(&webview, rid)?
        .http
        .sign_out(&webview.state::<AccountSessions>())
        .await
        .map_err(ExchangeError::Transport)
}

#[tauri::command]
pub(crate) async fn sign_out_on_device<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<crate::credentials::Removal, ExchangeError> {
    session(&webview, rid)?
        .http
        .sign_out_on_device(&webview.state::<AccountSessions>())
        .await
        .map_err(ExchangeError::Transport)
}

#[tauri::command]
pub(crate) fn prepare_rest_request<R: Runtime>(
    webview: Webview<R>,
    connection: ResourceId,
    composer_preference_reservation: Option<ResourceId>,
) -> Result<ResourceId, ExchangeError> {
    session(&webview, connection)?.prepare(composer_preference_reservation)
}

#[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
#[tauri::command]
pub(crate) async fn choose_team_icon<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    connection: ResourceId,
    exchange: ResourceId,
    team_id: String,
    max_file_bytes: String,
) -> Result<crate::rest::team_icon::TeamIconWrite, ExchangeError> {
    let size = max_file_bytes
        .parse::<u64>()
        .ok()
        .filter(|value| *value <= i64::MAX as u64 && value.to_string() == max_file_bytes)
        .ok_or(ExchangeError::Transport(TransportError::OperationDenied))?;
    session(window.as_ref(), connection)?
        .choose_team_icon(&window, exchange, &team_id, size)
        .await
}

#[tauri::command]
pub(crate) async fn send_rest_request<R: Runtime>(
    webview: Webview<R>,
    connection: ResourceId,
    exchange: ResourceId,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: Option<String>,
) -> Result<ResponseHead, ExchangeError> {
    #[cfg(all(feature = "webview-check", target_os = "android"))]
    let directory_check = url.starts_with("https://127.0.0.1:")
        && url.contains("/browser-action-check/api/v4/teams/")
        && url.ends_with("/channels/autocomplete?name=release");
    #[cfg(all(feature = "webview-check", target_os = "android"))]
    if directory_check {
        println!("Android Directory search entered native send");
    }
    let response = match session(&webview, connection) {
        Ok(session) => {
            session
                .send(
                    exchange,
                    &method,
                    &url,
                    headers,
                    body,
                    &webview.state::<AccountSessions>(),
                )
                .await
        }
        Err(error) => Err(error),
    };
    #[cfg(all(feature = "webview-check", target_os = "android"))]
    if directory_check {
        println!(
            "Android Directory search native response: {:?}",
            response.as_ref().map(|_| ())
        );
    }
    response
}

#[tauri::command]
pub(crate) async fn read_rest_body<R: Runtime>(
    webview: Webview<R>,
    connection: ResourceId,
    exchange: ResourceId,
) -> Result<Response, ExchangeError> {
    session(&webview, connection)?
        .read(exchange)
        .await
        .map(Response::new)
}

#[tauri::command]
pub(crate) fn cancel_rest_request<R: Runtime>(
    webview: Webview<R>,
    connection: ResourceId,
    exchange: ResourceId,
) -> Result<(), ExchangeError> {
    session(&webview, connection)?.cancel(exchange)
}

pub(crate) fn clear_connections<R: Runtime>(webview: &Webview<R>) {
    let mut resources = webview.resources_table();
    let ids: Vec<_> = resources.names().map(|(id, _)| id).collect();
    for id in ids {
        // A typed take leaves resources belonging to other parts of the app in place.
        if let Ok(connection) = resources.take::<Session>(id) {
            connection.close();
        } else {
            let _ = resources.take::<PendingAccountOpen>(id);
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            crate::authentication::history_reset::clear(&mut resources, id);
        }
    }
}

#[cfg(all(
    feature = "webview-check",
    any(
        target_os = "macos",
        all(feature = "native-http-check", target_os = "android")
    )
))]
pub(crate) fn seed_check_sessions(
    sessions: &AccountSessions,
    port: u16,
) -> Result<(), TransportError> {
    let root = format!("https://127.0.0.1:{port}");
    let prefixed = format!("{root}/team/chat");
    #[cfg(target_os = "macos")]
    let export = format!("{prefixed}/desktop-export");
    let system_post = format!("{root}/system-post-check");
    let secondary = format!("{prefixed}/secondary");
    let secondary_session = (
        secondary.as_str(),
        "bbbbbbbbbbbbbbbbbbbbbbbbbb",
        "fixture-second-session",
    );
    let collections = format!("{root}/collection-window");
    let confirmed = format!("{prefixed}/confirmed");
    let originals = format!("{root}/original-acquisition");
    let card_frames = format!("{root}/card-frames");
    let card_frames_peer = format!("{root}/card-frames-peer");
    let originals_peer = format!("{root}/original-acquisition-peer");
    tauri::async_runtime::block_on(async {
        #[cfg(target_os = "macos")]
        if std::env::var("UMMKA_CHECK_SEED_ACCOUNTS").as_deref() == Ok("secondary") {
            let (base, account, token) = secondary_session;
            return sessions.activate(base, account, token).await;
        }
        for (base, account, token) in [
            #[cfg(target_os = "macos")]
            (
                export.as_str(),
                "Abc01234567890123456789012",
                "fixture-desktop-export",
            ),
            (
                card_frames.as_str(),
                "Abc01234567890123456789012",
                "fixture-card-frames",
            ),
            (
                card_frames_peer.as_str(),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-card-frames-peer",
            ),
            (
                originals.as_str(),
                "Abc01234567890123456789012",
                "fixture-original-acquisition",
            ),
            (
                originals_peer.as_str(),
                "Abc01234567890123456789012",
                "fixture-original-acquisition-peer",
            ),
            (
                root.as_str(),
                "Abc01234567890123456789012",
                "fixture-root-session",
            ),
            (
                prefixed.as_str(),
                "Abc01234567890123456789012",
                "fixture-prefixed-session",
            ),
            (
                &format!("{root}/conversation-visibility"),
                "Abc01234567890123456789012",
                "fixture-conversation-visibility",
            ),
            (
                system_post.as_str(),
                "ffffffffffffffffffffffffff",
                "fixture-system-post",
            ),
            secondary_session,
            (
                &format!("{secondary}/unread"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-second-session",
            ),
            (
                &format!("{secondary}/flat"),
                secondary_session.1,
                secondary_session.2,
            ),
            (
                &format!("{secondary}/emoji"),
                secondary_session.1,
                secondary_session.2,
            ),
            #[cfg(target_os = "macos")]
            (
                &format!("{prefixed}/background"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-second-session",
            ),
            (
                &format!("{prefixed}/command-suggestions-peer"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-command-suggestions-peer",
            ),
            (
                &format!("{root}/schedule-observation"),
                "Abc01234567890123456789012",
                "schedule-observation",
            ),
            (
                &format!("{root}/schedule-observation-peer"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "schedule-observation-peer",
            ),
            (
                &format!("{root}/schedule-storage"),
                "Abc01234567890123456789012",
                "schedule-storage",
            ),
            (
                &format!("{root}/schedule-storage-peer"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "schedule-storage-peer",
            ),
            (
                &format!("{root}/synced-drafts"),
                "Abc01234567890123456789012",
                "fixture-synced-drafts",
            ),
            (
                &format!("{root}/draft-observation"),
                "Abc01234567890123456789012",
                "draft-observation",
            ),
            (
                &format!("{root}/draft-event-window"),
                "Abc01234567890123456789012",
                "fixture-draft-event-owner",
            ),
            (
                &format!("{root}/draft-event-peer"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-draft-event-peer",
            ),
            (
                &format!("{root}/reminder-receipt-window"),
                "Abc01234567890123456789012",
                "fixture-reminder-receipt-owner",
            ),
            (
                &format!("{root}/reminder-receipt-peer"),
                "bbbbbbbbbbbbbbbbbbbbbbbbbb",
                "fixture-reminder-receipt-peer",
            ),
            (
                &format!("{root}/account-history"),
                "ffffffffffffffffffffffffff",
                "fixture-browser-action",
            ),
            (
                &format!("{root}/inbox-window"),
                "ffffffffffffffffffffffffff",
                "fixture-browser-action",
            ),
            (
                &format!("{root}/recipient-window"),
                "ffffffffffffffffffffffffff",
                "fixture-recipient-window",
            ),
            (
                collections.as_str(),
                "ffffffffffffffffffffffffff",
                "fixture-browser-action",
            ),
            (
                confirmed.as_str(),
                "dddddddddddddddddddddddddd",
                "fixture-exit-session",
            ),
            (
                "https://chat.example.test/Team",
                "Abc01234567890123456789012",
                "fixture-offline-link-session",
            ),
        ] {
            sessions.activate(base, account, token).await?;
        }
        #[cfg(target_os = "macos")]
        sessions
            .activate(
                &format!("{root}/browser-action-check"),
                "ffffffffffffffffffffffffff",
                "fixture-browser-action",
            )
            .await?;
        #[cfg(target_os = "macos")]
        if std::env::var_os("UMMKA_CHECK_CACHE_EXPORT_PORT").is_some() {
            file_export::panel_check::seed_post(sessions, &export).await?;
            file_export::panel_check::seed(sessions).await?;
        }
        history_check::seed(sessions, &root).await?;
        #[cfg(target_os = "android")]
        sessions
            .activate(
                &format!("{root}/vault-refusal"),
                "Abc01234567890123456789012",
                "fixture-local-removal-failure",
            )
            .await?;
        Ok(())
    })
}

#[cfg(all(
    feature = "webview-check",
    any(target_os = "android", target_os = "macos")
))]
#[tauri::command]
pub(crate) async fn activate_image_fixture_account(
    sessions: tauri::State<'_, AccountSessions>,
    port: u16,
    peer: bool,
) -> Result<(), TransportError> {
    let (id, token) = if peer {
        ("bbbbbbbbbbbbbbbbbbbbbbbbbb", "fixture-team-image-peer")
    } else {
        ("Abc01234567890123456789012", "fixture-team-image-owner")
    };
    sessions
        .activate(
            &format!("https://127.0.0.1:{port}/team/chat/image-lifetime"),
            id,
            token,
        )
        .await
}

#[cfg(all(
    feature = "webview-check",
    any(target_os = "android", target_os = "macos")
))]
#[tauri::command]
pub(crate) fn trace_webview_check(step: &str, finished: bool) -> Result<(), &'static str> {
    if step.is_empty()
        || step.len() > 60
        || !step
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte == b'-')
    {
        return Err("invalid fixture step");
    }
    let phase = if finished { "completed" } else { "started" };
    crate::webview_check_output::stdout_line(format_args!("UMMKA_WEBVIEW_STEP {phase} {step}"))
        .map_err(|_| "fixture progress could not be written")
}

#[cfg(all(
    feature = "webview-check",
    any(target_os = "macos", target_os = "android")
))]
mod original_restart_check;

#[cfg(feature = "webview-check")]
pub(crate) fn report_check<R: Runtime>(webview: &Webview<R>, url: &tauri::Url) {
    use crate::webview_check_output::finish;

    let local = match (url.scheme(), url.host_str()) {
        ("tauri", Some("localhost")) => !cfg!(target_os = "android"),
        ("http", Some("tauri.localhost")) => cfg!(target_os = "android"),
        _ => false,
    };
    if webview.label() == "main" && local && url.path() == "/ipc-result.html" {
        #[cfg(target_os = "macos")]
        if url.query() == Some("file-export")
            && std::env::var_os("UMMKA_CHECK_FILE_EXPORT").is_some()
        {
            finish(
                |status| webview.app_handle().exit(status),
                format_args!("file-export"),
                None,
            );
            return;
        }
        if let Some(
            phase @ ("registry-removed"
            | "registry-confirmed"
            | "registry-unsupported"
            | "system-posts-shown"
            | "formatting-320"
            | "formatting-820"
            | "formatting-preferences"
            | "formatting-preferences-cold"
            | "workspace-back"
            | "fullscreen-chrome"
            | "thread-inbox"
            | "desktop-background"
            | "external-handoff"),
        ) = url.query()
        {
            #[cfg(any(target_os = "macos", target_os = "android"))]
            if phase == "registry-removed" {
                original_restart_check::finish_restart(webview);
                return;
            }
            finish(
                |status| webview.app_handle().exit(status),
                format_args!("{phase}"),
                None,
            );
            return;
        }
        #[cfg(target_os = "android")]
        if let Some(phase @ ("viewer-reenter" | "viewer-refetch")) = url.query() {
            original_restart_check::prepare_viewer(webview, phase == "viewer-reenter");
            return;
        }
        #[cfg(target_os = "android")]
        if url.query() == Some("viewer-complete") {
            crate::authentication::system_browser::android_check::run(webview);
            return;
        }
        let passed = url.query() == Some("pass");
        #[cfg(any(target_os = "macos", target_os = "android"))]
        if passed {
            original_restart_check::finish_online(webview);
            return;
        }
        if passed {
            finish(
                |status| webview.app_handle().exit(status),
                format_args!("PASS"),
                None,
            );
        } else {
            let failure = url.query().unwrap_or("missing result");
            finish(
                |status| webview.app_handle().exit(status),
                format_args!("FAIL"),
                Some(format_args!("WebView check stopped at {failure}")),
            );
        }
    }
}

#[tauri::command]
pub(crate) async fn update_own_notification<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    change: crate::rest::account_notifications::NotificationChange,
) -> Result<
    std::collections::BTreeMap<String, String>,
    crate::rest::account_notifications::NotificationError,
> {
    use crate::rest::account_notifications::NotificationError;
    let owner = session(&webview, rid)
        .map_err(|_| NotificationError::Transport(TransportError::SessionUnavailable))?;
    owner.http.update_own_notification(change).await
}

#[cfg(all(test, desktop))]
mod tests;

#[cfg(target_os = "android")]
#[tauri::command]
pub(crate) async fn android_push_cards<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    snapshot: Option<String>,
    remove: Vec<String>,
) -> Result<(String, Vec<String>), &'static str> {
    let source = session(&webview, rid).map_err(|_| "unknown_connection")?;
    let login = source.http.push_session().ok_or("unsigned_connection")?;
    let owner = login.account().clone();
    login
        .dispatch(|token| async move {
            tauri::async_runtime::spawn_blocking(move || {
                crate::credentials::android::push::cards(
                    &owner,
                    &token,
                    snapshot.as_deref(),
                    &remove,
                )
            })
            .await
            .map_err(|_| crate::rest::TransportError::OperationInterrupted)?
            .map_err(|_| crate::rest::TransportError::SessionUnavailable)
        })
        .await
        .map_err(|_| "unavailable")
}
