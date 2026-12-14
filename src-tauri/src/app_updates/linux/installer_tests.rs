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
