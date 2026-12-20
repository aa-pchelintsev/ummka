//! Unprivileged APT checks and a narrowly scoped pkexec installer for Ummka.
mod github;
mod repository;
use std::{
    fs::{self, File, Permissions},
    io::{self, BufRead, Read},
    os::unix::fs::{OpenOptionsExt, PermissionsExt, symlink},
    path::{Path, PathBuf},
    process::{Command, ExitCode, Stdio},
};
use ummka_install_deb::{
    Failure,
    signature::{release_key, verify},
};

const MAX_DEB: u64 = 512 * 1024 * 1024;

fn main() -> ExitCode {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let root = rustix::process::geteuid().is_root();
    let result = match args.as_slice() {
        [arg] if !root && (arg == "--check" || arg == "--check-github") => {
            repository::check(arg == "--check-github").map(|offer| {
                if let Some(offer) = offer {
                    println!("{} {}", offer.version, offer.sha256);
                }
            })
        }
        [arg] if root && arg == "--apt" => repository::update(io::stdin().lock(), &release_key()),
        _ => return ExitCode::FAILURE,
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(reason) => {
            eprintln!("Ummka DEB installation failed: {reason:?}");
            ExitCode::from(reason as u8)
        }
    }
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

fn run_apt(command: Command) -> Result<(), Failure> {
    run_fetch(command, None)
}

fn run_fetch(mut command: Command, target: Option<(&str, Failure)>) -> Result<(), Failure> {
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()?;
    let reason = fetch_errors(
        io::BufReader::new(child.stderr.take().expect("piped stderr")),
        target,
    );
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
fn read_apt_errors(stderr: impl BufRead) -> io::Result<Failure> {
    fetch_errors(stderr, None)
}

// A failed dependency, invalid metadata or a second error must never unlock
// the alternate source. Compare the entire URI, including the version.
fn fetch_errors(
    mut stderr: impl BufRead,
    mut target: Option<(&str, Failure)>,
) -> io::Result<Failure> {
    let mut matched = false;
    let mut line = Vec::new();
    let mut reason = Failure::Apt;
    loop {
        line.clear();
        if stderr.by_ref().take(8192).read_until(b'\n', &mut line)? == 0 {
            return Ok(match target {
                Some((_, kind)) if matched => kind,
                _ => reason,
            });
        }
        if !line.ends_with(b"\n") {
            target = None;
            stderr.skip_until(b'\n')?;
        }
        let line = String::from_utf8_lossy(&line);
        let next = apt_reason(&line);
        if let Some((uri, kind)) = target {
            let failed = line
                .strip_prefix("E: Failed to fetch ")
                .and_then(|s| s.split_whitespace().next());
            if failed == Some(uri)
                && (next == Failure::Network
                    || (kind == Failure::ArchiveUnavailable && next == Failure::Missing))
            {
                matched = true;
            } else if next != Failure::Apt
                || (line.starts_with("E:")
                    && !line.starts_with("E: Some index files failed to download")
                    && line.trim_end() != "E: Some files failed to download"
                    && !line.starts_with("E: Unable to fetch some archives"))
            {
                target = None;
            }
        }
        // APT often ends with a generic summary of an earlier, specific error.
        if reason == Failure::Apt || matches!(next, Failure::Space | Failure::InvalidSignature) {
            reason = next;
        }
    }
}

fn apt_reason(line: &str) -> Failure {
    if line.contains("Hash Sum mismatch")
        || line.contains("not signed")
        || line.contains("is expired")
        || line.contains("signatures couldn't be verified")
        || line.contains("signature verification failed")
    {
        return Failure::InvalidSignature;
    }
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
        } else if ["500 ", "502 ", "503 ", "504 "]
            .iter()
            .any(|s| detail.starts_with(s))
            || [
                "Could not resolve",
                "Temporary failure resolving",
                "Could not connect",
                "Unable to connect",
                "Connection timed out",
                "Connection failed",
                "Network is unreachable",
            ]
            .iter()
            .any(|message| detail.starts_with(message))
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
