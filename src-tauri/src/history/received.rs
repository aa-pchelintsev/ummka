use super::{AccountHistory, HistoryError, StoredPost, posts::read_permitted_post};
use crate::rest::is_mattermost_id;
use rusqlite::{Transaction, params};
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
    SELECT p.id,p.channel_id,p.last_peer_reaction_at,t.name
    FROM history_post p INDEXED BY history_received_order
    CROSS JOIN joined_team t ON t.team_id=?1
    WHERE p.last_peer_reaction_at IS NOT NULL AND (p.last_peer_reaction_at,p.id)<(?2,?3)
      AND EXISTS (SELECT 1 FROM sidebar_channel s
          WHERE s.team_id=?1 AND s.channel_id=p.channel_id AND s.delete_at=0)
      AND NOT EXISTS (SELECT 1 FROM channel_team_observation c
          WHERE c.channel_id=p.channel_id AND c.team_id<>?1)
    ORDER BY p.last_peer_reaction_at DESC,p.id DESC";

fn page(
    tx: &Transaction<'_>,
    team: &str,
    before: Option<Cursor>,
    limit: usize,
) -> rusqlite::Result<Page> {
    let before = before.unwrap_or(Cursor {
        at: MAX_TIME + 1,
        id: String::new(),
    });
    let mut statement = tx.prepare_cached(CANDIDATES)?;
    let mut rows = statement.query(params![team, before.at, before.id])?;
    let mut items: Vec<Item> = Vec::with_capacity(limit);
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let channel: String = row.get(1)?;
        let name: String = row.get(3)?;
        let Some(mut post) = read_permitted_post(tx, &id, Some(&channel), Some(&name))? else {
            continue;
        };
        // A signed reply need not include its root. A known restriction on
        // either body still applies even when the other one is visible.
        if let Some(root) = &post.root_id
            && tx.prepare_cached("SELECT 1 FROM history_post WHERE id=?1
                UNION ALL SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at IS NOT NULL
                UNION ALL SELECT 1 FROM history_post_deletion WHERE channel_id=?2 AND post_id=?1")?.exists(params![root,channel])?
            && read_permitted_post(tx, root, Some(&channel), Some(&name))?.is_none()
        {
            continue;
        }
        if items.len() == limit {
            let next = items.last().map(|item| Cursor {
                at: item.at,
                id: item.post.id.clone(),
            });
            return Ok(Page { items, next });
        }
        if let Some(rows) = &mut post.reactions {
            rows.retain(|reaction| reaction.user_id != post.user_id);
        }
        items.push(Item {
            at: row.get(2)?,
            post,
        });
    }
    Ok(Page { items, next: None })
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
        self.read(|tx| page(tx, team, before, limit))
    }
}
