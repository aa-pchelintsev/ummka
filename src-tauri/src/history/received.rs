use super::{
    AccountHistory, HistoryError, StoredPost,
    posts::{READ, post_permitted},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

const MAX_TIME: i64 = (1 << 53) - 1;

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Cursor {
    at: i64,
    id: String,
}

#[derive(Debug, Serialize)]
pub(crate) struct Item {
    pub(super) at: i64,
    pub(super) post: StoredPost,
}

#[derive(Debug, Serialize)]
pub(crate) struct Page {
    pub(super) membership: String,
    pub(super) items: Vec<Item>,
    pub(super) next: Option<Cursor>,
}

// A channel can still be in the old sidebar after a team move. Hidden DMs and
// GMs remain in the catalog even when they are absent from the rendered list.
pub(super) const CHANNELS: &str = "
    SELECT s.channel_id,t.name,coalesce(a.cutoff,0)
    FROM sidebar_channel s JOIN joined_team t USING(team_id)
    LEFT JOIN history_access a ON a.channel_id=s.channel_id AND a.thread_id=''
    WHERE s.team_id=?1 AND s.delete_at=0
    AND NOT EXISTS (
        SELECT 1 FROM channel_team_observation c WHERE c.channel_id=s.channel_id AND c.team_id<>?1
    ) AND NOT EXISTS (
        SELECT 1 FROM permalink_restriction r WHERE r.channel_id=s.channel_id AND r.post_id=''
    ) AND NOT EXISTS (
        SELECT 1 FROM channel_membership_change m WHERE m.channel_id=s.channel_id AND m.departed=1
    )";
pub(super) const CANDIDATES: &str = "
    SELECT p.id,p.last_peer_reaction_at,p.root_id,p.create_at
    FROM history_post p INDEXED BY history_received_order
    WHERE p.channel_id=?1 AND p.last_peer_reaction_at IS NOT NULL
      AND p.last_peer_reaction_at>?4 AND (p.last_peer_reaction_at,p.id)<(?2,?3)
    ORDER BY p.last_peer_reaction_at DESC,p.id DESC";

// Inspect at most one page plus one key. For short tails seek directly
// past the signed cutoff. For larger ones seek by reaction time instead.
pub(super) const LARGE_TAIL: &str = "
    SELECT 1 FROM history_post INDEXED BY history_received_time
    WHERE channel_id=?1 AND last_peer_reaction_at IS NOT NULL AND create_at>?2
    LIMIT 1 OFFSET 31";
pub(super) const AFTER_CUTOFF: &str = "
    SELECT p.id,p.last_peer_reaction_at,p.root_id
    FROM history_post p INDEXED BY history_received_time
    WHERE p.channel_id=?1 AND p.last_peer_reaction_at IS NOT NULL
      AND p.create_at>?5 AND p.last_peer_reaction_at>?4
      AND (p.last_peer_reaction_at,p.id)<(?2,?3)";

fn candidates(
    tx: &Transaction<'_>,
    team: &str,
    before: Option<Cursor>,
    limit: usize,
    newer_than: i64,
) -> rusqlite::Result<Vec<Cursor>> {
    let before = before.unwrap_or(Cursor {
        at: MAX_TIME + 1,
        id: String::new(),
    });
    let mut channels = tx.prepare_cached(CHANNELS)?;
    let mut statement = tx.prepare_cached(CANDIDATES)?;
    let mut after_cutoff = tx.prepare_cached(AFTER_CUTOFF)?;
    let mut large_tail = tx.prepare_cached(LARGE_TAIL)?;
    let mut items: Vec<Cursor> = Vec::with_capacity(limit + 1);
    let mut eligible = channels.query([team])?;
    while let Some(entry) = eligible.next()? {
        let channel: String = entry.get(0)?;
        let name: String = entry.get(1)?;
        let cutoff: i64 = entry.get(2)?;
        let mut skipped = 0;
        let mut ordered = cutoff == 0 || large_tail.exists(params![channel, cutoff])?;
        let mut rows = if !ordered {
            after_cutoff.query(params![channel, before.at, before.id, newer_than, cutoff])?
        } else {
            statement.query(params![channel, before.at, before.id, newer_than])?
        };
        while let Some(row) = rows.next()? {
            let key = Cursor {
                id: row.get(0)?,
                at: row.get(1)?,
            };
            let position = items.partition_point(|current| current > &key);
            if position == limit {
                if ordered {
                    break;
                }
                continue;
            }
            // A cutoff can hide the newest reaction keys even with a large
            // visible tail. Continue strictly below the last skipped key.
            if ordered && cutoff > 0 && row.get::<_, i64>(3)? <= cutoff {
                skipped += 1;
                if skipped == 32 {
                    ordered = false;
                    drop(rows);
                    rows =
                        after_cutoff.query(params![channel, key.at, key.id, newer_than, cutoff])?;
                }
                continue;
            }
            if !permitted(tx, row, &key.id, &channel, &name)? {
                continue;
            }
            items.insert(position, key);
            items.truncate(limit);
        }
    }
    Ok(items)
}

fn permitted(
    tx: &Transaction<'_>,
    row: &rusqlite::Row<'_>,
    id: &str,
    channel: &str,
    name: &str,
) -> rusqlite::Result<bool> {
    if !post_permitted(tx, id, Some(channel), Some(name))? {
        return Ok(false);
    }
    // A signed reply need not include its root. A known restriction
    // still applies even when the reply itself is visible.
    match row.get::<_, Option<String>>(2)? {
        Some(root) => super::posts::reaction_root_permitted(tx, &root, channel, name),
        None => Ok(true),
    }
}

// One-time capture only. A point or event can confirm a newer body before
// the channel checkpoint advances, even when reactions are still unknown.
fn confirmed_boundary(tx: &Transaction<'_>, team: &str, mut latest: i64) -> rusqlite::Result<i64> {
    let mut channels = tx.prepare_cached(CHANNELS)?;
    let mut eligible = channels.query([team])?;
    let mut bodies = tx.prepare_cached(
        "SELECT p.id,p.update_at,p.root_id FROM history_post p INDEXED BY history_post_by_channel
         LEFT JOIN history_body_access b ON b.post_id=p.id
         WHERE p.channel_id=?1 AND p.update_at>?2 AND (?3=0 OR p.create_at>?3)
           AND (b.post_id IS NULL OR (b.channel_id=p.channel_id AND p.update_at=b.body_version
                AND b.body_version=b.known_version AND b.confirmed_at>coalesce(b.denied_at,0)))
         ORDER BY p.update_at DESC",
    )?;
    while let Some(entry) = eligible.next()? {
        let channel: String = entry.get(0)?;
        let name: String = entry.get(1)?;
        let mut rows = bodies.query(params![channel, latest, entry.get::<_, i64>(2)?])?;
        while let Some(row) = rows.next()? {
            if permitted(tx, row, &row.get::<_, String>(0)?, &channel, &name)? {
                latest = row.get(1)?;
                break;
            }
        }
    }
    Ok(latest)
}

impl AccountHistory {
    pub(crate) fn read_received_reactions(
        &mut self,
        team: &str,
        before: Option<Cursor>,
        limit: usize,
    ) -> Result<Page, HistoryError> {
        if !is_mattermost_id(team)
            || !(1..=30).contains(&limit)
            || before
                .as_ref()
                .is_some_and(|c| !(1..=MAX_TIME).contains(&c.at) || !is_mattermost_id(&c.id))
        {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let keys = candidates(tx, team, before, limit + 1, 0)?;
            let mut query = tx.prepare_cached(READ)?;
            let mut items = Vec::with_capacity(limit);
            let mut next = None;
            let more = keys.len() > limit;
            for key in keys.into_iter().take(limit) {
                let mut post = query.query_row([&key.id], StoredPost::from_row)?;
                if let Some(rows) = &mut post.reactions {
                    super::reactions::retain_peer_badges(rows, &post.user_id);
                }
                items.push(Item { at: key.at, post });
                if more && items.len() == limit {
                    next = Some(key);
                }
            }
            Ok(Page {
                items,
                next,
                membership: membership(tx, team)?,
            })
        })
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Tab {
    #[default]
    Mentions,
    Reactions,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Operation {
    Read,
    Capture,
    Initialize {
        captured: i64,
        recovered: i64,
        membership: String,
    },
    Seen {
        through: i64,
        membership: String,
    },
    Select {
        tab: Tab,
        membership: String,
    },
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Activity {
    pub(super) membership: String,
    pub(super) compact_tab: Tab,
    pub(super) seen_through: Option<i64>,
    pub(super) has_new: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) baseline: Option<i64>,
}

impl AccountHistory {
    pub(crate) fn reaction_activity(
        &mut self,
        team: &str,
        operation: Operation,
    ) -> Result<Activity, HistoryError> {
        if !is_mattermost_id(team)
            || matches!(operation, Operation::Initialize{captured,recovered,..} if !(0..=MAX_TIME).contains(&captured) || !(0..=MAX_TIME).contains(&recovered))
            || matches!(operation,Operation::Seen { through,.. } if !(1..=MAX_TIME).contains(&through))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        let behavior = if matches!(operation, Operation::Read | Operation::Capture) {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        };
        self.database
            .access(&self.owner, behavior, |tx| Ok(operation.apply(tx, team)?))
    }
}

// A team ID survives rejoining. The last departure distinguishes visits
// and signed recovery snapshots from an earlier membership in this login.
fn membership(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<String> {
    tx.prepare_cached(
        "SELECT CAST(coalesce(d.observation,0) AS TEXT)
        FROM joined_team t LEFT JOIN permalink_team_departure d USING(team_id)
        WHERE t.team_id=?1",
    )?
    .query_row([team], |row| row.get(0))
    .optional()
    .map(Option::unwrap_or_default)
}

impl Operation {
    fn apply(self, tx: &Transaction<'_>, team: &str) -> rusqlite::Result<Activity> {
        let current = membership(tx, team)?;
        if current.is_empty() {
            return Ok(Activity::default());
        }
        let mut state = tx.prepare_cached(
            "SELECT seen_through, compact_tab='reactions' FROM history_reaction_view WHERE owner=1 AND team_id=?1"
        )?.query_row([team], |row| Ok(Activity {
            membership: String::new(),
            seen_through: row.get(0)?,
            compact_tab: if row.get(1)? { Tab::Reactions } else { Tab::Mentions },
            has_new: false,
            baseline:None,
        })).optional()?.unwrap_or_default();
        state.membership = current;
        let latest = |since| -> rusqlite::Result<Option<i64>> {
            Ok(candidates(tx, team, None, 1, since)?
                .first()
                .map(|item| item.at))
        };
        let through = match self {
            Self::Select { tab, membership } if membership == state.membership => {
                let name = match tab {
                    Tab::Mentions => "mentions",
                    Tab::Reactions => "reactions",
                };
                tx.execute(
                    "INSERT INTO history_reaction_view(team_id,compact_tab) VALUES(?1,?2)
                    ON CONFLICT(owner,team_id) DO UPDATE SET compact_tab=excluded.compact_tab",
                    params![team, name],
                )?;
                state.compact_tab = tab;
                None
            }
            Self::Capture if state.seen_through.is_none() => {
                // Freeze the local half before recovery. Initialize also needs
                // the maximum of the signed pages from that recovery, never a
                // new snapshot of checkpoints that live reads could advance.
                let checkpoint: i64 = tx.query_row(
                    &format!(
                        "SELECT coalesce(max(max(c.updated,coalesce(m.value,0))),0)
                        FROM ({CHANNELS}) s JOIN history_sync_checkpoint c USING(channel_id)
                        LEFT JOIN json_each(c.thread_marks) m ON true"
                    ),
                    [team],
                    |row| row.get(0),
                )?;
                let known = latest(checkpoint)?.unwrap_or(checkpoint);
                state.baseline = Some(confirmed_boundary(tx, team, known)?);
                return Ok(state);
            }
            Self::Initialize {
                captured,
                recovered,
                membership,
            } if membership == state.membership && state.seen_through.is_none() => {
                Some(captured.max(recovered))
            }
            Self::Seen {
                through,
                membership,
            } if membership == state.membership => match state.seen_through {
                None => {
                    tx.execute(
                            "INSERT INTO history_reaction_view(team_id,pending_through) VALUES(?1,?2)
                             ON CONFLICT(owner,team_id) DO UPDATE SET
                             pending_through=max(coalesce(pending_through,0),excluded.pending_through)",
                            params![team,through],
                        )?;
                    None
                }
                Some(old) if old < through => Some(through),
                _ => None,
            },
            _ => None,
        };
        if let Some(at) = through {
            state.seen_through = Some(tx.query_row(
                "INSERT INTO history_reaction_view(team_id,seen_through) VALUES(?1,?2)
                ON CONFLICT(owner,team_id) DO UPDATE SET
                seen_through=max(excluded.seen_through,coalesce(pending_through,0)),
                pending_through=NULL RETURNING seen_through",
                params![team, at],
                |row| row.get(0),
            )?);
        }
        if let Some(at) = state.seen_through {
            state.has_new = latest(at)?.is_some();
        }
        Ok(state)
    }
}
