//! Unprivileged DEB client. Only the route, version, digest and setup stamp cross into pkexec.
use std::io;

pub mod apt;
pub mod signature;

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
    Unconfigured = 77,
    Held = 78,
    Changed = 79,
    Unknown = 80,
    UnsafePermissions = 81,
    IndexUnavailable = 82,
    ArchiveUnavailable = 83,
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
        (Unconfigured, "deb-unconfigured"),
        (Held, "deb-held"),
        (Changed, "deb-changed"),
        (Unknown, "deb-unknown"),
        (UnsafePermissions, "deb-permissions"),
        (IndexUnavailable, "deb-index-offline"),
        (ArchiveUnavailable, "deb-archive-offline"),
        (Cancelled, "deb-cancelled"),
        (Authorization, "deb-authorization"),
    ]
    .into_iter()
    .find_map(|(reason, id)| (reason as i32 == code).then_some(id))
    .unwrap_or("deb-apt")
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_installer_and_pkexec_exit_codes() {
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
            (77, "deb-unconfigured"),
            (78, "deb-held"),
            (79, "deb-changed"),
            (80, "deb-unknown"),
            (81, "deb-permissions"),
            (82, "deb-index-offline"),
            (83, "deb-archive-offline"),
            (1, "deb-apt"),
            (100, "deb-apt"),
        ] {
            assert_eq!(message(code), expected);
        }
    }
}
