use super::{
    AccountHistory, HistoryError, StoredPost,
    posts::{READ, post_permitted},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};

const MAX_TIME: i64 = (1 << 53) - 1;

#[derive(Debug, Deserialize, Serialize)]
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
    pub(super) items: Vec<Item>,
    pub(super) next: Option<Cursor>,
}

// A channel can still be in the old sidebar after a team move. Hidden DMs and
// GMs remain in the catalog even when they are absent from the rendered list.
pub(super) const CANDIDATES: &str = "
    SELECT p.id,p.channel_id,p.last_peer_reaction_at,t.name,p.root_id
    FROM history_post p INDEXED BY history_received_order
    CROSS JOIN joined_team t ON t.team_id=?1
    WHERE p.last_peer_reaction_at IS NOT NULL AND p.last_peer_reaction_at>?4 AND (p.last_peer_reaction_at,p.id)<(?2,?3)
      AND EXISTS (SELECT 1 FROM sidebar_channel s
          WHERE s.team_id=?1 AND s.channel_id=p.channel_id AND s.delete_at=0)
      AND NOT EXISTS (SELECT 1 FROM channel_team_observation c
          WHERE c.channel_id=p.channel_id AND c.team_id<>?1)
    ORDER BY p.last_peer_reaction_at DESC,p.id DESC";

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
    let mut statement = tx.prepare_cached(CANDIDATES)?;
    let mut rows = statement.query(params![team, before.at, before.id, newer_than])?;
    let mut items = Vec::with_capacity(limit);
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let channel: String = row.get(1)?;
        let name: String = row.get(3)?;
        if !post_permitted(tx, &id, Some(&channel), Some(&name))? {
            continue;
        };
        // A signed reply need not include its root. A known restriction on
        // either body still applies even when the other one is visible.
        if let Some(root) = row.get::<_,Option<String>>(4)?
            && tx.prepare_cached("SELECT 1 FROM history_post WHERE id=?1
                UNION ALL SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at IS NOT NULL
                UNION ALL SELECT 1 FROM history_post_deletion WHERE channel_id=?2 AND post_id=?1")?.exists(params![root,channel])?
            && !post_permitted(tx, &root, Some(&channel), Some(&name))?
        {
            continue;
        }
        items.push(Cursor {
            at: row.get(2)?,
            id,
        });
        if items.len() == limit {
            break;
        }
    }
    Ok(items)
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
                    rows.retain(|reaction| reaction.user_id != post.user_id);
                }
                items.push(Item { at: key.at, post });
                if more && items.len() == limit {
                    next = Some(key);
                }
            }
            Ok(Page { items, next })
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
    Initialize,
    Seen { through: i64 },
    Select { tab: Tab },
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Activity {
    pub(super) compact_tab: Tab,
    pub(super) seen_through: Option<i64>,
    pub(super) has_new: bool,
}

impl AccountHistory {
    pub(crate) fn reaction_activity(
        &mut self,
        team: &str,
        operation: Operation,
    ) -> Result<Activity, HistoryError> {
        if !is_mattermost_id(team)
            || matches!(operation,Operation::Seen { through } if !(1..=MAX_TIME).contains(&through))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        let behavior = if matches!(operation, Operation::Read) {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        };
        self.database
            .access(&self.owner, behavior, |tx| Ok(operation.apply(tx, team)?))
    }
}

impl Operation {
    fn apply(self, tx: &Transaction<'_>, team: &str) -> rusqlite::Result<Activity> {
        if !tx
            .prepare_cached("SELECT 1 FROM joined_team WHERE team_id=?1")?
            .exists([team])?
        {
            return Ok(Activity::default());
        }
        let mut state = tx.prepare_cached(
            "SELECT seen_through, compact_tab='reactions' FROM history_reaction_view WHERE owner=1 AND team_id=?1"
        )?.query_row([team], |row| Ok(Activity {
            seen_through: row.get(0)?,
            compact_tab: if row.get(1)? { Tab::Reactions } else { Tab::Mentions },
            has_new: false,
        })).optional()?.unwrap_or_default();
        let latest = |since| -> rusqlite::Result<Option<i64>> {
            Ok(candidates(tx, team, None, 1, since)?
                .first()
                .map(|item| item.at))
        };
        let through = match self {
            Self::Select { tab } => {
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
            Self::Initialize if state.seen_through.is_none() => {
                let checkpoint: i64 = tx.query_row("SELECT coalesce(max(c.updated),0) FROM sidebar_channel s
                    JOIN history_sync_checkpoint c ON c.channel_id=s.channel_id WHERE s.team_id=?1 AND s.delete_at=0",
                    [team],|row|row.get(0))?;
                Some(latest(checkpoint)?.unwrap_or(checkpoint))
            }
            Self::Seen { through } if state.seen_through.is_none_or(|old| old < through) => {
                Some(through)
            }
            _ => None,
        };
        if let Some(at) = through {
            tx.execute(
                "INSERT INTO history_reaction_view(team_id,seen_through) VALUES(?1,?2)
                ON CONFLICT(owner,team_id) DO UPDATE SET seen_through=excluded.seen_through",
                params![team, at],
            )?;
            state.seen_through = Some(at);
        }
        if let Some(at) = state.seen_through {
            state.has_new = latest(at)?.is_some();
        }
        Ok(state)
    }
}
