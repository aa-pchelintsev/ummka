use super::*;

#[test]
fn apt_receives_the_local_package_as_one_argument() {
    let path = Path::new("/home/test user/Ummka (update).deb");
    let command = deb_installer(path);
    assert_eq!(command.get_program(), "/usr/bin/pkexec");
    assert_eq!(
        command.get_args().collect::<Vec<_>>(),
        [
            "--disable-internal-agent",
            "/usr/bin/apt-get",
            "-y",
            "--no-remove",
            "--no-allow-downgrades",
            "-o",
            "DPkg::Lock::Timeout=10",
            "install",
            "--",
            "/home/test user/Ummka (update).deb",
        ]
    );
}

#[test]
fn only_a_successful_installer_exit_completes_the_update() {
    for code in [0, 100, 126, 127] {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", &format!("exit {code}")]);
        assert_eq!(run_installer(command).is_ok(), code == 0);
    }
    assert!(run_installer(Command::new("/missing/pkexec")).is_err());
}
