//! Alternate transport only. No URLs, signatures or file paths from the caller.
use super::*;
use serde_json::Value;
use ummka_install_deb::apt::Offer;

#[cfg(not(test))]
const LATEST: &str = "https://api.github.com/repos/muxx/ummka/releases/latest";
#[cfg(not(test))]
const RELEASES: &str = "https://github.com/muxx/ummka/releases/download";
#[cfg(test)]
const LATEST: &str = "http://127.0.0.1:17829/github/latest";
#[cfg(test)]
const RELEASES: &str = "http://127.0.0.1:17829/github";
const ASSET: &str = "ummka-linux-amd64.deb";
const MAX_JSON: u64 = 1024 * 1024;

fn download(parent: &Path, url: &str, limit: u64) -> Result<impl Read, Failure> {
    let dir = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in(parent)?;
    let path = dir.path().join("download");
    let mut command = if rustix::process::geteuid().is_root() {
        // Only this subdirectory is writable by _apt. Its parent and the
        // destination of the verified copy remain under root's control.
        if !system_command("/usr/bin/chown")
            .arg("_apt")
            .arg(dir.path())
            .status()?
            .success()
        {
            return Err(Failure::Permission);
        }
        let mut cmd = system_command("/usr/bin/setpriv");
        cmd.args([
            "--reuid=_apt",
            "--regid=nogroup",
            "--clear-groups",
            "--no-new-privs",
            "/usr/bin/prlimit",
        ]);
        cmd
    } else {
        system_command("/usr/bin/prlimit")
    };
    if !command
        .args([
            &format!("--fsize={limit}"),
            "--",
            "/usr/lib/apt/apt-helper",
            "-o",
            "Acquire::Retries=0",
            "-o",
            "Acquire::https::Timeout=30",
            "download-file",
            url,
        ])
        .arg(&path)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()?
        .success()
    {
        return Err(Failure::Network);
    }
    use rustix::fs::OFlags;
    let file = File::options()
        .read(true)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32)
        .open(path)?;
    let metadata = file.metadata()?;
    if !metadata.is_file() || metadata.len() > limit {
        return Err(Failure::InvalidPackage);
    }
    Ok(file.take(limit + 1))
}

fn json(parent: &Path, url: &str) -> Result<Value, Failure> {
    let mut bytes = Vec::new();
    download(parent, url, MAX_JSON)?.read_to_end(&mut bytes)?;
    serde_json::from_slice(&bytes).map_err(|_| Failure::InvalidPackage)
}

// Only the unprivileged user can request a version when the index is offline.
// This digest pins the offer, it never authorizes installation.
pub(super) fn latest() -> Result<Offer, Failure> {
    let dir = tempfile::tempdir()?;
    let release = json(dir.path(), LATEST)?;
    let tag = release["tag_name"]
        .as_str()
        .ok_or(Failure::InvalidPackage)?;
    let version = tag.strip_prefix('v').ok_or(Failure::InvalidPackage)?;
    let url = format!("{RELEASES}/{tag}/{ASSET}");
    let digest = release["assets"]
        .as_array()
        .and_then(|assets| {
            assets
                .iter()
                .find(|a| a["name"] == ASSET && a["browser_download_url"] == url)
        })
        .and_then(|a| a["digest"].as_str())
        .and_then(|s| s.strip_prefix("sha256:"))
        .ok_or(Failure::InvalidPackage)?;
    Offer::parse(&format!("{version} {digest}"))
}

pub(super) fn signature(cache: &Path, version: &str) -> Result<String, Failure> {
    let base = format!("{RELEASES}/v{version}");
    let manifest = json(cache, &format!("{base}/latest.json"))?;
    let linux = &manifest["platforms"]["linux-x86_64"];
    if !(manifest["version"] == version || manifest["version"] == format!("v{version}"))
        || linux["url"] != format!("{base}/{ASSET}")
    {
        return Err(Failure::InvalidPackage);
    }
    linux["signature"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 4096)
        .map(str::to_owned)
        .ok_or(Failure::InvalidSignature)
}

// Never let APT inspect attacker-writable package content. The caller verifies
// the private copy's SHA256, release signature, version, name and architecture.
pub(super) fn archive(cache: &Path, version: &str) -> Result<(), Failure> {
    let url = format!("{RELEASES}/v{version}/{ASSET}");
    let mut source = download(cache, &url, MAX_DEB)?;
    let mut copy = File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(cache.join(format!("ummka_{version}_amd64.deb")))?;
    if io::copy(&mut source, &mut copy)? > MAX_DEB {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}
