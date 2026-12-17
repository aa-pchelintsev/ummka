pub mod appimage;
use super::PendingUpdate;
use semver::Version;
use std::{fs, os::unix::fs::MetadataExt, process::Command};
use tauri::{AppHandle, Runtime, State};
use ummka_install_deb::{INVALID_PACKAGE, INVALID_SIGNATURE};

const EXECUTABLE: &str = "/usr/bin/ummka";
pub(super) const DEB_ASSET: &str = "ummka-linux-amd64.deb";
pub const RESTART: i32 = 73;

fn newer_version(status: &str, running: &Version) -> Option<String> {
    let version = status.trim_end().strip_prefix("installed ")?;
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
    let output = tokio::process::Command::new("/usr/bin/dpkg-query")
        .args(["-W", "-f=${db:Status-Status} ${Version}", "ummka"])
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("cannot read installed Ummka version".into());
    }
    let installed = newer_version(
        &String::from_utf8_lossy(&output.stdout),
        &app.package_info().version,
    );
    Ok(installed)
}

#[tauri::command]
pub async fn save_deb_update<R: Runtime>(
    window: tauri::Window<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<bool, String> {
    if appimage::active() {
        return Err("not a DEB installation".into());
    }
    // Keep the verified download and its version together while the picker is open.
    let slot = pending.candidate.try_lock().map_err(|_| "update busy")?;
    let bytes = slot
        .as_ref()
        .filter(|c| c.update.version == version)
        .and_then(|c| c.archive.as_ref())
        .ok_or("download the update first")?;
    crate::rest_ipc::file_export::save_bytes(window, DEB_ASSET, bytes)
        .await
        .map_err(|_| "cannot save update".into())
}

#[tauri::command]
pub async fn install_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    if installed_app_update(app).await?.is_some() {
        return Ok(());
    }
    let mut slot = pending.candidate.lock().await;
    let candidate = slot
        .as_mut()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    let bytes = candidate
        .archive
        .as_ref()
        .ok_or("download the update first")?
        .clone();
    if appimage::active() {
        tauri::async_runtime::spawn_blocking(move || appimage::install(version, &bytes))
            .await
            .map_err(|e| e.to_string())??;
        *slot = None;
        return Ok(());
    }
    let signature = candidate.update.signature.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        ummka_install_deb::install(&version, &signature, &bytes)
    })
    .await
    .map_err(|e| e.to_string())?;
    finish_deb_install(result, &mut candidate.archive)
}

fn finish_deb_install(
    result: Result<(), &'static str>,
    archive: &mut Option<std::sync::Arc<Vec<u8>>>,
) -> Result<(), String> {
    if matches!(result, Err(INVALID_SIGNATURE | INVALID_PACKAGE)) {
        *archive = None;
    }
    result.map_err(String::from)
}

pub(super) fn download_error(error: tauri_plugin_updater::Error) -> String {
    use tauri_plugin_updater::Error;
    match error {
        Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) => INVALID_SIGNATURE.into(),
        Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => INVALID_PACKAGE.into(),
        _ => error.to_string(),
    }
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
    fn only_a_configured_newer_version_can_restart() {
        let running = Version::new(0, 1, 9);
        for status in [
            "unpacked 0.1.10",
            "half-configured 0.1.10",
            "installed 0.1.8",
            "installed 0.1.9",
            "installed invalid",
        ] {
            assert_eq!(newer_version(status, &running), None);
        }
        assert_eq!(
            newer_version("installed 0.1.10", &running).as_deref(),
            Some("0.1.10")
        );
    }
}

#[cfg(test)]
mod installer_tests;
