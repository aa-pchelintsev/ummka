//! Verify a signed Ummka release before adding it to the APT index.
use std::io;

pub mod signature;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum Failure {
    Install = 1,
    InvalidSignature = 65,
    InvalidPackage = 66,
    Space = 69,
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
