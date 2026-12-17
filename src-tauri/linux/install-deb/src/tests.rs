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
    let archive = Path::new("/var/tmp/cache dir/ummka_1_amd64.deb");
    let command = apt(path, archive);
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
            "-o",
            "Dir::Cache::archives=/var/tmp/cache dir",
            "-o",
            CHECK_ARCHIVE,
            "install",
            "--",
            "/var/tmp/with spaces/ummka.deb"
        ]
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn reports_disk_full_during_dpkg_unpack() {
    assert_apt_transaction(
        r#"mkdir -p /tmp/pkg/limited
           dd if=/dev/zero of=/tmp/pkg/limited/data bs=1M count=2 status=none
           build 1.0.0
           exec "$@""#,
        Err(Failure::Space),
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn refuses_downgrades_even_with_system_force_yes() {
    assert_apt_transaction(
        r#"build 2.0.0
           dpkg -i "$deb"
           echo 'APT::Get::Force-Yes "true";' > /etc/apt/apt.conf.d/99probe
           build 1.0.0
           exec "$@""#,
        Err(Failure::Conflict),
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn installs_the_protected_file_even_with_a_matching_cached_archive() {
    assert_apt_transaction(
        r#"mkdir -p /tmp/pkg/usr/share/ummka-probe
           marker=/usr/share/ummka-probe/source
           cached=/var/cache/apt/archives/ummka_1.0.0_amd64.deb
           echo cache > "/tmp/pkg$marker"
           build 1.0.0
           mv "$deb" "$cached"
           echo local > "/tmp/pkg$marker"
           build 1.0.0
           test "$(stat -c %s "$deb")" = "$(stat -c %s "$cached")"
           echo 'DPkg::Pre-Install-Pkgs { "cat > /tmp/dpkg-input"; };' > /etc/apt/apt.conf.d/99probe
           "$@"
           cmp "/tmp/pkg$marker" "$marker" >&2
           test "$(cat /tmp/dpkg-input)" = "$UMMKA_ARCHIVE"
           test "$UMMKA_ARCHIVE" -ef "$deb""#,
        Ok(()),
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn keeps_dependency_downloads_sandboxed_and_prefers_the_verified_deb() {
    assert_apt_transaction(
        include_str!("../../../../scripts/check-linux-deb-repository.sh"),
        Ok(()),
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn rejects_a_replaced_archive_before_unpacking() {
    assert_apt_transaction(
        r#"build 1.0.0
           rm "$UMMKA_ARCHIVE"
           cp "$deb" "$UMMKA_ARCHIVE"
           result=0
           "$@" || result=$?
           test ! -e /var/lib/dpkg/info/ummka.list
           exit "$result""#,
        Err(Failure::InvalidPackage),
    );
}

#[test]
#[ignore = "runs a real APT transaction in Docker"]
fn rejects_a_path_missing_from_the_dpkg_list_even_when_the_link_is_intact() {
    assert_apt_transaction(
        r#"build 1.0.0
           export UMMKA_ARCHIVE="$UMMKA_ARCHIVE.other"
           ln -s "$deb" "$UMMKA_ARCHIVE"
           test "$UMMKA_ARCHIVE" -ef "$deb"
           exec "$@""#,
        Err(Failure::InvalidPackage),
    );
}

// Run the installer's actual arguments against a private dpkg database.
fn assert_apt_transaction(transaction: &str, expected: Result<(), Failure>) {
    let deb = Path::new("/var/tmp/ummka-test/ummka.deb");
    let cache = tempfile::tempdir_in("/tmp").unwrap();
    let archive = prepare_archive(deb, cache.path(), "1.0.0").unwrap();
    let command = apt(deb, &archive);
    // Recreate the actual mode and symlink as root inside the disposable container.
    let mode = fs::metadata(cache.path()).unwrap().permissions().mode() & 0o777;
    let target = fs::read_link(&archive).unwrap();
    let script = format!(
        r#"
        deb=$UMMKA_DEB
        mkdir -m 700 "$(dirname "$deb")"
        mkdir -m {mode:o} "$(dirname "$UMMKA_ARCHIVE")"
        ln -s "$1" "$UMMKA_ARCHIVE"
        shift
        mkdir -p /tmp/pkg/DEBIAN
        build() {{
            printf '%s\n' "Package: ${{2-ummka}}" "Version: $1" 'Architecture: amd64' \
                'Maintainer: Test <test@example.org>' 'Description: Test' > /tmp/pkg/DEBIAN/control
            if [ -n "${{3-}}" ]; then echo "$3" >> /tmp/pkg/DEBIAN/control; fi
            dpkg-deb -Znone -b /tmp/pkg "$deb"
            chmod 600 "$deb"
        }}
        {transaction}
    "#
    );
    for image in ["ubuntu:24.04", "ubuntu:26.04"] {
        let mut docker = Command::new("docker");
        docker.args(["run", "--rm", "--network=none", "--tmpfs=/limited:size=1m"]);
        for (name, value) in command.get_envs() {
            docker.env(name, value.unwrap()).arg("--env").arg(name);
        }
        let output = docker
            .args([image, "timeout", "45", "sh", "-ec", &script, "probe"])
            .arg(&target)
            .arg(command.get_program())
            .args(command.get_args())
            .stdout(Stdio::null())
            .output()
            .unwrap();
        let actual = match output.status.code() {
            Some(0) => Ok(()),
            Some(100) => Err(read_apt_errors(&output.stderr[..]).unwrap()),
            code => panic!(
                "{image} exited with {code:?}: {}",
                String::from_utf8_lossy(&output.stderr)
            ),
        };
        assert_eq!(
            actual,
            expected,
            "{image}: {}",
            String::from_utf8_lossy(&output.stderr)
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
