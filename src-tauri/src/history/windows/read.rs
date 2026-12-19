use super::{WindowEdge, WindowSlice};
use crate::history::{AccountHistory, HistoryError, StoredPost, posts::READ};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Params, Transaction, params};

pub(in crate::history) const LATEST: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 ORDER BY created DESC,tie DESC LIMIT ?2";
pub(in crate::history) const OLDER: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 AND (created,tie)<(?2,?3) ORDER BY created DESC,tie DESC LIMIT ?4";
pub(in crate::history) const NEWER: &str = "SELECT m.post_id FROM history_window_post m CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 AND (created,tie)>(?2,?3) ORDER BY created,tie LIMIT ?4";
pub(in crate::history) const RECENT_ID: &str =
    "SELECT id FROM history_window WHERE channel_id=?1 AND collapsed=?2 AND recent=1";

pub(in crate::history) const SAVED_TAIL_ID: &str = "SELECT w.id
    FROM history_window w INDEXED BY history_window_by_channel
    CROSS JOIN history_window_post m ON m.collapsed=w.collapsed AND m.post_id=(
        SELECT item.post_id FROM history_window_post item
        CROSS JOIN history_visible_post p ON p.id=item.post_id
        WHERE item.window_id=w.id ORDER BY item.created DESC,item.tie DESC LIMIT 1)
    WHERE w.channel_id=?1 AND w.collapsed=?2
    ORDER BY m.created DESC,m.tie DESC,m.post_id DESC LIMIT 1";

pub(in crate::history) const AMONG: &str = "SELECT m.post_id,m.window_id,m.created,m.tie
    FROM json_each(?1) c
    CROSS JOIN history_window_post m ON m.post_id=c.value AND m.collapsed=?2
    CROSS JOIN history_window w ON w.id=m.window_id AND w.channel_id=?3
    CROSS JOIN history_visible_post p ON p.id=m.post_id";

/// Find at most one candidate per saved block before comparing disconnected blocks.
pub(in crate::history) const FIRST_UNREAD: &str = "SELECT m.post_id,m.window_id,m.created,m.tie
    FROM history_window w
    CROSS JOIN history_window_post m ON m.collapsed=w.collapsed AND m.post_id=(
        SELECT item.post_id FROM history_window_post item
        CROSS JOIN history_visible_post p ON p.id=item.post_id
        WHERE item.window_id=w.id AND item.created>?3 AND p.user_id<>?4
        ORDER BY item.created,item.tie LIMIT 1)
    WHERE w.channel_id=?1 AND w.collapsed=?2
    ORDER BY m.created,m.tie,m.post_id LIMIT 1";

type Anchor = (String, i64, i64, i64);

fn around(
    tx: &Transaction<'_>,
    (post_id, window, stamp, tie): Anchor,
    newer: u16,
    older: u16,
) -> rusqlite::Result<WindowSlice> {
    let mut top = ids(tx, NEWER, params![window, stamp, tie, u32::from(newer) + 1])?;
    let mut bottom = ids(tx, OLDER, params![window, stamp, tie, u32::from(older) + 1])?;
    let newer_edge = continuation(&mut top, newer);
    let older_edge = continuation(&mut bottom, older);
    top.reverse();
    top.push(post_id);
    top.extend(bottom);
    slice(tx, (window, window), top, newer_edge, older_edge)
}

// Each window's order index supplies at most limit + 1 candidates. Ties are
// allocated across windows at a timestamp, so they also order disconnected rows.
type VisitRow = (i64, i64, String, i64); // creation time, tie, post, window

fn visit_side(
    tx: &Transaction<'_>,
    windows: &[i64],
    anchor: &Anchor,
    newer: bool,
    limit: u16,
) -> rusqlite::Result<(Vec<VisitRow>, Option<String>)> {
    let order = if newer {
        "(m.created,m.tie)>(?2,?3) ORDER BY m.created,m.tie"
    } else {
        "(m.created,m.tie)<(?2,?3) ORDER BY m.created DESC,m.tie DESC"
    };
    let mut read = tx.prepare_cached(&format!(
        "SELECT m.created,m.tie,m.post_id,m.window_id FROM history_window_post m
         CROSS JOIN history_visible_post p ON p.id=m.post_id WHERE m.window_id=?1 AND {order} LIMIT ?4"
    ))?;
    let capacity = usize::from(limit) + 1;
    let mut rows: Vec<VisitRow> = Vec::new();
    for &window in windows {
        let items = read.query_map(
            params![window, anchor.2, anchor.3, u32::from(limit) + 1],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )?;
        for item in items {
            rows.push(item?);
        }
        rows.sort_unstable_by(|a, b| if newer { a.cmp(b) } else { b.cmp(a) });
        rows.truncate(capacity);
    }
    let continuation = (rows.len() == capacity).then(|| rows.pop().unwrap().2);
    Ok((rows, continuation))
}

fn visit_slice(
    tx: &Transaction<'_>,
    windows: &[i64],
    anchor: Anchor,
    newer: u16,
    older: u16,
) -> rusqlite::Result<WindowSlice> {
    if windows.len() == 1 {
        return around(tx, anchor, newer, older);
    }
    let (mut rows, top) = visit_side(tx, windows, &anchor, true, newer)?;
    let (bottom, end) = visit_side(tx, windows, &anchor, false, older)?;
    rows.reverse();
    rows.push((anchor.2, anchor.3, anchor.0, anchor.1));
    rows.extend(bottom);
    let bounds = (rows[0].3, rows.last().unwrap().3);
    // Rows are newest first. The newer row follows the gap in display order.
    let gaps = rows
        .windows(2)
        .filter(|pair| pair[0].3 != pair[1].3)
        .map(|pair| pair[0].2.clone())
        .collect();
    let mut page = slice(
        tx,
        bounds,
        rows.into_iter().map(|row| row.2).collect(),
        top,
        end,
    )?;
    page.gaps_before = gaps;
    Ok(page)
}

fn ids(tx: &Transaction<'_>, sql: &str, args: impl Params) -> rusqlite::Result<Vec<String>> {
    tx.prepare_cached(sql)?
        .query_map(args, |r| r.get(0))?
        .collect()
}

fn continuation(rows: &mut Vec<String>, limit: u16) -> Option<String> {
    if rows.len() > usize::from(limit) {
        rows.pop()
    } else {
        None
    }
}

fn slice(
    tx: &Transaction<'_>,
    windows: (i64, i64),
    order: Vec<String>,
    newer: Option<String>,
    older: Option<String>,
) -> rusqlite::Result<WindowSlice> {
    let (newer_hint, older_hint, inaccessible): (Option<String>, Option<String>, i64) = tx
        .prepare_cached(concat!("SELECT n.newer,
                ", include_str!("older_hint.sql"), ",
                coalesce(a.cutoff,0)
             FROM history_window n JOIN history_window o ON o.id=?2
             LEFT JOIN history_access a ON a.channel_id=n.channel_id AND a.thread_id='' WHERE n.id=?1"))?
        .query_row(params![windows.0, windows.1], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    let mut read = tx.prepare_cached(READ)?;
    let posts = order
        .into_iter()
        .map(|id| read.query_row([id], StoredPost::from_row))
        .collect::<rusqlite::Result<_>>()?;
    Ok(WindowSlice {
        gaps_before: Vec::new(),
        posts,
        newer: WindowEdge::from(newer.or(newer_hint)),
        older: WindowEdge::from(older.or(older_hint)),
        first_inaccessible_post_time: inaccessible,
    })
}

fn window_tail(
    tx: &Transaction<'_>,
    lookup: &mut rusqlite::Statement<'_>,
    channel: &str,
    collapsed: bool,
    limit: u16,
) -> rusqlite::Result<Option<WindowSlice>> {
    let Some(window) = lookup
        .query_row(params![channel, collapsed], |r| r.get::<_, i64>(0))
        .optional()?
    else {
        return Ok(None);
    };
    let mut order = ids(tx, LATEST, params![window, u32::from(limit) + 1])?;
    let older = continuation(&mut order, limit);
    slice(tx, (window, window), order, None, older).map(Some)
}

impl AccountHistory {
    pub fn read_latest_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        limit: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        self.read_window_tail(channel, collapsed, limit, RECENT_ID)
    }

    pub fn read_latest_saved_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        limit: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        self.read_window_tail(channel, collapsed, limit, SAVED_TAIL_ID)
    }

    fn read_window_tail(
        &mut self,
        channel: &str,
        collapsed: bool,
        limit: u16,
        find_window: &str,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || limit == 0 {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let mut lookup = tx.prepare_cached(find_window)?;
            window_tail(tx, &mut lookup, channel, collapsed, limit)
        })
    }

    pub(crate) fn first_readable_channel(
        &mut self,
        channels: &[String],
        collapsed: bool,
    ) -> Result<Option<String>, HistoryError> {
        self.read(|tx| {
            let mut lookup = tx.prepare_cached(RECENT_ID)?;
            // Preserve sidebar order and stop on the first readable page, even an empty one.
            // A missing or unreadable page must not hide a later destination.
            for channel in channels {
                if is_mattermost_id(channel)
                    && matches!(
                        window_tail(tx, &mut lookup, channel, collapsed, 1),
                        Ok(Some(_))
                    )
                {
                    return Ok(Some(channel.clone()));
                }
            }
            Ok(None)
        })
    }

    pub fn read_window_around(
        &mut self,
        channel: &str,
        collapsed: bool,
        post_id: &str,
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        self.read_anchored_window(channel, collapsed, post_id, |tx, anchor| {
            around(tx, anchor, newer, older)
        })
    }

    pub fn read_visited_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        post_id: &str,
        newer: u16,
        older: u16,
        visited_posts: &[String],
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if visited_posts.iter().any(|id| !is_mattermost_id(id)) {
            return Err(HistoryError::InvalidPost);
        }
        let encoded =
            serde_json::to_string(visited_posts).map_err(|_| HistoryError::InvalidPost)?;
        self.read_anchored_window(channel, collapsed, post_id, |tx, anchor| {
            // Derive block membership from surviving rows in this transaction.
            // A previously unseen block can have its own, unrelated server cursor.
            let windows = tx
                .prepare_cached(
                    "SELECT ?1 UNION SELECT m.window_id FROM json_each(?2) v
                 CROSS JOIN history_window_post m ON m.post_id=v.value AND m.collapsed=?3
                 CROSS JOIN history_window w ON w.id=m.window_id AND w.channel_id=?4
                 CROSS JOIN history_visible_post p ON p.id=m.post_id",
                )?
                .query_map(params![anchor.1, encoded, collapsed, channel], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            visit_slice(tx, &windows, anchor, newer, older)
        })
    }

    fn read_anchored_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        post_id: &str,
        project: impl FnOnce(&Transaction<'_>, Anchor) -> rusqlite::Result<WindowSlice>,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || !is_mattermost_id(post_id) {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            let anchor: Option<Anchor> = tx.prepare_cached(
                "SELECT m.post_id,m.window_id,m.created,m.tie FROM history_window_post m JOIN history_window w ON w.id=m.window_id JOIN history_visible_post p ON p.id=m.post_id WHERE m.post_id=?1 AND m.collapsed=?2 AND w.channel_id=?3")?
                .query_row(params![post_id,collapsed,channel], |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
            anchor.map(|row| project(tx,row)).transpose()
        })
    }

    pub fn read_unread_window(
        &mut self,
        channel: &str,
        collapsed: bool,
        last_viewed_at: i64,
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || last_viewed_at < 0 {
            return Err(HistoryError::InvalidPost);
        }
        let owner = self.owner.account.user_id().to_owned();
        self.read(|tx| {
            let anchor: Option<Anchor> = tx
                .prepare_cached(FIRST_UNREAD)?
                .query_row(params![channel, collapsed, last_viewed_at, owner], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            let Some(anchor) = anchor else {
                return Ok(None);
            };
            let windows = tx
                .prepare_cached(
                    "SELECT id FROM history_window WHERE channel_id=?1 AND collapsed=?2",
                )?
                .query_map(params![channel, collapsed], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<i64>>>()?;
            visit_slice(tx, &windows, anchor, newer, older).map(Some)
        })
    }

    pub fn read_window_around_first(
        &mut self,
        channel: &str,
        collapsed: bool,
        candidates: &[String],
        newest_first: bool,
        newer: u16,
        older: u16,
    ) -> Result<Option<WindowSlice>, HistoryError> {
        if !is_mattermost_id(channel) || candidates.iter().any(|id| !is_mattermost_id(id)) {
            return Err(HistoryError::InvalidPost);
        }
        if candidates.is_empty() {
            return Ok(None);
        }
        let encoded = serde_json::to_string(candidates).map_err(|_| HistoryError::InvalidPost)?;
        self.read(|tx| {
            let order = if newest_first {
                "m.created DESC,m.tie DESC,m.post_id DESC"
            } else {
                "m.created,m.tie,m.post_id"
            };
            let anchor: Option<Anchor> = tx
                .prepare_cached(&format!("{AMONG} ORDER BY {order} LIMIT 1"))?
                .query_row(params![encoded, collapsed, channel], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            anchor.map(|row| around(tx, row, newer, older)).transpose()
        })
    }
}
