//! Protocol between the unprivileged application and the installed DEB helper.
use super::{Failure, message};
use std::{
    io::{BufRead, BufReader, Write},
    os::unix::fs::MetadataExt,
    process::{Command, Stdio},
};

const HELPER: &str = "/usr/lib/Ummka/ummka-install-deb";
pub const SOURCE: &str = "/etc/apt/sources.list.d/ummka.sources";
pub const KEY: &str = "/etc/apt/keyrings/ummka.gpg";
pub const PIN: &str = "/etc/apt/preferences.d/ummka.pref";

// Select a channel, never authorize one. Only the absence of all three
// opt-in files permits the desktop installer. Broken links and unreadable paths must
// still go through the helper's full APT checks.
pub fn has_configuration() -> bool {
    [SOURCE, KEY, PIN].iter().any(|name| {
        !matches!(std::fs::symlink_metadata(name), Err(e) if e.kind() == std::io::ErrorKind::NotFound)
    })
}

// This only invalidates a previous offer. It cannot grant trust, name a
// source or replace the helper's independent permission and signature checks.
pub fn setup_stamp() -> Option<String> {
    file_stamps([SOURCE, KEY, PIN])
}

fn file_stamps(files: [&str; 3]) -> Option<String> {
    let mut stamp = String::new();
    for file in files {
        let m = std::fs::symlink_metadata(file).ok()?;
        if !m.is_file() {
            return None;
        }
        stamp.push_str(&format!(
            "{:016x}{:016x}{:016x}{:016x}",
            m.dev(),
            m.ino(),
            m.ctime(),
            m.ctime_nsec()
        ));
    }
    Some(stamp)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Offer {
    pub version: String,
    pub sha256: String,
}

impl Offer {
    pub fn parse(line: &str) -> Result<Self, Failure> {
        let (version, hash) = line.split_once(' ').ok_or(Failure::InvalidPackage)?;
        if version.len() > 64
            || !version.bytes().all(|b| b.is_ascii_digit() || b == b'.')
            || semver::Version::parse(version).is_err()
            || hash.len() != 64
            || !hash.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err(Failure::InvalidPackage);
        }
        Ok(Self {
            version: version.into(),
            sha256: hash.into(),
        })
    }
}

pub fn check(github: bool) -> Result<Option<Offer>, &'static str> {
    let output = Command::new(HELPER)
        .arg(if github { "--check-github" } else { "--check" })
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "deb-unconfigured")?;
    if !output.status.success() {
        return Err(message(output.status.code().unwrap_or_default()));
    }
    if output.stdout.is_empty() {
        return Ok(None);
    }
    let line = std::str::from_utf8(&output.stdout)
        .ok()
        .and_then(|line| line.strip_suffix('\n'))
        .ok_or("deb-identity")?;
    Offer::parse(line).map(Some).map_err(|_| "deb-identity")
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Stage {
    Checking,
    Downloading,
    Installing,
    Verifying,
}

pub fn install(
    offer: &Offer,
    stamp: &str,
    github: bool,
    progress: impl FnMut(Stage),
) -> Result<(), &'static str> {
    let mut command = Command::new("/usr/bin/pkexec");
    command.args(["--disable-internal-agent", HELPER, "--apt"]);
    run(command, offer, stamp, github, progress)
}

fn run(
    mut command: Command,
    offer: &Offer,
    stamp: &str,
    github: bool,
    mut progress: impl FnMut(Stage),
) -> Result<(), &'static str> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .map_err(|_| "deb-authorization")?;
    let route = if github { "github " } else { "" };
    let sent = writeln!(
        child.stdin.take().expect("piped stdin"),
        "{route}{} {} {stamp}",
        offer.version,
        offer.sha256
    );
    for line in BufReader::new(child.stdout.take().expect("piped stdout")).lines() {
        match line.as_deref() {
            Ok("checking") => progress(Stage::Checking),
            Ok("downloading") => progress(Stage::Downloading),
            Ok("installing") => progress(Stage::Installing),
            Ok("verifying") => progress(Stage::Verifying),
            Ok(_) => continue,
            Err(_) => break,
        }
    }
    let result = child.wait().map_err(|_| "deb-unknown")?;
    if result.success() && sent.is_ok() {
        Ok(())
    } else {
        Err(message(result.code().unwrap_or_default()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removing_or_replacing_any_setup_file_invalidates_the_offer_before_authorization() {
        let dir = tempfile::tempdir().unwrap();
        let files = ["source", "key", "pin"].map(|name| dir.path().join(name));
        let paths = files.each_ref().map(|file| file.to_str().unwrap());
        for file in &files {
            std::fs::write(file, "original").unwrap();
        }
        for file in &files {
            let saved = file_stamps(paths).unwrap();
            assert_eq!(file_stamps(paths), Some(saved.clone()));
            std::fs::rename(file, dir.path().join("old")).unwrap();
            assert_eq!(file_stamps(paths), None);
            std::fs::write(file, "replacement").unwrap();
            assert_ne!(file_stamps(paths).unwrap(), saved);
        }
    }

    #[test]
    fn only_a_stable_version_and_a_digest_can_cross_the_boundary() {
        for version in [
            "1",
            "1.0",
            "1.0.0-rc",
            "01.2.3",
            "-o",
            "1.0.1\n0.0.2",
            "../file",
        ] {
            assert!(Offer::parse(&format!("{version} {}", "a".repeat(64))).is_err());
        }
        for hash in [
            "a".repeat(63),
            "x".repeat(64),
            "../".repeat(22),
            "b".repeat(65),
        ] {
            assert!(Offer::parse(&format!("1.0.0 {hash}")).is_err());
        }
    }

    #[test]
    fn progress_and_failures_are_distinct_from_the_authorization_prompt() {
        let offer = Offer::parse(&format!("1.0.10 {}", "a".repeat(64))).unwrap();
        let mut stages = Vec::new();
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "read -r v sha stamp; test \"$v\" = 1.0.10 && test \"$stamp\" = expected || exit 1; printf '%s\\n' checking downloading installing verifying"]);
        run(command, &offer, "expected", false, |s| stages.push(s)).unwrap();
        use Stage::*;
        assert_eq!(stages, [Checking, Downloading, Installing, Verifying]);
        for (code, expected) in [
            (126, "deb-cancelled"),
            (127, "deb-authorization"),
            (77, "deb-unconfigured"),
            (78, "deb-held"),
            (79, "deb-changed"),
            (80, "deb-unknown"),
        ] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", &format!("exit {code}")]);
            assert_eq!(
                run(command, &offer, "expected", false, |_| panic!()),
                Err(expected)
            );
        }
    }
}
