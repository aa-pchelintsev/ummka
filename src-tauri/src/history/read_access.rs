use super::{ChannelHistoryPage, PostChange, PostObservation, WindowSource};
use rusqlite::{OptionalExtension, Transaction, params};
use std::collections::HashMap;

pub(super) const CHANNEL_CUTOFF: &str =
    "SELECT cutoff FROM history_access WHERE channel_id=?1 AND thread_id=''";

pub(super) const NEWER_CHANNEL_PROOF: &str = "SELECT EXISTS(SELECT 1 FROM signed_post_access WHERE channel_id=?1 AND observation>?2 AND created<=?3)";

#[derive(Default)]
struct Evidence {
    denied: i64,
    oldest: Option<i64>,
}

impl Evidence {
    fn confirm(&mut self, time: i64) {
        self.oldest = Some(self.oldest.map_or(time, |old| old.min(time)));
    }
}

impl super::AccountHistory {
    pub(crate) fn revoke_deleted_bodies(
        &mut self,
        deleted: &[(String, String, bool)],
    ) -> Result<(), super::HistoryError> {
        self.write(|tx| {
            let mut deny = tx.prepare_cached(
                "INSERT OR IGNORE INTO permalink_restriction(channel_id,post_id) VALUES(?1,?2)",
            )?;
            let order = super::posts::reserve_observation(tx)?;
            for (channel, post, is_root) in deleted {
                record_post_deletion(tx, channel, post, *is_root, order, order)?;
                deny.execute(params![channel, post])?;
            }
            Ok(())
        })
    }

    pub(crate) fn set_permalink_membership(
        &mut self,
        channel: &str,
        member: bool,
    ) -> Result<(), super::HistoryError> {
        self.write(|tx| set_membership(tx, channel, member))
    }
}

// A destination can be reserved before a reply or its root is first cached.
// Keep the affected IDs after deleting their bodies. Only a signed root
// deletion authorizes the readonly thread editor.
// An event replay must not move this observation beyond a later access refusal.
pub(super) fn record_post_deletion(
    tx: &Transaction<'_>,
    channel: &str,
    post: &str,
    is_root: bool,
    order: i64,
    confirmed: i64,
) -> rusqlite::Result<()> {
    if is_root {
        tx.prepare_cached(
            "INSERT INTO history_post_deletion(channel_id,post_id,observation,is_root,confirmed_at)
            SELECT channel_id,id,?3,0,?4 FROM history_post WHERE channel_id=?1 AND root_id=?2
            ON CONFLICT(channel_id,post_id) DO UPDATE SET confirmed_at=max(confirmed_at,excluded.confirmed_at)",
        )?
        .execute(params![channel, post, order, confirmed])?;
    }
    tx.prepare_cached("INSERT INTO history_post_deletion(channel_id,post_id,created,observation,is_root,confirmed_at)
        VALUES(?1,?2,coalesce(
            (SELECT create_at FROM history_post WHERE channel_id=?1 AND id=?2 AND root_id IS NULL),
            (SELECT point_created FROM history_body_access WHERE channel_id=?1 AND post_id=?2 AND point_root_id IS NULL)),?3,?4,?5)
        ON CONFLICT(channel_id,post_id) DO UPDATE SET is_root=max(is_root,excluded.is_root),
            observation=min(observation,excluded.observation),confirmed_at=max(confirmed_at,excluded.confirmed_at),created=coalesce(created,excluded.created)")?
        .execute(params![channel, post, order, is_root, confirmed])?;
    Ok(())
}

pub(super) fn set_membership(
    tx: &Transaction<'_>,
    channel: &str,
    member: bool,
) -> rusqlite::Result<()> {
    set_membership_at(tx, channel, member, None)
}

pub(super) fn set_membership_at(
    tx: &Transaction<'_>,
    channel: &str,
    member: bool,
    observed: Option<i64>,
) -> rusqlite::Result<()> {
    tx.execute(
                "UPDATE channel_membership_change SET observed_member=?2 WHERE channel_id=?1 AND pending IS NOT NULL",
                params![channel, member],
            )?;
    if member {
        super::departure::restore_membership(tx, channel, observed)?;
    } else {
        let order = super::posts::advance_membership_at(tx, channel, observed)?;
        // Record the event separately from completion of a local leave.
        // Only a channel with a confirmed team can be reopened by a move.
        tx.execute(
            "INSERT INTO channel_membership_change(channel_id,team_id,departed_team,departed_order)
                     SELECT channel_id,team_id,team_id,?2 FROM channel_team_observation
                     WHERE channel_id=?1 AND team_id IS NOT NULL
                     ON CONFLICT(channel_id) DO UPDATE SET departed_team=excluded.departed_team,
                        departed_order=excluded.departed_order",
            params![channel, order],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO permalink_restriction(channel_id,post_id) VALUES(?1,'')",
            [channel],
        )?;
    }
    Ok(())
}

macro_rules! hide_cached {
    ($condition:literal) => {
        concat!(
            "INSERT INTO history_body_access(post_id,channel_id,denied_at,known_version)
             SELECT p.id,p.channel_id,?4,p.update_at FROM history_post p WHERE p.channel_id=?1 AND ",
            $condition,
            " ON CONFLICT(post_id) DO UPDATE SET denied_at=max(coalesce(denied_at,0),excluded.denied_at),
                 known_version=max(known_version,excluded.known_version)"
        )
    };
}

pub(super) const HIDE_THREAD: &str = hide_cached!(
    "p.id IN (SELECT ?2 UNION ALL SELECT id FROM history_post INDEXED BY history_post_replies WHERE channel_id=?1 AND root_id=?2)
     AND (p.create_at<=?3 OR (p.root_id=?2 AND NOT EXISTS(
        SELECT 1 FROM history_post root WHERE root.id=?2 AND root.create_at>?3)))"
);
pub(super) const HIDE_THREAD_POINT: &str =
    "UPDATE history_body_access SET denied_at=max(coalesce(denied_at,0),?4)
     WHERE post_id=?2 AND EXISTS (SELECT 1 FROM signed_post_access
         WHERE channel_id=?1 AND post_id=?2 AND created<=?3 AND observation<=?4)
       AND NOT EXISTS (SELECT 1 FROM history_post WHERE id=?2)";

fn hide_bodies(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    cutoff: i64,
    observation: i64,
) -> rusqlite::Result<()> {
    // A point GET may be on screen before the first thread page arrives.
    let (bodies, points) = if thread.is_empty() {
        (
            hide_cached!("p.create_at<=?3"),
            "UPDATE history_body_access SET denied_at=max(coalesce(denied_at,0),?4)
          WHERE post_id IN (SELECT s.post_id FROM signed_post_access s WHERE s.channel_id=?1
            AND s.created<=?3 AND s.observation<=?4
            AND NOT EXISTS (SELECT 1 FROM history_post cached WHERE cached.id=s.post_id))",
        )
    } else {
        (HIDE_THREAD, HIDE_THREAD_POINT)
    };
    for sql in [bodies, points] {
        tx.prepare_cached(sql)?
            .execute(params![channel, thread, cutoff, observation])?;
    }
    Ok(())
}

macro_rules! earliest_confirmed {
    ($scope:literal) => {
        concat!(
            "SELECT min(s.created) FROM signed_post_access s
             JOIN history_body_access b ON b.post_id=s.post_id
             JOIN history_post p ON p.id=s.post_id
             WHERE s.channel_id=?1 AND s.observation>?2 AND s.created<=?3
               AND b.confirmed_at>?2 AND b.body_version=b.known_version AND b.body_version=p.update_at
               AND (b.denied_at IS NULL OR b.confirmed_at>b.denied_at)",
            $scope
        )
    };
}
pub(super) const EARLIEST_THREAD: &str = earliest_confirmed!(" AND s.post_id=?4");

// A later response may confirm one body below a pending cutoff. The signed
// window is then stale, but the denial still applies to every unconfirmed body.
fn record_denial(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    cutoff: i64,
    observation: i64,
) -> rusqlite::Result<bool> {
    // A later full body may lower the visible boundary for just one ID. Remember
    // the actual signed limits for other IDs still in flight, even if first-seen.
    // A later, higher limit subsumes every earlier, lower limit in the same scope.
    tx.prepare_cached(
        "DELETE FROM history_signed_cutoff WHERE channel_id=?1 AND thread_id=?2
        AND observation<=?3 AND cutoff<=?4",
    )?
    .execute(params![channel, thread, observation, cutoff])?;
    tx.prepare_cached(
        "INSERT INTO history_signed_cutoff(channel_id,thread_id,observation,cutoff)
        SELECT ?1,?2,?3,?4 WHERE NOT EXISTS(SELECT 1 FROM history_signed_cutoff
        WHERE channel_id=?1 AND thread_id=?2 AND observation>=?3 AND cutoff>=?4)",
    )?
    .execute(params![channel, thread, observation, cutoff])?;
    if thread.is_empty() {
        // Only windows intersecting the cutoff (or rooted below it) lose adjacency.
        tx.execute("INSERT INTO thread_window_invalidation(channel_id,root_id,observation)
            SELECT DISTINCT w.channel_id,w.root_id,?3 FROM thread_window w JOIN history_post p ON p.id=w.root_id
            WHERE w.channel_id=?1 AND w.observation<=?3 AND (p.create_at<=?2 OR w.lower_time<=?2)
            ON CONFLICT(channel_id,root_id) DO UPDATE SET observation=max(observation,excluded.observation)",params![channel,cutoff,observation])?;
        tx.execute("DELETE FROM thread_window AS w WHERE channel_id=?1 AND observation<=?2 AND EXISTS(
            SELECT 1 FROM thread_window_invalidation i WHERE i.channel_id=w.channel_id AND i.root_id=w.root_id AND i.observation>=w.observation)",params![channel,observation])?;
    } else {
        super::thread_windows::invalidate(tx, channel, thread, observation)?;
    }
    hide_bodies(tx, channel, thread, cutoff, observation)?;
    let newer: bool = if thread.is_empty() {
        tx.prepare_cached(NEWER_CHANNEL_PROOF)?
            .query_row(params![channel, observation, cutoff], |r| r.get(0))?
    } else {
        tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM signed_post_access WHERE channel_id=?1 AND post_id=?4 AND observation>?2 AND created<=?3)")?
            .query_row(params![channel,observation,cutoff,thread], |r| r.get(0))?
    };
    let effective = if newer {
        let earliest: Option<i64> = if thread.is_empty() {
            tx.prepare_cached(earliest_confirmed!(""))?
                .query_row(params![channel, observation, cutoff], |r| r.get(0))?
        } else {
            tx.prepare_cached(EARLIEST_THREAD)?
                .query_row(params![channel, observation, cutoff, thread], |r| r.get(0))?
        };
        earliest.map_or(cutoff, |created| created - 1)
    } else {
        cutoff
    };
    if let Some((old, stamp)) = tx
        .prepare_cached(
            "SELECT cutoff,observation FROM history_access WHERE channel_id=?1 AND thread_id=?2",
        )?
        .query_row(params![channel, thread], |r| {
            Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
        })
        .optional()?
    {
        if stamp > observation {
            return Ok(false);
        }
        if old > effective {
            // Rows may have entered the cache since the original cutoff.
            // Preserve its original order before publishing the lower bound.
            hide_bodies(tx, channel, thread, old, stamp)?;
        }
    }
    tx.prepare_cached(
        "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,?3,?4)
         ON CONFLICT(channel_id,thread_id) DO UPDATE SET cutoff=excluded.cutoff,observation=excluded.observation",
    )?.execute(params![channel,thread,effective,observation])?;
    Ok(!newer)
}

#[derive(Clone, Copy)]
enum Observation<'a> {
    Page,
    Body { id: &'a str, created: i64 },
    Point { id: &'a str, created: i64 },
}

fn point_scope_time(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    post: &str,
    created: i64,
) -> rusqlite::Result<Option<i64>> {
    if thread.is_empty() || thread == post {
        return Ok(Some(created));
    }
    tx.prepare_cached("SELECT create_at FROM history_post WHERE id=?1 AND channel_id=?2")?
        .query_row(params![thread, channel], |r| r.get::<_, i64>(0))
        .optional()
        .map(|root| root.map(|time| time.min(created)))
}

fn newer_cutoff_covers(
    tx: &Transaction<'_>,
    channel: &str,
    thread: &str,
    observation: i64,
    created: i64,
) -> rusqlite::Result<bool> {
    tx.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM history_signed_cutoff WHERE channel_id=?1
        AND thread_id=?2 AND observation>?3 AND cutoff>=?4)",
    )?
    .query_row(params![channel, thread, observation, created], |r| r.get(0))
}

pub(super) fn document_cutoff(
    tx: &Transaction<'_>,
    channel: &str,
    post: &str,
    root: Option<&str>,
    created: i64,
    observation: i64,
) -> rusqlite::Result<bool> {
    for thread in ["", post].into_iter().chain(root) {
        let oldest = point_scope_time(tx, channel, thread, post, created)?;
        // Without the root timestamp, a newer cutoff on its thread can cover the reply.
        if newer_cutoff_covers(tx, channel, thread, observation, oldest.unwrap_or(0))? {
            return Ok(true);
        }
    }
    Ok(false)
}

fn apply(
    tx: &Transaction<'_>,
    channel: &str,
    observation: i64,
    scopes: &HashMap<&str, Evidence>,
    source: Observation<'_>,
) -> rusqlite::Result<bool> {
    let mut current = true;
    for (&thread, evidence) in scopes {
        if evidence.denied > 0 {
            current &= record_denial(tx, channel, thread, evidence.denied, observation)?;
        }
    }
    if !current {
        return Ok(false);
    }
    let mut read = tx.prepare_cached(
        "SELECT cutoff,observation FROM history_access WHERE channel_id=?1 AND thread_id=?2",
    )?;
    let mut writes = Vec::new();
    for (&thread, evidence) in scopes {
        // A body denial belongs to this post. A referenced parent contributes
        // its thread cutoff below, independently of access to the parent's text.
        if !thread.is_empty() && evidence.oldest.is_some() && tx.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at>?2)"
        )?.query_row(params![thread,observation], |row| row.get::<_,bool>(0))? {
            return Ok(false);
        }
        let saved: Option<(i64, i64)> = read
            .query_row(params![channel, thread], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let (old, stamp) = saved.unwrap_or_default();
        if stamp > observation {
            // The earliest signed creation time in this scope determines whether
            // any member of the returned interval intersects a later cutoff.
            let oldest = match source {
                Observation::Page => evidence.oldest,
                Observation::Body { id, created } | Observation::Point { id, created } => {
                    point_scope_time(tx, channel, thread, id, created)?
                }
            };
            if let Some(created) = oldest {
                let covered = newer_cutoff_covers(tx, channel, thread, observation, created)?;
                if !covered {
                    continue;
                }
            }
            return Ok(false);
        }
        // Only the writer of a full post version may make retained text visible offline.
        let accessible = evidence
            .oldest
            .filter(|_| !matches!(source, Observation::Point { .. }) && stamp != observation)
            .map_or(old, |time| old.min(time.saturating_sub(1)));
        let cutoff = evidence.denied.max(accessible);
        if cutoff != old {
            writes.push((thread, cutoff, old, stamp));
        }
    }
    for (thread, cutoff, old, stamp) in writes {
        // A newly confirmed body can lower the displayed cutoff. Only a
        // denial changes the dispatch order that blocks older reads.
        hide_bodies(tx, channel, thread, old, stamp)?;
        tx.prepare_cached(
            "UPDATE history_access SET cutoff=?3 WHERE channel_id=?1 AND thread_id=?2",
        )?
        .execute(params![channel, thread, cutoff])?;
    }
    let mut record = tx.prepare_cached(
        "INSERT INTO signed_post_access(channel_id,post_id,created,observation) VALUES(?1,?2,?3,?4)
         ON CONFLICT(channel_id,post_id) DO UPDATE SET created=excluded.created,observation=excluded.observation
         WHERE excluded.observation>signed_post_access.observation"
    )?;
    for (&id, evidence) in scopes {
        if !id.is_empty()
            && let Some(created) = evidence.oldest
        {
            record.execute(params![channel, id, created, observation])?;
        }
    }
    Ok(true)
}

fn confirm_post<'a>(
    scopes: &mut HashMap<&'a str, Evidence>,
    id: &'a str,
    root: Option<&'a str>,
    time: i64,
) {
    scopes.entry("").or_default().confirm(time);
    scopes.entry(id).or_default().confirm(time);
    if let Some(root) = root {
        // A visible reply alone gives no proof of the root's creation time.
        scopes.entry(root).or_default();
    }
}

pub(super) fn observe(
    tx: &Transaction<'_>,
    page: &ChannelHistoryPage,
    observation: i64,
) -> rusqlite::Result<bool> {
    let mut scopes = HashMap::<&str, Evidence>::new();
    let boundary = page.first_inaccessible_post_time.unwrap_or(0);
    let mut source = Observation::Page;
    match &page.source {
        WindowSource::Thread { root_id, .. } => {
            scopes.entry(root_id).or_default().denied = boundary;
        }
        WindowSource::Focused {
            thread_root_id: Some(root),
            thread_cutoff,
            ..
        } if *thread_cutoff > 0 => {
            scopes.entry(root.as_str()).or_default().denied = *thread_cutoff;
            scopes.entry("").or_default().denied = boundary;
        }
        _ => scopes.entry("").or_default().denied = boundary,
    }
    scopes.entry("").or_default();
    // Mattermost filters the posts map, including roots omitted from the timeline order.
    for change in &page.changes {
        if let PostChange::Save(p) = change {
            // Thread pagination belongs to its root. Each reply's own signature
            // determines its visibility independently in write_page.
            if matches!(&page.source, WindowSource::Thread { root_id, .. } if &p.id != root_id) {
                continue;
            }
            if boundary == 0 && matches!(page.source, WindowSource::Thread { .. }) {
                source = Observation::Body {
                    id: &p.id,
                    created: p.create_at,
                };
            }
            confirm_post(&mut scopes, &p.id, p.root_id.as_deref(), p.create_at);
        }
    }
    apply(tx, &page.channel_id, observation, &scopes, source)
}

pub(super) fn confirm_bodies<'a>(
    tx: &Transaction<'_>,
    changes: impl IntoIterator<Item = &'a PostChange>,
    observation: i64,
) -> rusqlite::Result<()> {
    let mut confirm = tx.prepare_cached(
        "INSERT INTO history_body_access(post_id,channel_id,known_version,body_version,confirmed_at)
         SELECT id,channel_id,?2,?2,?3 FROM history_post WHERE id=?1 AND update_at=?2
         ON CONFLICT(post_id) DO UPDATE SET channel_id=excluded.channel_id,
           known_version=max(known_version,excluded.known_version),
           body_version=excluded.body_version,confirmed_at=excluded.confirmed_at
         WHERE excluded.body_version>body_version OR (excluded.body_version=body_version AND excluded.confirmed_at>=confirmed_at)",
    )?;
    for change in changes {
        if let PostChange::Save(post) = change {
            confirm.execute(params![post.id, post.update_at, observation])?;
        }
    }
    Ok(())
}

pub(super) fn archive_body(
    tx: &Transaction<'_>,
    channel: Option<&str>,
    post: &str,
    observation: i64,
) -> rusqlite::Result<bool> {
    tx.prepare_cached(
        "INSERT INTO history_body_access(post_id,channel_id,denied_at,known_version)
         VALUES(?1,?2,?3,coalesce((SELECT update_at FROM history_post WHERE id=?1),0))
         ON CONFLICT(post_id) DO UPDATE SET denied_at=max(coalesce(denied_at,0),excluded.denied_at),
           known_version=max(known_version,excluded.known_version),channel_id=coalesce(excluded.channel_id,channel_id)",
    )?.execute(params![post,channel,observation])?;
    let accepted: bool = tx.prepare_cached(
        "SELECT denied_at=?2 AND (confirmed_at<=denied_at OR body_version<known_version OR NOT EXISTS(
           SELECT 1 FROM history_post p WHERE p.id=?1 AND p.update_at=body_version))
         FROM history_body_access WHERE post_id=?1",
    )?
    .query_row(params![post, observation], |r| r.get(0))?;
    if accepted && let Some(channel) = channel {
        // A later point confirmation can restore the body. Only a fresh
        // thread page can re-establish continuity after a root denial.
        super::thread_windows::invalidate(tx, channel, post, observation)?;
    }
    Ok(accepted)
}

fn remember_version(
    tx: &Transaction<'_>,
    channel: &str,
    id: &str,
    version: i64,
) -> rusqlite::Result<()> {
    tx.prepare_cached(
        "INSERT INTO history_body_access(post_id,channel_id,known_version) VALUES(?1,?2,?3)
         ON CONFLICT(post_id) DO UPDATE SET known_version=max(known_version,excluded.known_version),
           channel_id=excluded.channel_id",
    )?
    .execute(params![id, channel, version])?;
    Ok(())
}

pub(super) fn observe_edit(
    tx: &Transaction<'_>,
    post: &super::StoredPost,
    observation: i64,
) -> rusqlite::Result<bool> {
    remember_version(tx, &post.channel_id, &post.id, post.update_at)?;
    let mut scopes = HashMap::new();
    confirm_post(
        &mut scopes,
        &post.id,
        post.root_id.as_deref(),
        post.create_at,
    );
    apply(
        tx,
        &post.channel_id,
        observation,
        &scopes,
        Observation::Body {
            id: &post.id,
            created: post.create_at,
        },
    )
}

pub(super) fn observe_point(
    tx: &Transaction<'_>,
    id: &str,
    post: &PostObservation,
    observation: i64,
) -> rusqlite::Result<bool> {
    // Even when a later denial supersedes this lookup, its newer version
    // prevents another request from restoring an older retained body.
    remember_version(tx, &post.channel_id, id, post.update_at)?;
    let mut scopes = HashMap::new();
    confirm_post(&mut scopes, id, post.root_id.as_deref(), post.create_at);
    let accepted = apply(
        tx,
        &post.channel_id,
        observation,
        &scopes,
        Observation::Point {
            id,
            created: post.create_at,
        },
    )?;
    if accepted && let Some(author) = &post.user_id {
        tx.prepare_cached(
            "UPDATE history_body_access SET point_user_id=?2, point_root_id=?3,
                point_created=?4, point_at=?5
             WHERE post_id=?1 AND (point_at IS NULL OR point_at<?5)",
        )?
        .execute(params![
            id,
            author,
            post.root_id,
            post.create_at,
            observation
        ])?;
    }
    Ok(accepted)
}

pub(super) fn known_version(
    tx: &Transaction<'_>,
    post: &super::StoredPost,
) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached(
        "SELECT known_version FROM history_body_access WHERE post_id=?1 AND channel_id=?2",
    )?
    .query_row(params![post.id, post.channel_id], |r| r.get(0))
    .optional()
}

pub(super) fn signed_root_is_visible(
    tx: &Transaction<'_>,
    root: &str,
    channel: &str,
    cutoff: i64,
    membership: Option<i64>,
) -> rusqlite::Result<bool> {
    let point = tx
        .prepare_cached(
            "SELECT point_created,point_at FROM history_body_access
         WHERE post_id=?1 AND channel_id=?2 AND point_root_id IS NULL
           AND point_user_id IS NOT NULL AND point_created>?3
           AND point_at>coalesce(denied_at,0) AND point_at>coalesce(?4,0)",
        )?
        .query_row(params![root, channel, cutoff, membership], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    match point {
        Some((created, order)) => Ok(!document_cutoff(tx, channel, root, None, created, order)?),
        None => Ok(false),
    }
}

// A native point read can establish the exact address without adding a timeline row.
pub(super) fn can_moderate_target(
    tx: &Transaction<'_>,
    target: &super::PublishedPostTarget,
    invalidation: Option<i64>,
) -> rusqlite::Result<bool> {
    let cached = tx
        .prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM history_visible_post
          WHERE id=?1 AND channel_id=?2 AND user_id=?3 AND root_id IS ?4)",
        )?
        .query_row(
            params![target.id, target.channel_id, target.user_id, target.root_id],
            |r| r.get::<_, bool>(0),
        )?;
    if cached {
        return Ok(true);
    }
    let point = tx
        .prepare_cached(
            "SELECT point_created,point_at FROM history_body_access
         WHERE post_id=?1 AND channel_id=?2 AND point_user_id=?3 AND point_root_id IS ?4
           AND point_at>coalesce(denied_at,0) AND point_at>coalesce(?5,0)
           AND NOT EXISTS (SELECT 1 FROM history_post p WHERE p.id=?1
               AND (p.channel_id<>?2 OR p.user_id<>?3 OR p.root_id IS NOT ?4))",
        )?
        .query_row(
            params![
                target.id,
                target.channel_id,
                target.user_id,
                target.root_id,
                invalidation
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    match point {
        Some((created, order)) => Ok(!document_cutoff(
            tx,
            &target.channel_id,
            &target.id,
            target.root_id.as_deref(),
            created,
            order,
        )?),
        None => Ok(false),
    }
}

// A superseded edit for an uncached ID does not by itself establish a refusal.
pub(super) fn known_hidden(tx: &Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached(
        "SELECT (EXISTS(SELECT 1 FROM history_post WHERE id=?1) OR EXISTS(
           SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at IS NOT NULL))
         AND NOT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1)",
    )?
    .query_row([id], |r| r.get(0))
}

pub(super) fn visible(tx: &Transaction<'_>, id: &str) -> rusqlite::Result<bool> {
    tx.prepare_cached("SELECT EXISTS(SELECT 1 FROM history_visible_post WHERE id=?1)")?
        .query_row([id], |r| r.get(0))
}
