//! Disposable, versioned cache in the account's private OS cache directory.
//! Account removal purges that directory along with the attachment originals.
use super::{AccountHistory, HistoryError, file_reservation::directory};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::time::{SystemTime, UNIX_EPOCH};

const DISK_BYTES: i64 = 128 * 1024 * 1024;

pub(crate) enum EmojiLookup {
    Deleted,
    Absent,
    Fresh(EmojiImage),
}

pub(crate) struct EmojiImage {
    pub mime: String,
    pub bytes: Vec<u8>,
    pub expires: i64,
}

pub(crate) fn now() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs(),
    )
    .unwrap_or(i64::MAX)
}

const SPACE_USED: &str = "SELECT coalesce(sum(length(body)),0) FROM emoji INDEXED BY emoji_bytes";
// MaxEmojiFileSize in server/channels/app/emoji.go in Mattermost 10.10.1 and 12.1.0.
pub(crate) const PREFETCH_LIMIT: usize = 512 * 1024;

fn deleted(tx: &rusqlite::Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM deleted_emoji WHERE emoji_id=?)")?
        .query_row([id], |row| row.get(0))
}

impl AccountHistory {
    pub(crate) fn emoji_cache_path(&self) -> std::path::PathBuf {
        self.originals.cache.join("emoji-v1.sqlite")
    }

    pub(crate) fn can_warm_emoji(&mut self, id: &str) -> Result<bool, HistoryError> {
        let path = self.emoji_cache_path();
        self.read(|tx| {
            if deleted(tx, id)? {
                return Ok(false);
            }
            if !path.is_file() {
                return Ok(true);
            }
            if path.metadata().is_ok_and(|meta| meta.permissions().readonly()) {
                return Ok(false);
            }
            let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            let fresh: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM emoji WHERE id=? AND expires>?)",
                (id, now()),
                |row| row.get(0),
            )?;
            if fresh {
                return Ok(false);
            }
            // Leave room for a maximum-size Mattermost upload. Expired entries are reclaimable.
            let used: i64 = db.query_row(
                "SELECT coalesce(sum(length(body)),0) FROM emoji INDEXED BY emoji_bytes WHERE expires>?",
                [now()],
                |row| row.get(0),
            )?;
            Ok(used <= DISK_BYTES - PREFETCH_LIMIT as i64)
        })
    }

    pub(crate) fn discard_emoji(&mut self, id: &str) -> Result<(), HistoryError> {
        let path = self.emoji_cache_path();
        // This runs only after a signed missing-ID response. The disposable
        // cache can be read-only independently of the selection history.
        self.write(|tx| {
            tx.execute(
                "INSERT OR IGNORE INTO deleted_emoji(emoji_id) VALUES (?)",
                [id],
            )?;
            tx.execute("DELETE FROM recent_emoji WHERE emoji_id=?", [id])?;
            Ok(())
        })?;
        // The committed deletion already excludes these bytes. An unwritable
        // disposable cache must not trigger retries of a successful history write.
        let _ = self.write(|_| {
            if path.is_file() {
                let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
                db.execute("DELETE FROM emoji WHERE id=?", [id])?;
            }
            Ok(())
        });
        Ok(())
    }

    pub(crate) fn restore_listed_emoji(&mut self, ids: &[String]) -> Result<(), HistoryError> {
        // The normal case is a read on an empty table, even on a fresh login.
        let listed = serde_json::to_string(ids).expect("emoji ids");
        let matches = self.read(|tx| {
            tx.query_row("SELECT EXISTS(SELECT 1 FROM deleted_emoji WHERE emoji_id IN (SELECT value FROM json_each(?)))",
                [listed], |row| row.get::<_,bool>(0))
        })?;
        if !matches {
            return Ok(());
        }
        self.write(|tx| {
            let mut restore = tx.prepare_cached("DELETE FROM deleted_emoji WHERE emoji_id=?")?;
            for id in ids {
                restore.execute([id])?;
            }
            Ok(())
        })
    }

    pub(crate) fn cached_emoji(&mut self, id: &str) -> Result<EmojiLookup, HistoryError> {
        let path = self.emoji_cache_path();
        self.read(|tx| {
            if deleted(tx, id)? {
                return Ok(EmojiLookup::Deleted);
            }
            if !path.is_file() {
                return Ok(EmojiLookup::Absent);
            }
            let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            db.query_row(
                "SELECT mime, body, expires
                 FROM emoji WHERE id=?1 AND expires>?2 AND length(body) BETWEEN 1 AND 16777216",
                (id, now()),
                |row| {
                    Ok(EmojiImage {
                        mime: row.get(0)?,
                        bytes: row.get(1)?,
                        expires: row.get(2)?,
                    })
                },
            )
            .optional()
            .map(|value| value.map_or(EmojiLookup::Absent, EmojiLookup::Fresh))
        })
    }

    pub(crate) fn cache_emoji(
        &mut self,
        id: &str,
        image: &EmojiImage,
        background: bool,
    ) -> Result<(), HistoryError> {
        let root = self.originals.cache.clone();
        let path = self.emoji_cache_path();
        // Serialize directory creation with retirement of this history generation.
        self.write(|tx| {
            if deleted(tx, id)? {
                return Ok(());
            }
            directory(&root).map_err(|_| rusqlite::Error::InvalidPath(root.clone()))?;
            let mut db = Connection::open(path)?;
            let tx = db.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS emoji (
                    id TEXT UNIQUE NOT NULL, mime TEXT NOT NULL, expires INTEGER NOT NULL, body BLOB NOT NULL
                 ) STRICT;
                 CREATE INDEX IF NOT EXISTS emoji_bytes ON emoji(length(body), expires);
                 CREATE INDEX IF NOT EXISTS emoji_expiry ON emoji(expires)"
            )?;
            tx.execute("DELETE FROM emoji WHERE expires<=?", [now()])?;
            tx.execute(
                "INSERT OR REPLACE INTO emoji(id,mime,expires,body) VALUES(?,?,?,?)",
                params![id, image.mime, image.expires, image.bytes],
            )?;
            // Sum the compact expression index, without scanning BLOB pages.
            let mut excess = tx.query_row(
                SPACE_USED,
                [], |row| row.get::<_, i64>(0),
            )? - DISK_BYTES;
            // Another download may have consumed the space since admission.
            if background && excess > 0 {
                return tx.rollback();
            }
            while excess > 0 {
                let removed = tx.query_row(
                    "DELETE FROM emoji WHERE rowid=(SELECT min(rowid) FROM emoji) RETURNING length(body)",
                    [], |row| row.get::<_, i64>(0),
                )?;
                excess -= removed;
            }
            tx.commit()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Account;
    #[test]
    fn survives_reopen_but_not_expiry_or_account_purge() {
        let root = tempfile::tempdir().unwrap();
        let account = Account::new("https://example.test", &"a".repeat(26)).unwrap();
        let open = || AccountHistory::open(root.path(), &account).unwrap();
        let mut image = EmojiImage {
            mime: "image/png".into(),
            bytes: vec![1, 2, 3],
            expires: now() + 60,
        };
        open().cache_emoji("a", &image, false).unwrap();
        let mut history = open();
        assert_eq!(
            match history.cached_emoji("a").unwrap() {
                EmojiLookup::Fresh(image) => image.bytes,
                _ => panic!("expected image"),
            },
            image.bytes
        );
        assert!(matches!(
            history.cached_emoji("b").unwrap(),
            EmojiLookup::Absent
        ));
        image.expires = now();
        history.cache_emoji("b", &image, false).unwrap();
        assert!(matches!(
            history.cached_emoji("b").unwrap(),
            EmojiLookup::Absent
        ));
        history.originals.purge().unwrap();
        assert!(matches!(
            history.cached_emoji("a").unwrap(),
            EmojiLookup::Absent
        ));
    }
}
