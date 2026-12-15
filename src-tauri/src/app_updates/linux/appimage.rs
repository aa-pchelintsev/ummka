use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::{
        linux::net::SocketAddrExt,
        unix::{
            fs::{MetadataExt, PermissionsExt},
            net::{SocketAddr, UnixDatagram},
        },
    },
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

pub const TARGET: &str = "linux-x86_64-appimage";
pub const ASSET: &str = "ummka-linux-amd64.AppImage";

const RESTART_SOCKET: &str = "UMMKA_APPIMAGE_RESTART_SOCKET";

static IMAGE: OnceLock<Result<Mutex<Image>, String>> = OnceLock::new();

// The runtime shares one extraction per image digest and temporary directory,
// even across different AppImage paths and portable profiles.
static EXTRACTION: OnceLock<File> = OnceLock::new();

fn retain_extraction(dir: &Path) -> io::Result<()> {
    if extracted(dir) {
        let handle = File::open(dir)?;
        handle.lock_shared()?;
        EXTRACTION.get_or_init(|| handle);
    }
    Ok(())
}

pub fn detect() {
    if !matches!(
        tauri::utils::platform::bundle_type(),
        Some(tauri::utils::config::BundleType::AppImage)
    ) {
        return;
    };
    IMAGE.get_or_init(|| {
        let dir = std::env::var_os("APPDIR").ok_or("missing AppDir")?;
        if !same_file::is_same_file(Path::new(&dir).join("usr/bin/ummka"), "/proc/self/exe")
            .unwrap_or(false)
        {
            return Err("invalid AppDir".into());
        }
        retain_extraction(Path::new(&dir)).map_err(|e| e.to_string())?;
        let path = std::env::var_os("APPIMAGE").ok_or("missing AppImage path")?;
        let image = Image::open(PathBuf::from(path)).map_err(|e| e.to_string())?;
        // Only acknowledge after the runtime has mounted or extracted the
        // image and started Ummka. Wait for the old profile before GIO setup.
        if let Ok(name) = std::env::var(RESTART_SOCKET) {
            acknowledge_restart(&name).map_err(|e| e.to_string())?;
            image
                .file
                .lock_shared()
                .and_then(|_| image.file.unlock())
                .map_err(|e| e.to_string())?;
        }
        Ok(Mutex::new(image))
    });
}

pub fn active() -> bool {
    IMAGE.get().is_some()
}

fn image() -> Result<std::sync::MutexGuard<'static, Image>, String> {
    IMAGE
        .get()
        .ok_or("missing AppImage")?
        .as_ref()
        .map_err(Clone::clone)?
        .lock()
        .map_err(|_| "AppImage unavailable".into())
}

pub fn installed() -> Result<Option<String>, String> {
    let image = image()?;
    image.check().map_err(|e| e.to_string())?;
    Ok(image.version.clone())
}

pub fn install(version: String, bytes: &[u8]) -> Result<(), String> {
    image()?.replace(version, bytes).map_err(|e| e.to_string())
}

fn acknowledge_restart(name: &str) -> io::Result<()> {
    let address = SocketAddr::from_abstract_name(name)?;
    UnixDatagram::unbound()?.send_to_addr(b"1", &address)?;
    Ok(())
}

fn launch(command: &mut Command) -> io::Result<()> {
    use std::os::unix::process::CommandExt;
    // Abstract sockets need no writable directory, even if TMPDIR disappeared.
    let name = uuid::Uuid::new_v4().to_string();
    let socket = UnixDatagram::bind_addr(&SocketAddr::from_abstract_name(&name)?)?;
    socket.set_read_timeout(Some(Duration::from_millis(100)))?;
    let mut child = command.process_group(0).env(RESTART_SOCKET, name).spawn()?;
    let deadline = Instant::now() + Duration::from_secs(30);
    let error = loop {
        match socket.recv(&mut [0]) {
            Ok(1) => return Ok(()),
            Err(e) if e.kind() == io::ErrorKind::WouldBlock => {}
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => break e,
            _ => {}
        }
        if let Some(status) = child.try_wait()? {
            return Err(io::Error::other(format!(
                "AppImage exited before startup: {status}"
            )));
        }
        if Instant::now() >= deadline {
            break io::ErrorKind::TimedOut.into();
        }
    };
    // The runtime and its AppRun child have their own process group.
    // SAFETY: the unreaped child owns this group ID.
    unsafe {
        libc::kill(-(child.id() as i32), libc::SIGKILL);
    }
    let _ = child.wait();
    Err(error)
}

pub fn restart(version: &str) -> io::Result<()> {
    use std::os::unix::process::CommandExt;

    let mut image = image().map_err(io::Error::other)?;
    if image.version.as_deref() != Some(version) {
        return Err(io::Error::other("installed version changed"));
    }
    image.check()?;
    let dir = PathBuf::from(
        std::env::var_os("APPDIR").ok_or_else(|| io::Error::other("missing AppDir"))?,
    );
    let mut command = relaunch(&image.path, &dir).map_err(io::Error::other)?;
    if extracted(&dir) {
        command.arg("--appimage-extract-and-run");
    } else {
        // Do not pass the runtime's FUSE keepalive pipe to the new mount.
        // SAFETY: the child only makes a raw syscall and reads errno. CLOEXEC
        // keeps the spawn error pipe usable if exec fails.
        unsafe {
            command.pre_exec(|| {
                if libc::syscall(
                    libc::SYS_close_range,
                    3u32,
                    u32::MAX,
                    libc::CLOSE_RANGE_CLOEXEC,
                ) == -1
                {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    // Hold the installed image lock until process exit. Report kernel launch
    // errors to the still-running UI and allow another attempt.
    image.file.try_lock()?;
    if let Err(error) = launch(&mut command) {
        image.file.unlock()?;
        return Err(error);
    }
    image.version = None;
    Ok(())
}

pub fn cleanup_extraction() {
    let Some(dir) = std::env::var_os("APPDIR").map(PathBuf::from) else {
        return;
    };
    // The pinned runtime can leave its AppDir behind even on clean exit.
    // Never recursively delete a directory based solely on APPDIR.
    if std::env::var_os("NO_CLEANUP").is_none()
        && let Ok(tmp) = std::env::temp_dir().canonicalize()
        && let Ok(dir) = dir.canonicalize()
        && dir.parent() == Some(tmp.as_path())
        && extracted(&dir)
        && std::env::current_exe().is_ok_and(|exe| exe == dir.join("usr/bin/ummka"))
        // Only the last user can upgrade its shared directory lock.
        && let Some(handle) = EXTRACTION.get()
        && handle.unlock().is_ok()
        && handle.try_lock().is_ok()
        && let Ok(locked) = handle.metadata()
        && let Ok(current) = dir.metadata()
        && locked.dev() == current.dev()
        && locked.ino() == current.ino()
        && let Err(error) = fs::remove_dir_all(dir)
    {
        eprintln!("Cannot remove old AppImage extraction: {error}");
    }
}

fn extracted(dir: &Path) -> bool {
    // type2-runtime fedfad5 consumes the extraction flag. Its extracted
    // APPDIR uses appimage_extracted_<digest>, while FUSE uses .mount_*.
    dir.file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_prefix("appimage_extracted_"))
        .is_some_and(|digest| digest.len() == 32 && digest.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn relaunch(path: &Path, dir: &Path) -> Result<Command, String> {
    let mut command = Command::new(path);
    // AppRun must initialize the new mount without loading the old bundle.
    for (key, value) in std::env::vars_os() {
        if std::env::split_paths(&value).any(|p| p.starts_with(dir)) {
            let paths = std::env::split_paths(&value).filter(|p| !p.starts_with(dir));
            let value = std::env::join_paths(paths).map_err(|e| e.to_string())?;
            if value.is_empty() {
                command.env_remove(key);
            } else {
                command.env(key, value);
            }
        }
    }
    for key in ["APPDIR", "APPIMAGE", "ARGV0", "OWD"] {
        command.env_remove(key);
    }
    Ok(command)
}

struct Image {
    path: PathBuf,
    file: File,
    modified: std::time::SystemTime,
    version: Option<String>,
}

fn validate(header: &[u8]) -> io::Result<()> {
    if !header.starts_with(b"\x7fELF\x02\x01\x01\x00AI\x02") || header.get(18..20) != Some(&[62, 0])
    {
        return Err(io::Error::other("expected x86-64 type 2 AppImage"));
    }
    Ok(())
}

impl Image {
    fn open(path: PathBuf) -> io::Result<Self> {
        let mut file = File::open(&path)?;
        let mut header = [0; 20];
        file.read_exact(&mut header)?;
        validate(&header)?;
        let image = Self {
            path,
            modified: file.metadata()?.modified()?,
            file,
            version: None,
        };
        image.check()?;
        Ok(image)
    }

    fn check(&self) -> io::Result<()> {
        let meta = self.path.symlink_metadata()?;
        let original = self.file.metadata()?;
        if !self.path.is_absolute()
            || !meta.is_file()
            || meta.nlink() != 1
            || meta.modified()? != self.modified
            || meta.dev() != original.dev()
            || meta.ino() != original.ino()
            || meta.mode() & 0o111 == 0
        {
            return Err(io::Error::other("AppImage path changed or unsafe"));
        }
        Ok(())
    }

    fn replace(&mut self, version: String, bytes: &[u8]) -> io::Result<()> {
        validate(bytes)?;
        self.check()?;
        if self.file.metadata()?.permissions().readonly() {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        let mut staged = tempfile::NamedTempFile::new_in(self.path.parent().unwrap())?;
        staged.write_all(bytes)?;
        staged
            .as_file()
            .set_permissions(fs::Permissions::from_mode(
                self.file.metadata()?.mode() & 0o777,
            ))?;
        staged.as_file().sync_all()?;
        self.check()?;
        let replacement = File::open(staged.path())?;
        let modified = replacement.metadata()?.modified()?;
        drop(staged.persist(&self.path)?);
        self.modified = modified;
        self.file = replacement;
        self.version = Some(version);
        Ok(())
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "requires a locally signed AppImage fixture"]
async fn signed_appimage_upgrade() {
    let dir = PathBuf::from(std::env::var_os("APPDIR").unwrap());
    retain_extraction(&dir).unwrap();
    if std::env::var_os("UMMKA_TEST_SECOND").is_some() {
        let tmp = std::env::temp_dir();
        fs::write(tmp.join("second-ready"), []).unwrap();
        while !tmp.join("first-exited").exists() {
            std::thread::sleep(Duration::from_millis(100));
        }
        // The surviving copy must still be able to launch bundled workers.
        assert!(
            Command::new(dir.join("usr/bin/ummka"))
                .arg("--list")
                .output()
                .unwrap()
                .status
                .success()
        );
        cleanup_extraction();
        return;
    }
    let path = PathBuf::from(std::env::var_os("APPIMAGE").unwrap());
    assert_eq!(
        path,
        PathBuf::from(std::env::var_os("UMMKA_TEST_LAUNCHER").unwrap())
    );
    let source = std::env::var("UMMKA_TEST_IMAGE").unwrap();
    IMAGE.get_or_init(|| Ok(Mutex::new(Image::open(path.clone()).unwrap())));
    let updater = super::super::tests::serve_update(
        &path,
        "9.0.0".to_string(),
        fs::read(&source).unwrap(),
        fs::read_to_string(format!("{source}.sig")).unwrap(),
        &fs::read_to_string(std::env::var("UMMKA_TEST_KEY").unwrap()).unwrap(),
    );
    let update = updater.check().await.unwrap().unwrap();
    let bytes = update.download(|_, _| {}, || {}).await.unwrap();
    install(update.version, &bytes).unwrap();
    assert_eq!(installed().unwrap().as_deref(), Some("9.0.0"));
    assert!(fs::read(&path).unwrap() == bytes);
    // Keep group and other execute bits while denying execution to the owner.
    fs::set_permissions(&path, fs::Permissions::from_mode(0o655)).unwrap();
    assert_eq!(
        restart("9.0.0").unwrap_err().raw_os_error(),
        Some(libc::EACCES)
    );
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    let writer = fs::OpenOptions::new().write(true).open(&path).unwrap();
    assert_eq!(
        restart("9.0.0").unwrap_err().raw_os_error(),
        Some(libc::ETXTBSY)
    );
    drop(writer);
    if std::env::var("UMMKA_TEST_MODE").unwrap() == "extract" {
        // The fixture uses a private TMPDIR symlink. Break it only after
        // installation so exec succeeds but the runtime cannot extract.
        let tmp = std::env::temp_dir();
        let target = fs::read_link(&tmp).unwrap();
        fs::remove_file(&tmp).unwrap();
        fs::write(&tmp, b"not a directory").unwrap();
        let error = restart("9.0.0").unwrap_err();
        fs::remove_file(&tmp).unwrap();
        std::os::unix::fs::symlink(target, tmp).unwrap();
        assert!(
            error.to_string().contains("exited before startup"),
            "{error}"
        );
    }
    assert_eq!(installed().unwrap().as_deref(), Some("9.0.0"));
    restart("9.0.0").unwrap();
    super::finish(super::RESTART);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mounted_image_restarts_without_extraction_or_launch_arguments() {
        let mount = Path::new("/tmp/.mount_Ummka123456");
        assert!(!extracted(mount));
        assert!(!extracted(Path::new("/tmp/appimage_extracted_unrelated")));
        let command = relaunch(Path::new("/home/test/Ummka.AppImage"), mount).unwrap();
        assert_eq!(command.get_args().len(), 0);
    }

    #[test]
    fn replace_only_the_running_image() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Managed name.AppImage");
        let old = b"\x7fELF\x02\x01\x01\x00AI\x02_______>\x00old";
        fs::write(&path, old).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o751)).unwrap();
        let mut image = Image::open(path.clone()).unwrap();
        assert!(image.replace("2".into(), b"deb").is_err());
        let mut arm = *old;
        arm[18] = 183;
        assert!(image.replace("2".into(), &arm).is_err());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o555)).unwrap();
        assert!(image.replace("2".into(), old).is_err());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o751)).unwrap();
        assert_eq!(fs::read(&path).unwrap(), old);
        let mut new = old.to_vec();
        new.extend_from_slice(b"new");
        image.replace("2".into(), &new).unwrap();
        assert_eq!(fs::read(&path).unwrap(), new);
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o751);
        fs::rename(&path, dir.path().join("moved")).unwrap();
        fs::write(&path, old).unwrap();
        assert!(image.replace("3".into(), &new).is_err());
        assert_eq!(fs::read(path).unwrap(), old);
    }
}
