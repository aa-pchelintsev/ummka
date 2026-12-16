CREATE TRIGGER history_received_reactions
AFTER UPDATE OF reactions, user_id, type, from_webhook, channel_id, create_at ON history_post
WHEN NEW.reactions IS NOT NULL OR OLD.last_peer_reaction_at IS NOT NULL
BEGIN
    UPDATE history_post SET last_peer_reaction_at = (
        SELECT max(json_extract(r.value, '$[3]'))
        FROM json_each(NEW.reactions) r
        WHERE json_extract(r.value, '$[0]') <> NEW.user_id
          AND NEW.user_id = (SELECT user_id FROM history_owner WHERE slot = NEW.owner)
          AND NEW.type NOT GLOB 'system_*' AND NEW.type <> 'ephemeral'
          AND NEW.from_webhook IS NOT 1
    ), reaction_hidden = EXISTS (
        SELECT 1 FROM history_access
        WHERE channel_id = NEW.channel_id AND thread_id = '' AND cutoff >= NEW.create_at
    ) WHERE id = NEW.id;
END;
