use super::{AccountHistory, HistoryError};
use crate::rest::is_mattermost_id;
use rusqlite::params;
use serde::{Deserialize, Serialize};

const LIMIT: i64 = 27;
const LIST: &str = "SELECT emoji_id, name FROM recent_emoji ORDER BY position DESC LIMIT ?1";
const TRIM: &str = "DELETE FROM recent_emoji WHERE position <= (
    SELECT position FROM recent_emoji ORDER BY position DESC LIMIT 1 OFFSET ?1)";

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum RecentEmoji {
    Standard { name: String },
    Custom { id: String, name: String },
}

impl AccountHistory {
    pub(crate) fn read_recent_emoji(&mut self) -> Result<Vec<RecentEmoji>, HistoryError> {
        self.read(|tx| {
            tx.prepare_cached(LIST)?
                .query_map([LIMIT], |row| {
                    let name = row.get(1)?;
                    Ok(match row.get::<_, Option<String>>(0)? {
                        Some(id) => RecentEmoji::Custom { id, name },
                        None => RecentEmoji::Standard { name },
                    })
                })?
                .collect()
        })
    }

    pub(crate) fn remember_recent_emoji(
        &mut self,
        choice: &RecentEmoji,
    ) -> Result<(), HistoryError> {
        let (id, name) = match choice {
            RecentEmoji::Standard { name } => (None, name),
            RecentEmoji::Custom { id, name } if is_mattermost_id(id) => (Some(id), name),
            RecentEmoji::Custom { .. } => return Err(HistoryError::InvalidRecentEmoji),
        };
        let max_len = if id.is_some() { 64 } else { 128 };
        if name.is_empty()
            || name.len() > max_len
            || !name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_+-".contains(&byte))
        {
            return Err(HistoryError::InvalidRecentEmoji);
        }
        self.write(|tx| {
            // A new rowid orders concurrent selections by the serialized SQLite transaction.
            tx.prepare_cached(
                "INSERT OR REPLACE INTO recent_emoji(emoji_id, name)
                 SELECT ?1, ?2 WHERE NOT EXISTS (SELECT 1 FROM deleted_emoji WHERE emoji_id=?1)",
            )?
            .execute(params![id, name])?;
            tx.prepare_cached(TRIM)?.execute([LIMIT])?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests;
