CREATE TABLE deleted_emoji (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    emoji_id TEXT PRIMARY KEY CHECK (length(emoji_id) = 26)
) STRICT, WITHOUT ROWID;
