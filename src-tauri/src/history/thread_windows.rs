pub(crate) mod read;
use super::{ChannelHistoryPage, HistoryError, PostChange, StoredPost};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Cursor {
    pub create_at: i64,
    pub id: String,
}

impl Cursor {
    fn post(post: &StoredPost) -> Self {
        Self {
            create_at: post.create_at,
            id: post.id.clone(),
        }
    }

    fn first() -> Self {
        Self {
            create_at: 0,
            id: String::new(),
        }
    }

    fn last() -> Self {
        Self {
            create_at: i64::MAX,
            id: String::new(),
        }
    }
}

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Direction {
    Up,
    Down,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PageBounds {
    pub(super) collapsed: bool,
    direction: Direction,
    cursor: Option<Cursor>,
    from_create_at: Option<i64>,
    limit: usize,
    next: Option<Cursor>,
}

impl PageBounds {
    pub(super) fn validate(&self, page: &ChannelHistoryPage) -> Result<(), HistoryError> {
        let [PostChange::Save(root), replies @ ..] = page.changes.as_slice() else {
            return Err(HistoryError::InvalidPost);
        };
        if !(1..=200).contains(&self.limit)
            || replies.len() > self.limit
            || self
                .cursor
                .as_ref()
                .is_some_and(|c| c.create_at < 1 || !is_mattermost_id(&c.id))
            || self
                .from_create_at
                .is_some_and(|time| time < 1 || self.cursor.is_some())
        {
            return Err(HistoryError::InvalidPost);
        }
        let mut previous = self.cursor.clone();
        for change in replies {
            let PostChange::Save(post) = change else {
                return Err(HistoryError::InvalidPost);
            };
            let key = Cursor::post(post);
            let advances = match self.direction {
                Direction::Down => {
                    previous.as_ref().is_none_or(|p| &key > p)
                        && self.from_create_at.is_none_or(|t| key.create_at > t)
                }
                Direction::Up => {
                    previous.as_ref().is_none_or(|p| &key < p)
                        && self.from_create_at.is_none_or(|t| key.create_at < t)
                }
            };
            if !advances {
                return Err(HistoryError::InvalidPost);
            }
            previous = Some(key);
        }
        if let Some(next) = &self.next {
            let valid = if replies.is_empty() {
                !self.collapsed
                    && self.limit == 1
                    && *next == Cursor::post(root)
                    && match self.direction {
                        Direction::Up => {
                            self.cursor.as_ref().is_none_or(|p| next < p)
                                && self.from_create_at.is_none_or(|t| next.create_at < t)
                        }
                        Direction::Down => {
                            self.cursor.as_ref().is_none_or(|p| next > p)
                                && self.from_create_at.is_none_or(|t| next.create_at > t)
                        }
                    }
            } else {
                previous.as_ref() == Some(next)
            };
            if !valid {
                return Err(HistoryError::InvalidPost);
            }
        }
        Ok(())
    }

    fn interval(&self) -> (Cursor, Cursor) {
        // A time-only request splits *between* milliseconds. Both halves of
        // an unread query share the same key, after every ID at that time.
        let time_edge = |t| Cursor {
            create_at: t,
            id: "~".to_owned(),
        };
        match self.direction {
            Direction::Up => (
                self.next.clone().unwrap_or_else(Cursor::first),
                self.cursor
                    .clone()
                    .or_else(|| self.from_create_at.map(|t| time_edge(t - 1)))
                    .unwrap_or_else(Cursor::last),
            ),
            Direction::Down => (
                self.cursor
                    .clone()
                    .or_else(|| self.from_create_at.map(time_edge))
                    .unwrap_or_else(Cursor::first),
                self.next.clone().unwrap_or_else(Cursor::last),
            ),
        }
    }
}

pub(super) fn invalidate(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    observation: i64,
) -> rusqlite::Result<()> {
    tx.execute("INSERT INTO thread_window_invalidation(channel_id,root_id,observation) VALUES(?1,?2,?3)
        ON CONFLICT(channel_id,root_id) DO UPDATE SET observation=max(observation,excluded.observation)",
        params![channel,root,observation])?;
    tx.execute(
        "DELETE FROM thread_window WHERE channel_id=?1 AND root_id=?2 AND observation<=?3",
        params![channel, root, observation],
    )?;
    Ok(())
}

pub(super) const REPLACE_INTERVAL: &str = "DELETE FROM thread_window_member WHERE window_id=?1
     AND (created,post_id)>=(?2,?3) AND (created,post_id)<=(?4,?5) AND post_id IS NOT ?6";

pub(super) fn record(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    bounds: &PageBounds,
    changes: &[PostChange],
    observation: i64,
) -> Result<(), HistoryError> {
    let ids = changes
        .iter()
        .filter_map(|c| match c {
            PostChange::Save(p) => Some(p.id.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    let ids = serde_json::to_string(&ids).map_err(|_| HistoryError::InvalidPost)?;
    if tx.prepare_cached("SELECT 1 FROM thread_window_invalidation WHERE channel_id=?1 AND root_id=?2 AND observation>?3")?
        .exists(params![channel,root,observation])? {return Ok(())}
    // Losing a body revision is fine when its visible winner still occupies
    // the same position. Hidden or moved rows cannot establish adjacency.
    let mut verify = tx.prepare_cached("SELECT create_at FROM history_visible_post WHERE id=?1 AND channel_id=?2 AND root_id IS ?3")?;
    for change in changes {
        let PostChange::Save(post) = change else {
            return Err(HistoryError::InvalidPost);
        };
        if verify
            .query_row(params![post.id, channel, post.root_id], |r| {
                r.get::<_, i64>(0)
            })
            .optional()?
            != Some(post.create_at)
        {
            invalidate(tx, channel, root, observation)?;
            return Ok(());
        }
    }
    // A held page cannot establish an interval after a shared team departure.
    // The source team may become known only later, before a fresh page merges.
    let departure: Option<i64> = tx.query_row(
        "SELECT max(d.observation) FROM permalink_team_departure d
        WHERE d.team_id IN (SELECT team_id FROM channel_team_observation WHERE channel_id=?1
        UNION SELECT team_id FROM sidebar_channel WHERE channel_id=?1 AND kind IN ('O','P')
          AND NOT EXISTS(SELECT 1 FROM channel_team_observation WHERE channel_id=?1))",
        [channel],
        |r| r.get(0),
    )?;
    if let Some(stamp) = departure {
        tx.execute(
            "DELETE FROM thread_window WHERE channel_id=?1 AND root_id=?2 AND observation<=?3",
            params![channel, root, stamp],
        )?;
        if observation <= stamp {
            return Ok(());
        }
    }
    let (page_lo, page_hi) = bounds.interval();
    let mut lower = page_lo.clone();
    let mut upper = page_hi.clone();
    // Intersecting open ends alone are not proof: two latest pages fetched
    // days apart may have no posts in common.
    let mut select = tx.prepare_cached("SELECT w.id, lower_time,lower_id,upper_time,upper_id,observation,
        EXISTS(SELECT 1 FROM json_each(?8) j JOIN thread_window_member m ON m.window_id=w.id AND m.post_id=j.value) OR EXISTS(SELECT 1 FROM thread_window_member m WHERE m.window_id=w.id AND m.post_id=?9 AND m.created=?10), w.end_observation
        FROM thread_window w WHERE channel_id=?1 AND root_id=?2 AND collapsed=?3
        AND (lower_time,lower_id)<=(?6,?7) AND (upper_time,upper_id)>=(?4,?5)")?;
    let old = select
        .query_map(
            params![
                channel,
                root,
                bounds.collapsed,
                page_lo.create_at,
                page_lo.id,
                page_hi.create_at,
                page_hi.id,
                ids,
                bounds.cursor.as_ref().map(|c| &c.id),
                bounds.cursor.as_ref().map(|c| c.create_at)
            ],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    Cursor {
                        create_at: r.get(1)?,
                        id: r.get(2)?,
                    },
                    Cursor {
                        create_at: r.get(3)?,
                        id: r.get(4)?,
                    },
                    r.get::<_, i64>(5)?,
                    r.get::<_, bool>(6)?,
                    r.get::<_, i64>(7)?,
                ))
            },
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // Opposite unread halves meet at a synthetic timestamp without sharing
    // any message. Either can commit first and both prove their own side.
    if old.iter().any(|(_, lo, hi, stamp, _, _)| {
        *stamp > observation && !(hi == &page_lo && hi.id == "~" || lo == &page_hi && lo.id == "~")
    }) {
        return Ok(());
    }
    let mut joined = Vec::new();
    let mut newest = observation;
    let mut end_observation = if page_hi == Cursor::last() {
        observation
    } else {
        0
    };
    for (id, lo, hi, stamp, shared, previous_end) in old {
        let touch = if hi == page_lo {
            Some(&hi)
        } else if lo == page_hi {
            Some(&lo)
        } else {
            None
        };
        if let Some(key) = touch
            && is_mattermost_id(&key.id)
            && read::cursor_access(tx, channel, root, key, Some(stamp.min(observation)))?
                == read::CursorAccess::Restricted
        {
            // The cursor is excluded from both responses and cannot connect
            // them across an exact refusal, even when its ID still matches.
            continue;
        }
        if shared || hi == page_lo || lo == page_hi {
            let mut proven_lo = lo;
            let mut proven_hi = hi;
            if let Some(next) = &bounds.next {
                let (op, side) = match bounds.direction {
                    Direction::Down => (">", &mut proven_hi),
                    Direction::Up => ("<", &mut proven_lo),
                };
                let sql = format!(
                    "SELECT 1 FROM thread_window_member WHERE window_id=?1 AND (created,post_id){op}(?2,?3) LIMIT 1"
                );
                if !tx
                    .prepare_cached(&sql)?
                    .exists(params![id, next.create_at, next.id])?
                {
                    *side = next.clone();
                }
            }
            lower = lower.min(proven_lo);
            if proven_hi == Cursor::last() {
                end_observation = end_observation.max(previous_end);
            }
            upper = upper.max(proven_hi);
            newest = newest.max(stamp);
            joined.push(id);
        } else {
            // Withdraw the obsolete end claim. Keep the confirmed members
            // outside the refreshed interval as separate local history.
            for (op, order, low_side) in [("<", "DESC", true), (">", "ASC", false)] {
                let edge = if low_side { &page_lo } else { &page_hi };
                let sql = format!(
                    "SELECT created,post_id FROM thread_window_member WHERE window_id=?1 AND (created,post_id){op}(?2,?3) ORDER BY created {order},post_id {order} LIMIT 1"
                );
                let Some(key) = tx
                    .prepare_cached(&sql)?
                    .query_row(params![id, edge.create_at, edge.id], |r| {
                        Ok(Cursor {
                            create_at: r.get(0)?,
                            id: r.get(1)?,
                        })
                    })
                    .optional()?
                else {
                    continue;
                };
                let (l, h) = if low_side { (&lo, &key) } else { (&key, &hi) };
                let part = insert(tx, channel, root, bounds.collapsed, l, h, observation)?;
                let sql = format!(
                    "UPDATE thread_window_member SET window_id=?1 WHERE window_id=?2 AND (created,post_id){op}(?3,?4)"
                );
                tx.prepare_cached(&sql)?
                    .execute(params![part, id, edge.create_at, edge.id])?;
            }
            tx.execute("DELETE FROM thread_window WHERE id=?1", [id])?;
        }
    }
    // Extending a connected interval should touch only the refreshed slice.
    // Moving existing members is necessary only when a page bridges intervals.
    let window = if let Some(window) = joined.pop() {
        tx.execute(
            "UPDATE thread_window SET lower_time=?2,lower_id=?3,upper_time=?4,upper_id=?5,
                observation=?6,end_observation=?7 WHERE id=?1",
            params![
                window,
                lower.create_at,
                lower.id,
                upper.create_at,
                upper.id,
                newest,
                end_observation
            ],
        )?;
        tx.prepare_cached(REPLACE_INTERVAL)?.execute(params![
            window,
            page_lo.create_at,
            page_lo.id,
            page_hi.create_at,
            page_hi.id,
            bounds.cursor.as_ref().map(|c| &c.id)
        ])?;
        window
    } else {
        let window = insert(tx, channel, root, bounds.collapsed, &lower, &upper, newest)?;
        if end_observation > 0 {
            tx.execute(
                "UPDATE thread_window SET end_observation=?2 WHERE id=?1",
                params![window, end_observation],
            )?;
        }
        window
    };
    for id in joined {
        // Replace the observed part. The request anchor itself was excluded
        // by the server, so retain that member when a page extends its edge.
        tx.execute(
            "INSERT OR IGNORE INTO thread_window_member(window_id,post_id,created)
            SELECT ?1,post_id,created FROM thread_window_member WHERE window_id=?2
            AND ((created,post_id)<(?3,?4) OR (created,post_id)>(?5,?6) OR post_id=?7)",
            params![
                window,
                id,
                page_lo.create_at,
                page_lo.id,
                page_hi.create_at,
                page_hi.id,
                bounds.cursor.as_ref().map(|c| &c.id)
            ],
        )?;
        tx.execute("DELETE FROM thread_window WHERE id=?1", [id])?;
    }
    tx.execute("INSERT OR IGNORE INTO thread_window_member(window_id,post_id,created)
        SELECT ?1,p.id,p.create_at FROM json_each(?2) j JOIN history_post p ON p.id=j.value WHERE p.id<>?3",params![window,ids,root])?;
    if let Some(cursor) = &bounds.cursor {
        // The server excludes fromPost. Its verified local body belongs at
        // the page edge only while identity, parent and creation time agree.
        tx.execute(
            "INSERT OR IGNORE INTO thread_window_member(window_id,post_id,created)
            SELECT ?1,p.id,p.create_at FROM history_visible_post p WHERE p.id=?2 AND p.create_at=?3
            AND p.channel_id=?4 AND p.root_id=?5 AND (?6 IS NULL OR EXISTS(
                SELECT 1 FROM signed_post_access proof WHERE proof.post_id=p.id AND proof.observation>?6))",
            params![window, cursor.id, cursor.create_at, channel, root, departure],
        )?;
    }
    Ok(())
}

fn insert(
    tx: &Transaction<'_>,
    channel: &str,
    root: &str,
    mode: bool,
    lo: &Cursor,
    hi: &Cursor,
    stamp: i64,
) -> rusqlite::Result<i64> {
    tx.query_row("INSERT INTO thread_window(channel_id,root_id,collapsed,lower_time,lower_id,upper_time,upper_id,observation)
        VALUES(?1,?2,?3,?4,?5,?6,?7,?8) RETURNING id",params![channel,root,mode,lo.create_at,lo.id,hi.create_at,hi.id,stamp],|r|r.get(0))
}
