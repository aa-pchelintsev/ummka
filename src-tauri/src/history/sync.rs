use std::collections::BTreeMap;

use super::{
    AccountHistory, ChannelPostLoad, HistoryError, PostChange, PostEventWrite,
    posts::reserve_observation,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};

pub(super) const OLDEST_MEMBER: &str = "SELECT min(t) FROM (
       SELECT min((SELECT min(created) FROM history_window_post WHERE window_id=w.id)) AS t
       FROM history_window w WHERE channel_id=?1 AND collapsed=?2
       UNION ALL SELECT min(create_at) FROM history_visible_post WHERE channel_id=?1 AND create_at>0
     )";

// Read the oldest visible member of the one window reaching the current
// channel head. A different saved window cannot prove the gap is filled.
// 'before' excludes a whole millisecond, so start one timestamp inside it.
pub(super) const UNREAD_CONTINUATION: &str = concat!("WITH edge AS MATERIALIZED (
    SELECT o.id AS win, m.created, o.older_pending FROM history_window o
    LEFT JOIN history_access a ON a.channel_id=o.channel_id AND a.thread_id=''
    CROSS JOIN history_window_post m ON m.window_id=o.id
    CROSS JOIN history_visible_post p ON p.id=m.post_id
    WHERE o.channel_id=?1 AND o.collapsed=?2 AND o.recent=1 AND o.covered_from NOT BETWEEN 1 AND ?3 AND (", include_str!("windows/older_hint.sql"), ") IS NOT ''
    ORDER BY m.created,m.tie LIMIT 1
), continuation AS MATERIALIZED (
    SELECT (SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id
            WHERE m.window_id=edge.win AND m.created>edge.created ORDER BY m.created,m.tie LIMIT 1) AS pivot,
           created,win,older_pending FROM edge WHERE created>?3
) SELECT pivot,created,CAST(win AS TEXT) FROM continuation WHERE pivot IS NOT NULL OR older_pending=2");

pub(super) const OLDEST_THREAD_MEMBER: &str =
    "SELECT min(t) FROM (
       SELECT min(lower_time) AS t FROM thread_window
       WHERE channel_id=?1 AND root_id=?2 AND collapsed=?3 AND lower_time>0
       UNION ALL SELECT create_at FROM history_post WHERE id=?2 AND channel_id=?1 AND root_id IS NULL
     )";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Address {
    channel_id: String,
    post_id: String,
    root_id: Option<String>,
    kind: Change,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Change {
    Created,
    Edited,
    Deleted,
}
impl Change {
    fn name(&self) -> &'static str {
        match self {
            Self::Created => "created",
            Self::Edited => "edited",
            Self::Deleted => "deleted",
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Work {
    #[serde(flatten)]
    address: Address,
    revision: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Boundary {
    updated: i64,
    ids: Vec<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    threads: BTreeMap<String, i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    incomplete: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Operation {
    MissingQuote {
        channel_id: String,
        post_id: String,
    },
    Queue {
        changes: Vec<Address>,
    },
    PendingReactions {
        except: Vec<String>,
        except_posts: Vec<String>,
    },
    Pending {
        #[serde(default)]
        except: Vec<String>,
    },
    OldestMember {
        channel_id: String,
        collapsed: bool,
    },
    UnreadContinuation {
        channel_id: String,
        collapsed: bool,
        last_viewed_at: i64,
    },
    OldestThreadMember {
        channel_id: String,
        root_id: String,
        collapsed: bool,
    },
    Members {
        channel_id: String,
        root_id: Option<String>,
        after: String,
    },
    Finish {
        channel_id: String,
        post_id: String,
        revision: String,
        #[serde(default)]
        ownership_only: bool,
    },
    Retain {
        channels: Vec<String>,
    },
    Forget {
        channel_id: String,
    },
    Checkpoint {
        channel_id: String,
        collapsed: bool,
    },
    Advance {
        channel_id: String,
        collapsed: bool,
        expected: Option<Boundary>,
        next: Boundary,
    },
}
#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum State {
    MissingQuote(Option<super::QuoteReference>),
    Reactions(Vec<ReactionWork>),
    Work(Vec<Work>),
    Members(Vec<SavedBody>),
    Continuation(Option<Continuation>),
    Oldest(Option<i64>),
    Checkpoint(Option<Boundary>),
    Changed(bool),
    Queued {
        revision: String,
        deletions: BTreeMap<String, PostEventWrite>,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Continuation {
    pub(super) post_id: Option<String>,
    pub(super) oldest: i64,
    pub(super) window_id: String,
}

#[derive(Serialize)]
pub(crate) struct SavedBody {
    id: String,
    reply: bool,
}

fn saved_body(row: &rusqlite::Row<'_>) -> rusqlite::Result<SavedBody> {
    Ok(SavedBody {
        id: row.get(0)?,
        reply: row.get(1)?,
    })
}

pub(super) const CHANNEL_BODIES: &str = "SELECT id,root_id IS NOT NULL FROM history_visible_post WHERE channel_id=?1 AND id>?2 ORDER BY id LIMIT 60";

// Walk the root's ID range directly. An optional root filter on CHANNEL_BODIES
// makes SQLite visit every post in the channel for even a one-reply thread.
pub(super) const THREAD_BODIES: &str =
    "SELECT id,root_id IS NOT NULL FROM history_visible_post WHERE id=?3 AND channel_id=?1 AND id>?2
     UNION ALL
     SELECT r.id,1 FROM history_post r INDEXED BY history_post_replies
     CROSS JOIN history_visible_post v ON v.id=r.id
     WHERE r.root_id=?3 AND r.channel_id=?1 AND r.id>?2 AND r.id<>?3
     ORDER BY 1 LIMIT 60";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReactionWork {
    channel_id: String,
    post_id: String,
    revision: String,
    action: String,
    peer: bool,
}

// The address alone proves neither ownership nor visibility. A signed
// observation that overtook this event can retire work without another GET.
pub(super) const PENDING_REACTIONS: &str = "SELECT w.channel_id,w.post_id,w.revision,
    CASE WHEN p.id IS NULL THEN 'body'
         WHEN p.reaction_observation>=w.revision THEN 'done'
         WHEN NOT EXISTS (SELECT 1 FROM history_visible_post v WHERE v.id=p.id) THEN 'hidden'
         WHEN p.reaction_event_observation>=w.revision THEN 'dirty'
         ELSE 'exact' END,
    p.id IS NOT NULL AND p.user_id<>(SELECT user_id FROM history_owner WHERE slot=1)
    FROM history_reaction_work w LEFT JOIN history_post p ON p.id=w.post_id AND p.channel_id=w.channel_id
    WHERE w.channel_id NOT IN (SELECT value FROM json_each(?1))
    AND w.post_id NOT IN (SELECT value FROM json_each(?2))
    ORDER BY w.channel_id,w.post_id LIMIT 32";

pub(super) const FINISH_UNCACHED_REACTION: &str =
    "DELETE FROM history_reaction_work WHERE channel_id=?1 AND post_id=?2 AND revision=?3
     AND NOT EXISTS (SELECT 1 FROM history_post WHERE id=?2 AND channel_id=?1)";

impl Operation {
    pub(crate) fn apply(self, history: &mut AccountHistory) -> Result<State, HistoryError> {
        let validate = |s: &str| {
            if is_mattermost_id(s) {
                Ok(())
            } else {
                Err(HistoryError::InvalidPost)
            }
        };
        match self {
            Self::MissingQuote {
                channel_id,
                post_id,
            } => {
                validate(&channel_id)?;
                validate(&post_id)?;
                Ok(State::MissingQuote(
                    history.missing_quote(&channel_id, &post_id)?,
                ))
            }
            Self::Queue { changes } => {
                if changes.len() > 32 {
                    return Err(HistoryError::InvalidPost);
                }
                for c in &changes {
                    validate(&c.channel_id)?;
                    validate(&c.post_id)?;
                    if let Some(root) = &c.root_id {
                        validate(root)?;
                        if root == &c.post_id {
                            return Err(HistoryError::InvalidPost);
                        }
                    }
                }
                let owner = history.owner.clone();
                history.database.access(
                    &owner,
                    rusqlite::TransactionBehavior::Immediate,
                    |tx| {
                        let revision = reserve_observation(tx)?;
                        let mut deleted = BTreeMap::<String, BTreeMap<String, Option<String>>>::new();
                        for change in &changes {
                            if matches!(change.kind, Change::Deleted) {
                                deleted.entry(change.channel_id.clone()).or_default()
                                    .insert(change.post_id.clone(), change.root_id.clone());
                            }
                        }
                        let mut insert = tx.prepare_cached(
                            "INSERT INTO history_sync_work(channel_id,post_id,root_id,operation,revision)
                             VALUES(?1,?2,?3,?4,?5) ON CONFLICT(channel_id,post_id) DO UPDATE SET
                             root_id=excluded.root_id,operation=CASE WHEN history_sync_work.operation='deleted' THEN 'deleted'
                             WHEN history_sync_work.operation='created' AND excluded.operation='edited' THEN 'created'
                             ELSE excluded.operation END,revision=excluded.revision",
                        )?;
                        for change in changes {
                            if !deleted.get(&change.channel_id)
                                .is_some_and(|ids| ids.contains_key(&change.post_id)) {
                                insert.execute(params![
                                    change.channel_id, change.post_id, change.root_id,
                                    change.kind.name(), revision
                                ])?;
                            }
                        }
                        let mut deletions = BTreeMap::new();
                        for (channel, ids) in deleted {
                            let load = ChannelPostLoad::begin(tx, owner.clone(), channel.clone())?;
                            let mut removals = Vec::new();
                            let mut reply_roots = std::collections::BTreeSet::new();
                            for (id, root) in ids {
                                tx.execute(
                                    "DELETE FROM history_sync_work WHERE channel_id=?1 AND post_id=?2",
                                    params![channel, id],
                                )?;
                                removals.push(PostChange::Remove { id, channel_id: channel.clone() });
                                if let Some(root) = root {
                                    reply_roots.insert(root);
                                }
                            }
                            let roots: Vec<_> = reply_roots.into_iter().collect();
                            deletions.insert(channel, load.commit_events(tx, removals, vec![], &roots)?);
                        }
                        Ok(State::Queued {revision: revision.to_string(), deletions})
                    },
                )
            }
            Self::OldestMember {
                channel_id,
                collapsed,
            } => {
                validate(&channel_id)?;
                history.read(|tx| {
                    tx.prepare_cached(OLDEST_MEMBER)?
                        .query_row(params![channel_id, collapsed], |r| r.get(0))
                        .map(State::Oldest)
                })
            }
            Self::UnreadContinuation {
                channel_id,
                collapsed,
                last_viewed_at,
            } => {
                validate(&channel_id)?;
                if last_viewed_at < 0 {
                    return Err(HistoryError::InvalidPost);
                }
                history.read(|tx| {
                    tx.prepare_cached(UNREAD_CONTINUATION)?
                        .query_row(params![channel_id, collapsed, last_viewed_at], |row| {
                            Ok(Continuation {
                                post_id: row.get(0)?,
                                oldest: row.get(1)?,
                                window_id: row.get(2)?,
                            })
                        })
                        .optional()
                        .map(State::Continuation)
                })
            }
            Self::OldestThreadMember {
                channel_id,
                root_id,
                collapsed,
            } => {
                validate(&channel_id)?;
                validate(&root_id)?;
                history.read(|tx| {
                    tx.prepare_cached(OLDEST_THREAD_MEMBER)?
                        .query_row(params![channel_id, root_id, collapsed], |r| r.get(0))
                        .map(State::Oldest)
                })
            }
            Self::Members {
                channel_id,
                root_id,
                after,
            } => {
                validate(&channel_id)?;
                if let Some(root) = &root_id {
                    validate(root)?;
                }
                if !after.is_empty() {
                    validate(&after)?;
                }
                history.read(|tx| {
                    let bodies = if let Some(root) = root_id {
                        tx.prepare_cached(THREAD_BODIES)?
                            .query_map(params![channel_id, after, root], saved_body)?
                            .collect::<rusqlite::Result<_>>()?
                    } else {
                        tx.prepare_cached(CHANNEL_BODIES)?
                            .query_map(params![channel_id, after], saved_body)?
                            .collect::<rusqlite::Result<_>>()?
                    };
                    Ok(State::Members(bodies))
                })
            }
            Self::PendingReactions {
                except,
                except_posts,
            } => {
                for id in except.iter().chain(&except_posts) {
                    validate(id)?;
                }
                let posts =
                    serde_json::to_string(&except_posts).map_err(|_| HistoryError::InvalidPost)?;
                let excluded =
                    serde_json::to_string(&except).map_err(|_| HistoryError::InvalidPost)?;
                history.read(|tx| {
                    let rows = tx
                        .prepare_cached(PENDING_REACTIONS)?
                        .query_map([excluded, posts], |row| {
                            Ok(ReactionWork {
                                channel_id: row.get(0)?,
                                post_id: row.get(1)?,
                                revision: row.get::<_, i64>(2)?.to_string(),
                                action: row.get(3)?,
                                peer: row.get(4)?,
                            })
                        })?
                        .collect::<rusqlite::Result<_>>()?;
                    Ok(State::Reactions(rows))
                })
            }
            Self::Pending { except } => {
                for channel in &except {
                    validate(channel)?;
                }
                let excluded =
                    serde_json::to_string(&except).map_err(|_| HistoryError::InvalidPost)?;
                history.read(|tx| {
                    let mut query = tx.prepare_cached(
                        "SELECT channel_id,post_id,root_id,operation,revision
                         FROM history_sync_work
                         WHERE channel_id NOT IN (SELECT value FROM json_each(?1))
                         ORDER BY channel_id,post_id LIMIT 32",
                    )?;
                    let rows = query
                        .query_map([excluded], |row| {
                            let kind = match row.get::<_, String>(3)?.as_str() {
                                "created" => Change::Created,
                                "edited" => Change::Edited,
                                "deleted" => Change::Deleted,
                                _ => return Err(rusqlite::Error::InvalidQuery),
                            };
                            Ok(Work {
                                address: Address {
                                    channel_id: row.get(0)?,
                                    post_id: row.get(1)?,
                                    root_id: row.get(2)?,
                                    kind,
                                },
                                revision: row.get::<_, i64>(4)?.to_string(),
                            })
                        })?
                        .collect::<rusqlite::Result<_>>()?;
                    Ok(State::Work(rows))
                })
            }
            Self::Finish {
                channel_id,
                post_id,
                revision,
                ownership_only,
            } => {
                validate(&channel_id)?;
                validate(&post_id)?;
                let rev = revision
                    .parse::<i64>()
                    .ok()
                    .filter(|r| *r > 0)
                    .ok_or(HistoryError::InvalidPost)?;
                let generation = history.owner.generation;
                history.write(|tx| {
                    let args = params![channel_id, post_id, rev];
                    // A point GET that established only authorship cannot cover a
                    // body first cached while it was in flight. Reclassify it.
                    if ownership_only {
                        // An older page can still introduce the post with a stale snapshot.
                        if ChannelPostLoad::pending_before(generation, &channel_id, rev) {
                            return Ok(State::Changed(false));
                        }
                        return Ok(State::Changed(tx.execute(
                            FINISH_UNCACHED_REACTION, args,
                        )? > 0));
                    }
                    // Revisions come from the same owner-wide sequence.
                    Ok(State::Changed(tx.execute("DELETE FROM history_sync_work WHERE channel_id=?1 AND post_id=?2 AND revision=?3",args)?>0 ||
                        tx.execute("DELETE FROM history_reaction_work WHERE channel_id=?1 AND post_id=?2 AND revision=?3",args)?>0))
                })
            }
            Self::Retain { channels } => {
                for channel in &channels {
                    validate(channel)?;
                }
                let joined =
                    serde_json::to_string(&channels).map_err(|_| HistoryError::InvalidPost)?;
                history.write(|tx| {
                    // A reaction may arrive after this catalog was requested.
                    // Only Finish with the observed revision may retire an unknown channel.
                    tx.execute("DELETE FROM history_sync_work WHERE channel_id NOT IN (SELECT value FROM json_each(?1))", [&joined])?;
                    tx.execute("DELETE FROM history_sync_checkpoint WHERE channel_id NOT IN (SELECT value FROM json_each(?1))", [&joined])?;
                    Ok(State::Changed(true))
                })
            }
            Self::Forget { channel_id } => {
                validate(&channel_id)?;
                history.write(|tx| {
                    tx.execute(
                        "DELETE FROM history_reaction_work WHERE channel_id=?1",
                        [&channel_id],
                    )?;
                    tx.execute(
                        "DELETE FROM history_sync_work WHERE channel_id=?1",
                        [&channel_id],
                    )?;
                    tx.execute(
                        "DELETE FROM history_sync_checkpoint WHERE channel_id=?1",
                        [channel_id],
                    )?;
                    Ok(State::Changed(true))
                })
            }
            Self::Checkpoint {
                channel_id,
                collapsed,
            } => {
                validate(&channel_id)?;
                history.read(|tx| {
                    let stored = tx.query_row(
                        "SELECT updated, boundary_ids, incomplete, thread_marks FROM history_sync_checkpoint
                         WHERE channel_id=?1 AND collapsed=?2",
                        params![channel_id, collapsed],
                        |row| {
                            let ids = serde_json::from_str(&row.get::<_, String>(1)?)
                                .map_err(|_| rusqlite::Error::InvalidQuery)?;
                            let threads = serde_json::from_str(&row.get::<_, String>(3)?)
                                .map_err(|_| rusqlite::Error::InvalidQuery)?;
                            Ok(Boundary { updated: row.get(0)?, ids, incomplete: row.get(2)?, threads })
                        },
                    ).optional()?;
                    Ok(State::Checkpoint(stored))
                })
            }
            Self::Advance {
                channel_id,
                collapsed,
                expected,
                next,
            } => {
                validate(&channel_id)?;
                if next.updated < expected.as_ref().map_or(0, |p| p.updated)
                    || !(0..(1 << 53)).contains(&next.updated)
                    || next.ids.iter().any(|id| !is_mattermost_id(id))
                    || next
                        .threads
                        .iter()
                        .any(|(id, mark)| !is_mattermost_id(id) || !(0..(1 << 53)).contains(mark))
                    || next.ids.windows(2).any(|p| p[0] >= p[1])
                {
                    return Err(HistoryError::InvalidPost);
                }
                let encode = |b: &Boundary| -> rusqlite::Result<(String, String)> {
                    let ids =
                        serde_json::to_string(&b.ids).map_err(|_| rusqlite::Error::InvalidQuery)?;
                    let threads = serde_json::to_string(&b.threads)
                        .map_err(|_| rusqlite::Error::InvalidQuery)?;
                    Ok((ids, threads))
                };
                history.write(|tx| {
                    let (ids, threads) = encode(&next)?;
                    let changed = if let Some(old) = expected {
                        let (old_ids, old_threads) = encode(&old)?;
                        tx.execute(
                            "UPDATE history_sync_checkpoint SET updated=?3,boundary_ids=?4,incomplete=?5,thread_marks=?6
                             WHERE channel_id=?1 AND collapsed=?2 AND updated=?7 AND boundary_ids=?8 AND incomplete=?9 AND thread_marks=?10",
                            params![channel_id, collapsed, next.updated, ids, next.incomplete, threads,
                                    old.updated, old_ids, old.incomplete, old_threads],
                        )?
                    } else {
                        tx.execute(
                            "INSERT OR IGNORE INTO history_sync_checkpoint(channel_id,collapsed,updated,boundary_ids,incomplete,thread_marks)
                             VALUES(?1,?2,?3,?4,?5,?6)",
                            params![channel_id, collapsed, next.updated, ids, next.incomplete, threads],
                        )?
                    };
                    Ok(State::Changed(changed > 0))
                })
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::Account;
    use serde_json::{Value, json};

    #[test]
    fn mixed_notice_removes_the_body_before_the_edit_is_fetched_and_rejects_an_older_page()
    -> Result<(), HistoryError> {
        use crate::history::checks::posts::{CHANNEL, ROOT, fixture};
        let path = tempfile::tempdir().unwrap();
        let owner =
            Account::new("https://sync.example.test", "aaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
        let mut history = AccountHistory::open(path.path(), &owner)?;
        let load = history.begin_channel_load(CHANNEL)?;
        let changes: Vec<_> = fixture()
            .into_iter()
            .filter(|c| matches!(c, PostChange::Save(p) if p.id == ROOT))
            .collect();
        assert_eq!(changes.len(), 1);
        history.apply_channel_page(load, &changes)?;
        assert!(history.read_post(ROOT)?.is_some());
        let stale_page = history.begin_channel_load(CHANNEL)?;
        let edit = "eeeeeeeeeeeeeeeeeeeeeeeeee";
        let op: Operation = serde_json::from_value(json!({"kind":"queue","changes":[
            {"kind":"edited","postId":edit,"rootId":null,"channelId":CHANNEL},
            {"kind":"deleted","postId":ROOT,"rootId":null,"channelId":CHANNEL}]}))
        .unwrap();
        op.apply(&mut history)?;
        let mut reader = AccountHistory::open(path.path(), &owner)?;
        assert!(reader.read_post(ROOT)?.is_none());
        let pending = Operation::Pending { except: vec![] }.apply(&mut reader)?;
        let rows = serde_json::to_value(pending).unwrap();
        assert_eq!(rows.as_array().unwrap().len(), 1);
        assert_eq!(rows[0]["postId"], edit);
        assert_eq!(
            history.apply_channel_page(stale_page, &changes)?,
            crate::history::PageWrite::Superseded
        );
        Ok(())
    }

    #[test]
    fn restart_replay_cannot_ack_a_newer_deletion_or_advance_another_accounts_watermark()
    -> Result<(), HistoryError> {
        let path = tempfile::tempdir().unwrap();
        let owner =
            Account::new("https://sync.example.test", "aaaaaaaaaaaaaaaaaaaaaaaaaa").unwrap();
        let peer = Account::new("https://sync.example.test", "bbbbbbbbbbbbbbbbbbbbbbbbbb").unwrap();
        let channel = "cccccccccccccccccccccccccc";
        let post = "pppppppppppppppppppppppppp";
        let run = |history: &mut AccountHistory, op: Value| -> Result<Value, HistoryError> {
            let op: Operation = serde_json::from_value(op).unwrap();
            Ok(serde_json::to_value(op.apply(history)?).unwrap())
        };
        let queue = |kind| json!({"kind":"queue","changes":[{"channelId":channel,"postId":post,"rootId":null,"kind":kind}]});
        let checkpoint = json!({"kind":"checkpoint","channelId":channel,"collapsed":true});
        let advance = |expected: Value, updated| json!({"kind":"advance","channelId":channel,"collapsed":true,"expected":expected,"next":{"updated":updated,"ids":[]}});
        let mut own = AccountHistory::open(path.path(), &owner)?;
        run(&mut own, queue("created"))?;
        let initial = run(&mut own, json!({"kind":"pending"}))?;
        let finish = |r: &Value| json!({"kind":"finish","channelId":channel,"postId":post,"revision":r[0]["revision"]});
        run(&mut own, queue("edited"))?;
        assert_eq!(
            run(&mut own, json!({"kind":"pending"}))?[0]["kind"],
            "created"
        );
        let deletion = run(&mut own, queue("deleted"))?;
        assert_eq!(deletion["deletions"][channel]["changes"][0]["id"], post);
        assert_eq!(run(&mut own, advance(Value::Null, 123))?, true);
        let before_gap = json!({"updated":123,"ids":[]});
        let gap = json!({"updated":123,"ids":[],"incomplete":true});
        let mut keep = advance(before_gap.clone(), 123);
        keep["next"] = gap.clone();
        assert_eq!(run(&mut own, keep)?, true);
        drop(own);
        let mut own = AccountHistory::open(path.path(), &owner)?;
        assert_eq!(run(&mut own, finish(&initial))?, false);
        let pending = run(&mut own, json!({"kind":"pending"}))?;
        assert_eq!(pending, json!([]));
        assert_eq!(run(&mut own, advance(Value::Null, 999))?, false);
        assert_eq!(run(&mut own, checkpoint.clone())?, gap);
        assert_eq!(run(&mut own, advance(before_gap, 456))?, false);
        let mut reconciled = advance(gap, 456);
        reconciled["next"]["threads"] = json!({post: 400});
        assert_eq!(run(&mut own, reconciled)?, true);
        drop(own);
        let mut own = AccountHistory::open(path.path(), &owner)?;
        let saved = run(&mut own, checkpoint.clone())?;
        assert_eq!(saved["threads"][post], 400);
        let mut stale = saved.clone();
        stale["threads"][post] = json!(399);
        assert_eq!(run(&mut own, advance(stale, 501))?, false);
        assert_eq!(run(&mut own, finish(&initial))?, false);
        assert!(matches!(
            AccountHistory::open(path.path(), &peer),
            Err(HistoryError::OwnerConflict)
        ));
        let other_path = tempfile::tempdir().unwrap();
        let mut other = AccountHistory::open(other_path.path(), &peer)?;
        assert_eq!(run(&mut other, checkpoint)?, Value::Null);
        assert_eq!(run(&mut other, json!({"kind":"pending"}))?, json!([]));
        Ok(())
    }
}
