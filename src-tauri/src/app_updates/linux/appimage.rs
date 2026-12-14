use std::{
    fs::{self, File},
    io::{self, Read, Write},
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    sync::{Mutex, OnceLock},
};

pub const TARGET: &str = "linux-x86_64-appimage";
pub const ASSET: &str = "ummka-linux-amd64.AppImage";

static IMAGE: OnceLock<Result<Mutex<Image>, String>> = OnceLock::new();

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
        let path = std::env::var_os("APPIMAGE").ok_or("missing AppImage path")?;
        Image::open(PathBuf::from(path))
            .map(Mutex::new)
            .map_err(|e| e.to_string())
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

pub fn prepare_restart(version: &str) -> Result<(), String> {
    let image = image()?;
    if image.version.as_deref() != Some(version) {
        return Err("installed version changed".into());
    }
    launcher(&image).map(|_| ())
}

fn launcher(image: &Image) -> Result<(Command, PathBuf), String> {
    use rustix::fs::{Access, AtFlags, CWD, accessat};
    if image.version.is_none() {
        return Err("no installed update".into());
    }
    image.check().map_err(|e| e.to_string())?;
    // A group or other execute bit does not grant execution to the owner.
    accessat(CWD, &image.path, Access::EXEC_OK, AtFlags::EACCESS).map_err(|e| e.to_string())?;
    let dir = PathBuf::from(std::env::var_os("APPDIR").ok_or("missing AppDir")?);
    Ok((relaunch(&image.path, &dir)?, dir))
}

pub fn restart() -> Result<(), String> {
    use std::os::unix::process::CommandExt;
    let image = image()?;
    let (mut command, appdir) = launcher(&image)?;
    let dir = appdir.as_path();
    if !extracted(dir) {
        // The FUSE runtime keeps its mount alive with an inherited pipe.
        // Its descriptor number varies. Pass only stdio to the next runtime.
        // SAFETY: close_range takes integer arguments and CLOEXEC leaves
        // descriptors usable by this process until the exec succeeds.
        let result = unsafe {
            libc::syscall(
                libc::SYS_close_range,
                3u32,
                u32::MAX,
                libc::CLOSE_RANGE_CLOEXEC,
            )
        };
        if result == -1 {
            return Err(io::Error::last_os_error().to_string());
        }
        return Err(command.exec().to_string());
    }
    // The extracting runtime waits for this process to exit before deleting
    // its AppDir. Let it reap us independently of the replacement runtime.
    command
        .arg("--appimage-extract-and-run")
        .process_group(0)
        .spawn()
        .map_err(|e| e.to_string())?;
    // The pinned runtime can leave its AppDir behind even on clean exit.
    // Never recursively delete a directory based solely on APPDIR.
    if std::env::var_os("NO_CLEANUP").is_none()
        && let Ok(tmp) = std::env::temp_dir().canonicalize()
        && let Ok(dir) = dir.canonicalize()
        && dir.parent() == Some(tmp.as_path())
        && extracted(&dir)
        && std::env::current_exe().is_ok_and(|exe| exe == dir.join("usr/bin/ummka"))
        && let Err(error) = fs::remove_dir_all(dir)
    {
        eprintln!("Cannot remove old AppImage extraction: {error}");
    }
    Ok(())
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
    assert!(prepare_restart("9.0.0").is_err());
    fs::set_permissions(&path, fs::Permissions::from_mode(0o755)).unwrap();
    prepare_restart("9.0.0").unwrap();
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
