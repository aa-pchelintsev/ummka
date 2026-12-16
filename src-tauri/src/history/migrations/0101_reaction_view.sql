CREATE TABLE history_reaction_view (
    owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE,
    team_id TEXT NOT NULL,
    seen_through INTEGER CHECK (seen_through BETWEEN 0 AND 9007199254740991),
    pending_through INTEGER CHECK (pending_through IS NULL OR (pending_through BETWEEN 1 AND 9007199254740991 AND seen_through IS NULL)),
    compact_tab TEXT NOT NULL DEFAULT 'mentions' CHECK (compact_tab IN ('mentions','reactions')),
    PRIMARY KEY (owner,team_id)
) STRICT, WITHOUT ROWID;
