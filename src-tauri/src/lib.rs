mod app_error;
#[cfg(any(target_os = "macos", target_os = "linux"))]
mod app_updates;
pub mod authentication;
mod browser_ipc;
mod channels_links;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
mod check_keyboard;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
mod check_link_window;
#[cfg(all(feature = "webview-check", target_os = "macos"))]
mod check_thread_wheel;
pub mod credentials;
#[cfg(any(target_os = "linux", target_os = "macos"))]
mod desktop_status;
pub mod device_document;
mod external_post_link;
pub mod history;
mod installation_url;
#[cfg(all(test, desktop))]
mod ipc_test;
#[cfg(any(target_os = "android", test))]
mod mobile_push;
pub mod models;
mod native_http;
#[cfg(target_os = "linux")]
mod password_page;
mod pdf;
mod post_reminder_target;
pub mod realtime;
pub mod registry;
mod registry_ipc;
pub mod rest;
mod rest_ipc;
pub mod sessions;

pub use rest_ipc::draft_files;
mod entry_language;
#[cfg(target_os = "linux")]
mod linux_file_dialog;
#[cfg(target_os = "linux")]
mod linux_launch;
#[cfg(target_os = "linux")]
mod linux_profile;
#[cfg(target_os = "linux")]
mod linux_wheel;
mod system_presentation;
mod update_statistics;
#[cfg(any(feature = "webview-check", test))]
mod webview_check_output;
#[cfg(target_os = "macos")]
mod window_chrome;
#[cfg(target_os = "macos")]
mod window_state;
#[cfg(target_os = "macos")]
mod zoom_menu;

use tauri::{App, Builder, Context, Runtime};

fn context<R: Runtime>() -> Context<R> {
    let context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    let context = {
        let mut context = context;
        // GTK delivers native filenames to the composer without Wry's string conversion.
        if let Some(main) = context
            .config_mut()
            .app
            .windows
            .iter_mut()
            .find(|win| win.label == "main")
        {
            main.drag_drop_enabled = false;
        }
        context
    };
    context
}

fn build<R: Runtime>(builder: Builder<R>, context: Context<R>) -> tauri::Result<App<R>> {
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(app_updates::PendingUpdate::default())
        .manage(desktop_status::ClosePolicy::default());
    #[cfg(target_os = "macos")]
    let builder = builder.on_menu_event(|app, event| {
        zoom_menu::menu_event(app, event.id().as_ref());
        desktop_status::macos::menu_event(app, event.id().as_ref());
        app_updates::menu_event(app, event);
    });
    #[cfg(target_os = "linux")]
    let builder = builder.manage(desktop_status::Panel::default());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<R>::new("app-updates")
            .setup(|_, api| {
                api.register_android_plugin("muxx.ummka", "AppUpdatesPlugin")?;
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<R>::new("clipboard-policy")
            .setup(|_, api| {
                api.register_android_plugin("muxx.ummka", "ClipboardPolicyPlugin")?;
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "android")]
    let builder = builder.plugin(
        tauri::plugin::Builder::<R>::new("system-bars")
            .setup(|_, api| {
                api.register_android_plugin("muxx.ummka", "SystemBarsPlugin")?;
                Ok(())
            })
            .build(),
    );
    #[cfg(target_os = "macos")]
    let builder = builder.manage(window_chrome::WindowChrome::default());
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    let builder = builder.manage(device_document::picker::file_drop::FileDrop::default());
    let sessions = sessions::AccountSessions::for_application(context.config().identifier.clone());
    #[cfg(not(target_os = "linux"))]
    let builder = builder
        .register_asynchronous_uri_scheme_protocol("ummka-video", rest_ipc::media::video::serve);
    builder
        .register_asynchronous_uri_scheme_protocol("ummka-image", rest_ipc::image_resource::serve)
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(sessions)
        .manage(channels_links::ChannelsLinks::default())
        .invoke_handler(tauri::generate_handler![
            update_statistics::update_statistics_identity,
            #[cfg(target_os = "macos")]
            window_chrome::read_desktop_window_chrome,
            #[cfg(target_os = "macos")]
            app_updates::set_update_menu,
            #[cfg(target_os = "macos")]
            zoom_menu::set_zoom_menu_language,
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            desktop_status::sync_desktop_status,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            app_updates::check_app_update,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            app_updates::download_app_update,
            #[cfg(target_os = "macos")]
            app_updates::install_app_update,
            #[cfg(target_os = "linux")]
            app_updates::linux::installed_app_update,
            #[cfg(target_os = "linux")]
            app_updates::linux::install_apt_update,
            #[cfg(target_os = "linux")]
            app_updates::linux::deb_installer_busy,
            #[cfg(target_os = "linux")]
            app_updates::linux::install_app_update,
            #[cfg(target_os = "linux")]
            app_updates::linux::restart_app_update,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::linux_notifications_available,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::linux_notification_audio_allowed,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::post_linux_notification,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::clear_linux_notifications,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::delivered_linux_posts,
            #[cfg(target_os = "linux")]
            rest_ipc::linux_notifications::delivered_linux_recipients,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::mac_badges_enabled,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::mac_can_play_notification_audio,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rest_ipc::notification::desktop_has_other_login,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::authorize_mac_notifications,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::post_mac_notification,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::clear_mac_notifications,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::delivered_mac_posts,
            #[cfg(target_os = "macos")]
            rest_ipc::mac_notifications::delivered_mac_recipients,
            external_post_link::open_external_post_link,
            channels_links::pending_channels_link,
            channels_links::acknowledge_channels_link,
            rest_ipc::update_own_notification,
            rest_ipc::open_rest_connection,
            rest_ipc::media::open_draft_preview,
            rest_ipc::media::prepare_message_media,
            rest_ipc::media::close_message_media,
            #[cfg(any(target_os = "macos", target_os = "linux", target_os = "android"))]
            rest_ipc::media::save::save_message_media,
            rest_ipc::media::video::open_message_video,
            rest_ipc::media::read_message_document,
            rest_ipc::image_resource::watch_file_image,
            rest_ipc::image_resource::unwatch_file_image,
            rest_ipc::image_resource::grant_image_source,
            rest_ipc::image_resource::prefetch_emoji,
            rest_ipc::image_resource::restore_listed_emoji,
            rest_ipc::image_resource::confirm_missing_emoji,
            rest_ipc::image_resource::image_source_result,
            rest_ipc::image_resource::revoke_image_source,
            #[cfg(target_os = "android")]
            rest_ipc::original_viewer::prepare_original_viewer,
            #[cfg(target_os = "android")]
            rest_ipc::original_viewer::show_original_viewer,
            #[cfg(target_os = "android")]
            rest_ipc::original_viewer::cancel_original_viewer,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rest_ipc::file_export::prepare_file_export,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rest_ipc::file_export::save_attachment,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rest_ipc::file_export::cancel_file_export,
            rest_ipc::get_current_account_id,
            rest_ipc::list_account_ids,
            rest_ipc::forget_local_account,
            #[cfg(target_os = "android")]
            rest_ipc::android_push_cards,
            rest_ipc::sign_out_account,
            rest_ipc::sign_out_on_device,
            rest_ipc::close_rest_connection,
            rest_ipc::history::has_cached_original,
            rest_ipc::original_acquisition::prepare_original_acquisition,
            rest_ipc::original_acquisition::receive_original_acquisition,
            rest_ipc::original_acquisition::cancel_original_acquisition,
            #[cfg(all(feature = "webview-check", any(target_os = "android", target_os = "macos")))]
            rest_ipc::trace_webview_check,
            #[cfg(all(feature = "webview-check", any(target_os = "android", target_os = "macos")))]
            rest_ipc::activate_image_fixture_account,
            #[cfg(all(feature = "webview-check", any(target_os = "android", target_os = "macos")))]
            device_document::picker::bridge_check::prepare_draft_picker_fixture,
            #[cfg(all(feature = "webview-check", target_os = "macos"))]
            check_link_window::check_system_post_window,
            #[cfg(all(feature = "webview-check", target_os = "macos"))]
            check_thread_wheel::check_thread_wheel,
            rest_ipc::drafts::read_composer_draft,
            rest_ipc::drafts::save_composer_draft,
            rest_ipc::command_catalog::read_stored_command_catalog,
            rest_ipc::command_catalog::begin_command_catalog_load,
            rest_ipc::command_catalog::publish_command_catalog,
            rest_ipc::command_catalog::cancel_command_catalog_load,
            rest_ipc::drafts::transition_draft_command,
            rest_ipc::server_drafts::read_stored_synced_drafts,
            rest_ipc::schedule::read_stored_scheduled_posts,
            rest_ipc::schedule::begin_schedule_load,
            rest_ipc::schedule::publish_schedule,
            rest_ipc::schedule::cancel_schedule_load,
            rest_ipc::draft_files::schedule_attempt::read_schedule_attempt,
            rest_ipc::draft_files::schedule_attempt::reserve_schedule_attempt,
            rest_ipc::draft_files::schedule_attempt::release_schedule_dispatch,
            rest_ipc::draft_files::schedule_attempt::begin_schedule_verification,
            rest_ipc::draft_files::schedule_attempt::record_schedule_attempt_missing,
            rest_ipc::draft_files::schedule_attempt::confirm_schedule_attempt,
            rest_ipc::draft_files::schedule_attempt::refuse_schedule_attempt,
            rest_ipc::server_drafts::begin_server_draft_load,
            rest_ipc::server_drafts::publish_server_drafts,
            rest_ipc::server_drafts::cancel_server_draft_load,
            rest_ipc::draft_files::collection::read_draft_collection,
            rest_ipc::draft_files::working::read_working_drafts,
            rest_ipc::draft_files::working::clear_working_server_draft,
            rest_ipc::draft_files::working::change_working_draft,
            rest_ipc::draft_files::bridge::open_draft_file_workspace,
            rest_ipc::draft_files::bridge::open_post_edit_files,
            rest_ipc::draft_files::bridge::close_post_edit_files,
            #[cfg(any(target_os = "android", target_os = "macos", target_os = "linux"))]
            rest_ipc::draft_files::bridge::selection::choose_draft_files,
            #[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
            rest_ipc::choose_team_icon,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            rest_ipc::draft_files::bridge::selection::paste_draft_image,
            rest_ipc::draft_files::bridge::read_draft_files,
            rest_ipc::draft_files::bridge::start_draft_file_upload,
            rest_ipc::draft_files::bridge::remove_draft_file,
            rest_ipc::draft_files::bridge::confirm_draft_file_upload_policy,
            rest_ipc::draft_files::bridge::stage_draft_post_with_files,
            rest_ipc::draft_files::bridge::close_draft_file_workspace,
            rest_ipc::image_pixels::prepare_attachment_image,
            rest_ipc::image_pixels::read_attachment_image,
            rest_ipc::image_pixels::cancel_attachment_image,
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            rest_ipc::card_image::open_card_image_view,
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            rest_ipc::card_image::close_card_image_view,
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            rest_ipc::card_image::prepare_card_image_frame,
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            rest_ipc::card_image::read_card_image_frame,
            #[cfg(any(target_os = "linux", target_os = "macos", target_os = "android"))]
            rest_ipc::card_image::cancel_card_image_frame,
            rest_ipc::pdf::open_cached_pdf,
            rest_ipc::pdf::read_cached_pdf_page,
            rest_ipc::pdf::read_cached_pdf_page_size,
            rest_ipc::pdf::render_cached_pdf_region,
            rest_ipc::pdf::close_cached_pdf,
            rest_ipc::delivery::stage_composer_post,
            rest_ipc::delivery::read_pending_posts,
            rest_ipc::delivery::confirm_post_delivery,
            rest_ipc::delivery::retire_delivered_posts,
            rest_ipc::delivery::record_post_refusal,
            rest_ipc::delivery::retry_pending_post,
            rest_ipc::delivery::dismiss_pending_post,
            rest_ipc::events::prepare_channel_observer,
            rest_ipc::events::send_channel_typing,
            rest_ipc::events::report_post_notification,
            rest_ipc::events::read_account_event_connection_id,
            rest_ipc::events::set_channel_observer_active,
            rest_ipc::events::run_channel_observer,
            rest_ipc::events::acknowledge_channel_notice,
            rest_ipc::events::close_channel_observer,
            rest_ipc::settings::read_workspace_settings,
            rest_ipc::settings::read_account_display_language,
            rest_ipc::settings::store_account_display_language,
            rest_ipc::composer_preferences::read_composer_preferences,
            rest_ipc::composer_preferences::begin_composer_preferences_read,
            rest_ipc::composer_preferences::store_composer_preferences_read,
            rest_ipc::composer_preferences::cancel_composer_preferences_read,
            rest_ipc::composer_preferences::begin_composer_preference_write,
            rest_ipc::composer_preferences::store_composer_preference,
            rest_ipc::composer_preferences::end_composer_preference_write,
            rest_ipc::settings::begin_workspace_policy_load,
            rest_ipc::settings::store_workspace_policy,
            rest_ipc::settings::cancel_workspace_policy_load,
            rest_ipc::directory::read_joined_teams,
            rest_ipc::recent_emoji::read_recent_emoji,
            rest_ipc::recent_emoji::remember_recent_emoji,
            rest_ipc::directory::read_recent_team_searches,
            rest_ipc::directory::remember_team_search,
            rest_ipc::directory::forget_team_search,
            rest_ipc::directory::select_joined_team,
            rest_ipc::directory::begin_team_directory_load,
            rest_ipc::directory::store_team_directory,
            rest_ipc::directory::cancel_team_directory_load,
            rest_ipc::profiles::read_saved_profiles,
            rest_ipc::profiles::begin_channel_profile_load,
            rest_ipc::profiles::store_channel_profiles,
            rest_ipc::profiles::cancel_channel_profile_load,
            rest_ipc::sidebar::read_team_sidebar,
            rest_ipc::visibility::begin_conversation_visibility_write,
            rest_ipc::visibility::end_conversation_visibility_write,
            rest_ipc::visibility::read_conversation_visibility_version,
            rest_ipc::visibility::store_conversation_visibility,
            rest_ipc::sidebar::select_sidebar_channel,
            rest_ipc::sidebar::replace_sidebar_selection,
            rest_ipc::sidebar::reserve_channel_read_order,
            rest_ipc::sidebar::begin_channel_member_load,
            rest_ipc::sidebar::store_channel_member_counts,
            rest_ipc::sidebar::cancel_channel_member_load,
            rest_ipc::sidebar::read_state_teams,
            rest_ipc::sidebar::begin_sidebar_load,
            rest_ipc::sidebar::store_team_sidebar,
            rest_ipc::sidebar::cancel_sidebar_load,
            rest_ipc::team_roles::read_team_roles,
            rest_ipc::team_roles::begin_team_role_load,
            rest_ipc::team_roles::store_team_roles,
            rest_ipc::team_roles::cancel_team_role_load,
            rest_ipc::membership::begin_channel_membership_change,
            rest_ipc::membership::apply_channel_membership_change,
            rest_ipc::membership::release_channel_membership_change,
            rest_ipc::history::begin_reaction_search,
            rest_ipc::history::store_reaction_search,
            rest_ipc::history::reaction_activity,
            rest_ipc::history::read_received_reactions,
            rest_ipc::history::check_thread_previews,
            rest_ipc::history::read_saved_post,
            rest_ipc::history::read_saved_quotes,
            rest_ipc::history::begin_live_reaction_load,
            rest_ipc::history::store_live_reactions,
            rest_ipc::history::first_readable_channel,
            rest_ipc::history::read_channel_window,
            rest_ipc::history::read_thread_window,
            rest_ipc::history::history_sync,
            rest_ipc::history::begin_cached_post_observation,
            rest_ipc::history::finish_cached_post_observation,
            rest_ipc::history::discard_channel_history,
            rest_ipc::history::begin_channel_history_load,
            rest_ipc::history::begin_published_post_history_change,
            rest_ipc::history::store_published_post_history_change,
            rest_ipc::history::retry_published_post_history_change,
            rest_ipc::history::store_channel_history_page,
            rest_ipc::history::store_channel_history_changes,
            rest_ipc::history::cancel_channel_history_load,
            rest_ipc::prepare_rest_request,
            rest_ipc::send_rest_request,
            rest_ipc::read_rest_body,
            rest_ipc::cancel_rest_request,
            #[cfg(target_os = "linux")]
            password_page::present_password_sign_in,
            #[cfg(target_os = "linux")]
            password_page::dismiss_password_sign_in,
            #[cfg(any(target_os = "macos", target_os = "linux"))]
            authentication::history_reset::resolve_history_reset,
            browser_ipc::sign_in_with_browser,
            browser_ipc::cancel_browser_sign_in,
            registry_ipc::list_installations,
            registry_ipc::read_installation_selection,
            registry_ipc::select_installation,
            registry_ipc::connect_installation,
            registry_ipc::remember_installation,
            registry_ipc::forget_installation
        ])
        .setup(|app| {
            use tauri::Manager;
            let main = app
                .get_webview_window("main")
                .ok_or("missing main WebView")?;
            #[cfg(target_os = "linux")]
            {
                main.with_webview(|native| linux_wheel::install(&native.inner()))?;
                device_document::picker::file_drop::linux::install(&main)?;
                desktop_status::shortcuts(&main)?;
            }
            #[cfg(all(feature = "webview-check", any(target_os = "android", target_os = "macos")))]
            app.add_capability(
                r#"{"identifier":"fixture-progress","local":true,"webviews":["main"],"permissions":["allow-trace-webview-check","allow-prepare-draft-picker-fixture","allow-activate-image-fixture-account"]}"#,
            )?;
            #[cfg(all(target_os = "macos", feature = "webview-check"))]
            {
                app.add_capability(
                    r#"{"identifier":"fixture-thread-wheel","local":true,"webviews":["main"],"permissions":["allow-check-thread-wheel"]}"#,
                )?;
                if std::env::var("UMMKA_CHECK_SCENARIO")
                    .is_ok_and(|scenario| check_link_window::enabled(&scenario))
                {
                    app.add_capability(
                        r#"{"identifier":"fixture-system-post-window","local":true,"webviews":["main"],"permissions":["allow-check-system-post-window"]}"#,
                    )?;
                }
                if std::env::var("UMMKA_CHECK_MACOS_INBOX_FOCUS").as_deref() == Ok("1")
                    && std::env::var("UMMKA_CHECK_SCENARIO").as_deref() == Ok("thread-inbox")
                {
                    app.add_capability(include_str!(
                        "../../scripts/webview-check/inbox-focus-capability.json"
                    ))?;
                }
                // Setup runs on the main thread. The Tauri window owns this NSWindow.
                let native = unsafe { &*main.ns_window()?.cast::<objc2_app_kit::NSWindow>() };
                if std::env::var_os("UMMKA_CHECK_KEY_INPUT").is_some() {
                    main.set_focus()?;
                    main.with_webview(check_keyboard::listen)?;
                }
                if native.minSize().width != 400.0 {
                    return Err("unexpected native minimum window width".into());
                }
            }
            rest_ipc::watch_window(main.as_ref());
            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(any(target_os = "linux", target_os = "macos"))]
            if window.label() == "main" && let tauri::WindowEvent::CloseRequested {api,..} = event
                && desktop_status::hide_on_close(window) {
                api.prevent_close();
            }
            #[cfg(target_os = "macos")]
            if let tauri::WindowEvent::DragDrop(drop) = event {
                device_document::picker::file_drop::handle(window, drop);
            }
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                use tauri::Manager;
                authentication::system_browser::owner_closed(window.app_handle());
                #[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
                device_document::picker::owner_closed(window.app_handle());
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                window.state::<device_document::picker::file_drop::FileDrop>().clear();
            }
        })
        .on_page_load(|webview, load| {
            if load.event() == tauri::webview::PageLoadEvent::Started {
                rest_ipc::clear_connections(webview);
                if webview.label() == "main" {
                    use tauri::Manager;
                    authentication::system_browser::owner_closed(webview.app_handle());
                    #[cfg(any(target_os = "macos", target_os = "android", target_os = "linux"))]
                    device_document::picker::owner_closed(webview.app_handle());
                    #[cfg(any(target_os = "macos", target_os = "linux"))]
                    webview.state::<device_document::picker::file_drop::FileDrop>().clear();
                }
            }
            #[cfg(feature = "webview-check")]
            if load.event() == tauri::webview::PageLoadEvent::Finished {
                #[cfg(target_os = "macos")]
                if load.url().path() == "/picker-check.html"
                    && webview.label() == "main"
                    && let Ok(mode) = std::env::var("UMMKA_CHECK_DOCUMENT_PICKER")
                {
                    use tauri::Manager;
                    let window = webview
                        .app_handle()
                        .get_webview_window("main")
                        .expect("picker fixture window");
                    device_document::picker::mac_check::run(window, mode == "manual");
                    return;
                }
                rest_ipc::report_check(webview, load.url());
            }
        })
        .build(context)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    app_updates::linux::appimage::detect();
    let config = context();
    #[cfg(all(feature = "webview-check", target_os = "macos"))]
    let check_picker = std::env::var_os("UMMKA_CHECK_DOCUMENT_PICKER").is_some();
    #[cfg(all(feature = "webview-check", target_os = "macos"))]
    let config = {
        let mut config = config;
        let store = config.config().plugins.0["ummkaFixture"]["webkitStore"]
            .as_str()
            .map(|id| uuid::Uuid::parse_str(id).expect("fixture WebKit store identifier"));
        if let Some(store) = store {
            // Share this run's WebKit profile across fresh application processes.
            config.config_mut().app.windows[0].profile_identifier = Some(*store.as_bytes());
        }
        if check_picker {
            let main = &mut config.config_mut().app.windows[0];
            main.url = tauri::WebviewUrl::App("picker-check.html".into());
            main.visible = true;
        }
        let scenario = std::env::var("UMMKA_CHECK_SCENARIO").ok();
        let visible = std::env::var_os("UMMKA_CHECK_SYSTEM_POST_WINDOW").is_some()
            || std::env::var_os("UMMKA_CHECK_KEY_INPUT").is_some()
            || scenario.as_deref() == Some("fullscreen-chrome");
        if visible || scenario.is_some() {
            let main = config
                .config_mut()
                .app
                .windows
                .iter_mut()
                .find(|window| window.label == "main")
                .expect("missing main test window");
            // AppKit focus and scrolling need a normally presented WKWebView.
            main.visible = visible;
            if let Some(scenario) = scenario {
                let check_link_window = check_link_window::enabled(&scenario);
                assert!(
                    matches!(
                        scenario.as_str(),
                        "formatting-320"
                            | "formatting-820"
                            | "formatting-preferences"
                            | "formatting-preferences-cold"
                            | "workspace-back"
                            | "fullscreen-chrome"
                            | "thread-inbox"
                            | "desktop-background"
                            | "external-handoff"
                    ) || check_link_window
                );
                if check_link_window
                    || matches!(scenario.as_str(), "desktop-background" | "thread-inbox")
                {
                    // Background scheduling is part of restoring a real window.
                    main.background_throttling = None;
                }
                main.url = tauri::WebviewUrl::App(format!("index.html?fixture={scenario}").into());
            }
        }
        config
    };
    #[cfg(all(feature = "webview-check", target_os = "macos"))]
    if matches!(
        std::env::var("UMMKA_CHECK_SEED_ACCOUNTS").as_deref(),
        Ok("1" | "secondary")
    ) {
        let port = config.config().plugins.0["ummkaFixture"]["dataPort"]
            .as_u64()
            .and_then(|value| u16::try_from(value).ok())
            .expect("missing fixture port");
        let sessions =
            sessions::AccountSessions::for_application(config.config().identifier.clone());
        rest_ipc::seed_check_sessions(&sessions, port)
            .expect("cannot seed isolated credential store");
        if webview_check_output::receipt(format_args!("credentials-seeded")).is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(all(feature = "webview-check", target_os = "macos"))]
    if let Ok(mode) = std::env::var("UMMKA_CHECK_BROWSER_PRESENTATION") {
        authentication::system_browser::checks::run(config, &mode);
        return;
    }
    #[cfg(all(feature = "webview-check", target_os = "macos"))]
    let config = rest_ipc::file_export::panel_check::configure(config);
    // GTK consumes the launcher's startup ID during initialization.
    #[cfg(target_os = "linux")]
    let startup_id = std::env::var("XDG_ACTIVATION_TOKEN")
        .or_else(|_| std::env::var("DESKTOP_STARTUP_ID"))
        .unwrap_or_default();
    let builder = Builder::default();
    // Only the native entry point runs on AppKit's main thread.
    #[cfg(target_os = "macos")]
    let builder = builder.menu(zoom_menu::menu);
    #[cfg(target_os = "linux")]
    let builder = if tauri::is_dev() {
        builder
    } else {
        builder.plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("local-linux-window")
                .on_navigation(|_, url| {
                    url.scheme() == "tauri" && url.host_str() == Some("localhost")
                })
                .on_webview_ready(|view| {
                    use webkit2gtk::{NetworkProxyMode, WebViewExt, WebsiteDataManagerExt};
                    // Signed server requests use Rust. The packaged WebView only loads local resources.
                    view.with_webview(|native| {
                        native
                            .inner()
                            .website_data_manager()
                            .expect("missing WebKit data manager")
                            .set_network_proxy_settings(NetworkProxyMode::NoProxy, None);
                    })
                    .expect("could not configure the local Linux window");
                })
                .build(),
        )
    };
    let app = build(builder, config).expect("could not start ummka");
    #[cfg(target_os = "android")]
    credentials::android::push::install(app.handle());
    #[cfg(target_os = "macos")]
    if std::env::current_exe().ok().is_some_and(|path| {
        path.ancestors()
            .any(|parent| parent.extension().is_some_and(|ext| ext == "app"))
    }) {
        rest_ipc::mac_notifications::install(app.handle());
    }
    #[cfg(target_os = "linux")]
    let Some(profile_window) = linux_launch::ProfileWindow::register(&app, &startup_id)
        .expect("could not register the Linux profile window")
    else {
        return;
    };
    let on_event = move |app: &tauri::AppHandle, event: tauri::RunEvent| {
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        if matches!(event, tauri::RunEvent::Exit) {
            authentication::history_reset::finish_before_exit();
        }
        #[cfg(target_os = "linux")]
        match event {
            tauri::RunEvent::Ready => profile_window.ready(app),
            tauri::RunEvent::Exit => {
                app_updates::linux::clear_installer(app);
                rest_ipc::linux_notifications::shutdown(app);
            }
            _ => {}
        }
        #[cfg(target_os = "macos")]
        match event {
            tauri::RunEvent::Ready => {
                window_chrome::install(app).expect("observe the main AppKit window");
            }
            tauri::RunEvent::Reopen {
                has_visible_windows: false,
                ..
            } => desktop_status::present(app),
            tauri::RunEvent::Exit => window_state::save_before_exit(app),
            _ => {}
        }
        #[cfg(all(feature = "webview-check", target_os = "macos"))]
        if check_picker
            && let tauri::RunEvent::ExitRequested {
                code: None, api, ..
            } = event
        {
            // Let the fixture verify cancellation after the last window closes.
            api.prevent_exit();
            return;
        }
        #[cfg(all(target_os = "macos", feature = "webview-check"))]
        let rejected_control = check_link_window::is_rejected_control(&event);
        channels_links::receive(app, event);
        #[cfg(all(target_os = "macos", feature = "webview-check"))]
        if rejected_control {
            check_link_window::observe_rejected_control(app);
        }
    };
    #[cfg(not(target_os = "linux"))]
    app.run(on_event);
    #[cfg(target_os = "linux")]
    app_updates::linux::finish(app.run_return(on_event));
}
