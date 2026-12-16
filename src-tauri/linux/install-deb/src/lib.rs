//! Unprivileged end of the DEB handoff. The package and signature never appear
//! in the authorization dialog, a command line or a user-writable file.
use std::{
    io::{self, Write},
    process::{Command, Stdio},
};

// The helper and its caller ship together. pkexec reserves 126 and 127.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Failure {
    Install = 1,
    InvalidSignature = 65,
    InvalidPackage = 66,
    Dependencies = 67,
    Conflict = 68,
    Space = 69,
    Network = 70,
    Apt = 71,
    Missing = 72,
    Interrupted = 73,
    Permission = 74,
    Busy = 75,
    Dpkg = 76,
    Cancelled = 126,
    Authorization = 127,
}

pub const INVALID_SIGNATURE: &str = "deb-invalid";
pub const INVALID_PACKAGE: &str = "deb-identity";

// Decode the process status directly into the error sent to the UI.
fn message(code: i32) -> &'static str {
    use Failure::*;
    [
        (InvalidSignature, INVALID_SIGNATURE),
        (InvalidPackage, INVALID_PACKAGE),
        (Dependencies, "deb-dependencies"),
        (Conflict, "deb-conflict"),
        (Space, "deb-space"),
        (Network, "deb-network"),
        (Apt, "deb-apt"),
        (Missing, "deb-missing"),
        (Interrupted, "deb-interrupted"),
        (Permission, "deb-apt"),
        (Busy, "deb-busy"),
        (Dpkg, "deb-apt"),
        (Cancelled, "deb-cancelled"),
        (Authorization, "deb-authorization"),
    ]
    .into_iter()
    .find_map(|(reason, id)| (reason as i32 == code).then_some(id))
    .unwrap_or("deb-install")
}

impl From<io::Error> for Failure {
    fn from(err: io::Error) -> Self {
        eprintln!("Ummka DEB installer I/O error: {err}");
        if err.kind() == io::ErrorKind::StorageFull {
            Self::Space
        } else {
            Self::Install
        }
    }
}

pub fn install(version: &str, signature: &str, bytes: &[u8]) -> Result<(), &'static str> {
    let mut command = Command::new("/usr/bin/pkexec");
    command.args([
        "--disable-internal-agent",
        "/usr/lib/Ummka/ummka-install-deb",
    ]);
    run(command, version, signature, bytes)
}

fn run(
    mut command: Command,
    version: &str,
    signature: &str,
    bytes: &[u8],
) -> Result<(), &'static str> {
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|err| {
            eprintln!("Cannot start DEB installer: {err}");
            "deb-authorization"
        })?;
    let sent = send(
        child.stdin.take().expect("piped stdin"),
        version,
        signature,
        bytes,
    );
    // A dismissed prompt closes the pipe before the package has been sent.
    // Always reap pkexec and prefer its exit status over a broken pipe.
    let status = child.wait().map_err(|err| {
        eprintln!("Cannot wait for DEB installer: {err}");
        "deb-install"
    })?;
    if status.success() && sent.is_ok() {
        return Ok(());
    }
    if status.success() || status.code().is_none() {
        eprintln!("DEB installer failed ({status}, transfer: {sent:?})");
    }
    Err(message(status.code().unwrap_or_default()))
}

fn send(mut input: impl Write, version: &str, signature: &str, bytes: &[u8]) -> io::Result<()> {
    writeln!(input, "{version} {signature}")?;
    input.write_all(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_the_installers_result_even_if_authorization_closed_the_pipe() {
        for (code, expected) in [
            (126, "deb-cancelled"),
            (127, "deb-authorization"),
            (65, "deb-invalid"),
            (66, "deb-identity"),
            (67, "deb-dependencies"),
            (68, "deb-conflict"),
            (69, "deb-space"),
            (70, "deb-network"),
            (71, "deb-apt"),
            (72, "deb-missing"),
            (73, "deb-interrupted"),
            (74, "deb-apt"),
            (75, "deb-busy"),
            (76, "deb-apt"),
            (100, "deb-install"),
        ] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", &format!("exit {code}")]);
            assert_eq!(
                run(command, "1.0.0", "sig", &vec![0; 2_000_000]),
                Err(expected)
            );
        }
        assert_eq!(
            run(Command::new("/missing/pkexec"), "1.0.0", "sig", &[]),
            Err("deb-authorization")
        );
    }

    #[test]
    fn sends_one_header_and_the_exact_archive() {
        let mut data = Vec::new();
        send(&mut data, "1.0.0", "sig==", b"\0\n\xff").unwrap();
        assert_eq!(data, b"1.0.0 sig==\n\0\n\xff");
        assert_eq!(
            run(Command::new("/bin/cat"), "1.0.0", "sig", b"test"),
            Ok(())
        );
    }
}
