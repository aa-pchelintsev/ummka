use super::*;
use std::sync::Arc;

#[test]
fn retry_keeps_the_verified_download_except_after_a_failed_verification() {
    let bytes = Arc::new(vec![1, 2, 3]);
    let mut archive = Some(bytes.clone());
    for code in ["deb-cancelled", "deb-authorization", "deb-busy", "deb-apt"] {
        assert_eq!(
            finish_deb_install(Err(code), &mut archive),
            Err(code.into())
        );
        assert!(Arc::ptr_eq(archive.as_ref().unwrap(), &bytes));
    }
    for code in ["deb-invalid", "deb-identity"] {
        let mut archive = Some(bytes.clone());
        assert_eq!(
            finish_deb_install(Err(code), &mut archive),
            Err(code.into())
        );
        assert!(archive.is_none());
    }
}

#[test]
fn signature_errors_omit_the_downloaded_data() {
    use tauri_plugin_updater::Error;
    assert_eq!(
        download_error(Error::SignatureUtf8("private".into())),
        "deb-invalid"
    );
    assert_eq!(download_error(Error::MissingSignedVersion), "deb-identity");
    assert_eq!(
        download_error(Error::SignedVersionMismatch {
            signed: "1".into(),
            announced: "2".into(),
        }),
        "deb-identity"
    );
}

#[test]
fn retry_checks_the_lock_and_not_the_presence_of_the_file() {
    let lock = tempfile::NamedTempFile::new().unwrap();
    let other = tempfile::NamedTempFile::new().unwrap();
    let files = [lock.path().to_str().unwrap()];
    assert_eq!(locks_busy(&files), Some(false));
    lock.as_file().lock().unwrap();
    assert_eq!(locks_busy(&files), Some(true));
    assert_eq!(locks_busy(&[other.path().to_str().unwrap()]), Some(false));
    lock.as_file().unlock().unwrap();
    assert_eq!(locks_busy(&files), Some(false));
    assert_eq!(locks_busy(&["/missing/apt-lock"]), None);
}
