//! Invoked by pkexec. The only accepted input is an update for this application.
use base64::prelude::*;
use minisign_verify::{PublicKey, Signature};
use std::{
    fs::{self, File, Permissions},
    io::{self, BufRead, Read, Seek},
    os::unix::fs::{OpenOptionsExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
};
use ummka_install_deb::Failure;

const MAX_DEB: u64 = 512 * 1024 * 1024;

fn main() -> ExitCode {
    if !rustix::process::geteuid().is_root() || std::env::args_os().len() != 1 {
        return ExitCode::FAILURE;
    }
    let config: serde_json::Value = serde_json::from_str(include_str!("../../../tauri.conf.json"))
        .expect("bundled Tauri configuration");
    let key = config["plugins"]["updater"]["pubkey"]
        .as_str()
        .expect("updater key");
    match install(io::stdin().lock(), Path::new("/var/tmp"), key) {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("Ummka DEB installation failed: {reason:?}");
            ExitCode::from(reason as u8)
        }
    }
}

fn install(mut input: impl BufRead, parent: &Path, key: &str) -> Result<(), Failure> {
    let mut header = String::new();
    input
        .by_ref()
        .take(4096)
        .read_line(&mut header)
        .map_err(|_| Failure::InvalidPackage)?;
    let (version, signature) = header
        .strip_suffix('\n')
        .and_then(|line| line.split_once(' '))
        .ok_or(Failure::InvalidPackage)?;
    semver::Version::parse(version).map_err(|_| Failure::InvalidPackage)?;

    // The caller cannot supply a path. Keep both directories alive until APT exits.
    let mut dirs = tempfile::Builder::new();
    dirs.prefix("ummka-")
        .permissions(Permissions::from_mode(0o700));
    let dir = dirs.tempdir_in(parent)?;
    let path = dir.path().join("ummka.deb");
    let mut file = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)?;
    if io::copy(&mut input.take(MAX_DEB + 1), &mut file)? > MAX_DEB {
        return Err(Failure::InvalidPackage);
    }
    verify(&mut file, key, signature, version)?;
    drop(file);
    check_package(&path, version)?;

    let cache = dirs.tempdir_in(parent)?;
    let archive = prepare_archive(&path, cache.path(), version)?;
    install_package(&path, &archive)
}

fn decode(encoded: &str) -> Result<String, Failure> {
    String::from_utf8(
        BASE64_STANDARD
            .decode(encoded)
            .map_err(|_| Failure::InvalidSignature)?,
    )
    .map_err(|_| Failure::InvalidSignature)
}

fn verify(file: &mut File, key: &str, signature: &str, version: &str) -> Result<(), Failure> {
    let key = PublicKey::decode(&decode(key)?).map_err(|_| Failure::InvalidSignature)?;
    let signature =
        Signature::decode(&decode(signature)?).map_err(|_| Failure::InvalidSignature)?;
    let mut verifier = key
        .verify_stream(&signature)
        .map_err(|_| Failure::InvalidSignature)?;
    file.rewind()?;
    let mut buffer = [0; 65536];
    loop {
        let n = file.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        verifier.update(&buffer[..n]);
    }
    verifier.finalize().map_err(|_| Failure::InvalidSignature)?;

    // Only the verified Minisign comment binds the release version to the bytes.
    let signed = signature
        .trusted_comment()
        .split('\t')
        .find_map(|field| field.strip_prefix("version:"))
        .ok_or(Failure::InvalidPackage)?;
    if signed.strip_prefix('v').unwrap_or(signed) != version {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

fn system_command(program: &str) -> Command {
    let mut command = Command::new(program);
    command
        .env_clear()
        .env("PATH", "/usr/sbin:/usr/bin:/sbin:/bin")
        .env("LC_ALL", "C")
        .current_dir("/")
        .stdin(Stdio::null());
    command
}

fn check_package(path: &Path, version: &str) -> Result<(), Failure> {
    let output = system_command("/usr/bin/dpkg-deb")
        .arg("-f")
        .arg(path)
        .args(["Package", "Version", "Architecture"])
        .output()?;
    if !output.status.success()
        || output.stdout
            != format!("Package: ummka\nVersion: {version}\nArchitecture: amd64\n").as_bytes()
    {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

fn prepare_archive(path: &Path, cache: &Path, version: &str) -> io::Result<PathBuf> {
    // APT can prefer a repository entry with the same version. Reserve its
    // archive name for the verified file in this transaction's empty cache.
    let archive = cache.join(format!("ummka_{version}_amd64.deb"));
    symlink(path, &archive)?;
    // _apt must reach partial/ for downloads. The DEB stays in its 0700 directory.
    fs::set_permissions(cache, Permissions::from_mode(0o711))?;
    Ok(archive)
}

// APT passes one filename per line before it invokes dpkg. Check both the
// selected path and its target. Keep all paths out of the shell program.
const CHECK_ARCHIVE: &str = concat!(
    "DPkg::Pre-Install-Pkgs::=",
    r#"test "$UMMKA_ARCHIVE" -ef "$UMMKA_DEB" && "#,
    r#"/usr/bin/grep -Fx -- "$UMMKA_ARCHIVE" >/dev/null || "#,
    r#"{ echo 'Ummka: unexpected DEB' >&2; exit 1; }"#,
);

fn apt(path: &Path, archive: &Path) -> Command {
    let archives = archive.parent().expect("APT archive directory");
    let mut command = system_command("/usr/bin/apt-get");
    command
        .env("UMMKA_DEB", path)
        .env("UMMKA_ARCHIVE", archive)
        .args([
            "-y",
            "--no-remove",
            "--no-allow-downgrades",
            // A system-wide Force-Yes overrides the downgrade check.
            "-o",
            "APT::Get::Force-Yes=false",
            // Disable APT's pseudo-terminal so dpkg keeps unpack errors on stderr.
            "-o",
            "DPkg::Use-Pty=0",
            "-o",
            "DPkg::Lock::Timeout=10",
            // APT can reuse a different cached archive with the same identity and size.
            "-o",
            &format!("Dir::Cache::archives={}", archives.display()),
            "-o",
            CHECK_ARCHIVE,
            "install",
            "--",
        ])
        .arg(path)
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    command
}

fn install_package(path: &Path, archive: &Path) -> Result<(), Failure> {
    let mut child = apt(path, archive).spawn()?;
    let reason = read_apt_errors(io::BufReader::new(
        child.stderr.take().expect("piped stderr"),
    ));
    let status = child.wait()?;
    if status.success() {
        return Ok(());
    }
    let reason = reason?;
    eprintln!("Ummka apt-get failed ({status}): {reason:?}");
    Err(reason)
}

// Drain all of stderr, even if a maintainer script writes a very long line.
// Keep only a category. Repository URLs and package output can contain secrets.
fn read_apt_errors(mut stderr: impl BufRead) -> io::Result<Failure> {
    let mut line = Vec::new();
    let mut reason = Failure::Apt;
    loop {
        line.clear();
        if stderr.by_ref().take(8192).read_until(b'\n', &mut line)? == 0 {
            return Ok(reason);
        }
        if !line.ends_with(b"\n") {
            stderr.skip_until(b'\n')?;
        }
        let next = apt_reason(&String::from_utf8_lossy(&line));
        // APT often ends with a generic summary of an earlier, specific error.
        if reason == Failure::Apt || next == Failure::Space {
            reason = next;
        }
    }
}

fn apt_reason(line: &str) -> Failure {
    if line.contains("No space left on device")
        || line.contains("not enough free space")
        || line.contains("don't have enough free space")
    {
        return Failure::Space;
    }
    if line.trim_end() == "Ummka: unexpected DEB" {
        return Failure::InvalidPackage;
    }
    let Some(error) = line.strip_prefix("E: ") else {
        return Failure::Apt;
    };
    if error.contains("Permission denied") {
        Failure::Permission
    } else if error.starts_with("Could not get lock ")
        || error.starts_with("Unable to acquire the dpkg frontend lock ")
    {
        Failure::Busy
    } else if error.starts_with("dpkg was interrupted") {
        Failure::Interrupted
    } else if error.starts_with("Sub-process /usr/bin/dpkg returned an error code") {
        Failure::Dpkg
    } else if error.starts_with("Unmet dependencies")
        || error.contains("unmet dependencies")
        || error.contains("held broken packages")
        || error.starts_with("Unable to satisfy dependencies")
    {
        Failure::Dependencies
    } else if error.contains("downgraded") || error.contains("remove is disabled") {
        Failure::Conflict
    } else if let Some(fetch) = error.strip_prefix("Failed to fetch ") {
        // The first field is the URL. A failed download can also be a bad hash,
        // a server-side error or a stale package index.
        let detail = fetch.split_once(' ').map_or("", |(_, s)| s.trim_start());
        if detail.starts_with("404 ") {
            Failure::Missing
        } else if [
            "Could not resolve",
            "Temporary failure resolving",
            "Could not connect",
            "Unable to connect",
            "Connection timed out",
            "Network is unreachable",
        ]
        .iter()
        .any(|message| detail.contains(message))
        {
            Failure::Network
        } else {
            Failure::Apt
        }
    } else {
        Failure::Apt
    }
}

#[cfg(test)]
mod tests;
