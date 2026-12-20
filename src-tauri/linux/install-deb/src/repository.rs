//! No paths, APT options, URLs, signatures or package bytes come from the GUI.
use super::*;
use semver::Version;
use std::os::unix::fs::MetadataExt;
use ummka_install_deb::apt::{KEY, Offer, PIN, SOURCE, setup_stamp};

struct Package {
    offer: Offer,
    signature: String,
    uri: String,
}

fn trusted_file(name: &str) -> Result<(), Failure> {
    for entry in Path::new(name).ancestors() {
        let metadata = fs::symlink_metadata(entry).map_err(|e| match e.kind() {
            io::ErrorKind::NotFound => Failure::Unconfigured,
            io::ErrorKind::PermissionDenied => Failure::UnsafePermissions,
            _ => Failure::Permission,
        })?;
        if metadata.is_symlink() || (entry == Path::new(name) && !metadata.is_file()) {
            return Err(Failure::InvalidPackage);
        }
        if metadata.uid() != 0
            || metadata.mode() & 0o022 != 0
            || (metadata.is_file() && metadata.mode() & 0o004 == 0)
        {
            return Err(Failure::UnsafePermissions);
        }
    }
    Ok(())
}

fn source(require_checksum: bool) -> Result<String, Failure> {
    for name in [SOURCE, KEY, PIN] {
        trusted_file(name)?;
    }
    // Only the explicit opt-in files are supported. Reject extra stanzas,
    // extra options (including Trusted) and any other signing key path.
    let read = |file: &str| {
        fs::read_to_string(file).map_err(|e| match e.kind() {
            io::ErrorKind::InvalidData => Failure::InvalidPackage,
            io::ErrorKind::PermissionDenied => Failure::UnsafePermissions,
            _ => Failure::from(e),
        })
    };
    let file = read(SOURCE)?;
    let url = file
        .lines()
        .nth(1)
        .and_then(|l| l.strip_prefix("URIs: "))
        .ok_or(Failure::InvalidPackage)?;
    let host = url
        .strip_prefix("https://")
        .and_then(|suffix| suffix.split('/').next())
        .filter(|host| {
            !host.is_empty()
                && host
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                && !host.starts_with('.')
                && !host.ends_with('.')
                && url.ends_with("/apt")
                && !url.contains("..")
                && url[8..]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"./-_".contains(&b))
        });
    #[cfg(test)]
    let host = host.or_else(|| (url == "http://127.0.0.1:17829/apt").then_some("127.0.0.1"));
    let host = host.ok_or(Failure::InvalidPackage)?;
    let expected = format!(
        "Types: deb\nURIs: {url}\nSuites: stable\nComponents: main\nArchitectures: amd64\nSigned-By: {KEY}\n"
    );
    let pin = format!(
        "Package: ummka:amd64\nPin: origin \"{host}\"\nPin-Priority: 500\n\nPackage: ummka:amd64\nPin: version *\nPin-Priority: -1\n\nPackage: *\nPin: origin \"{host}\"\nPin-Priority: -1\n"
    );
    let extra = file
        .strip_prefix(&expected)
        .ok_or(Failure::InvalidPackage)?;
    if read(PIN)? != pin {
        return Err(Failure::InvalidPackage);
    }
    // Without a live InRelease, APT cannot detect a damaged keyring. Bind the
    // file to the reviewed checksum in the root-owned source. Older setups
    // still support normal installation with a freshly authenticated index.
    if fs::metadata(KEY)?.len() == 0 {
        return Err(Failure::InvalidSignature);
    }
    if extra.is_empty() {
        if require_checksum {
            return Err(Failure::Unconfigured);
        }
    } else {
        let digest = extra
            .strip_prefix("X-Ummka-Key-SHA256: ")
            .and_then(|line| line.strip_suffix('\n'))
            .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .ok_or(Failure::InvalidPackage)?;
        let actual = output(system_command("/usr/bin/sha256sum").arg(KEY))?;
        if actual.split_whitespace().next() != Some(digest) {
            return Err(Failure::InvalidSignature);
        }
    }
    Ok(url.into())
}

fn output(command: &mut Command) -> Result<String, Failure> {
    let output = command.output()?;
    if !output.status.success() {
        return Err(read_apt_errors(&output.stderr[..])?);
    }
    String::from_utf8(output.stdout).map_err(|_| Failure::InvalidPackage)
}

fn installed() -> Result<Version, Failure> {
    let info = output(system_command("/usr/bin/dpkg-query").args([
        "-W",
        "-f=${db:Status-Want} ${db:Status-Eflag} ${db:Status-Status} ${Architecture} ${Version}",
        "ummka:amd64",
    ]))?;
    if info.starts_with("hold ") {
        return Err(Failure::Held);
    }
    let version = info
        .strip_prefix("install ok installed amd64 ")
        .ok_or(Failure::Interrupted)?;
    Version::parse(version).map_err(|_| Failure::InvalidPackage)
}

// Unrelated packages must never be configured as a side effect of this update.
fn require_clean_dpkg() -> Result<(), Failure> {
    if !output(system_command("/usr/bin/dpkg").arg("--audit"))?.is_empty() {
        return Err(Failure::Interrupted);
    }
    Ok(())
}

// Keep the distribution mirrors' redirect policy. Only the opted-in host is fixed.
fn no_redirects(command: &mut Command, url: &str) -> Result<(), Failure> {
    let host = url
        .split_once("://")
        .and_then(|(_, rest)| rest.split(['/', ':']).next())
        .filter(|host| !host.is_empty())
        .ok_or(Failure::InvalidPackage)?;
    for method in ["http", "https"] {
        command.args([
            "-o",
            &format!("Acquire::{method}::{host}::AllowRedirect=false"),
        ]);
    }
    Ok(())
}

fn scoped(program: &str, lists: Option<&Path>) -> Command {
    let mut command = system_command(program);
    command.args([
        "-o",
        &format!("Dir::Etc::sourcelist={SOURCE}"),
        "-o",
        "Dir::Etc::sourceparts=-",
        "-o",
        "Dir::Cache::pkgcache=",
        "-o",
        "Dir::Cache::srcpkgcache=",
        "-o",
        "Acquire::Check-Valid-Until=true",
        "-o",
        "Acquire::Check-Date=true",
        "-o",
        "Acquire::AllowInsecureRepositories=false",
        "-o",
        "Acquire::AllowDowngradeToInsecureRepositories=false",
        "-o",
        "Acquire::Retries=0",
        "-o",
        "Acquire::https::Timeout=30",
    ]);
    if let Some(lists) = lists {
        command.args(["-o", &format!("Dir::State::lists={}", lists.display())]);
    }
    command
}

fn read_record(records: &str, url: &str) -> Result<Package, Failure> {
    let mut records = records
        .split("\n\n")
        .filter(|record| record.lines().any(|l| l.starts_with("Filename: ")));
    let record = records.next().ok_or(Failure::Missing)?;
    if records.next().is_some() {
        return Err(Failure::InvalidPackage);
    }
    let field = |key: &str| {
        let mut values = record.lines().filter_map(|line| line.strip_prefix(key));
        let value = values.next().ok_or(Failure::InvalidPackage)?;
        if values.next().is_some() || value.is_empty() {
            return Err(Failure::InvalidPackage);
        }
        Ok(value)
    };
    let version = field("Version: ")?;
    let filename = field("Filename: ")?;
    if field("Package: ")? != "ummka"
        || field("Architecture: ")? != "amd64"
        || filename != format!("pool/main/ummka_{version}_amd64.deb")
        || !matches!(field("Size: ")?.parse::<u64>(), Ok(1..=MAX_DEB))
    {
        return Err(Failure::InvalidPackage);
    }
    let signature = field("X-Ummka-Signature: ")?;
    if signature.len() > 4096 {
        return Err(Failure::InvalidSignature);
    }
    Ok(Package {
        offer: Offer::parse(&format!("{} {}", version, field("SHA256: ")?))?,
        signature: signature.into(),
        uri: format!("{url}/{filename}"),
    })
}

fn refresh(lists: Option<&Path>) -> Result<Package, Failure> {
    let url = source(false)?;
    let mut update = scoped("/usr/bin/apt-get", lists);
    no_redirects(&mut update, &url)?;
    if let Some(dir) = lists {
        // A private check must not start global cache refresh hooks (for
        // example a desktop software catalog). Keep the system proxy settings.
        // The privileged path never reads a user-created configuration file.
        let config = dir.join("check.conf");
        fs::write(
            &config,
            "#clear APT::Update::Pre-Invoke;\n#clear APT::Update::Post-Invoke;\n#clear APT::Update::Post-Invoke-Success;\n",
        )?;
        update.arg("-c").arg(config);
    }
    // Refresh only our source and leave the distribution's lists intact.
    update.args(["update", "--error-on=any", "--no-list-cleanup"]);
    let fetched = run_fetch(
        update,
        Some((
            &format!("{url}/dists/stable/InRelease"),
            Failure::IndexUnavailable,
        )),
    );
    if fetched == Err(Failure::IndexUnavailable) {
        source(true)?;
    }
    fetched?;
    let records = output(scoped("/usr/bin/apt-cache", lists).args(["show", "ummka:amd64"]))?;
    read_record(&records, &url)
}

pub(super) fn check(github: bool) -> Result<Option<Offer>, Failure> {
    let current = installed()?;
    // No password, global list changes, package downloads or fallback to stale lists.
    let lists = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir()?;
    let offer = if github {
        source(true)?;
        github::latest()?
    } else {
        refresh(Some(lists.path()))?.offer
    };
    let next = Version::parse(&offer.version).map_err(|_| Failure::InvalidPackage)?;
    Ok((next > current).then_some(offer))
}

// APT releases the dpkg lock during --download-only. Our private cache has
// its own lock, so also reserve APT's normal archive lock until dpkg finishes.
// This POSIX lock coordinates with apt and apt-get. Never unlink the lock file.
fn lock_archives() -> Result<File, Failure> {
    use rustix::fs::{FlockOperation, OFlags, fcntl_lock};
    let config = output(system_command("/usr/bin/apt-config").args([
        "shell",
        "ARCHIVES",
        "Dir::Cache::archives/d",
    ]))?;
    let dir = config
        .strip_prefix("ARCHIVES='")
        .and_then(|v| v.strip_suffix("'\n"))
        .filter(|v| v.starts_with('/') && !v.contains(['\n', '\'']))
        .ok_or(Failure::Conflict)?;
    // A minimal Debian system can have an empty /var/cache/apt.
    fs::create_dir_all(dir)?;
    let file = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o640)
        .custom_flags(OFlags::NOFOLLOW.bits() as i32)
        .open(Path::new(dir).join("lock"))?;
    fcntl_lock(&file, FlockOperation::NonBlockingLockExclusive).map_err(|e| match e {
        rustix::io::Errno::ACCESS | rustix::io::Errno::AGAIN => Failure::Busy,
        _ => Failure::Apt,
    })?;
    Ok(file)
}

fn transaction(
    package: &Package,
    cache: &Path,
    mode: &str,
    local: Option<&Path>,
) -> Result<Command, Failure> {
    let mut command = system_command("/usr/bin/apt-get");
    command.arg("-c").arg(cache.join("dependencies.conf"));
    command.args([
        "-y",
        "--no-remove",
        "--no-install-recommends",
        "--no-install-suggests",
        "--no-allow-downgrades",
        "--no-allow-change-held-packages",
        "--no-allow-unauthenticated",
        "-o",
        "APT::Get::Force-Yes=false",
        "-o",
        "APT::Get::ReInstall=false",
        "-o",
        "DPkg::Use-Pty=0",
        "-o",
        "DPkg::Lock::Timeout=10",
        "-o",
        &format!("Dir::Cache::archives={}", cache.display()),
    ]);
    no_redirects(&mut command, &package.uri)?;
    if mode == "--no-download" {
        command.args(["-o", CHECK_ARCHIVE]);
    }
    command.args([mode, "install", "--only-upgrade", "--"]);
    if let Some(path) = local {
        command.arg(path);
    } else {
        command.arg(format!("ummka:amd64={}", package.offer.version));
    }
    Ok(command)
}

fn protect(
    package: &Package,
    cache: &Path,
    key: &str,
) -> Result<(tempfile::TempDir, PathBuf), Failure> {
    let version = &package.offer.version;
    let archive = cache.join(format!("ummka_{version}_amd64.deb"));
    let metadata = fs::symlink_metadata(&archive)?;
    if !metadata.is_file()
        || metadata.uid() != 0
        || metadata.nlink() != 1
        || metadata.mode() & 0o022 != 0
        || metadata.len() > MAX_DEB
    {
        return Err(Failure::InvalidPackage);
    }
    let private = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in("/var/tmp")?;
    let path = private.path().join("ummka.deb");
    fs::rename(&archive, &path)?;
    fs::set_permissions(&path, Permissions::from_mode(0o600))?;
    let digest = output(system_command("/usr/bin/sha256sum").arg(&path))?;
    if digest.split_whitespace().next() != Some(&package.offer.sha256) {
        return Err(Failure::InvalidSignature);
    }
    verify(&mut File::open(&path)?, key, &package.signature, version)?;
    check_package(&path, version)?;
    prepare_archive(&path, cache, version)?;
    Ok((private, path))
}

fn match_offer(actual: &Offer, offered: &Offer) -> Result<(), Failure> {
    if actual.version != offered.version {
        return Err(Failure::Changed);
    }
    if actual.sha256 != offered.sha256 {
        return Err(Failure::InvalidPackage);
    }
    Ok(())
}

// APT can fall back to another source of the same version even when
// --print-uris shows the approved URI first.
fn listed(sources: &str, version: &str, url: &str) -> Result<bool, Failure> {
    let mut origins = sources
        .lines()
        .filter(|line| line.split('|').nth(1).map(str::trim) == Some(version));
    let Some(origin) = origins.next() else {
        return Ok(false);
    };
    if origins.next().is_some()
        || origin
            .split('|')
            .nth(2)
            .and_then(|s| s.split_whitespace().next())
            != Some(url)
    {
        return Err(Failure::InvalidPackage);
    }
    Ok(true)
}

pub(super) fn update(input: impl BufRead, key: &str) -> Result<(), Failure> {
    let mut request = String::new();
    // At most 64 version bytes, 64 digest digits and 192 file stamp digits.
    input.take(332).read_line(&mut request)?;
    let (record, stamp) = request
        .strip_suffix('\n')
        .and_then(|line| line.rsplit_once(' '))
        .ok_or(Failure::InvalidPackage)?;
    let github = record.starts_with("github ");
    let offered = Offer::parse(record.strip_prefix("github ").unwrap_or(record))?;
    let unchanged = || {
        if setup_stamp().as_deref() == Some(stamp) {
            Ok(())
        } else {
            Err(Failure::Changed)
        }
    };
    let next = Version::parse(&offered.version).map_err(|_| Failure::InvalidPackage)?;
    let lock = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open("/run/ummka-apt.lock")?;
    lock.try_lock().map_err(|_| Failure::Busy)?;
    // A caller can invoke pkexec directly. Consume the last failed transfer
    // under the same root-only lock, before any new transaction. Never trust
    // the UI to assert that APT could not download this particular DEB.
    use std::os::unix::fs::FileExt;
    let uid = std::env::var("PKEXEC_UID").unwrap_or_else(|_| "0".into());
    let binding = format!("{uid} {stamp} {next} {}", offered.sha256);
    let mut previous = vec![0; binding.len()];
    let retry = github
        && lock.metadata()?.len() == binding.len() as u64
        && lock.read_exact_at(&mut previous, 0).is_ok()
        && previous == binding.as_bytes();
    lock.set_len(0)?;
    println!("checking");
    if installed()? >= next {
        return Ok(());
    }
    unchanged()?;
    let indexed = match refresh(None) {
        Ok(package) => {
            match_offer(&package.offer, &offered)?;
            if github && !retry {
                return Err(Failure::Changed);
            }
            Some(package)
        }
        Err(Failure::IndexUnavailable) if github => None,
        Err(reason) => return Err(reason),
    };
    let _archives = lock_archives()?;
    if installed()? >= next {
        return Ok(());
    }
    let cache = tempfile::Builder::new()
        .permissions(Permissions::from_mode(0o700))
        .tempdir_in("/var/tmp")?;
    // A configured section can still pull recommendations despite
    // --no-install-recommends. Clear that list for this transaction only.
    fs::write(
        cache.path().join("dependencies.conf"),
        "#clear APT::Install-Recommends-Sections;\n",
    )?;
    fs::set_permissions(cache.path(), Permissions::from_mode(0o711))?;
    require_clean_dpkg()?;
    let sources = output(system_command("/usr/bin/apt-cache").args(["madison", "ummka:amd64"]))?;
    let url = source(indexed.is_none())?;
    let local = !listed(&sources, &offered.version, &url)?;
    if indexed.is_some() && local {
        return Err(Failure::InvalidPackage);
    }
    let policy = output(system_command("/usr/bin/apt-cache").args(["policy", "ummka:amd64"]))?;
    let candidate = policy
        .lines()
        .find_map(|l| l.trim().strip_prefix("Candidate: "))
        .ok_or(Failure::Conflict)?;
    if candidate != offered.version {
        if !local {
            return Err(Failure::Conflict);
        }
        let current = installed()?;
        if candidate != "(none)" && candidate != current.to_string() {
            // A skipped release can still be the candidate in the last good
            // list. Only accept that intermediate version from our sole
            // configured source, with the original priority from ummka.pref.
            let cached = Version::parse(candidate).map_err(|_| Failure::Conflict)?;
            if cached <= current
                || cached >= next
                || !listed(&sources, candidate, &url)?
                || !policy
                    .lines()
                    .any(|line| line.split_whitespace().eq([candidate, "500"]))
            {
                return Err(Failure::Conflict);
            }
        }
    }
    let package = if let Some(package) = indexed {
        package
    } else {
        // No live index. Never trust a stale signature or let a cached record
        // change the version or hash selected by the user.
        if !local {
            let records = output(scoped("/usr/bin/apt-cache", None).args(["show", "ummka:amd64"]))?;
            match_offer(&read_record(&records, &url)?.offer, &offered)?;
        }
        Package {
            signature: github::signature(cache.path(), &offered.version)?,
            uri: format!("{url}/pool/main/ummka_{next}_amd64.deb"),
            offer: offered,
        }
    };
    let protected = if github {
        unchanged()?;
        println!("downloading");
        github::archive(cache.path(), &package.offer.version)?;
        Some(protect(&package, cache.path(), key)?)
    } else {
        None
    };
    let archive = cache.path().join(format!("ummka_{next}_amd64.deb"));
    let file = local.then_some(archive.as_path());
    let command = |mode| transaction(&package, cache.path(), mode, file);
    let plan = output(&mut command("--print-uris")?)?;
    // APT's file: method may leave a dependency outside the transaction cache.
    // Our second pass must work offline or stop before acquiring any archives.
    if plan.lines().any(|line| {
        (line.starts_with("'file:")
            && !file.is_some_and(|p| line.starts_with(&format!("'file:{}' ", p.display()))))
            || line.starts_with("'cdrom:")
    }) {
        return Err(Failure::Dependencies);
    }
    if !github
        && !plan
            .lines()
            .any(|l| l.split_whitespace().next() == Some(&format!("'{}'", package.uri)))
    {
        return Err(Failure::InvalidPackage);
    }
    if installed()? >= next {
        return Ok(());
    }
    unchanged()?;
    if !github {
        println!("downloading");
    }
    let fetched = run_fetch(
        command("--download-only")?,
        (!github).then_some((&package.uri, Failure::ArchiveUnavailable)),
    );
    if fetched == Err(Failure::ArchiveUnavailable) {
        unchanged()?;
        lock.write_all_at(binding.as_bytes(), 0)?;
    }
    fetched?;
    if installed()? >= next {
        return Ok(());
    }
    let (_private, path) = match protected {
        Some(verified) => verified,
        None => protect(&package, cache.path(), key)?,
    };
    // Reuse the verified inode and the already acquired dependencies. Refuse a
    // different archive or a second transfer even if the source order changed.
    let mut apply = command("--no-download")?;
    apply.env("UMMKA_DEB", &path).env("UMMKA_ARCHIVE", &archive);
    require_clean_dpkg()?;
    unchanged()?;
    println!("installing");
    run_apt(apply)?;
    println!("verifying");
    if installed().is_ok_and(|v| v >= next) {
        Ok(())
    } else {
        Err(Failure::Unknown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_requested_upgrade_reaches_the_offline_install_pass() {
        let offer = Offer::parse(&format!("1.2.3 {}", "a".repeat(64))).unwrap();
        let package = Package {
            offer,
            signature: String::new(),
            uri: "https://repo.example.org/apt/pool/main/ummka_1.2.3_amd64.deb".into(),
        };
        let cmd = transaction(
            &package,
            Path::new("/var/tmp/private cache"),
            "--no-download",
            None,
        )
        .unwrap();
        let args: Vec<_> = cmd.get_args().map(|arg| arg.to_str().unwrap()).collect();
        for arg in [
            "--no-remove",
            "--no-install-recommends",
            "--no-install-suggests",
            "/var/tmp/private cache/dependencies.conf",
            "--no-allow-downgrades",
            "--no-allow-change-held-packages",
            "--no-allow-unauthenticated",
            "APT::Get::Force-Yes=false",
            "APT::Get::ReInstall=false",
            "Dir::Cache::archives=/var/tmp/private cache",
            "Acquire::https::repo.example.org::AllowRedirect=false",
            CHECK_ARCHIVE,
        ] {
            assert!(args.contains(&arg));
        }
        assert!(args.ends_with(&[
            "--no-download",
            "install",
            "--only-upgrade",
            "--",
            "ummka:amd64=1.2.3"
        ]));
        for request in [
            "",
            "1.2.3 signature\npackage bytes",
            "1.2.3 digest",
            "../bad\n",
        ] {
            assert_eq!(update(request.as_bytes(), ""), Err(Failure::InvalidPackage));
        }
    }

    #[test]
    fn only_a_single_release_record_with_the_exact_package_identity_is_eligible() {
        let url = "https://example.invalid/apt";
        let record = format!(
            "Package: ummka\nVersion: 1.0.10\nArchitecture: amd64\nFilename: pool/main/ummka_1.0.10_amd64.deb\nSize: 1024\nSHA256: {}\nX-Ummka-Signature: test\n",
            "a".repeat(64)
        );
        assert_eq!(read_record(&record, url).unwrap().offer.version, "1.0.10");
        for invalid in [
            format!("{record}\n{record}"),
            format!("{record}Version: 1.0.11\n"),
            record.replace("amd64", "arm64"),
            record.replace("Package: ummka", "Package: elsewhere"),
            record.replace("pool/main", "../pool/main"),
            record.replace("Size: 1024", "Size: 999999999"),
            record.replace("X-Ummka-Signature: test", ""),
            record.replace("Version: 1.0.10", "Version: 1.0.11"),
        ] {
            assert!(read_record(&invalid, url).is_err());
        }
    }

    #[test]
    fn inside_offline_container() {
        let Ok(mode) = std::env::var("UMMKA_APT_PROBE") else {
            return;
        };
        assert!(Path::new("/.dockerenv").exists());
        if matches!(mode.as_str(), "standalone" | "configured") {
            assert!(!rustix::process::geteuid().is_root());
            assert_eq!(
                ummka_install_deb::apt::has_configuration(),
                mode == "configured"
            );
            return;
        }
        if mode == "archive-lock" {
            let _guard = lock_archives().unwrap();
            let ready = Path::new("/tmp/cache-locked");
            fs::write(ready, "").unwrap();
            for _ in 0..300 {
                if !ready.exists() {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(100));
            }
            panic!("competing transaction timed out");
        }
        let index =
            fs::read_to_string("/fixtures/second/apt/dists/stable/main/binary-amd64/Packages")
                .unwrap();
        let package = read_record(&index, "http://127.0.0.1:17829/apt").unwrap();
        let mut offer = package.offer;
        if mode == "redirect-index" {
            assert!(!rustix::process::geteuid().is_root());
            assert!(check(false).is_err());
            return;
        }
        if matches!(
            mode.as_str(),
            "check"
                | "current"
                | "unconfigured"
                | "invalid"
                | "expired"
                | "permissions"
                | "offline"
                | "github-check"
        ) {
            assert!(!rustix::process::geteuid().is_root());
            let expected = match mode.as_str() {
                "current" => Ok(None),
                "unconfigured" => Err(Failure::Unconfigured),
                "invalid" => Err(Failure::InvalidPackage),
                "permissions" => Err(Failure::UnsafePermissions),
                "expired" => Err(Failure::InvalidSignature),
                "offline" => Err(Failure::IndexUnavailable),
                _ => Ok(Some(offer)),
            };
            assert_eq!(check(mode == "github-check"), expected);
            return;
        }
        let key = if mode == "wrong-key" || mode == "github-wrong-key" {
            release_key()
        } else {
            fs::read_to_string("/fixtures/public.key").unwrap()
        };
        let _lock = (mode == "busy").then(|| {
            let file = File::create("/run/ummka-apt.lock").unwrap();
            file.try_lock().unwrap();
            file
        });
        if mode == "older" {
            offer.version = "1.0.9".into();
        }
        if mode == "github-mismatch" {
            offer.sha256 = "0".repeat(64);
        }
        if mode == "changed" {
            offer.version = "1.0.11".into();
        }
        let request = format!(
            "{} {} {}\n",
            offer.version,
            offer.sha256,
            setup_stamp().unwrap()
        );
        let request = if mode.starts_with("github-") {
            format!("github {request}")
        } else {
            request
        };
        if mode == "setup-changed" {
            // Replace the file while pkexec would be waiting for approval.
            let replacement = format!("{PIN}.new");
            fs::copy(PIN, &replacement).unwrap();
            fs::rename(replacement, PIN).unwrap();
        }
        if mode == "redirect-deb" {
            assert!(update(request.as_bytes(), key.trim()).is_err());
            return;
        }
        let expected = match mode.as_str() {
            "pending" => Err(Failure::Interrupted),
            "wrong-key" | "github-wrong-key" | "github-corrupt" | "github-invalid" => {
                Err(Failure::InvalidSignature)
            }
            "dependency-offline" => Err(Failure::Network),
            "archive-offline" => Err(Failure::ArchiveUnavailable),
            "index-offline" => Err(Failure::IndexUnavailable),
            "github-held" => Err(Failure::Held),
            "github-pinned" => Err(Failure::Conflict),
            "github-mismatch" => Err(Failure::InvalidPackage),
            "github-no-failure" => Err(Failure::Changed),
            "github-install" => Ok(()),
            "permissions-changed" => Err(Failure::UnsafePermissions),
            "foreign" | "replaced" => Err(Failure::InvalidPackage),
            "busy" | "archive-busy" => Err(Failure::Busy),
            "local" => Err(Failure::Dependencies),
            "space" => Err(Failure::Space),
            "changed" | "setup-changed" => Err(Failure::Changed),
            "held" => Err(Failure::Held),
            "external" | "install" | "older" => Ok(()),
            _ => panic!("unexpected mode"),
        };
        assert_eq!(update(request.as_bytes(), key.trim()), expected);
    }
}
