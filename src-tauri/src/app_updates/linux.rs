pub mod appimage;
use super::PendingUpdate;
use gtk::gio::{self, prelude::*};
use semver::Version;
use std::{
    collections::HashMap,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager, Runtime, State};
use tempfile::NamedTempFile;

const EXECUTABLE: &str = "/usr/bin/ummka";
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
    if installed.is_some() {
        clear_installer(&app);
    }
    Ok(installed)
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
    if installed_app_update(app.clone()).await?.is_some() {
        return Ok(());
    }
    let mut slot = pending.candidate.lock().await;
    let candidate = slot
        .as_ref()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    let bytes = candidate
        .archive
        .as_ref()
        .ok_or("download the update first")?
        .clone();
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
        gio::DesktopAppInfo::new("org.kde.discover.desktop")
            .ok_or("KDE Discover is not available")?
            .launch(&[file], context)
    } else {
        gio::AppInfo::launch_default_for_uri(&file.uri(), context)
    }
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn restart_app_update<R: Runtime>(
    app: AppHandle<R>,
    version: String,
) -> Result<(), String> {
    if appimage::active() {
        appimage::prepare_restart(&version)?;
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
    if code == RESTART {
        // Release the profile window first. Never replay a launch URL or the deleted binary path.
        let error = if appimage::active() {
            match appimage::restart() {
                Ok(()) => std::process::exit(0),
                Err(error) => error,
            }
        } else {
            Command::new(EXECUTABLE).exec().to_string()
        };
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
