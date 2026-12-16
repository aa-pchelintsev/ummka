use super::*;
use std::{fs, io::Write};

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
fn rejects_bad_input_and_cleans_up_even_when_the_signature_is_valid_for_another_format() {
    let dir = tempfile::tempdir().unwrap();
    for (input, expected) in [
        (vec![b'x'; 4097], Failure::InvalidPackage),
        (b"9.0.0 malformed\n".to_vec(), Failure::InvalidSignature),
        (
            format!("9.0.0 {SIGNATURE}\nchanged").into_bytes(),
            Failure::InvalidSignature,
        ),
        (
            [format!("9.0.0 {SIGNATURE}\n").as_bytes(), ARCHIVE].concat(),
            Failure::InvalidPackage,
        ),
    ] {
        assert_eq!(install(input.as_slice(), dir.path(), KEY), Err(expected));
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }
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
fn apt_only_receives_the_protected_local_package_and_fixed_options() {
    let path = Path::new("/var/tmp/with spaces/ummka.deb");
    let command = apt(path);
    assert_eq!(command.get_program(), "/usr/bin/apt-get");
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            "-y",
            "--no-remove",
            "--no-allow-downgrades",
            "-o",
            "APT::Get::Force-Yes=false",
            "-o",
            "DPkg::Use-Pty=0",
            "-o",
            "DPkg::Lock::Timeout=10",
            "install",
            "--",
            "/var/tmp/with spaces/ummka.deb"
        ]
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn reports_disk_full_during_dpkg_unpack() {
    assert_apt_failure(
        "mkdir -p /tmp/pkg/limited
         dd if=/dev/zero of=/tmp/pkg/limited/data bs=1M count=2 status=none",
        Failure::Space,
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn refuses_downgrades_even_with_system_force_yes() {
    assert_apt_failure(
        r#"build 2
           dpkg -i /tmp/probe.deb
           echo 'APT::Get::Force-Yes "true";' > /etc/apt/apt.conf.d/99probe"#,
        Failure::Conflict,
    );
}

// Run the installer's actual arguments against a private dpkg database.
fn assert_apt_failure(setup: &str, expected: Failure) {
    let command = apt(Path::new("/tmp/probe.deb"));
    let script = format!(
        r#"
        mkdir -p /tmp/pkg/DEBIAN
        build() {{
            printf '%s\n' 'Package: ummka-probe' "Version: $1" 'Architecture: all' \
                'Maintainer: Test <test@example.org>' 'Description: Test' > /tmp/pkg/DEBIAN/control
            dpkg-deb -b /tmp/pkg /tmp/probe.deb
        }}
        {setup}
        build 1
        exec "$@"
    "#
    );
    for image in ["ubuntu:24.04", "ubuntu:26.04"] {
        let output = Command::new("docker")
            .args(["run", "--rm", "--network=none", "--tmpfs=/limited:size=1m"])
            .args([image, "sh", "-ec", &script, "probe"])
            .arg(command.get_program())
            .args(command.get_args())
            .stdout(Stdio::null())
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(100), "{image}");
        assert_eq!(
            read_apt_errors(&output.stderr[..]).unwrap(),
            expected,
            "{image}"
        );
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
            Failure::Apt,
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
