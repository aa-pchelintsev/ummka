use super::{
    AccountHistory, HistoryError,
    file_reservation::{directory, private_file, try_exclusive},
    hex,
};
use crate::rest::original_cache::OriginalError;
use crate::sessions::Account;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};

pub(crate) struct OriginalLocations {
    pub(super) cache: PathBuf,
    locks: PathBuf,
    #[cfg(target_os = "android")]
    pub(crate) viewer_root: PathBuf,
    #[cfg(target_os = "android")]
    pub(crate) scope: String,
}

impl OriginalLocations {
    pub(crate) fn new(private: &Path, cache: &Path, account: &Account) -> Self {
        let mut digest = Sha256::new();
        digest.update(account.installation().as_bytes());
        digest.update([0]);
        digest.update(account.user_id().as_bytes());
        let scope = hex(&digest.finalize());
        Self {
            cache: cache.join("originals").join(&scope),
            // The OS may evict the entire cache while a writer is active. Its reservation must survive.
            locks: private.join("original-writers").join(&scope),
            #[cfg(target_os = "android")]
            viewer_root: cache.join("viewer-originals").join(&scope),
            #[cfg(target_os = "android")]
            scope,
        }
    }

    // Call only with the platform credential writer held, after retiring the previous HistoryOwner.
    pub(crate) fn retire(&self) -> io::Result<()> {
        remove_directory(&self.cache.join("pending"))?;
        remove_directory(&self.locks)
    }

    // The SQLite writer excludes new reservations throughout this scan. Drop removes the
    // partial before its lock. Preserve live transfers until the new generation commits.
    #[cfg(target_os = "linux")]
    pub(crate) fn retire_abandoned(&self) -> io::Result<()> {
        for directory in [self.cache.join("pending"), self.locks.clone()] {
            let entries = match fs::read_dir(&directory) {
                Err(error) if error.kind() == ErrorKind::NotFound => continue,
                result => result?,
            };
            for entry in entries {
                let entry = entry?;
                let reservation = self.locks.join(entry.file_name());
                match File::open(reservation) {
                    Ok(file) if !try_exclusive(&file)? => continue,
                    Ok(_) => {}
                    Err(error) if error.kind() == ErrorKind::NotFound => {}
                    Err(error) => return Err(error),
                }
                if let Err(error) = fs::remove_file(entry.path())
                    && error.kind() != ErrorKind::NotFound
                {
                    return Err(error);
                }
            }
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn exists(&self) -> io::Result<bool> {
        Ok(self.cache.try_exists()? || self.locks.try_exists()?)
    }

    pub(crate) fn purge(&self) -> io::Result<()> {
        remove_directory(&self.cache)?;
        remove_directory(&self.locks)
    }

    #[cfg(target_os = "android")]
    fn ticket(&self, generation: &[u8], id: &str) -> PathBuf {
        self.viewer_root
            .join(hex(generation))
            .join(hex(&Sha256::digest(id.as_bytes())))
    }

    fn writer_name(generation: &[u8; 16], key: &str) -> String {
        format!("{}-{}", hex(generation), hex(key.as_bytes()))
    }

    fn ready(&self, key: &str) -> PathBuf {
        // Mattermost IDs can differ only in case, including on a case-insensitive filesystem.
        self.cache.join("ready").join(hex(key.as_bytes()))
    }
}

fn remove_directory(path: &Path) -> io::Result<()> {
    match fs::remove_dir_all(path) {
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(()),
        result => result,
    }
}

fn reserve_named(file: &File, path: &Path) -> Result<(), OriginalError> {
    if !try_exclusive(file)? {
        return Err(OriginalError::Busy);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        // A dropping writer may have unlinked the file after this caller opened it.
        // An exclusive lock on that former inode would not exclude a third writer.
        let named = match fs::metadata(path) {
            Ok(named) => named,
            Err(error) if error.kind() == ErrorKind::NotFound => {
                return Err(OriginalError::Busy);
            }
            Err(error) => return Err(error.into()),
        };
        let acquired = file.metadata()?;
        if (named.dev(), named.ino()) != (acquired.dev(), acquired.ino()) {
            return Err(OriginalError::Busy);
        }
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

fn cached(path: &Path) -> io::Result<Option<File>> {
    match File::open(path) {
        Ok(file) if file.metadata()?.is_file() => Ok(Some(file)),
        Ok(_) => Err(io::Error::from(ErrorKind::InvalidData)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

// Older caches may have published an empty image rendition. A zero-byte original is valid.
fn ready_file(key: &str, path: &Path) -> io::Result<Option<File>> {
    let file = cached(path)?;
    if (key.starts_with("thumbnail:") || key.starts_with("preview:"))
        && let Some(file) = &file
        && file.metadata()?.len() == 0
    {
        return Ok(None);
    }
    Ok(file)
}

pub(crate) struct OriginalAttempt {
    _guard: File,
    lock: PathBuf,
    partial: PathBuf,
    ready: PathBuf,
    // Release waiting readers after Drop has removed the on-disk reservation.
    pub(crate) transfer_turn: Option<tokio::sync::OwnedMutexGuard<()>>,
}

impl Drop for OriginalAttempt {
    fn drop(&mut self) {
        // Names include the generation. An old transfer's cleanup cannot remove a new login's files.
        let _ = fs::remove_file(&self.partial);
        let _ = fs::remove_file(&self.lock);
    }
}

pub(crate) enum OriginalStart {
    Cached(File),
    Write(OriginalAttempt, File),
}

impl AccountHistory {
    fn with_originals<T>(
        &mut self,
        operation: impl FnOnce(&OriginalLocations, &[u8; 16]) -> Result<T, OriginalError>,
    ) -> Result<T, OriginalError> {
        let paths = &self.originals;
        let owner = &self.owner;
        self.database
            .write(owner, |_| Ok(operation(paths, &owner.generation)))?
    }

    // Originals use the plain File ID. Representations use a disjoint key from the same cache.
    pub(crate) fn open_original(&mut self, key: &str) -> Result<Option<File>, OriginalError> {
        self.with_originals(|paths, _| Ok(ready_file(key, &paths.ready(key))?))
    }

    pub(crate) fn withdraw_representations(
        &mut self,
        keys: &[String],
    ) -> Result<(), OriginalError> {
        self.with_originals(|paths, generation| {
            for key in keys {
                let pending = paths
                    .cache
                    .join("pending")
                    .join(OriginalLocations::writer_name(generation, key));
                // Publication renames this exact partial under the same owner guard.
                // Keep its reservation until the writer drops the open descriptor.
                for path in [pending, paths.ready(key)] {
                    if let Err(error) = fs::remove_file(path)
                        && error.kind() != ErrorKind::NotFound
                    {
                        return Err(error.into());
                    }
                }
            }
            Ok(())
        })
    }

    /// Inspect current ready bytes under the same owner guard as a native reader.
    pub(crate) fn has_cached_original(&mut self, id: &str) -> Result<bool, HistoryError> {
        match self.open_original(id) {
            Ok(file) => Ok(file.is_some()),
            Err(OriginalError::History(error)) => Err(error),
            Err(_) => Err(HistoryError::Storage),
        }
    }

    pub(crate) fn if_current_original<T>(
        &mut self,
        id: &str,
        held: &File,
        publish: impl FnOnce() -> T,
    ) -> Result<Option<T>, HistoryError> {
        self.guard_export(id, Some(held), |_| Ok(true), publish)
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    pub(crate) fn publish_attachment<T>(
        &mut self,
        request: &super::AttachmentRequest,
        expected: &super::DocumentAccess,
        held: Option<&File>,
        publish: impl FnOnce() -> T,
    ) -> Result<Option<T>, HistoryError> {
        self.guard_export(
            &request.file,
            held,
            |tx| Ok(request.access(tx)? == *expected),
            publish,
        )
    }

    fn guard_export<T>(
        &mut self,
        id: &str,
        held: Option<&File>,
        allowed: impl FnOnce(&rusqlite::Transaction<'_>) -> rusqlite::Result<bool>,
        publish: impl FnOnce() -> T,
    ) -> Result<Option<T>, HistoryError> {
        let path = self.originals.ready(id);
        let mut publication = None;
        let checked = self.database.access(
            &self.owner,
            rusqlite::TransactionBehavior::Immediate,
            |tx| {
                if !allowed(tx)? {
                    return Ok(());
                }
                if let Some(held) = held {
                    let Some(current) = cached(&path).map_err(|_| HistoryError::Storage)? else {
                        return Ok(());
                    };
                    let old = held
                        .try_clone()
                        .and_then(same_file::Handle::from_file)
                        .map_err(|_| HistoryError::Storage)?;
                    let now =
                        same_file::Handle::from_file(current).map_err(|_| HistoryError::Storage)?;
                    if old != now {
                        return Ok(());
                    }
                }
                publication = Some(publish());
                Ok(())
            },
        );
        // This transaction performs no SQL writes. Once published, the filesystem result is final.
        match publication {
            Some(result) => Ok(Some(result)),
            None => checked.map(|()| None),
        }
    }

    // Simulate OS eviction without exposing private cache paths over IPC.
    #[cfg(any(
        test,
        all(
            feature = "webview-check",
            any(target_os = "android", target_os = "macos")
        )
    ))]
    pub(crate) fn evict_original_for_check(&mut self, id: &str) -> Result<(), OriginalError> {
        self.with_originals(|paths, _| Ok(fs::remove_file(paths.ready(id))?))
    }

    pub(crate) fn start_original(&mut self, key: &str) -> Result<OriginalStart, OriginalError> {
        self.stage_representation(key, false)
    }

    pub(crate) fn stage_representation(
        &mut self,
        key: &str,
        replace: bool,
    ) -> Result<OriginalStart, OriginalError> {
        self.with_originals(|paths, generation| {
            let ready = paths.ready(key);
            if !replace && let Some(file) = ready_file(key, &ready)? {
                return Ok(OriginalStart::Cached(file));
            }
            // Only an original's next publication can invalidate its old viewer URL.
            #[cfg(target_os = "android")]
            if crate::rest::is_mattermost_id(key)
                && let Err(error) = fs::remove_file(paths.ticket(generation, key))
                && error.kind() != ErrorKind::NotFound
            {
                return Err(error.into());
            }
            let pending = paths.cache.join("pending");
            directory(&pending)?;
            directory(&paths.cache.join("ready"))?;
            directory(&paths.locks)?;
            let name = OriginalLocations::writer_name(generation, key);
            let lock = paths.locks.join(&name);
            let guard = private_file().create(true).truncate(false).open(&lock)?;
            reserve_named(&guard, &lock)?;
            let attempt = OriginalAttempt {
                transfer_turn: None,
                _guard: guard,
                lock,
                partial: pending.join(name),
                ready,
            };
            // A prior process can have died holding this name. Unlink before creating a new inode.
            if let Err(error) = fs::remove_file(&attempt.partial)
                && error.kind() != ErrorKind::NotFound
            {
                return Err(error.into());
            }
            let file = private_file().create_new(true).open(&attempt.partial)?;
            Ok(OriginalStart::Write(attempt, file))
        })
    }

    /// Record which cached original this generation may hand to an Android viewer.
    #[cfg(target_os = "android")]
    pub(crate) fn viewer_grant(&mut self, id: &str) -> Result<Option<String>, OriginalError> {
        use std::io::{Read as _, Write as _};
        self.with_originals(|locations, generation| {
            if cached(&locations.ready(id))?.is_none() {
                return Ok(None);
            }
            let ticket = locations.ticket(generation, id);
            let name = hex(id.as_bytes());
            let nonce = match File::open(&ticket) {
                Ok(mut existing) => {
                    // Both fields have fixed lengths and were written under this HistoryOwner.
                    let mut record = [0; 84];
                    existing.read_exact(&mut record)?;
                    if existing.metadata()?.len() != 84
                        || &record[32..] != name.as_bytes()
                        || !record[..32]
                            .iter()
                            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
                    {
                        return Err(io::Error::from(ErrorKind::InvalidData).into());
                    }
                    String::from_utf8(record[..32].to_vec())
                        .map_err(|_| io::Error::from(ErrorKind::InvalidData))?
                }
                Err(error) if error.kind() == ErrorKind::NotFound => {
                    directory(
                        ticket
                            .parent()
                            .expect("viewer grant has a generation directory"),
                    )?;
                    let nonce = uuid::Uuid::new_v4().simple().to_string();
                    let pending = ticket.with_extension("pending");
                    let mut output = private_file().create(true).truncate(true).open(&pending)?;
                    output.write_all(nonce.as_bytes())?;
                    output.write_all(name.as_bytes())?;
                    output.sync_all()?;
                    fs::rename(pending, &ticket)?;
                    nonce
                }
                Err(error) => return Err(error.into()),
            };
            Ok(Some(format!(
                "{}/{}/{}/{}",
                locations.scope,
                hex(generation),
                hex(&Sha256::digest(id.as_bytes())),
                nonce
            )))
        })
    }

    pub(crate) fn publish_original<G>(
        &mut self,
        attempt: OriginalAttempt,
        check_active: impl FnOnce() -> Result<G, OriginalError>,
    ) -> Result<File, OriginalError> {
        self.with_originals(|_, _| {
            let file = File::open(&attempt.partial)?;
            let _guard = check_active()?;
            fs::rename(&attempt.partial, &attempt.ready)?;
            Ok(file)
        })
    }
}

impl From<HistoryError> for OriginalError {
    fn from(error: HistoryError) -> Self {
        Self::History(error)
    }
}

#[cfg(test)]
mod tests;
