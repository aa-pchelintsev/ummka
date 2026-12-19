//! Disposable, versioned cache in the account's private OS cache directory.
//! Account removal purges that directory along with the attachment originals.
use super::{AccountHistory, HistoryError, file_reservation::directory};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
use std::time::{SystemTime, UNIX_EPOCH};

const DISK_BYTES: i64 = 128 * 1024 * 1024;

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

impl AccountHistory {
    pub(crate) fn cached_emoji(
        &mut self,
        id: &str,
        load_body: bool,
    ) -> Result<Option<EmojiImage>, HistoryError> {
        let path = self.originals.cache.join("emoji-v1.sqlite");
        self.read(|_| {
            if !path.is_file() {
                return Ok(None);
            }
            let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            // Reopening the picker checks freshness without rereading every image.
            db.query_row(
                "SELECT mime, CASE WHEN ?3 THEN body ELSE X'' END, expires
                 FROM emoji WHERE id=?1 AND expires>?2 AND length(body) BETWEEN 1 AND 16777216",
                (id, now(), load_body),
                |row| {
                    Ok(EmojiImage {
                        mime: row.get(0)?,
                        bytes: row.get(1)?,
                        expires: row.get(2)?,
                    })
                },
            )
            .optional()
        })
    }

    pub(crate) fn cache_emoji(&mut self, id: &str, image: &EmojiImage) -> Result<(), HistoryError> {
        let root = self.originals.cache.clone();
        // Serialize directory creation with retirement of this history generation.
        self.write(|_| {
            directory(&root).map_err(|_| rusqlite::Error::InvalidPath(root.clone()))?;
            let mut db = Connection::open(root.join("emoji-v1.sqlite"))?;
            let tx = db.transaction()?;
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS emoji (
                    id TEXT UNIQUE NOT NULL, mime TEXT NOT NULL, expires INTEGER NOT NULL, body BLOB NOT NULL
                 ) STRICT;
                 CREATE INDEX IF NOT EXISTS emoji_bytes ON emoji(length(body))"
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO emoji(id,mime,expires,body) VALUES(?,?,?,?)",
                params![id, image.mime, image.expires, image.bytes],
            )?;
            // Sum the compact expression index, without scanning BLOB pages.
            let mut excess = tx.query_row(
                "SELECT sum(length(body)) FROM emoji INDEXED BY emoji_bytes",
                [], |row| row.get::<_, i64>(0),
            )? - DISK_BYTES;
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
        open().cache_emoji("a", &image).unwrap();
        let mut history = open();
        assert_eq!(
            history.cached_emoji("a", true).unwrap().unwrap().bytes,
            image.bytes
        );
        assert!(history.cached_emoji("b", true).unwrap().is_none());
        image.expires = now();
        history.cache_emoji("b", &image).unwrap();
        assert!(history.cached_emoji("b", true).unwrap().is_none());
        history.originals.purge().unwrap();
        assert!(history.cached_emoji("a", true).unwrap().is_none());
    }
}
