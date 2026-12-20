use super::*;
use std::{
    fs,
    io::{Seek, Write},
};

const KEY: &str = include_str!("../../../src/app_updates/fixture/public.key");
const SIGNATURE: &str = include_str!("../../../src/app_updates/fixture/update.tar.gz.sig");
const ARCHIVE: &[u8] = include_bytes!("../../../src/app_updates/fixture/update.tar.gz");

#[test]
fn rechecks_the_file_after_the_handoff() {
    let mut file = tempfile::tempfile().unwrap();
    file.write_all(ARCHIVE).unwrap();
    verify(&mut file, KEY, SIGNATURE, "9.0.0").unwrap();
    assert!(matches!(
        verify(&mut file, KEY, SIGNATURE, "9.0.1"),
        Err(Failure::InvalidPackage)
    ));
    let release: serde_json::Value =
        serde_json::from_str(include_str!("../../../tauri.conf.json")).unwrap();
    let release_key = release["plugins"]["updater"]["pubkey"].as_str().unwrap();
    assert!(matches!(
        verify(&mut file, release_key, SIGNATURE, "9.0.0"),
        Err(Failure::InvalidSignature)
    ));

    file.rewind().unwrap();
    file.write_all(&[ARCHIVE[0] ^ 1]).unwrap();
    assert!(matches!(
        verify(&mut file, KEY, SIGNATURE, "9.0.0"),
        Err(Failure::InvalidSignature)
    ));
}

#[test]
fn checks_debian_name_version_and_architecture() {
    let dir = tempfile::tempdir().unwrap();
    let package = dir.path().join("package");
    fs::create_dir_all(package.join("DEBIAN")).unwrap();
    fs::set_permissions(package.join("DEBIAN"), Permissions::from_mode(0o755)).unwrap();
    let deb = dir.path().join("fixture.deb");
    for (name, arch) in [("other", "amd64"), ("ummka", "arm64"), ("ummka", "amd64")] {
        let control = format!(
            "Package: {name}\nArchitecture: {arch}\nVersion: 1.0.0\n\
             Maintainer: Test <test@example.org>\nDescription: Test\n"
        );
        fs::write(package.join("DEBIAN/control"), control).unwrap();
        assert!(
            Command::new("/usr/bin/dpkg-deb")
                .args(["-b", "--root-owner-group"])
                .arg(&package)
                .arg(&deb)
                .status()
                .unwrap()
                .success()
        );
        assert!(check_package(&deb, "2.0.0").is_err());
        assert_eq!(
            check_package(&deb, "1.0.0").is_ok(),
            name == "ummka" && arch == "amd64"
        );
    }
}

#[test]
fn the_dpkg_list_must_include_the_exact_protected_archive_path() {
    let dir = tempfile::tempdir().unwrap();
    let deb = dir.path().join("protected");
    File::create(&deb).unwrap();
    let archive = dir.path().join("ummka_1.2.3_amd64.deb");
    let other = dir.path().join("other.deb");
    symlink(&deb, &archive).unwrap();
    symlink(&deb, &other).unwrap();
    for (listed, expected) in [(&other, false), (&archive, true)] {
        let input = dir.path().join("packages");
        fs::write(
            &input,
            format!("/path/to/dependency.deb\n{}\n", listed.display()),
        )
        .unwrap();
        let result = system_command("/bin/sh")
            .arg("-c")
            .arg(
                CHECK_ARCHIVE
                    .strip_prefix("DPkg::Pre-Install-Pkgs::=")
                    .unwrap(),
            )
            .env("UMMKA_DEB", &deb)
            .env("UMMKA_ARCHIVE", &archive)
            .stdin(File::open(&input).unwrap())
            .output()
            .unwrap();
        assert_eq!(result.status.success(), expected);
        if !expected {
            assert_eq!(
                read_apt_errors(&result.stderr[..]).unwrap(),
                Failure::InvalidPackage
            );
        }
    }
}

#[test]
fn distinguishes_lock_contention_from_other_apt_errors() {
    assert_eq!(
        apt_reason("E: Could not get lock /var/lib/dpkg/lock-frontend. It is held by process 1"),
        Failure::Busy
    );
    assert_eq!(
        apt_reason("E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend)"),
        Failure::Busy
    );
    assert_eq!(
        apt_reason("E: Unable to correct problems, you have held broken packages."),
        Failure::Dependencies
    );
    assert_eq!(
        apt_reason("E: Could not open lock file /var/lib/dpkg/lock-frontend"),
        Failure::Apt
    );
}

#[test]
fn reports_only_actionable_apt_reasons() {
    for (stderr, reason) in [
        (
            "E: You don't have enough free space in /var/cache/apt/archives/.",
            Failure::Space,
        ),
        (
            "E: Failed to fetch file ... No space left on device",
            Failure::Space,
        ),
        (
            "E: Packages need to be removed but remove is disabled.",
            Failure::Conflict,
        ),
        (
            "E: Packages were downgraded and -y was used without --allow-downgrades.",
            Failure::Conflict,
        ),
        (
            "E: Unmet dependencies. Try 'apt --fix-broken install'",
            Failure::Dependencies,
        ),
        (
            "E: Failed to fetch https://example.test/pkg  Temporary failure resolving host",
            Failure::Network,
        ),
        (
            "E: Sub-process /usr/bin/dpkg returned an error code (1)",
            Failure::Dpkg,
        ),
        (
            "E: Could not open lock file /var/lib/dpkg/lock (13: Permission denied)",
            Failure::Permission,
        ),
        (
            "E: Failed to fetch https://example.test/pkg  404  Not Found [IP: 127.0.0.1 80]",
            Failure::Missing,
        ),
        (
            "E: Failed to fetch https://example.test/404  Hash Sum mismatch",
            Failure::InvalidSignature,
        ),
        (
            "E: dpkg was interrupted, you must manually run 'sudo dpkg --configure -a' to correct the problem.",
            Failure::Interrupted,
        ),
        ("W: a package was removed", Failure::Apt),
    ] {
        assert_eq!(apt_reason(stderr), reason);
    }
    assert_eq!(
        Failure::from(io::Error::from(io::ErrorKind::StorageFull)),
        Failure::Space
    );
}

#[test]
fn reads_the_specific_apt_error_after_verbose_output_and_before_the_summary() {
    let mut output = vec![b'x'; 100_000];
    output.extend_from_slice(b"\nE: Failed to fetch https://example.test/pkg  404  Not Found\nE: Unable to fetch some archives");
    assert_eq!(
        read_apt_errors(output.as_slice()).unwrap(),
        Failure::Missing
    );
    assert_eq!(
        read_apt_errors(&b"E: dpkg was interrupted"[..]).unwrap(),
        Failure::Interrupted
    );
}

#[test]
fn reserve_is_only_for_an_isolated_failure_of_the_expected_resource() {
    let url = "https://example.test/apt/pool/main/ummka_1.2.3_amd64.deb";
    let failed = format!("E: Failed to fetch {url}  503  Service Unavailable\n");
    let reason =
        |s: &str| fetch_errors(s.as_bytes(), Some((url, Failure::ArchiveUnavailable))).unwrap();
    assert_eq!(reason(&failed), Failure::ArchiveUnavailable);
    for other in [
        failed.replace("ummka_", "dependency_"),
        failed.replace("1.2.3", "1.2.4"),
        failed.replace(
            "503  Service Unavailable",
            "Certificate verification failed",
        ),
        failed.replace("503  Service Unavailable", "Hash Sum mismatch"),
        format!("{failed}E: The repository is not signed.\n"),
        format!("{failed}E: Failed to fetch https://other.test/library  503  Unavailable\n"),
        format!("E: Could not get lock /var/cache/apt/archives/lock\n{failed}"),
    ] {
        assert_ne!(reason(&other), Failure::ArchiveUnavailable);
    }
}
