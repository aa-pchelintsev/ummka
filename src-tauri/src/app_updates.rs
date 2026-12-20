use std::time::Duration;
#[cfg(target_os = "macos")]
use std::{
    io::Write,
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, Command, Stdio},
};
use tauri::{AppHandle, Runtime, State};
#[cfg(target_os = "macos")]
use tauri::{
    Emitter, Manager,
    menu::{MenuEvent, MenuItem},
};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[cfg(target_os = "macos")]
const MENU_ID: &str = "ummka_check_for_updates";

#[cfg(target_os = "linux")]
pub mod linux;

#[derive(Default)]
pub struct PendingUpdate {
    candidate: Mutex<Option<Candidate>>,
    #[cfg(target_os = "linux")]
    apt: Mutex<linux::AptState>,
    #[cfg(target_os = "linux")]
    installers: std::sync::Mutex<linux::Installers>,
}

struct Candidate {
    update: Update,
    archive: Option<std::sync::Arc<Vec<u8>>>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    version: String,
    downloaded: bool,
    read_only_volume: bool,
    #[cfg(target_os = "linux")]
    app_image: bool,
    #[cfg(target_os = "linux")]
    apt: bool,
}

#[cfg(target_os = "macos")]
pub fn menu_event<R: Runtime>(app: &AppHandle<R>, event: MenuEvent) {
    if event.id().as_ref() == MENU_ID
        && let Some(main) = app.get_webview_window("main")
    {
        let _ = main.show();
        let _ = main.set_focus();
        let _ = main.emit("ummka-check-updates", ());
    }
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub fn set_update_menu<R: Runtime>(
    app: AppHandle<R>,
    russian: bool,
    visible: bool,
) -> Result<(), String> {
    let menu = app.menu().ok_or("application menu unavailable")?;
    let items = menu.items().map_err(|e| e.to_string())?;
    let submenu = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or("application menu missing")?;
    if let Some(item) = submenu.get(MENU_ID) {
        if !visible {
            submenu.remove(&item).map_err(|e| e.to_string())?;
        }
    } else if visible {
        let label = if russian {
            "Проверить обновления…"
        } else {
            "Check for Updates…"
        };
        let item = MenuItem::with_id(&app, MENU_ID, label, true, None::<&str>)
            .map_err(|e| e.to_string())?;
        submenu.insert(&item, 1).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn check_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    github: Option<bool>,
) -> Result<Option<Offer>, String> {
    // Both installers take this lock. Do not retain an actionable offer
    // from the previous source, even if checking the new one fails.
    let mut slot = pending.candidate.lock().await;
    #[cfg(target_os = "linux")]
    if linux::uses_apt() {
        *slot = None;
        return linux::check_apt_update(&pending, github == Some(true))
            .await
            .map(|offer| {
                offer.map(|version| Offer {
                    version,
                    downloaded: false,
                    read_only_volume: false,
                    app_image: false,
                    apt: true,
                })
            });
    }
    #[cfg(target_os = "linux")]
    {
        *pending.apt.lock().await = Default::default();
    }
    if github == Some(true) {
        return Err("deb-changed".into());
    }
    let builder = app.updater_builder();
    #[cfg(target_os = "linux")]
    let builder = builder.target(if linux::appimage::active() {
        linux::appimage::TARGET
    } else {
        "linux-x86_64"
    });
    let update = builder
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(15))
                .read_timeout(Duration::from_secs(30))
        })
        .build()
        .map_err(|e| e.to_string())?
        .check()
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "linux")]
    if linux::uses_apt() {
        *slot = None;
        return Err("deb-changed".into());
    }
    *slot = update.map(|update| {
        let archive = slot
            .take()
            .filter(|old| {
                old.update.signature == update.signature && old.update.version == update.version
            })
            .and_then(|old| old.archive);
        Candidate { update, archive }
    });
    let Some(candidate) = slot.as_ref() else {
        return Ok(None);
    };
    #[cfg(target_os = "macos")]
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(Some(Offer {
        version: candidate.update.version.clone(),
        downloaded: candidate.archive.is_some(),
        #[cfg(target_os = "linux")]
        read_only_volume: false,
        #[cfg(target_os = "linux")]
        app_image: linux::appimage::active(),
        #[cfg(target_os = "linux")]
        apt: false,
        #[cfg(target_os = "macos")]
        read_only_volume: read_only_volume(&executable).map_err(|e| e.to_string())?,
    }))
}

#[cfg(target_os = "macos")]
fn read_only_volume(executable: &std::path::Path) -> rustix::io::Result<bool> {
    use rustix::fs::{StatVfsMountFlags, statvfs};
    Ok(statvfs(executable)?
        .f_flag
        .contains(StatVfsMountFlags::RDONLY))
}

#[tauri::command]
pub async fn download_app_update(
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending.candidate.lock().await;
    let candidate = slot
        .as_mut()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    #[cfg(target_os = "linux")]
    linux::guard_github_deb(&candidate.update.current_version).await?;
    #[cfg(target_os = "linux")]
    let asset = if linux::appimage::active() {
        linux::appimage::ASSET
    } else {
        "ummka-linux-amd64.deb"
    };
    #[cfg(target_os = "linux")]
    if candidate.update.download_url.as_str()
        != format!("https://github.com/muxx/ummka/releases/download/v{version}/{asset}")
    {
        return Err("unexpected Linux package URL".into());
    }
    #[cfg(target_os = "linux")]
    if !linux::appimage::active() && candidate.archive.is_some() {
        return Ok(());
    }
    candidate.archive = Some(std::sync::Arc::new(
        candidate
            .update
            .download(|_, _| {}, || {})
            .await
            .map_err(|e| e.to_string())?,
    ));
    #[cfg(target_os = "linux")]
    if let Err(reason) = linux::guard_github_deb(&candidate.update.current_version).await {
        if reason == "deb-changed" {
            *slot = None;
        }
        return Err(reason);
    }
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub async fn install_app_update<R: Runtime>(
    app: AppHandle<R>,
    pending: State<'_, PendingUpdate>,
    version: String,
) -> Result<(), String> {
    let mut slot = pending.candidate.lock().await;
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let bundle = executable
        .ancestors()
        .nth(3)
        .filter(|bundle| {
            bundle.extension().is_some_and(|ext| ext == "app")
                && executable.parent() == Some(bundle.join("Contents/MacOS").as_path())
        })
        .ok_or("Run Ummka from its application bundle")?;
    let update = slot
        .as_ref()
        .filter(|c| c.update.version == version)
        .ok_or("update changed")?;
    let archive = update.archive.as_ref().ok_or("download the update first")?;
    let mut launcher = prepare_relaunch(std::process::id(), bundle).map_err(|e| e.to_string())?;
    if let Err(error) = update.update.install(archive.as_slice()) {
        drop(launcher.stdin.take());
        let _ = launcher.wait();
        return Err(error.to_string());
    }
    launcher
        .stdin
        .take()
        .expect("piped launcher stdin")
        .write_all(b"installed\n")
        .map_err(|e| e.to_string())?;
    *slot = None;
    app.exit(0);
    Ok(())
}

// Tauri's macOS restart uses open -n while the old app still owns its Dock tile.
// A child survives the orderly exit and asks LaunchServices to open the installed bundle.
#[cfg(target_os = "macos")]
fn prepare_relaunch(pid: u32, bundle: &Path) -> std::io::Result<Child> {
    Command::new("/bin/sh")
        .args([
            "-c",
            include_str!("app_updates/relaunch.sh"),
            "ummka-relaunch",
        ])
        .arg(pid.to_string())
        .arg(bundle)
        .args(std::env::args_os().skip(1))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()
}

#[cfg(test)]
mod tests;
