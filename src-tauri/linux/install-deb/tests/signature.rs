use std::{fs::File, io::Write};
use ummka_install_deb::{Failure, signature::verify};

const KEY: &str = include_str!("../../../src/app_updates/fixture/public.key");
const SIGNATURE: &str = include_str!("../../../src/app_updates/fixture/update.tar.gz.sig");
const ARCHIVE: &[u8] = include_bytes!("../../../src/app_updates/fixture/update.tar.gz");

fn archive(bytes: &[u8]) -> File {
    let mut file = tempfile::tempfile().unwrap();
    file.write_all(bytes).unwrap();
    file
}

#[test]
fn accepts_the_signed_archive_for_its_release() {
    verify(&mut archive(ARCHIVE), KEY, SIGNATURE, "9.0.0").unwrap();
}

#[test]
fn rejects_a_modified_archive() {
    let mut bytes = ARCHIVE.to_vec();
    bytes[0] ^= 1;
    assert_eq!(
        verify(&mut archive(&bytes), KEY, SIGNATURE, "9.0.0"),
        Err(Failure::InvalidSignature)
    );
}

#[test]
fn rejects_a_malformed_signature() {
    for signature in ["invalid!", "YWJj"] {
        assert_eq!(
            verify(&mut archive(ARCHIVE), KEY, signature, "9.0.0"),
            Err(Failure::InvalidSignature)
        );
    }
}

#[test]
fn rejects_an_authentic_signature_for_another_version() {
    assert_eq!(
        verify(&mut archive(ARCHIVE), KEY, SIGNATURE, "9.0.1"),
        Err(Failure::InvalidPackage)
    );
}
