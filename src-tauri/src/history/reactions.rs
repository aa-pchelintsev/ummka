use super::{AccountHistory, HistoryError, HistoryOwner, departure, posts::reserve_observation};
use crate::{realtime::PostReactionAddress, rest::is_mattermost_id};
use rusqlite::{OptionalExtension, Row, Transaction, TransactionBehavior, params, types::Type};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PostReaction {
    pub(super) user_id: String,
    post_id: String,
    channel_id: String,
    emoji_name: String,
    create_at: i64,
    update_at: i64,
    delete_at: i64,
    remote_id: Option<String>,
}

// Match the first appearance of each emoji on the original post, even if
// the author started a group that other people joined later.
pub(super) fn retain_peer_badges(rows: &mut Vec<PostReaction>, author: &str) {
    if !rows.iter().any(|r| r.user_id == author) {
        return;
    }
    let mut order = std::collections::HashMap::new();
    for (index, row) in rows.iter().enumerate() {
        order.entry(row.emoji_name.clone()).or_insert(index);
    }
    rows.retain(|r| r.user_id != author);
    rows.sort_by_key(|r| order[&r.emoji_name]);
}

// The verified parent supplies the post and channel IDs. All stored reactions are active.
type StoredReaction = (String, String, i64, i64, bool, Option<String>);

fn valid(rows: &[PostReaction], post_id: &str, channel_id: &str) -> bool {
    let mut identities = HashSet::with_capacity(rows.len());
    rows.iter().all(|row| {
        row.post_id == post_id
            && (row.channel_id.is_empty() || row.channel_id == channel_id)
            && is_mattermost_id(&row.user_id)
            && (1..=64).contains(&row.emoji_name.len())
            && row
                .emoji_name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_+-".contains(&byte))
            && (1..=MAX_SAFE_INTEGER).contains(&row.create_at)
            && (1..=MAX_SAFE_INTEGER).contains(&row.update_at)
            && row.delete_at == 0
            && identities.insert((&row.user_id, &row.emoji_name))
    })
}

pub(super) fn encode(
    rows: &[PostReaction],
    post_id: &str,
    channel_id: &str,
) -> Result<String, HistoryError> {
    if !valid(rows, post_id, channel_id) {
        return Err(HistoryError::InvalidPost);
    }
    let payload: Vec<_> = rows
        .iter()
        .map(|row| {
            (
                &row.user_id,
                &row.emoji_name,
                row.create_at,
                row.update_at,
                !row.channel_id.is_empty(),
                row.remote_id.as_deref(),
            )
        })
        .collect();
    serde_json::to_string(&payload).map_err(|_| HistoryError::InvalidPost)
}

pub(super) fn from_row(
    row: &Row<'_>,
    column: usize,
    post_id: &str,
    channel_id: &str,
) -> rusqlite::Result<Option<Vec<PostReaction>>> {
    let Some(raw) = row.get::<_, Option<String>>(column)? else {
        return Ok(None);
    };
    let invalid =
        |error| rusqlite::Error::FromSqlConversionFailure(column, Type::Text, Box::new(error));
    let rows: Vec<StoredReaction> = serde_json::from_str(&raw).map_err(invalid)?;
    let reactions: Vec<_> = rows
        .into_iter()
        .map(
            |(user_id, emoji_name, create_at, update_at, has_channel, remote_id)| PostReaction {
                user_id,
                post_id: post_id.to_owned(),
                channel_id: if has_channel {
                    channel_id.to_owned()
                } else {
                    String::new()
                },
                emoji_name,
                create_at,
                update_at,
                delete_at: 0,
                remote_id,
            },
        )
        .collect();
    if !valid(&reactions, post_id, channel_id) {
        return Err(invalid(serde::de::Error::custom(
            "invalid stored reactions",
        )));
    }
    Ok(Some(reactions))
}

pub(super) fn store(
    tx: &Transaction<'_>,
    post_id: &str,
    channel_id: &str,
    update_at: i64,
    observation: i64,
    payload: &str,
) -> rusqlite::Result<bool> {
    let changed = tx
        .prepare_cached(
            "UPDATE history_post SET reactions=?5, reaction_update_at=?3, reaction_observation=?4
         WHERE id=?1 AND channel_id=?2
           AND coalesce(reaction_event_observation,0) < ?4
           AND (reaction_update_at IS NULL OR (reaction_update_at,reaction_observation)<(?3,?4))",
        )?
        .execute(params![
            post_id,
            channel_id,
            update_at,
            observation,
            payload
        ])?;
    Ok(changed != 0)
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionSnapshot {
    pub(super) reactions: Vec<PostReaction>,
    observation: String,
}

impl ReactionSnapshot {
    pub(super) fn at(reactions: Vec<PostReaction>, projection: i64) -> Self {
        Self {
            reactions,
            observation: projection.to_string(),
        }
    }
}

fn read_confirmed(
    tx: &Transaction<'_>,
    post_id: &str,
    channel_id: &str,
) -> Result<Option<ReactionSnapshot>, HistoryError> {
    let rows = tx
        .prepare_cached(CONFIRMED)?
        .query_row(params![post_id, channel_id], |row| {
            from_row(row, 0, post_id, channel_id)
        })
        .optional()?
        .flatten();
    let Some(rows) = rows else {
        return Ok(None);
    };
    // Publish in disk observation order. A newly accepted higher Post.updateAt
    // can come from an earlier dispatch in the normal history ordering.
    Ok(Some(ReactionSnapshot::at(rows, projection(tx)?)))
}

pub(super) fn projection(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    tx.prepare_cached("SELECT priority FROM history_post_observation WHERE owner=1")?
        .query_row([], |row| row.get(0))
}

pub(crate) struct ReactionLoad {
    owner: HistoryOwner,
    address: PostReactionAddress,
    event: i64,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum ReactionRead<T> {
    Unavailable,
    Confirmed { snapshot: ReactionSnapshot },
    Needed { load: T },
}

const CONFIRMED: &str = "SELECT reactions FROM history_post WHERE id=?1 AND channel_id=?2
       AND reaction_event_observation <= coalesce(reaction_observation,0)";
const DIRTY: &str =
    "SELECT reaction_event_observation FROM history_post WHERE id=?1 AND channel_id=?2
       AND reaction_event_observation > coalesce(reaction_observation,0)";
const EXISTS: &str = "SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2";
const INVALIDATE: &str =
    "UPDATE history_post SET reaction_event_observation=?3 WHERE id=?1 AND channel_id=?2";

fn dirty_event(
    tx: &Transaction<'_>,
    post_id: &str,
    channel_id: &str,
) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached(DIRTY)?
        .query_row(params![post_id, channel_id], |row| row.get(0))
        .optional()
}

impl AccountHistory {
    pub(crate) fn invalidate_post_reactions(
        &mut self,
        changes: Vec<PostReactionAddress>,
    ) -> Result<Vec<PostReactionAddress>, HistoryError> {
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                let mut existing = tx.prepare_cached(
                    "SELECT user_id=(SELECT user_id FROM history_owner WHERE slot=1) FROM history_post WHERE id=?1 AND channel_id=?2"
                )?;
                let mut queue = tx.prepare_cached(
                    "INSERT INTO history_reaction_work(channel_id,post_id,revision) VALUES(?2,?1,?3)
                     ON CONFLICT(channel_id,post_id) DO UPDATE SET revision=excluded.revision"
                )?;
                let mut invalidate = tx.prepare_cached(INVALIDATE)?;
                let order = reserve_observation(tx)?;
                let mut marked = Vec::new();
                let mut seen = HashSet::new();
                for address in changes {
                    if !seen.insert(address.clone())
                        || departure::is_departed(tx, &address.channel_id)?
                    {
                        continue;
                    }
                    let own: Option<bool> = existing.query_row(params![address.post_id,address.channel_id],|row|row.get(0)).optional()?;
                    let args = params![address.post_id, address.channel_id, order];
                    if own.is_some() {
                        invalidate.execute(args)?;
                    }
                    if own != Some(false) {
                        queue.execute(args)?;
                    }
                    marked.push(address);
                }
                Ok(marked)
            })
    }

    pub(crate) fn begin_live_reaction_load(
        &mut self,
        address: PostReactionAddress,
        exact: bool,
    ) -> Result<ReactionRead<ReactionLoad>, HistoryError> {
        if !is_mattermost_id(&address.post_id) || !is_mattermost_id(&address.channel_id) {
            return Err(HistoryError::InvalidPost);
        }
        let transaction = if exact {
            TransactionBehavior::Immediate
        } else {
            TransactionBehavior::Deferred
        };
        self.database.access(&self.owner, transaction, |tx| {
            if departure::is_departed(tx, &address.channel_id)? {
                return Ok(ReactionRead::Unavailable);
            }
            let event = if exact {
                let ids = params![address.post_id, address.channel_id];
                if !tx.prepare_cached(EXISTS)?.exists(ids)? {
                    return Ok(ReactionRead::Unavailable);
                }
                // A pending event read may predate the confirmed action.
                let event = reserve_observation(tx)?;
                tx.prepare_cached(INVALIDATE)?.execute(params![
                    address.post_id,
                    address.channel_id,
                    event
                ])?;
                Some(event)
            } else {
                dirty_event(tx, &address.post_id, &address.channel_id)?
            };
            let Some(event) = event else {
                return Ok(
                    match read_confirmed(tx, &address.post_id, &address.channel_id)? {
                        Some(snapshot) => ReactionRead::Confirmed { snapshot },
                        None => ReactionRead::Unavailable,
                    },
                );
            };
            Ok(ReactionRead::Needed {
                load: ReactionLoad {
                    owner: self.owner.clone(),
                    address,
                    event,
                },
            })
        })
    }

    pub(crate) fn store_live_reactions(
        &mut self,
        load: ReactionLoad,
        rows: Vec<PostReaction>,
    ) -> Result<Option<ReactionSnapshot>, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        let PostReactionAddress {
            channel_id,
            post_id,
        } = load.address;
        let payload = encode(&rows, &post_id, &channel_id)?;
        self.database.access(&self.owner, TransactionBehavior::Immediate, |tx| {
            if departure::is_departed(tx, &channel_id)? {
                return Ok(None);
            }
            if dirty_event(tx, &post_id, &channel_id)? != Some(load.event) {
                // Another window or a complete signed page may have won.
                return read_confirmed(tx, &post_id, &channel_id);
            }
            let order = reserve_observation(tx)?;
            tx.prepare_cached(
                "UPDATE history_post SET reactions=?4,reaction_observation=?3,reaction_event_observation=?3
                  WHERE id=?1 AND channel_id=?2",
            )?.execute(params![post_id, channel_id, order, payload])?;
            // The exact GET has no Post.updateAt. Retain that floor and fence
            // history loads that started before the exact result was accepted.
            Ok(Some(ReactionSnapshot::at(rows, order)))

        })
    }
}
