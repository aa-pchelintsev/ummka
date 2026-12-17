use std::{
    fs,
    io::{BufRead, BufReader, Write},
    net::TcpListener,
    thread,
};
use tauri_plugin_updater::UpdaterExt;

const ARCHIVE: &[u8] = include_bytes!("fixture/update.tar.gz");
const SIGNATURE: &str = include_str!("fixture/update.tar.gz.sig");
const PUBLIC_KEY: &str = include_str!("fixture/public.key");

#[cfg(target_os = "macos")]
#[test]
fn detects_a_read_only_installation_volume() {
    // The sealed macOS system volume has the same read-only mount flag as App Translocation.
    assert!(super::read_only_volume(std::path::Path::new("/System/Library")).unwrap());
    let writable = tempfile::tempdir().unwrap();
    assert!(!super::read_only_volume(writable.path()).unwrap());
}

#[cfg(target_os = "macos")]
#[test]
fn relaunch_opens_the_installed_bundle_only_after_confirmation_and_exit() {
    use std::{os::unix::fs::PermissionsExt, process::Command, time::Duration};

    let dir = tempfile::tempdir().unwrap();
    let bundle = dir.path().join("Dock's update test.app");
    let macos = bundle.join("Contents/MacOS");
    fs::create_dir_all(&macos).unwrap();
    let identifier = uuid::Uuid::new_v4();
    fs::write(
        bundle.join("Contents/Info.plist"),
        format!(
            r#"<plist version="1.0"><dict>
        <key>CFBundleIdentifier</key><string>test.ummka.relaunch.{identifier}</string>
        <key>CFBundleExecutable</key><string>probe</string>
        <key>CFBundlePackageType</key><string>APPL</string>
        <key>LSBackgroundOnly</key><true/>
        </dict></plist>"#
        ),
    )
    .unwrap();
    let probe = macos.join("probe");
    fs::write(&probe, "#!/bin/sh\ntouch \"$(dirname \"$0\")/opened\"\n").unwrap();
    fs::set_permissions(probe, fs::Permissions::from_mode(0o755)).unwrap();
    let opened = macos.join("opened");

    let mut old = Command::new("/bin/sleep").arg("8").spawn().unwrap();
    let mut cancelled = super::prepare_relaunch(old.id(), &bundle).unwrap();
    drop(cancelled.stdin.take());
    assert!(cancelled.wait().unwrap().success());
    assert!(!opened.exists());

    let mut launcher = super::prepare_relaunch(old.id(), &bundle).unwrap();
    launcher
        .stdin
        .take()
        .unwrap()
        .write_all(b"installed\n")
        .unwrap();
    thread::sleep(Duration::from_millis(300));
    let before_exit = launcher.try_wait().unwrap();
    old.kill().unwrap();
    old.wait().unwrap();
    assert!(
        before_exit.is_none(),
        "opened while the prior process was alive"
    );
    assert!(launcher.wait().unwrap().success());
    // open returns as soon as LaunchServices accepts the request.
    for _ in 0..100 {
        if opened.exists() {
            return;
        }
        thread::sleep(Duration::from_millis(100));
    }
    panic!("LaunchServices did not start the installed bundle");
}

#[tokio::test]
async fn verifies_the_signed_version_and_archive_before_replacing_the_bundle() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = dir.path().join("Ummka.app");
    let resources = bundle.join("Contents/Resources");
    fs::create_dir_all(&resources).unwrap();
    let marker = resources.join("version");
    fs::write(&marker, "old release").unwrap();

    for (version, archive, key, succeeds) in [
        ("9.0.1", ARCHIVE, PUBLIC_KEY, false),
        ("9.0.0", &ARCHIVE[1..], PUBLIC_KEY, false),
        ("9.0.0", ARCHIVE, release_key().as_str(), false),
        ("9.0.0", ARCHIVE, PUBLIC_KEY, true),
    ] {
        let updater = serve_update(
            &bundle,
            version.to_owned(),
            archive.to_vec(),
            SIGNATURE.to_owned(),
            key,
        );
        let offer = updater.check().await.unwrap().unwrap();
        #[cfg(target_os = "linux")]
        let result = offer.download(|_, _| {}, || {}).await.map(|_| ());
        #[cfg(target_os = "macos")]
        let result = offer.download_and_install(|_, _| {}, || {}).await;
        assert_eq!(result.is_ok(), succeeds, "{result:?}");
        #[cfg(target_os = "macos")]
        assert_eq!(
            fs::read_to_string(&marker).unwrap(),
            if succeeds {
                "new release"
            } else {
                "old release"
            }
        );
    }
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires an isolated X11 desktop with xdotool"]
fn saves_verified_update_without_consuming_it() {
    use super::{Candidate, PendingUpdate, linux::save_deb_update};
    use crate::linux_file_dialog::checks::{choose_file, modal_child, on_chooser, run_window};
    use gtk::prelude::*;
    use tauri::{Manager, Webview};

    run_window(|window| async move {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("selected.deb");
        let version = "9.0.0";
        let updater = serve_update(
            dir.path(),
            version.into(),
            ARCHIVE.to_vec(),
            SIGNATURE.into(),
            PUBLIC_KEY,
        );
        let update = updater.check().await.unwrap().unwrap();
        let bytes = update.download(|_, _| {}, || {}).await.unwrap();
        window.manage(PendingUpdate::default());
        let pending = window.state::<PendingUpdate>();
        let view: &Webview<_> = window.as_ref();
        let save = |v: &str| save_deb_update(view.window(), pending.clone(), v.to_owned());
        assert!(save(version).await.is_err());
        *pending.candidate.lock().await = Some(Candidate {
            update,
            archive: Some(bytes.into()),
        });
        assert!(save("9.0.1").await.is_err());
        let (result, ()) = tokio::join!(biased; save(version), async {
            assert!(save(version).await.is_err());
            on_chooser(&window, |dialog| {
                assert_eq!(dialog.current_name().as_deref(), Some("ummka-linux-amd64.deb"));
                dialog.response(gtk::ResponseType::Cancel);
            }).await;
        });
        assert!(!result.unwrap());
        assert!(!target.exists());
        let parent = window.clone();
        let path = target.clone();
        let driver = tokio::task::spawn_blocking(move || {
            let picker = modal_child(&parent, gtk::FileChooserDialog::static_type());
            choose_file(&picker, &path);
        });
        let (result, driven) = tokio::join!(save(version), driver);
        driven.unwrap();
        assert!(result.unwrap());
        assert_eq!(fs::read(&target).unwrap(), ARCHIVE);
        fs::write(target, b"changed externally").unwrap();
        let mut slot = pending.candidate.lock().await;
        let candidate = slot.as_mut().unwrap();
        assert_eq!(candidate.archive.take().unwrap().as_slice(), ARCHIVE);
        drop(slot);
        assert!(save(version).await.is_err());
    });
}

fn release_key() -> String {
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../tauri.conf.json")).unwrap();
    config["plugins"]["updater"]["pubkey"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[tokio::test]
#[ignore = "the release job supplies the staged signed archive"]
async fn verifies_staged_release_archive() {
    let dir = tempfile::tempdir().unwrap();
    let bundle = dir.path().join("Ummka.app");
    fs::create_dir_all(bundle.join("Contents/MacOS")).unwrap();
    let file = std::env::var("UMMKA_UPDATE_ARCHIVE").unwrap();
    #[cfg(target_os = "linux")]
    let bundle = if file.ends_with(".AppImage") {
        dir.path().join("Ummka.AppImage")
    } else {
        bundle
    };
    let updater = serve_update(
        &bundle,
        std::env::var("UMMKA_UPDATE_VERSION").unwrap(),
        fs::read(&file).unwrap(),
        fs::read_to_string(format!("{file}.sig")).unwrap(),
        &release_key(),
    );
    let update = updater
        .check()
        .await
        .unwrap()
        .expect("release must be offered");
    update
        .download(|_, _| {}, || {})
        .await
        .expect("archive and signed version must match the shipped public key");
}

pub(super) fn serve_update(
    bundle: &std::path::Path,
    version: String,
    archive: Vec<u8>,
    signature: String,
    key: &str,
) -> tauri_plugin_updater::Updater {
    #[cfg(target_os = "linux")]
    let target = if bundle.extension().is_some_and(|ext| ext == "AppImage") {
        super::linux::appimage::TARGET
    } else {
        "linux-x86_64"
    };
    #[cfg(target_os = "macos")]
    let target = "darwin-aarch64";
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let endpoint = format!("{base}/latest.json");
    thread::spawn(move || {
        let manifest = serde_json::json!({
                "version": version,
                "platforms":{(target):{"url":format!("{base}/update.tar.gz"),"signature":signature.trim()}}
            }).to_string();
        for (path, bytes) in [
            ("/latest.json", manifest.as_bytes()),
            ("/update.tar.gz", archive.as_slice()),
        ] {
            let (mut client, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(&client);
            let mut request = String::new();
            reader.read_line(&mut request).unwrap();
            assert!(request.starts_with(&format!("GET {path} ")));
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            write!(
                client,
                "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n",
                bytes.len()
            )
            .unwrap();
            client.write_all(bytes).unwrap();
        }
    });
    let mut context = tauri::test::mock_context(tauri::test::noop_assets());
    context.config_mut().plugins.0.insert("updater".into(), serde_json::json!({
        "pubkey":key.trim(), "requireSignedVersion":true, "dangerousInsecureTransportProtocol":true, "endpoints":[endpoint]
    }));
    let app = tauri::test::mock_builder()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .build(context)
        .unwrap();
    app.updater_builder()
        .no_proxy()
        .target(target)
        .timeout(std::time::Duration::from_secs(5))
        .executable_path(bundle.join("Contents/MacOS/ummka"))
        .build()
        .unwrap()
}
