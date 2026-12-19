CREATE TABLE history_post (
    id TEXT PRIMARY KEY,
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    root_id TEXT,
    create_at INTEGER NOT NULL,
    update_at INTEGER NOT NULL,
    edit_at INTEGER NOT NULL,
    type TEXT NOT NULL,
    message TEXT NOT NULL,
    message_source TEXT,
    hashtags TEXT NOT NULL,
    is_pinned INTEGER NOT NULL CHECK (is_pinned IN (0, 1))
, from_webhook INTEGER CHECK (from_webhook IN (0, 1)), display_priority TEXT CHECK (display_priority IN ('standard', 'important', 'urgent', 'other')), priority_observation INTEGER CHECK (priority_observation > 0), ai_source TEXT, ai_has_username INTEGER CHECK (ai_has_username IN (0, 1)), cards TEXT, card_update_at INTEGER CHECK (card_update_at > 0), card_observation INTEGER CHECK (card_observation > 0), reactions TEXT, reaction_update_at INTEGER CHECK (reaction_update_at > 0), reaction_observation INTEGER CHECK (reaction_observation > 0), reaction_event_observation INTEGER CHECK (reaction_event_observation > 0), acknowledgement_observation INTEGER CHECK (acknowledgement_observation > 0), acknowledgement_update_at INTEGER CHECK (acknowledgement_update_at > 0), acknowledgements TEXT CHECK (acknowledgements IS NULL OR (acknowledgement_observation IS NOT NULL AND acknowledgement_update_at IS NOT NULL AND json_type(acknowledgements) = 'array')), reminder_observation INTEGER CHECK (reminder_observation > 0), reminder_update_at INTEGER CHECK (reminder_update_at > 0), reminder_target TEXT CHECK (reminder_target IS NULL OR (reminder_observation IS NOT NULL AND reminder_update_at IS NOT NULL AND json_type(reminder_target) = 'object')), channel_event TEXT, channel_mentions TEXT CHECK (channel_mentions IS NULL OR json_type(channel_mentions) = 'object'), channel_mentions_observation INTEGER CHECK (channel_mentions_observation > 0), last_peer_reaction_at INTEGER, reaction_hidden INTEGER NOT NULL DEFAULT 0, reaction_root_at INTEGER, webhook_author TEXT) STRICT, WITHOUT ROWID;
