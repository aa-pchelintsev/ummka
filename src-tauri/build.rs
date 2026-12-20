fn prepare_android_proguard() {
    use std::{env, fs, path::PathBuf};

    println!("cargo:rerun-if-env-changed=TAURI_ANDROID_PROJECT_PATH");
    println!("cargo:rerun-if-env-changed=TAURI_ANDROID_PACKAGE_UNESCAPED");
    let Some(project) = env::var_os("TAURI_ANDROID_PROJECT_PATH").map(PathBuf::from) else {
        return;
    };
    let android_library = env::var_os("DEP_TAURI_ANDROID_LIBRARY_PATH")
        .map(PathBuf::from)
        .expect("the pinned Tauri dependency must publish its Android library path");
    let template = android_library.with_file_name("proguard-tauri.pro");
    let package = env::var("TAURI_ANDROID_PACKAGE_UNESCAPED")
        .expect("the Tauri Android CLI must provide the Java namespace");
    let rules = fs::read_to_string(&template)
        .expect("read the pinned Tauri ProGuard template")
        .replace("$PACKAGE", &package);
    let output = project.join("app/proguard-tauri.pro");
    // The dependency can stay cached while the next checkout has no generated rules.
    println!("cargo:rerun-if-changed={}", template.display());
    println!("cargo:rerun-if-changed={}", output.display());
    if !fs::read_to_string(&output).is_ok_and(|current| current == rules) {
        fs::write(&output, rules).expect("write the Tauri ProGuard rules for this project");
    }
}

fn prepare_linux_entry_art() {
    let source = "../src/entry/brand";
    let manifest = "src/password_page/brand.gresource.xml";
    let output =
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("entry.gresource");
    for name in ["aurora.svg", "aurora-night.svg", "lockup-small.svg"] {
        println!("cargo:rerun-if-changed={source}/{name}");
    }
    println!("cargo:rerun-if-changed={manifest}");
    let status = std::process::Command::new("glib-compile-resources")
        .arg("--sourcedir")
        .arg(source)
        .arg("--target")
        .arg(output)
        .arg(manifest)
        .status()
        .expect("compile GTK entry artwork");
    assert!(status.success(), "GTK entry artwork failed to compile");
}

fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("linux") {
        prepare_linux_entry_art();
    }
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android") {
        prepare_android_proguard();
    }

    #[cfg(target_os = "macos")]
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if std::env::var_os("CARGO_FEATURE_WEBVIEW_CHECK").is_some() {
            cc::Build::new()
                .file("native/check/FinderDrop.m")
                .file("native/check/Wheel.m")
                .flag("-fobjc-arc")
                .warnings_into_errors(true)
                .compile("ummka_check_input");
            println!("cargo:rerun-if-changed=native/check/FinderDrop.m");
            println!("cargo:rerun-if-changed=native/check/Wheel.m");
        }
        cc::Build::new()
            .file("native/notifications/MacNotifications.m")
            .flag("-fobjc-arc")
            .flag("-Wno-unguarded-availability-new")
            .compile("ummka_mac_notifications");
        println!("cargo:rerun-if-changed=native/notifications/MacNotifications.m");
        println!("cargo:rerun-if-changed=native/notifications/NotificationFilter.h");
        println!("cargo:rustc-link-lib=framework=UserNotifications");
        println!("cargo:rustc-link-lib=framework=Intents");
        println!("cargo:rustc-link-lib=framework=Security");
        println!("cargo:rerun-if-changed=native/pdf/macos/Client.m");
        println!("cargo:rerun-if-changed=native/pdf/macos/Reader.h");
        println!("cargo:rustc-link-lib=framework=Foundation");
        cc::Build::new()
            .file("native/pdf/macos/Client.m")
            .flag("-fobjc-arc")
            .flag("-Wconversion")
            .warnings_into_errors(true)
            .compile("ummka_pdf_client");
    }

    let manifest = tauri_build::AppManifest::new().commands(&[
        #[cfg(target_os = "macos")]
        "read_desktop_window_chrome",
        #[cfg(target_os = "macos")]
        "set_zoom_menu_language",
        "sync_desktop_status",
        "set_update_menu",
        "check_app_update",
        "update_statistics_identity",
        "download_app_update",
        "install_app_update",
        "installed_app_update",
        "deb_installer_busy",
        "install_apt_update",
        "restart_app_update",
        "open_external_post_link",
        "pending_channels_link",
        "acknowledge_channels_link",
        "update_own_notification",
        "open_rest_connection",
        "watch_file_image",
        "unwatch_file_image",
        "grant_image_source",
        "prefetch_emoji",
        "restore_listed_emoji",
        "confirm_missing_emoji",
        "image_source_result",
        "revoke_image_source",
        "prepare_original_viewer",
        "show_original_viewer",
        "cancel_original_viewer",
        "open_draft_preview",
        "prepare_message_media",
        "close_message_media",
        "save_message_media",
        "open_message_video",
        "read_message_document",
        "prepare_file_export",
        "save_attachment",
        "cancel_file_export",
        "mac_badges_enabled",
        "mac_can_play_notification_audio",
        "desktop_has_other_login",
        "linux_notifications_available",
        "linux_notification_audio_allowed",
        "post_linux_notification",
        "clear_linux_notifications",
        "delivered_linux_posts",
        "delivered_linux_recipients",
        "authorize_mac_notifications",
        "post_mac_notification",
        "clear_mac_notifications",
        "delivered_mac_posts",
        "delivered_mac_recipients",
        "get_current_account_id",
        "list_account_ids",
        "forget_local_account",
        "sign_out_account",
        "sign_out_on_device",
        "close_rest_connection",
        "has_cached_original",
        "prepare_original_acquisition",
        "receive_original_acquisition",
        "cancel_original_acquisition",
        #[cfg(feature = "webview-check")]
        "trace_webview_check",
        "activate_image_fixture_account",
        #[cfg(feature = "webview-check")]
        "prepare_draft_picker_fixture",
        #[cfg(all(feature = "webview-check", target_os = "macos"))]
        "check_system_post_window",
        #[cfg(all(feature = "webview-check", target_os = "macos"))]
        "check_thread_wheel",
        "read_composer_draft",
        "save_composer_draft",
        "read_stored_command_catalog",
        "begin_command_catalog_load",
        "publish_command_catalog",
        "cancel_command_catalog_load",
        "transition_draft_command",
        "read_stored_scheduled_posts",
        "begin_schedule_load",
        "publish_schedule",
        "cancel_schedule_load",
        "read_schedule_attempt",
        "reserve_schedule_attempt",
        "release_schedule_dispatch",
        "begin_schedule_verification",
        "record_schedule_attempt_missing",
        "confirm_schedule_attempt",
        "refuse_schedule_attempt",
        "read_stored_synced_drafts",
        "begin_server_draft_load",
        "publish_server_drafts",
        "cancel_server_draft_load",
        "read_draft_collection",
        "read_working_drafts",
        "clear_working_server_draft",
        "change_working_draft",
        "open_draft_file_workspace",
        "open_post_edit_files",
        "close_post_edit_files",
        "choose_draft_files",
        "choose_team_icon",
        "paste_draft_image",
        "read_draft_files",
        "start_draft_file_upload",
        "remove_draft_file",
        "confirm_draft_file_upload_policy",
        "stage_draft_post_with_files",
        "close_draft_file_workspace",
        "stage_composer_post",
        "read_pending_posts",
        "confirm_post_delivery",
        "retire_delivered_posts",
        "record_post_refusal",
        "retry_pending_post",
        "dismiss_pending_post",
        "prepare_channel_observer",
        "send_channel_typing",
        "report_post_notification",
        "read_account_event_connection_id",
        "set_channel_observer_active",
        "run_channel_observer",
        "acknowledge_channel_notice",
        "close_channel_observer",
        "read_workspace_settings",
        "read_account_display_language",
        "store_account_display_language",
        "read_composer_preferences",
        "begin_composer_preferences_read",
        "store_composer_preferences_read",
        "cancel_composer_preferences_read",
        "begin_composer_preference_write",
        "store_composer_preference",
        "end_composer_preference_write",
        "begin_workspace_policy_load",
        "store_workspace_policy",
        "cancel_workspace_policy_load",
        "read_joined_teams",
        "read_recent_emoji",
        "remember_recent_emoji",
        "read_recent_team_searches",
        "remember_team_search",
        "forget_team_search",
        "select_joined_team",
        "begin_team_directory_load",
        "store_team_directory",
        "cancel_team_directory_load",
        "read_saved_profiles",
        "begin_channel_profile_load",
        "store_channel_profiles",
        "cancel_channel_profile_load",
        "read_state_teams",
        "read_team_sidebar",
        "begin_conversation_visibility_write",
        "end_conversation_visibility_write",
        "read_conversation_visibility_version",
        "store_conversation_visibility",
        "select_sidebar_channel",
        "replace_sidebar_selection",
        "reserve_channel_read_order",
        "begin_channel_member_load",
        "store_channel_member_counts",
        "cancel_channel_member_load",
        "begin_sidebar_load",
        "store_team_sidebar",
        "cancel_sidebar_load",
        "read_team_roles",
        "begin_team_role_load",
        "store_team_roles",
        "cancel_team_role_load",
        "begin_channel_membership_change",
        "apply_channel_membership_change",
        "release_channel_membership_change",
        "read_saved_post",
        "read_saved_quotes",
        "begin_live_reaction_load",
        "store_live_reactions",
        "prepare_attachment_image",
        "read_attachment_image",
        "cancel_attachment_image",
        "open_card_image_view",
        "close_card_image_view",
        "prepare_card_image_frame",
        "read_card_image_frame",
        "cancel_card_image_frame",
        "open_cached_pdf",
        "read_cached_pdf_page",
        "read_cached_pdf_page_size",
        "render_cached_pdf_region",
        "close_cached_pdf",
        "begin_reaction_search",
        "store_reaction_search",
        "reaction_activity",
        "read_received_reactions",
        "check_thread_previews",
        "first_readable_channel",
        "read_channel_window",
        "read_thread_window",
        "history_sync",
        "begin_cached_post_observation",
        "finish_cached_post_observation",
        "discard_channel_history",
        "begin_channel_history_load",
        "begin_published_post_history_change",
        "store_published_post_history_change",
        "retry_published_post_history_change",
        "store_channel_history_page",
        "store_channel_history_changes",
        "cancel_channel_history_load",
        "prepare_rest_request",
        "send_rest_request",
        "read_rest_body",
        "cancel_rest_request",
        "present_password_sign_in",
        "dismiss_password_sign_in",
        "resolve_history_reset",
        "sign_in_with_browser",
        "cancel_browser_sign_in",
        "list_installations",
        "read_installation_selection",
        "select_installation",
        "connect_installation",
        "remember_installation",
        "forget_installation",
    ]);
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(manifest)
            .plugin(
                "app-updates",
                tauri_build::InlinedPlugin::new().commands(&[
                    "check",
                    "download",
                    "install",
                    "open_settings",
                ]),
            )
            .plugin(
                "system-bars",
                tauri_build::InlinedPlugin::new().commands(&[
                    "navigation_insets",
                    "register_listener",
                    "remove_listener",
                    "set_dark_icons",
                    "set_video_fullscreen",
                ]),
            )
            .plugin(
                "clipboard-policy",
                tauri_build::InlinedPlugin::new().commands(&[
                    "read_allowed",
                    "register_listener",
                    "remove_listener",
                ]),
            ),
    )
    .expect("could not build the Tauri application manifest");
}
