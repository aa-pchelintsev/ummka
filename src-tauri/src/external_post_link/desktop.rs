use crate::ipc_test::{LOCAL, invoke};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::{
    Manager, WebviewWindowBuilder, test::mock_builder, utils::config::AppDirectoriesOverride,
};

pub(super) struct Receiver(pub String);

#[cfg(target_os = "macos")]
fn receiver(dir: &Path) -> PathBuf {
    // open -a addresses this bundle directly. It declares no URL schemes.
    let bundle = dir.join("Receiver.app");
    let contents = bundle.join("Contents");
    fs::create_dir_all(contents.join("MacOS")).unwrap();
    fs::write(
        contents.join("Info.plist"),
        r#"<plist version="1.0"><dict>
    <key>CFBundleExecutable</key><string>Receiver</string>
    <key>CFBundleIdentifier</key><string>muxx.ummka.check-phone</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>LSUIElement</key><true/>
    </dict></plist>"#,
    )
    .unwrap();
    assert!(
        std::process::Command::new("xcrun")
            .args([
                "clang",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-fobjc-arc",
                "-framework",
                "AppKit",
                "src/external_post_link/Receiver.m",
                "-o"
            ])
            .arg(contents.join("MacOS/Receiver"))
            .status()
            .unwrap()
            .success()
    );
    bundle
}

#[cfg(target_os = "linux")]
fn receiver(dir: &Path) -> PathBuf {
    use std::os::unix::fs::PermissionsExt;
    let path = dir.join("receiver");
    fs::write(
        &path,
        r#"#!/bin/sh
set -eu
dir=${0%/*}
printf '%s\n' "$@" > "$dir/pending"
mv "$dir/pending" "$dir/receipt"
"#,
    )
    .unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    path
}

#[test]
fn delivers_phone_uri_to_a_private_desktop_receiver() {
    let dir = tempfile::tempdir().unwrap();
    let mut context = crate::context();
    context.config_mut().app.app_directories_override =
        Some(AppDirectoriesOverride::Root(dir.path().into()));
    let app = crate::build(mock_builder(), context).unwrap();
    assert!(app.manage(Receiver(receiver(dir.path()).to_str().unwrap().to_owned())));
    let window = WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let href = "tel:+15550101001";
    invoke(
        window.as_ref(),
        "open_external_post_link",
        LOCAL,
        serde_json::json!({"href":href}),
    )
    .unwrap();
    let receipt = dir.path().join("receipt");
    let start = Instant::now();
    while !receipt.exists() {
        assert!(
            start.elapsed() < Duration::from_secs(15),
            "Desktop handler did not receive the URI"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    assert_eq!(
        fs::read_to_string(receipt)
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        [href]
    );
}
