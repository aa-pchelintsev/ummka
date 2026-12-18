use super::{
    ALICE, BOB, account,
    posts::CHANNEL,
    windows::{apply, page},
};
use crate::history::{
    AccountHistory, HistoryDatabase, HistoryError, PageWrite, PostChange, WindowSource,
    posts::READ, schema::MIGRATIONS, thread_summary::ThreadSummary,
};
use rusqlite::params;
use std::path::Path;

const LAST_OBSERVATION: &str = "SELECT COALESCE(MAX(observation),0) FROM history_thread_summary";

const URL: &str = "https://history.example.test/summary";
const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const OTHER: &str = "oooooooooooooooooooooooooo";

fn root_page(version: i64, reply_count: i64) -> crate::history::ChannelHistoryPage {
    let mut result = page(WindowSource::Latest, &[(ROOT, 1)]);
    result.collapsed_threads = true;
    let PostChange::Save(post) = &mut result.changes[0] else {
        unreachable!()
    };
    post.update_at = version;
    post.thread_summary = Some(Box::new(ThreadSummary {
        reply_count,
        last_reply_at: if reply_count > 0 { 10 } else { 0 },
        participant_ids: if reply_count > 0 {
            Some(vec![ALICE.to_string()])
        } else {
            None
        },
    }));
    result
}

#[test]
fn collapsed_thread_page_updates_the_channel_summary_after_reopen() -> Result<(), HistoryError> {
    for thread_first in [true, false] {
        for counts in [(5, 6, 7), (7, 6, 7), (8, 7, 6)] {
            check_thread_summary_order(thread_first, counts)?;
        }
    }
    Ok(())
}

#[cfg(test)]
fn check_thread_summary_order(
    thread_first: bool,
    (initial, channel, latest): (i64, i64, i64),
) -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    apply(&mut store, &root_page(30, initial))?;
    let channel_load = store.begin_channel_load(CHANNEL)?;
    let thread_load = store.begin_channel_load(CHANNEL)?;
    let mut thread = root_page(30, latest);
    thread.order.clear();
    thread.collapsed_threads = false;
    thread.source = WindowSource::Thread {
        root_id: ROOT.into(),
        page: Some(
            serde_json::from_value(serde_json::json!({
                "collapsed": true, "direction": "up", "limit": 1,
                "next": {"id": OTHER, "createAt": 4}
            }))
            .unwrap(),
        ),
    };
    let mut response = page(WindowSource::Latest, &[(OTHER, 4)]);
    let PostChange::Save(reply) = &mut response.changes[0] else {
        unreachable!()
    };
    reply.root_id = Some(ROOT.into());
    thread.changes.extend(response.changes);
    let channel_page = root_page(30, channel);
    if thread_first {
        store.apply_channel_window(thread_load, &thread)?;
        let receipt = store.commit_channel_window(channel_load, &channel_page)?;
        assert_eq!(
            receipt.thread_summary_snapshots[ROOT]
                .thread_summary
                .as_ref()
                .unwrap()
                .reply_count,
            latest
        );
    } else {
        store.apply_channel_window(channel_load, &channel_page)?;
        store.apply_channel_window(thread_load, &thread)?;
    }
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let saved = store.read_latest_window(CHANNEL, true, 10)?.unwrap();
    assert_eq!(saved.posts.len(), 1);
    assert_eq!(
        saved.posts[0].thread_summary.as_ref().unwrap().reply_count,
        latest
    );
    Ok(())
}

#[test]
fn same_count_point_allows_only_the_newest_full_metadata() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut store = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let full = |count, time| {
        let mut page = root_page(30, count);
        let PostChange::Save(root) = &mut page.changes[0] else {
            unreachable!()
        };
        root.post_type = "system_displayname_change".into();
        root.thread_summary.as_mut().unwrap().last_reply_at = time;
        page
    };
    apply(&mut store, &full(7, 10))?;
    let stale_count = store.begin_channel_load(CHANNEL)?;
    let older = store.begin_channel_load(CHANNEL)?;
    let current = store.begin_channel_load(CHANNEL)?;
    let point = store.begin_cached_post_observation(ROOT.into())?;
    store.observe_cached_post(
        point,
        serde_json::from_value(serde_json::json!({
            "channelId":CHANNEL,"createAt":1,"updateAt":30,"eventReplyCount":7
        }))
        .unwrap(),
    )?;
    store.commit_channel_window(current, &full(7, 13))?;
    for (ticket, page) in [(older, full(7, 12)), (stale_count, full(6, 11))] {
        let receipt = store.commit_channel_window(ticket, &page)?;
        let snapshot = &receipt.thread_summary_snapshots[ROOT];
        let saved = store.read_post(ROOT)?.unwrap();
        assert_eq!(
            saved.thread_summary_observation.as_ref(),
            Some(&snapshot.thread_summary_observation)
        );
        let summary = snapshot.thread_summary.as_ref().unwrap();
        assert_eq!((summary.reply_count, summary.last_reply_at), (7, 13));
    }
    Ok(())
}

#[test]
fn count_only_uses_metadata_from_the_latest_full_request_in_every_completion_order()
-> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut store = AccountHistory::open(dir.path(), &owner)?;
        let full = |count, time, user: &str| {
            let mut page = root_page(30, count);
            let PostChange::Save(root) = &mut page.changes[0] else {
                unreachable!()
            };
            root.post_type = "system_displayname_change".into();
            let summary = root.thread_summary.as_mut().unwrap();
            summary.last_reply_at = time;
            summary.participant_ids = Some(vec![user.into()]);
            page
        };
        apply(&mut store, &full(5, 50, ALICE))?;
        let mut tickets = [
            Some(store.begin_channel_load(CHANNEL)?),
            Some(store.begin_channel_load(CHANNEL)?),
        ];
        let mut point = Some(store.begin_cached_post_observation(ROOT.into())?);
        for step in order {
            if step == 2 {
                store.observe_cached_post(
                    point.take().unwrap(),
                    serde_json::from_value(serde_json::json!({
                        "channelId":CHANNEL,"createAt":1,"updateAt":30,"eventReplyCount":7
                    }))
                    .unwrap(),
                )?;
            } else {
                let page = if step == 0 {
                    full(7, 70, ALICE)
                } else {
                    full(6, 80, BOB)
                };
                store.commit_channel_window(tickets[step].take().unwrap(), &page)?;
            }
        }
        drop(store);
        let mut store = AccountHistory::open(dir.path(), &owner)?;
        let summary = store.read_post(ROOT)?.unwrap().thread_summary.unwrap();
        assert_eq!(
            (
                summary.reply_count,
                summary.last_reply_at,
                summary.participant_ids
            ),
            (7, 0, None),
            "{order:?}"
        );
        apply(&mut store, &full(7, 90, BOB))?;
        let summary = store.read_post(ROOT)?.unwrap().thread_summary.unwrap();
        assert_eq!(
            (
                summary.reply_count,
                summary.last_reply_at,
                summary.participant_ids
            ),
            (7, 90, Some(vec![BOB.into()]))
        );
    }
    Ok(())
}

#[test]
fn populated_summary_survives_dispatch_migration_and_older_client() -> Result<(), HistoryError> {
    use crate::history::schema::Migration;
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let prior = &MIGRATIONS[..94];
    let mut old = HistoryDatabase::open_with(dir.path(), URL, prior)?;
    let handle = old.restore(&owner)?;
    old.write(&handle, |tx| {
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,1,1,0,'','prior','',0)",params![ROOT,CHANNEL,ALICE])?;
        tx.execute("INSERT INTO history_thread_summary(post_id,root_version,reply_count,last_reply_at,participant_ids) VALUES(?1,1,5,10,?2)",params![ROOT,serde_json::json!([ALICE]).to_string()])
    })?;
    drop(old);
    let mut broken = prior
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken.push(Migration {
        statements: MIGRATIONS[94].statements,
        objects: prior[93].objects,
    });
    assert!(HistoryDatabase::open_with(dir.path(), URL, &broken).is_err());
    drop(HistoryDatabase::open_with(dir.path(), URL, prior)?);
    let mut fresh = AccountHistory::open(dir.path(), &owner)?;
    let summary = fresh.read_post(ROOT)?.unwrap().thread_summary.unwrap();
    assert_eq!(summary.reply_count, 5);
    assert_eq!(summary.last_reply_at, 10);
    assert_eq!(summary.participant_ids, Some(vec![ALICE.to_string()]));
    assert_eq!(
        fresh.read(|tx| tx.query_row(
            "SELECT dispatch FROM history_thread_summary WHERE post_id=?1",
            [ROOT],
            |r| r.get::<_, i64>(0)
        ))?,
        0
    );
    apply(&mut fresh, &root_page(1, 6))?;
    drop(fresh);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), URL, prior).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(
        AccountHistory::open(dir.path(), &owner)?
            .read_post(ROOT)?
            .unwrap()
            .thread_summary
            .unwrap()
            .reply_count,
        6
    );
    Ok(())
}

#[test]
fn signed_event_counts_survive_paging_and_do_not_replace_a_newer_observation()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let mut initial = page(WindowSource::Latest, &[(ROOT, 1)]);
    let PostChange::Save(post) = &mut initial.changes[0] else {
        unreachable!()
    };
    post.post_type = "system_displayname_change".into();
    apply(&mut store, &initial)?;
    let point = |reply_count| {
        serde_json::from_value(serde_json::json!({
            "channelId": CHANNEL, "createAt": 1, "updateAt": 3, "eventReplyCount": reply_count,
        }))
        .unwrap()
    };
    let late_page = store.begin_channel_load(CHANNEL)?;
    let late_point = store.begin_cached_post_observation(ROOT.into())?;
    let current = store.begin_cached_post_observation(ROOT.into())?;
    let committed = |receipt| {
        let crate::history::CachedPostRead::Cached {
            changed: true,
            discussion: Some(summary),
            ..
        } = receipt
        else {
            panic!("expected the committed event summary")
        };
        summary
    };
    let first = committed(store.observe_cached_post(current, point(1))?);
    assert_eq!(first.thread_summary.as_ref().unwrap().reply_count, 1);
    store.observe_cached_post(late_point, point(0))?;
    store.apply_channel_window(late_page, &initial)?;
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let read = |s: &mut AccountHistory| -> Result<i64, HistoryError> {
        Ok(s.read_latest_window(CHANNEL, false, 10)?.unwrap().posts[0]
            .thread_summary
            .as_ref()
            .unwrap()
            .reply_count)
    };
    assert_eq!(read(&mut store)?, 1);
    let deletion = store.begin_cached_post_observation(ROOT.into())?;
    let last = committed(store.observe_cached_post(deletion, point(0))?);
    assert_eq!(last.thread_summary.as_ref().unwrap().reply_count, 0);
    assert_ne!(
        first.thread_summary_observation,
        last.thread_summary_observation
    );
    assert_eq!(read(&mut store)?, 0);
    Ok(())
}

fn check_removed_event_reply(
    dir: &Path,
    own_delete: bool,
    remaining: bool,
) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir, &owner)?;
    let mut initial = root_page(3, if remaining { 2 } else { 1 });
    let PostChange::Save(root) = &mut initial.changes[0] else {
        unreachable!()
    };
    root.post_type = "system_displayname_change".into();
    apply(&mut store, &initial)?;
    let previous_revision = store
        .read_post(ROOT)?
        .unwrap()
        .thread_summary_observation
        .unwrap();
    let reply = page(WindowSource::Latest, &[(OTHER, 2)]);
    let mut reply = reply.changes;
    let PostChange::Save(post) = &mut reply[0] else {
        unreachable!()
    };
    post.root_id = Some(ROOT.into());
    if remaining {
        let mut peer = page(WindowSource::Latest, &[("eeeeeeeeeeeeeeeeeeeeeeeeee", 4)]).changes;
        let PostChange::Save(post) = &mut peer[0] else {
            unreachable!()
        };
        post.root_id = Some(ROOT.into());
        reply.extend(peer);
    }
    let load = store.begin_channel_load(CHANNEL)?;
    store.apply_channel_page(load, &reply)?;
    let stale = store.begin_channel_load(CHANNEL)?;
    let removal = PostChange::Remove {
        id: OTHER.into(),
        channel_id: CHANNEL.into(),
    };
    if own_delete {
        let ticket = store.begin_published_post_change(crate::history::PublishedPostTarget {
            id: OTHER.into(),
            channel_id: CHANNEL.into(),
            root_id: Some(ROOT.into()),
            user_id: ALICE.into(),
        })?;
        assert_eq!(
            store.store_published_post_change(&ticket, &removal)?,
            crate::history::PublishedPostWrite::Removed {
                event_root: store.read_post(ROOT)?.map(Box::new)
            }
        );
    } else {
        let ticket = store.begin_channel_load(CHANNEL)?;
        let result = store.apply_channel_events(ticket, vec![removal], vec![], &[ROOT.into()])?;
        assert!(
            matches!(result, crate::history::PostEventWrite::Applied { changes, .. }
            if matches!(changes.as_slice(), [PostChange::Remove{..}, PostChange::Save(root)] if root.id == ROOT && root.thread_summary.is_none()))
        );
    }
    assert!(matches!(
        store.apply_channel_window(stale, &initial)?,
        PageWrite::Superseded
    ));
    drop(store);
    let mut store = AccountHistory::open(dir, &owner)?;
    assert!(store.read_post(OTHER)?.is_none());
    let saved = store.read_post(ROOT)?.unwrap();
    assert!(saved.thread_summary.is_none());
    assert!(
        saved
            .thread_summary_observation
            .as_ref()
            .unwrap()
            .parse::<i64>()
            .unwrap()
            > previous_revision.parse::<i64>().unwrap()
    );
    assert_eq!(saved.has_saved_event_reply, remaining.then_some(true));
    if remaining {
        let held = store.begin_cached_post_observation("eeeeeeeeeeeeeeeeeeeeeeeeee".into())?;
        store.archive_cached_post(held)?;
        assert!(
            store
                .read_post(ROOT)?
                .unwrap()
                .has_saved_event_reply
                .is_none()
        );
    }
    let count = i64::from(remaining);
    let mut fresh = root_page(3, count);
    let PostChange::Save(event) = &mut fresh.changes[0] else {
        unreachable!()
    };
    event.post_type = "system_displayname_change".into();
    apply(&mut store, &fresh)?;
    assert_eq!(
        store
            .read_post(ROOT)?
            .unwrap()
            .thread_summary
            .unwrap()
            .reply_count,
        count
    );
    Ok(())
}

fn interrupted_upgrade(root: &Path) -> Result<(), HistoryError> {
    use crate::history::schema::Migration;
    let mut broken: Vec<_> = MIGRATIONS[..23]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    broken.push(Migration {
        statements: &[
            include_str!("../migrations/0024_thread_summary.sql"),
            "INSERT INTO missing_table VALUES(1)",
        ],
        objects: MIGRATIONS[23].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(root, URL, &broken).err(),
        Some(HistoryError::Storage)
    );
    // Schema inspection on reopen also detects an unexpected table left by failed DDL.
    let mut prior = HistoryDatabase::open_with(root, URL, &MIGRATIONS[..23])?;
    let owner = prior.restore(&account(URL, ALICE))?;
    assert_eq!(
        prior.read(&owner, |tx| tx.query_row(
            "SELECT message FROM history_post WHERE id=?1",
            [ROOT],
            |row| row.get::<_, String>(0)
        ))?,
        "prior"
    );
    Ok(())
}

pub(super) fn run(root: &Path) -> Result<(), HistoryError> {
    for own_delete in [false, true] {
        for remaining in [false, true] {
            check_removed_event_reply(
                &root.join(format!("deletion-{own_delete}-{remaining}")),
                own_delete,
                remaining,
            )?;
        }
    }
    let owner = account(URL, ALICE);
    let mut old = HistoryDatabase::open_with(root, URL, &MIGRATIONS[..23])?;
    let handle = old.restore(&owner)?;
    old.write(&handle, |tx| tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,1,1,0,'','prior','',0)",params![ROOT,CHANNEL,ALICE]))?;
    interrupted_upgrade(root)?;
    let mut first = AccountHistory::open(root, &owner)?;
    assert_eq!(
        old.read(&handle, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    let before = first.read_post(ROOT)?.unwrap();
    assert_eq!(before.message, "prior");
    assert!(before.thread_summary.is_none());
    let mut second = AccountHistory::open(root, &owner)?;
    let delayed = first.begin_channel_load(CHANNEL)?;
    apply(&mut second, &root_page(2, 2))?;
    assert_eq!(
        first.apply_channel_window(delayed, &root_page(2, 1))?,
        PageWrite::Applied
    );
    apply(&mut first, &page(WindowSource::Latest, &[(ROOT, 3)]))?;
    assert_eq!(
        first
            .read_post(ROOT)?
            .unwrap()
            .thread_summary
            .unwrap()
            .reply_count,
        2
    );
    apply(&mut first, &root_page(3, 0))?;
    apply(&mut second, &root_page(2, 2))?;
    drop(first);
    let mut first = AccountHistory::open(root, &owner)?;
    let window = first.read_latest_window(CHANNEL, true, 5)?.unwrap();
    assert_eq!(
        window.posts[0].thread_summary.as_ref().unwrap().reply_count,
        0
    );
    let observed =
        first.read(|tx| tx.query_row(LAST_OBSERVATION, [], |row| row.get::<_, i64>(0)))?;
    apply(&mut first, &root_page(3, 0))?;
    assert_eq!(
        observed,
        first.read(|tx| tx.query_row(LAST_OBSERVATION, [], |row| row.get::<_, i64>(0)))?
    );
    let mut invalid = root_page(4, -1);
    invalid.changes.insert(
        0,
        page(WindowSource::Latest, &[(OTHER, 1)]).changes.remove(0),
    );
    assert_eq!(apply(&mut first, &invalid), Err(HistoryError::InvalidPost));
    assert!(first.read_post(OTHER)?.is_none());
    let mut flat = root_page(4, 1);
    flat.collapsed_threads = false;
    assert_eq!(apply(&mut first, &flat), Err(HistoryError::InvalidPost));
    let mut replies = root_page(4, 1);
    let PostChange::Save(post) = &mut replies.changes[0] else {
        unreachable!()
    };
    post.root_id = Some(OTHER.into());
    assert_eq!(apply(&mut first, &replies), Err(HistoryError::InvalidPost));

    verify_query_plans(&mut first)?;
    let load = first.begin_channel_load(CHANNEL)?;
    first.apply_channel_page(
        load,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert!(!first.read(|tx| tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM history_thread_summary WHERE post_id=?1)",
        [ROOT],
        |r| r.get::<_, bool>(0)
    ))?);
    let stale = first.begin_channel_load(CHANNEL)?;
    HistoryDatabase::purge_account(root, &owner)?;
    assert_eq!(
        second.apply_channel_window(stale, &root_page(4, 1)),
        Err(HistoryError::StaleOwner)
    );
    let mut other = AccountHistory::open(root, &account(URL, BOB))?;
    assert_eq!(
        other.read(|tx| tx
            .query_row("SELECT COUNT(*) FROM history_thread_summary", [], |r| r
                .get::<_, i64>(0)))?,
        0
    );
    Ok(())
}

fn verify_query_plans(first: &mut AccountHistory) -> Result<(), HistoryError> {
    first.write(|tx|{
        tx.execute_batch("WITH RECURSIVE roots(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM roots WHERE n<2000)
         INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
         SELECT printf('%026d',n),'cccccccccccccccccccccccccc','aaaaaaaaaaaaaaaaaaaaaaaaaa',1,1,0,'','','',0 FROM roots;
         INSERT INTO history_thread_summary(post_id,root_version,reply_count,last_reply_at)
         SELECT id,1,0,0 FROM history_post WHERE id GLOB '0*';
         INSERT INTO history_post_attachment(post_id,payload)
         SELECT id,NULL FROM history_post WHERE id GLOB '0*';")?;
        let check_plan = || -> rusqlite::Result<()> {
            let mut query = tx.prepare(&format!("EXPLAIN QUERY PLAN {READ}"))?;
            let steps = query.query_map([ROOT], |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?.join(" ");
            assert!(steps.contains("USING PRIMARY KEY") && steps.contains("sqlite_autoindex_history_thread_summary") && !steps.contains("SCAN"), "{steps}");
            assert!(steps.contains("history_post_replies (root_id=?)"), "{steps}");
            Ok(())
        };
        check_plan()?;
        tx.execute_batch("ANALYZE")?;
        check_plan()?;
        let peak:String=tx.query_row(&format!("EXPLAIN QUERY PLAN {LAST_OBSERVATION}"),[],|r|r.get(3))?;
        assert!(peak.contains("SEARCH history_thread_summary"),"{peak}");
        Ok(())
    })
}
