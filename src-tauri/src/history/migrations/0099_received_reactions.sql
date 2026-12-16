CREATE TRIGGER history_received_reactions
AFTER UPDATE OF reactions, user_id, type, from_webhook ON history_post
WHEN NEW.reactions IS NOT NULL OR OLD.last_peer_reaction_at IS NOT NULL
BEGIN
    UPDATE history_post SET last_peer_reaction_at = (
        SELECT max(json_extract(r.value, '$[3]'))
        FROM json_each(NEW.reactions) r
        WHERE json_extract(r.value, '$[0]') <> NEW.user_id
          AND NEW.user_id = (SELECT user_id FROM history_owner WHERE slot = NEW.owner)
          AND NEW.type NOT GLOB 'system_*' AND NEW.type <> 'ephemeral'
          AND NEW.from_webhook IS NOT 1
    ) WHERE id = NEW.id;
END;
