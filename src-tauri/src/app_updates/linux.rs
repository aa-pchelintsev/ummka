pub mod appimage;
use super::PendingUpdate;
use gtk::gio::{self, prelude::*};
use semver::Version;
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager, Runtime, State};
use tempfile::NamedTempFile;

use ummka_install_deb::{INVALID_PACKAGE, INVALID_SIGNATURE, apt};

const EXECUTABLE: &str = "/usr/bin/ummka";
pub const RESTART: i32 = 73;

fn newer_version(status: &str, running: &Version) -> Option<String> {
    let version = status.trim_end().strip_prefix("ok installed amd64 ")?;
    (Version::parse(version).ok()? > *running).then(|| version.to_owned())
}

#[tauri::command]
pub async fn installed_app_update<R: Runtime>(app: AppHandle<R>) -> Result<Option<String>, String> {
    if appimage::active() {
        return appimage::installed();
    }
    if same_file::is_same_file("/proc/self/exe", EXECUTABLE).map_err(|e| e.to_string())? {
        return Ok(None);
    }
    // dpkg replaces the executable before package configuration finishes.
    let status = installed_status().await?;
    let installed = status
        .split_once(' ')
        .and_then(|(_, state)| newer_version(state, &app.package_info().version));
    if installed.is_some() {
        clear_installer(&app);
    }
    Ok(installed)
}

async fn installed_status() -> Result<String, String> {
    let output = tokio::process::Command::new("/usr/bin/dpkg-query")
        .env_clear()
        .env("LC_ALL", "C")
        .args([
            "-W",
            "-f=${db:Status-Want} ${db:Status-Eflag} ${db:Status-Status} ${Architecture} ${Version}",
            "ummka:amd64",
        ])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("cannot read installed Ummka version".into());
    }
    String::from_utf8(output.stdout).map_err(|e| e.to_string())
}

// A tag can start publishing the repository without changing the app's updater.
// Only a subsequent build, after verifying the live source, opts in to APT.
fn apt_enabled(approved: Option<&str>, app_image: bool) -> bool {
    approved == Some("1") && !app_image
}

pub(super) fn uses_apt() -> bool {
    apt_enabled(option_env!("UMMKA_DEB_APT_UPDATES"), appimage::active())
        && apt::has_configuration()
}

fn standalone_status(status: &str, running: &str) -> Result<(), &'static str> {
    if status.starts_with("hold ") {
        return Err("deb-held");
    }
    let installed = status
        .trim_end()
        .strip_prefix("install ok installed amd64 ")
        .ok_or("deb-interrupted")?;
    if Version::parse(installed).map_err(|_| "deb-unknown")?
        > Version::parse(running).map_err(|_| "deb-unknown")?
    {
        return Err("deb-changed");
    }
    Ok(())
}

// GitHub hands a file to a desktop installer. Recheck the selection and
// dpkg before downloading and before handing off an already verified file.
pub(super) async fn guard_github_deb(running: &str) -> Result<(), String> {
    if !apt_enabled(option_env!("UMMKA_DEB_APT_UPDATES"), appimage::active()) {
        return Ok(());
    }
    if apt::has_configuration() {
        return Err("deb-changed".into());
    }
    if deb_installer_busy().await == Some(true) {
        return Err("deb-busy".into());
    }
    standalone_status(
        &installed_status().await.map_err(|_| "deb-unknown")?,
        running,
    )?;
    if apt::has_configuration() {
        return Err("deb-changed".into());
    }
    Ok(())
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct AptOffer {
    package: apt::Offer,
    setup: String,
}

#[derive(Default)]
pub(super) struct AptState {
    offer: Option<AptOffer>,
    // A dismissed or invalidated button must not discard an APT digest.
    pinned: Option<AptOffer>,
    blocked: Option<&'static str>,
    // Armed by a specific APT failure, never by the webview.
    alternate: Option<String>,
}

impl AptState {
    fn authorize(&self, github: bool, setup: &Option<String>) -> Result<(), &'static str> {
        if github
            && (self.blocked.is_some() || self.alternate.is_none() || self.alternate != *setup)
        {
            return Err("deb-changed");
        }
        Ok(())
    }

    fn checked(
        &mut self,
        github: bool,
        setup: Option<String>,
        checked: Result<Option<AptOffer>, &'static str>,
    ) -> Result<Option<String>, String> {
        self.alternate = None;
        if let Some(reason) = self.blocked
            && (github || checked == Err("deb-index-offline"))
        {
            return Err(reason.into());
        }
        let mut result = checked;
        if let (Some(pin), Ok(Some(next))) = (&self.pinned, &result)
            && pin.setup == next.setup
            && pin.package != next.package
        {
            if pin.package.version == next.package.version {
                result = Err(INVALID_PACKAGE);
            } else if github {
                result = Err("deb-changed");
            }
        }
        match remember_offer(&mut self.offer, result) {
            Ok(version) => {
                if github {
                    if version.is_some() {
                        self.alternate = setup;
                    }
                } else {
                    self.blocked = None;
                    self.pinned = self.offer.clone();
                }
                Ok(version)
            }
            Err(error) => {
                self.reject_untrusted(&error);
                if !github && error == "deb-index-offline" {
                    self.alternate = setup;
                }
                Err(error)
            }
        }
    }

    fn reject_untrusted(&mut self, reason: &str) {
        self.blocked = match reason {
            INVALID_SIGNATURE => Some(INVALID_SIGNATURE),
            INVALID_PACKAGE => Some(INVALID_PACKAGE),
            _ => return,
        };
        self.alternate = None;
        self.offer = None;
    }
}

fn checked_offer(github: bool) -> Result<Option<AptOffer>, &'static str> {
    let before = apt::setup_stamp();
    let Some(package) = apt::check(github)? else {
        return Ok(None);
    };
    let setup = before
        .filter(|files| apt::setup_stamp().as_ref() == Some(files))
        .ok_or("deb-changed")?;
    Ok(Some(AptOffer { package, setup }))
}

pub(super) async fn check_apt_update(
    pending: &PendingUpdate,
    github: bool,
) -> Result<Option<String>, String> {
    // check_app_update holds the operation lock across both source checks.
    let mut state = pending.apt.try_lock().map_err(|_| "deb-busy")?;
    let setup = apt::setup_stamp();
    state.authorize(github, &setup)?;
    state.alternate = None;
    let checked = tauri::async_runtime::spawn_blocking(move || checked_offer(github))
        .await
        .map_err(|_| "deb-apt")?;
    if setup != apt::setup_stamp() {
        state.offer = None;
        return Err("deb-changed".into());
    }
    state.checked(github, setup, checked)
}

fn remember_offer(
    slot: &mut Option<AptOffer>,
    checked: Result<Option<AptOffer>, &'static str>,
) -> Result<Option<String>, String> {
    match checked {
        Ok(next) => {
            if let (Some(old), Some(new)) = (&*slot, &next)
                && old.package.version == new.package.version
                && old.package.sha256 != new.package.sha256
            {
                *slot = None;
                return Err(INVALID_PACKAGE.into());
            }
            *slot = next;
            Ok(slot.as_ref().map(|offer| offer.package.version.clone()))
        }
        Err(reason) => {
            // A transient automatic check must not disable Retry.
            if !matches!(
                reason,
                "deb-index-offline" | "deb-network" | "deb-busy" | "deb-apt"
            ) {
                *slot = None;
            }
            Err(reason.into())
        }
    }
}

#[tauri::command]
pub async fn install_apt_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
    github: Option<bool>,
    progress: tauri::ipc::Channel<String>,
) -> Result<String, String> {
    let _operation = pending.candidate.try_lock().map_err(|_| "deb-busy")?;
    let mut state = pending.apt.try_lock().map_err(|_| "deb-busy")?;
    let github = github == Some(true);
    state.authorize(github, &apt::setup_stamp())?;
    state.alternate = None;
    let slot = &mut state.offer;
    if let Some(installed) = installed_app_update(app.clone())
        .await
        .map_err(|_| "deb-unknown")?
    {
        *slot = None;
        return Ok(installed);
    }
    let offer = slot
        .as_ref()
        .filter(|o| o.package.version == version)
        .ok_or("deb-changed")?;
    if apt::setup_stamp().as_ref() != Some(&offer.setup) {
        *slot = None;
        return Err("deb-changed".into());
    }
    let offer = offer.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        apt::install(&offer.package, &offer.setup, github, |stage| {
            let name = match stage {
                apt::Stage::Checking => "checking",
                apt::Stage::Downloading => "downloading",
                apt::Stage::Installing => "installing",
                apt::Stage::Verifying => "verifying",
            };
            let _ = progress.send(name.to_owned());
        })
    })
    .await
    .map_err(|_| "deb-unknown")?;
    // An external transaction can win the race with authorization. A success
    // exit alone is insufficient to offer a restart.
    let outcome = finish_apt_install(slot, result, installed_app_update(app).await);
    if !github
        && matches!(outcome.as_deref(), Err(e) if e == "deb-archive-offline" || e == "deb-index-offline")
    {
        state.alternate = slot.as_ref().map(|o| o.setup.clone());
        return Err("deb-archive-offline".into());
    }
    if let Err(reason) = &outcome {
        state.reject_untrusted(reason);
    }
    outcome
}

fn finish_apt_install(
    slot: &mut Option<AptOffer>,
    result: Result<(), &'static str>,
    observed: Result<Option<String>, String>,
) -> Result<String, String> {
    let reason = match observed {
        Ok(Some(version)) => {
            *slot = None;
            return Ok(version);
        }
        Ok(None) => result.err().unwrap_or("deb-unknown"),
        Err(_) => "deb-unknown",
    };
    if matches!(
        reason,
        INVALID_SIGNATURE
            | INVALID_PACKAGE
            | "deb-unknown"
            | "deb-permissions"
            | "deb-held"
            | "deb-changed"
            | "deb-unconfigured"
    ) {
        *slot = None;
    }
    Err(reason.into())
}

// Tauri can leave managed state alive across exec. Unlink the handoff explicitly.
pub fn clear_installer<R: Runtime>(app: &AppHandle<R>) {
    if let Ok(mut files) = app.state::<PendingUpdate>().installers.lock() {
        files.0.clear();
    }
}

// GIO acknowledges launch before the installer consumes the path. A fresh
// check may replace the offer while the first confirmation is still open.
#[derive(Default)]
pub(super) struct Installers(HashMap<String, NamedTempFile>);

impl Installers {
    fn prepare(&mut self, home: &Path, version: &str, bytes: &[u8]) -> Result<PathBuf, String> {
        if let Some(file) = self.0.get(version)
            && let Ok(current) = file.reopen()
        {
            let mut copy = Vec::new();
            if current
                .take(bytes.len() as u64 + 1)
                .read_to_end(&mut copy)
                .is_ok()
                && copy == bytes
            {
                return Ok(file.path().to_owned());
            }
        }
        let file = stage(home, version, bytes)?;
        let path = file.path().to_owned();
        self.0.insert(version.to_owned(), file);
        Ok(path)
    }
}

fn stage(dir: &Path, version: &str, bytes: &[u8]) -> Result<NamedTempFile, String> {
    // Ubuntu's confined App Center needs a visible file in the user's home.
    let mut file = tempfile::Builder::new()
        .prefix("Ummka-")
        .suffix(".deb")
        .tempfile_in(dir)
        .map_err(|e| e.to_string())?;
    file.write_all(bytes).map_err(|e| e.to_string())?;
    let output = Command::new("/usr/bin/dpkg-deb")
        .arg("-f")
        .arg(file.path())
        .args(["Package", "Version", "Architecture"])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success()
        || output.stdout
            != format!("Package: ummka\nVersion: {version}\nArchitecture: amd64\n").as_bytes()
    {
        return Err("unexpected Debian package".into());
    }
    Ok(file)
}

#[tauri::command]
pub async fn install_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending.candidate.lock().await;
    if installed_app_update(app.clone()).await?.is_some() {
        return Ok(());
    }
    let candidate = slot
        .as_ref()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    guard_github_deb(&candidate.update.current_version).await?;
    let bytes = candidate
        .archive
        .as_ref()
        .ok_or("download the update first")?
        .clone();
    let running = candidate.update.current_version.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        if appimage::active() {
            return appimage::install(version, &bytes);
        }
        // XDG_DOWNLOAD_DIR may be unset, removed or outside the snap's accessible home.
        let home = dirs::home_dir().ok_or("no home directory")?;
        let path = app
            .state::<PendingUpdate>()
            .installers
            .lock()
            .map_err(|_| "installer unavailable")?
            .prepare(&home, &version, &bytes)?;
        // Writing to a network home and inspecting the DEB can take time.
        if let Err(reason) = tauri::async_runtime::block_on(guard_github_deb(&running)) {
            clear_installer(&app);
            return Err(reason);
        }
        launch_installer(&path)
    })
    .await
    .map_err(|e| e.to_string())?;
    if result.is_ok() && appimage::active() {
        *slot = None;
    }
    result
}

fn launch_installer(path: &Path) -> Result<(), String> {
    let file = gio::File::for_path(path);
    let context = None::<&gio::AppLaunchContext>;
    // On Kubuntu the default deb handler can be Ark, even on a fresh profile.
    if std::env::var("XDG_CURRENT_DESKTOP").is_ok_and(|names| {
        names
            .split(':')
            .any(|name| name.eq_ignore_ascii_case("KDE"))
    }) {
        gio_unix::DesktopAppInfo::new("org.kde.discover.desktop")
            .ok_or("KDE Discover is not available")?
            .launch(&[file], context)
    } else {
        gio::AppInfo::launch_default_for_uri(&file.uri(), context)
    }
    .map_err(|e| e.to_string())
}

// APT lock files persist after APT exits and often cannot be opened by the
// desktop user. Compare their device/inode with active kernel locks instead.
// This is only a hint for Retry. APT still acquires its own locks on every run.
fn locks_busy(paths: &[&str]) -> Option<bool> {
    use rustix::fs::{major, minor};
    let mut keys = Vec::new();
    for path in paths {
        let meta = match fs::metadata(path) {
            Ok(meta) => meta,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => return None,
        };
        keys.push(format!(
            "{:02x}:{:02x}:{}",
            major(meta.dev()),
            minor(meta.dev()),
            meta.ino()
        ));
    }
    if keys.is_empty() {
        return None;
    }
    let locks = fs::read_to_string("/proc/locks").ok()?;
    Some(
        locks
            .lines()
            .filter_map(|line| line.split_whitespace().nth(5))
            .any(|key| keys.iter().any(|k| k == key)),
    )
}

#[tauri::command]
pub async fn deb_installer_busy() -> Option<bool> {
    tauri::async_runtime::spawn_blocking(|| {
        locks_busy(&[
            "/run/ummka-apt.lock",
            "/var/lib/dpkg/lock-frontend",
            "/var/lib/dpkg/lock",
            "/var/cache/apt/archives/lock",
            "/var/lib/apt/lists/lock",
        ])
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
pub async fn restart_app_update<R: Runtime>(
    app: AppHandle<R>,
    version: String,
) -> Result<(), String> {
    if appimage::active() {
        tauri::async_runtime::spawn_blocking(move || appimage::restart(&version))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
    } else if installed_app_update(app.clone()).await?.as_deref() != Some(&version)
        || !std::fs::metadata(EXECUTABLE).is_ok_and(|m| m.is_file())
    {
        return Err("installed version changed".into());
    }
    app.exit(RESTART);
    Ok(())
}

pub fn finish(code: i32) -> ! {
    use std::os::unix::process::CommandExt;
    if appimage::active() {
        appimage::cleanup_extraction();
        std::process::exit(if code == RESTART { 0 } else { code });
    }
    if code == RESTART {
        let error = Command::new(EXECUTABLE).exec();
        eprintln!("Cannot restart Ummka: {error}");
        std::process::exit(1);
    }
    std::process::exit(code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn apt_requires_explicit_approval_and_never_handles_appimage() {
        for value in [None, Some(""), Some("true"), Some("0")] {
            assert!(!apt_enabled(value, false));
        }
        assert!(!apt_enabled(Some("1"), true));
        assert!(apt_enabled(Some("1"), false));
    }

    #[test]
    fn github_handoff_respects_dpkg_state() {
        for (status, result) in [
            ("install ok installed amd64 1.0.0\n", Ok(())),
            ("hold ok installed amd64 1.0.0", Err("deb-held")),
            ("install ok unpacked amd64 1.0.1", Err("deb-interrupted")),
            ("install ok installed amd64 1.0.1", Err("deb-changed")),
            ("install ok installed amd64 1.0.2", Err("deb-changed")),
        ] {
            assert_eq!(standalone_status(status, "1.0.0"), result);
        }
    }

    #[test]
    fn only_a_configured_newer_version_can_restart() {
        let running = Version::new(0, 1, 9);
        for status in [
            "ok unpacked amd64 0.1.10",
            "ok half-configured amd64 0.1.10",
            "reinstreq installed amd64 0.1.10",
            "ok installed arm64 0.1.10",
            "ok installed amd64 0.1.8",
            "ok installed amd64 0.1.9",
            "ok installed amd64 invalid",
        ] {
            assert_eq!(newer_version(status, &running), None);
        }
        assert_eq!(
            newer_version("ok installed amd64 0.1.10", &running).as_deref(),
            Some("0.1.10")
        );
    }

    #[test]
    fn stage_checks_debian_identity_and_removes_temporary_files() {
        let dir = tempfile::tempdir().unwrap();
        let package = dir.path().join("package");
        use std::os::unix::fs::PermissionsExt;
        std::fs::create_dir_all(package.join("DEBIAN")).unwrap();
        std::fs::set_permissions(
            package.join("DEBIAN"),
            std::fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        let deb = dir.path().join("fixture.deb");
        for (name, arch) in [("other", "amd64"), ("ummka", "arm64"), ("ummka", "amd64")] {
            std::fs::write(package.join("DEBIAN/control"), format!("Package: {name}\nArchitecture: {arch}\nVersion: 1.0.0\nMaintainer: Test <test@example.org>\nDescription: Test\n")).unwrap();
            assert!(
                Command::new("dpkg-deb")
                    .arg("-b")
                    .arg(&package)
                    .arg(&deb)
                    .status()
                    .unwrap()
                    .success()
            );
            let bytes = std::fs::read(&deb).unwrap();
            assert!(stage(dir.path(), "2.0.0", &bytes).is_err());
            let result = stage(dir.path(), "1.0.0", &bytes);
            if name == "ummka" && arch == "amd64" {
                let file = result.unwrap();
                assert_eq!(std::fs::read(file.path()).unwrap(), bytes);
                let mut installers = Installers::default();
                let first = installers.prepare(dir.path(), "1.0.0", &bytes).unwrap();
                assert_eq!(first.parent().unwrap(), dir.path());
                let retry = installers.prepare(dir.path(), "1.0.0", &bytes).unwrap();
                assert_eq!(first, retry);
                assert_eq!(std::fs::read(&first).unwrap(), bytes);
                std::fs::write(&first, b"tampered").unwrap();
                let fresh = installers.prepare(dir.path(), "1.0.0", &bytes).unwrap();
                assert_ne!(first, fresh);
                assert_eq!(std::fs::read(&fresh).unwrap(), bytes);
                std::fs::remove_file(&fresh).unwrap();
                assert!(
                    installers
                        .prepare(dir.path(), "1.0.0", &bytes)
                        .unwrap()
                        .exists()
                );
            } else {
                assert!(result.is_err());
            }
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}

#[cfg(test)]
mod installer_tests;
