use super::PendingUpdate;
use gtk::gio::{self, prelude::*};
use semver::Version;
use std::{io::Write, path::Path, process::Command};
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
    if let Ok(mut slot) = app.state::<PendingUpdate>().0.try_lock()
        && let Some(candidate) = slot.as_mut()
    {
        candidate.installer.take();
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
    if installed_app_update(app).await?.is_some() {
        return Ok(());
    }
    let mut slot = pending.0.lock().await;
    let candidate = slot
        .as_mut()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    let bytes = candidate
        .archive
        .as_ref()
        .ok_or("download the update first")?
        .clone();
    candidate.installer.take();
    // Always write a fresh copy from the verified bytes, including after cancellation.
    let file = tauri::async_runtime::spawn_blocking(move || {
        let downloads = dirs::download_dir().ok_or("no Downloads directory")?;
        let file = stage(&downloads, &version, &bytes)?;
        let uri = gio::File::for_path(file.path()).uri();
        gio::AppInfo::launch_default_for_uri(&uri, None::<&gio::AppLaunchContext>)
            .map_err(|e| e.to_string())?;
        Ok::<_, String>(file)
    })
    .await
    .map_err(|e| e.to_string())??;
    candidate.installer = Some(file);
    Ok(())
}

#[tauri::command]
pub async fn restart_app_update<R: Runtime>(
    app: AppHandle<R>,
    version: String,
) -> Result<(), String> {
    if installed_app_update(app.clone()).await?.as_deref() != Some(&version)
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
            } else {
                assert!(result.is_err());
            }
        }
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 2);
    }
}
