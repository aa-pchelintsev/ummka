use super::*;
use std::{fs, time::Duration};

#[test]
fn plasma_launches_discover_instead_of_the_default_archive_manager() {
    // GIO caches desktop entries and XDG paths for the life of the process.
    for (desktop, discover, expected) in [
        ("KDE", true, Some("discover")),
        ("other:kde", true, Some("discover")),
        ("KDE", false, None),
        ("GNOME", true, Some("ark")),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        let apps = home.join("applications");
        fs::create_dir(&apps).unwrap();
        std::os::unix::fs::symlink("/usr/share/mime", home.join("mime")).unwrap();
        for name in ["ark", "discover"] {
            if name == "discover" && !discover {
                continue;
            }
            // Record the exact file argument without launching a real installer.
            fs::write(
                apps.join(format!("org.kde.{name}.desktop")),
                format!(
                    "[Desktop Entry]\nType=Application\nName={name}\n\
                     MimeType=application/vnd.debian.binary-package;\n\
                     Exec=/usr/bin/ln -s %f \"{}/{name}\"\n",
                    home.display()
                ),
            )
            .unwrap();
        }
        fs::write(
            home.join("mimeapps.list"),
            "[Default Applications]\napplication/vnd.debian.binary-package=org.kde.ark.desktop;\n",
        )
        .unwrap();
        let deb = home.join("Ummka update.deb");
        fs::write(&deb, b"!<arch>\n").unwrap();
        let mut child = Command::new(std::env::current_exe().unwrap());
        child.env_clear();
        if expected.is_none() {
            child.env("UMMKA_TEST_NO_INSTALLER", "1");
        }
        let status = child
            .args([
                "--ignored",
                "--exact",
                "app_updates::linux::installer_tests::open_test_deb",
            ])
            .env("HOME", home)
            .env("XDG_CURRENT_DESKTOP", desktop)
            .env("XDG_DATA_HOME", home)
            .env("XDG_DATA_DIRS", home)
            .env("XDG_CONFIG_HOME", home)
            .env("XDG_CONFIG_DIRS", home)
            .env("UMMKA_TEST_DEB", &deb)
            .status()
            .unwrap();
        assert!(status.success(), "{desktop}, discover={discover}");
        if let Some(handler) = expected {
            let link = home.join(handler);
            for _ in 0..200 {
                if link.is_symlink() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            assert_eq!(fs::read_link(&link).ok().as_ref(), Some(&deb), "{link:?}");
        }
        if expected != Some("ark") {
            assert!(!home.join("ark").is_symlink());
        }
    }
}

#[test]
#[ignore = "launched with isolated GIO settings by the parent test"]
fn open_test_deb() {
    let deb = PathBuf::from(std::env::var_os("UMMKA_TEST_DEB").unwrap());

    let default_handler = || {
        gio::AppInfo::default_for_type("application/vnd.debian.binary-package", false)
            .unwrap()
            .id()
            .unwrap()
    };
    assert_eq!(default_handler(), "org.kde.ark.desktop");
    let result = launch_installer(&deb);
    if std::env::var_os("UMMKA_TEST_NO_INSTALLER").is_some() {
        assert!(result.is_err());
    } else {
        result.unwrap();
    }
    assert_eq!(default_handler(), "org.kde.ark.desktop");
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

fn offer() -> AptOffer {
    AptOffer {
        package: apt::Offer::parse(&format!("1.0.10 {}", "a".repeat(64))).unwrap(),
        setup: "test".into(),
    }
}

#[test]
fn the_same_version_cannot_silently_change_bytes_between_checks() {
    let mut slot = Some(offer());
    let mut changed = offer();
    changed.package.sha256 = "b".repeat(64);
    assert_eq!(
        remember_offer(&mut slot, Ok(Some(changed))),
        Err(INVALID_PACKAGE.into())
    );
    assert!(slot.is_none());
}

#[test]
fn an_automatic_check_preserves_recovery_but_invalid_metadata_stops_it() {
    let mut slot = Some(offer());
    for code in [
        "deb-cancelled",
        "deb-authorization",
        "deb-busy",
        "deb-space",
    ] {
        assert_eq!(
            finish_apt_install(&mut slot, Err(code), Ok(None)),
            Err(code.into())
        );
        assert!(remember_offer(&mut slot, Err("deb-network")).is_err());
        assert_eq!(slot, Some(offer()));
    }
    assert!(remember_offer(&mut slot, Err(INVALID_SIGNATURE)).is_err());
    assert!(slot.is_none());
}

#[test]
fn unsafe_source_permissions_invalidate_an_earlier_offer() {
    let mut slot = Some(offer());
    assert!(remember_offer(&mut slot, Err("deb-permissions")).is_err());
    assert!(slot.is_none());
    slot = Some(offer());
    assert_eq!(
        finish_apt_install(&mut slot, Err("deb-permissions"), Ok(None)),
        Err("deb-permissions".into())
    );
    assert!(slot.is_none());
}

#[test]
fn only_the_installed_version_can_turn_an_operation_into_a_restart() {
    let mut slot = Some(offer());
    assert_eq!(
        finish_apt_install(&mut slot, Ok(()), Ok(None)),
        Err("deb-unknown".into())
    );
    assert!(slot.is_none());
    slot = Some(offer());
    assert_eq!(
        finish_apt_install(&mut slot, Err("deb-busy"), Ok(Some("1.0.11".into()))),
        Ok("1.0.11".into())
    );
    assert!(slot.is_none());
}

#[test]
fn reserve_transport_needs_the_same_configuration_and_a_failed_request() {
    let mut state = AptState::default();
    let setup = Some("original".into());
    assert_eq!(state.authorize(true, &None), Err("deb-changed"));
    assert_eq!(state.authorize(true, &setup), Err("deb-changed"));
    state.alternate = setup.clone();
    assert_eq!(state.authorize(true, &setup), Ok(()));
    assert_eq!(
        state.authorize(true, &Some("changed".into())),
        Err("deb-changed")
    );
    assert_eq!(state.authorize(true, &None), Err("deb-changed"));
    assert_eq!(state.authorize(false, &setup), Ok(()));
    let mut slot = Some(offer());
    assert!(remember_offer(&mut slot, Err("deb-index-offline")).is_err());
    assert_eq!(slot, Some(offer()));
}

#[test]
fn conflicting_github_digest_blocks_retries_until_apt_confirms_the_original() {
    let mut state = AptState::default();
    let setup = Some(offer().setup);
    let primary = |state: &mut AptState, result| state.checked(false, setup.clone(), result);
    primary(&mut state, Ok(Some(offer()))).unwrap();
    assert!(primary(&mut state, Err("deb-index-offline")).is_err());
    state.authorize(true, &setup).unwrap();
    let mut other = offer();
    other.package.sha256 = "b".repeat(64);
    assert_eq!(
        state.checked(true, setup.clone(), Ok(Some(other.clone()))),
        Err(INVALID_PACKAGE.into())
    );
    for check in [
        Err("deb-index-offline"),
        Ok(Some(other)),
        Err("deb-index-offline"),
    ] {
        assert_eq!(state.authorize(true, &setup), Err("deb-changed"));
        assert_eq!(primary(&mut state, check), Err(INVALID_PACKAGE.into()));
        assert!(state.offer.is_none());
        assert_eq!(state.pinned, Some(offer()));
    }
    primary(&mut state, Ok(Some(offer()))).unwrap();
    assert_eq!(state.authorize(true, &setup), Err("deb-changed"));
    assert!(primary(&mut state, Err("deb-index-offline")).is_err());
    state.authorize(true, &setup).unwrap();
    state.checked(true, setup, Ok(Some(offer()))).unwrap();
}

#[test]
fn report_new_apt_errors_without_rearming_github_after_a_trust_failure() {
    for reason in [INVALID_SIGNATURE, INVALID_PACKAGE] {
        let setup = Some(offer().setup);
        let mut state = AptState::default();
        state.reject_untrusted(reason);
        for fresh in [
            "deb-permissions",
            "deb-unconfigured",
            "deb-held",
            "deb-busy",
        ] {
            assert_eq!(
                state.checked(false, setup.clone(), Err(fresh)),
                Err(fresh.into())
            );
            assert_eq!(state.authorize(true, &setup), Err("deb-changed"));
        }
        assert_eq!(
            state.checked(false, setup.clone(), Err("deb-index-offline")),
            Err(reason.into())
        );
        assert_eq!(state.authorize(true, &setup), Err("deb-changed"));
        state
            .checked(false, setup.clone(), Ok(Some(offer())))
            .unwrap();
        assert!(
            state
                .checked(false, setup.clone(), Err("deb-index-offline"))
                .is_err()
        );
        assert_eq!(state.authorize(true, &setup), Ok(()));
    }
}
