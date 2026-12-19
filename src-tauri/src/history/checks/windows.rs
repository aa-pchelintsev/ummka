use super::{
    ALICE, BOB, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite, PostChange,
    StoredPost, WindowEdge, WindowSlice, WindowSource,
    schema::MIGRATIONS,
    windows::read::{FIRST_UNREAD, LATEST, NEWER, OLDER, SAVED_TAIL_ID},
};
use rusqlite::params;
use std::path::Path;

const URL: &str = "https://history.example.test/windows";
const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const C: &str = "cccccccccccccccccccccccccc";
const D: &str = "dddddddddddddddddddddddddd";
const E: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const F: &str = "ffffffffffffffffffffffffff";

fn save(id: &str, stamp: i64) -> PostChange {
    PostChange::Save(Box::new(StoredPost {
        pending_post_id: None,
        id: id.into(),
        channel_id: CHANNEL.into(),
        user_id: ALICE.into(),
        root_id: None,
        create_at: stamp,
        update_at: stamp,
        edit_at: 0,
        post_type: String::new(),
        message: id.into(),
        message_source: None,
        hashtags: String::new(),
        is_pinned: false,
        channel_event: None,
        has_saved_event_reply: None,
        from_webhook: None,
        webhook_author: None,
        display_priority: None,
        ai_attribution: None,
        channel_mentions: None,
        channel_mentions_observation: None,
        thread_summary_observation: None,
        thread_summary: None,
        attachments: None,
        cards: None,
        card_revision: None,
        reactions: None,
        acknowledgements: None,
        reminder_target: None,
        reminder_observation: None,
        reminder_update_at: None,
        reaction_observation: None,
    }))
}

pub(super) fn page(source: WindowSource, posts: &[(&str, i64)]) -> ChannelHistoryPage {
    ChannelHistoryPage {
        channel_id: CHANNEL.into(),
        collapsed_threads: false,
        source,
        order: posts.iter().map(|(id, _)| (*id).into()).collect(),
        changes: posts.iter().map(|&(id, time)| save(id, time)).collect(),
        prev_post_id: None,
        older_end_unverified: false,
        next_post_id: None,
        first_inaccessible_post_time: None,
    }
}
fn focus(id: &str) -> WindowSource {
    WindowSource::Focused {
        post_id: id.into(),
        thread_root_id: None,
        thread_cutoff: 0,
    }
}
pub(super) fn apply(
    view: &mut AccountHistory,
    page: &ChannelHistoryPage,
) -> Result<PageWrite, HistoryError> {
    let load = view.begin_channel_load(&page.channel_id)?;
    view.apply_channel_window(load, page)
}
fn ids(slice: &WindowSlice) -> Vec<&str> {
    slice.posts.iter().map(|p| p.id.as_str()).collect()
}

#[test]
fn overflow_discards_cached_history_and_keeps_reply_draft() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let page = page(WindowSource::Latest, &[(A, 100)]);
    apply(&mut view, &page)?;
    view.save_draft(CHANNEL, Some(A), None, "unfinished reply")?;
    let stale = view.begin_channel_load(CHANNEL)?;
    view.discard_channel_history(CHANNEL)?;
    assert_eq!(
        view.apply_channel_window(stale, &page)?,
        PageWrite::Superseded
    );
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert!(view.read_latest_window(CHANNEL, false, 8)?.is_none());
    assert!(view.read_post(A)?.is_none());
    assert_eq!(
        view.read_draft(CHANNEL, Some(A))?.message,
        "unfinished reply"
    );
    assert_eq!(apply(&mut view, &page)?, PageWrite::Applied);
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 8)?.unwrap()),
        [A]
    );
    Ok(())
}

fn ties_and_visibility(root: &Path) -> Result<(), HistoryError> {
    let identity = account(URL, ALICE);
    let mut view = AccountHistory::open(root, &identity)?;
    assert!(view.read_latest_window(CHANNEL, false, 8)?.is_none());
    apply(&mut view, &page(WindowSource::Latest, &[(A, 100)]))?;
    apply(&mut view, &page(focus(C), &[(C, 100)]))?;
    drop(view);
    let mut view = AccountHistory::open(root, &identity)?;
    for id in [A, C] {
        assert_eq!(
            ids(&view.read_window_around(CHANNEL, false, id, 4, 4)?.unwrap()),
            [id]
        );
    }
    let mut bridge = page(WindowSource::Latest, &[(A, 100), (B, 100), (C, 100)]);
    bridge.next_post_id = Some(String::new());
    bridge.prev_post_id = Some(D.into());
    bridge.first_inaccessible_post_time = Some(80);
    for _ in 0..2 {
        assert_eq!(apply(&mut view, &bridge)?, PageWrite::Applied);
    }
    let latest = view.read_latest_window(CHANNEL, false, 2)?.unwrap();
    assert_eq!(ids(&latest), [A, B]);
    assert_eq!(latest.older, WindowEdge::More(C.into()));
    assert_eq!(latest.newer, WindowEdge::End);
    let center = view.read_window_around(CHANNEL, false, B, 0, 0)?.unwrap();
    assert_eq!(ids(&center), [B]);
    assert_eq!(center.newer, WindowEdge::More(A.into()));
    assert_eq!(center.older, WindowEdge::More(C.into()));
    let entire = view.read_window_around(CHANNEL, false, B, 3, 3)?.unwrap();
    assert_eq!(ids(&entire), [A, B, C]);
    assert_eq!(entire.older, WindowEdge::More(D.into()));
    assert_eq!(entire.first_inaccessible_post_time, 80);
    apply(&mut view, &page(focus(B), &[(C, 100), (B, 100), (A, 100)]))?;
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 8)?.unwrap()),
        [C, B, A]
    );

    // Exercise exactly the same normalized payload as the TypeScript generated-client fixture.
    let mut wire: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../contracts/mattermost/fixtures/channel-window-page.json"
    ))
    .unwrap();
    wire["changes"] = serde_json::from_str(include_str!(
        "../../../../contracts/mattermost/fixtures/channel-post-changes.json"
    ))
    .unwrap();
    let receipt = serde_json::from_value(wire).unwrap();
    apply(&mut view, &receipt)?;
    let reply = "pppppppppppppppppppppppppp";
    assert!(view.read_post(reply)?.is_some());
    assert!(
        view.read_window_around(CHANNEL, true, reply, 5, 5)?
            .is_none()
    );
    assert!(view.read_latest_window(CHANNEL, true, 8)?.is_none());
    let upper = view.read_window_around(CHANNEL, true, ROOT, 3, 3)?.unwrap();
    assert_eq!(ids(&upper), [ROOT]);
    assert_eq!(upper.newer, WindowEdge::More(E.into()));
    assert_eq!(upper.older, WindowEdge::End);
    assert!(
        view.read_window_around(CHANNEL, false, ROOT, 3, 3)?
            .is_none()
    );
    Ok(())
}

fn explicit_neighbors(root: &Path) -> Result<(), HistoryError> {
    for reverse in [false, true] {
        let mut view = AccountHistory::open(&root.join(reverse.to_string()), &account(URL, ALICE))?;
        let mut first = page(WindowSource::Latest, &[(A, 300)]);
        first.prev_post_id = Some(B.into());
        let mut second = page(focus(C), &[(C, 100)]);
        second.next_post_id = Some(B.into());
        for p in [&first, &second] {
            apply(&mut view, p)?;
        }
        for id in [A, C] {
            assert_eq!(
                ids(&view.read_window_around(CHANNEL, false, id, 8, 8)?.unwrap()),
                [id]
            );
        }
        let middle = page(focus(B), &[(B, 200)]);
        apply(&mut view, &middle)?;
        assert_eq!(
            ids(&view.read_latest_window(CHANNEL, false, 8)?.unwrap()),
            [A, B, C]
        );
        let tail = page(WindowSource::Before { post_id: D.into() }, &[(E, 20)]);
        let anchor = page(focus(D), &[(D, 40)]);
        for p in if reverse {
            [&tail, &anchor]
        } else {
            [&anchor, &tail]
        } {
            apply(&mut view, p)?;
        }
        assert_eq!(
            ids(&view.read_window_around(CHANNEL, false, D, 8, 8)?.unwrap()),
            [D, E]
        );
        let mut empty = page(WindowSource::Before { post_id: E.into() }, &[]);
        empty.prev_post_id = Some(String::new());
        empty.next_post_id = Some(E.into());
        empty.first_inaccessible_post_time = Some(10);
        apply(&mut view, &empty)?;
        let slice = view.read_window_around(CHANNEL, false, E, 8, 8)?.unwrap();
        assert_eq!(slice.older, WindowEdge::End);
        assert_eq!(slice.first_inaccessible_post_time, 10);
        // An empty result next to an interior post cannot mark an entire window complete.
        empty.source = WindowSource::Before { post_id: B.into() };
        empty.next_post_id = Some(B.into());
        apply(&mut view, &empty)?;
        assert_eq!(
            view.read_latest_window(CHANNEL, false, 8)?.unwrap().older,
            WindowEdge::Unknown
        );
        let mut archived = page(focus(F), &[]);
        archived.first_inaccessible_post_time = Some(88);
        assert_eq!(
            apply(&mut view, &archived)?,
            PageWrite::Inaccessible {
                first_inaccessible_post_time: 88
            }
        );
        assert!(view.read_window_around(CHANNEL, false, F, 8, 8)?.is_none());
        let mut empty_channel = page(WindowSource::Latest, &[]);
        empty_channel.channel_id = F.into();
        empty_channel.prev_post_id = Some(String::new());
        empty_channel.next_post_id = Some(String::new());
        apply(&mut view, &empty_channel)?;
        let empty = view.read_latest_window(F, false, 9)?.unwrap();
        assert!(empty.posts.is_empty());
        assert_eq!(empty.older, WindowEdge::End);
    }
    for source in [focus(A), WindowSource::After { post_id: B.into() }] {
        let dir = if matches!(source, WindowSource::Focused { .. }) {
            "focused-head"
        } else {
            "after-head"
        };
        let mut view = AccountHistory::open(&root.join(dir), &account(URL, ALICE))?;
        let mut head = page(source, &[(A, 300)]);
        head.next_post_id = Some(String::new());
        apply(&mut view, &head)?;
        let latest = view.read_latest_window(CHANNEL, false, 2)?.unwrap();
        assert_eq!(ids(&latest), [A]);
        assert_eq!(latest.newer, WindowEdge::End);
    }

    let mut view = AccountHistory::open(&root.join("revised-edge"), &account(URL, ALICE))?;
    let mut latest = page(WindowSource::Latest, &[(A, 300)]);
    latest.prev_post_id = Some(D.into());
    apply(&mut view, &latest)?;
    let mut end = page(WindowSource::Before { post_id: A.into() }, &[]);
    end.prev_post_id = Some(String::new());
    end.next_post_id = Some(A.into());
    apply(&mut view, &end)?;
    apply(&mut view, &page(focus(D), &[(D, 200)]))?;
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 8)?.unwrap()),
        [A]
    );
    Ok(())
}

fn replaced_neighbors(root: &Path) -> Result<(), HistoryError> {
    for older in [false, true] {
        for with_anchor in [false, true] {
            let path = root.join(format!("{older}-{with_anchor}"));
            let identity = account(URL, ALICE);
            let mut view = AccountHistory::open(&path, &identity)?;
            let mut first = page(focus(A), &[(A, 200)]);
            let mut replacement = if older {
                first.prev_post_id = Some(D.into());
                if with_anchor {
                    page(WindowSource::Before { post_id: A.into() }, &[(B, 150)])
                } else {
                    page(focus(A), &[(A, 200), (B, 150)])
                }
            } else {
                first.next_post_id = Some(D.into());
                if with_anchor {
                    page(WindowSource::After { post_id: A.into() }, &[(B, 250)])
                } else {
                    page(focus(A), &[(B, 250), (A, 200)])
                }
            };
            if older {
                replacement.prev_post_id = Some(String::new());
            } else {
                replacement.next_post_id = Some(String::new());
            }
            apply(&mut view, &first)?;
            apply(&mut view, &replacement)?;
            drop(view);
            let mut view = AccountHistory::open(&path, &identity)?;
            apply(
                &mut view,
                &page(focus(D), &[(D, if older { 100 } else { 300 })]),
            )?;
            let slice = view.read_window_around(CHANNEL, false, A, 8, 8)?.unwrap();
            assert_eq!(ids(&slice), if older { [A, B] } else { [B, A] });
            assert_eq!(
                if older { slice.older } else { slice.newer },
                WindowEdge::End
            );
            assert_eq!(
                ids(&view.read_window_around(CHANNEL, false, D, 8, 8)?.unwrap()),
                [D]
            );
        }
    }
    Ok(())
}

fn delayed_tie_edges(root: &Path) -> Result<(), HistoryError> {
    for (n, sequence) in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ]
    .iter()
    .enumerate()
    {
        let path = root.join(n.to_string());
        let identity = account(URL, ALICE);
        let mut left = page(WindowSource::Latest, &[(D, 100), (A, 100)]);
        left.prev_post_id = Some(B.into());
        let mut right = page(focus(C), &[(C, 100), (E, 100)]);
        right.next_post_id = Some(B.into());
        let middle = page(focus(B), &[(B, 100)]);
        let pages = [left, right, middle];
        for &i in sequence {
            let mut view = AccountHistory::open(&path, &identity)?;
            apply(&mut view, &pages[i])?;
        }
        let mut reopened = AccountHistory::open(&path, &identity)?;
        assert_eq!(
            ids(&reopened.read_latest_window(CHANNEL, false, 9)?.unwrap()),
            [D, A, B, C, E],
            "arrival order {sequence:?}"
        );
    }
    Ok(())
}

fn sparse_and_removal(root: &Path) -> Result<(), HistoryError> {
    let identity = account(URL, ALICE);
    let mut a = AccountHistory::open(root, &identity)?;
    let mut b = AccountHistory::open(root, &identity)?;
    let mut initial = page(WindowSource::Latest, &[(A, 300), (B, 200), (C, 100)]);
    if let PostChange::Save(reply) = &mut initial.changes[0] {
        reply.root_id = Some(B.into());
    }
    initial.prev_post_id = Some(D.into());
    apply(&mut a, &initial)?;
    let mut collapsed = page(WindowSource::Latest, &[(B, 200), (C, 100)]);
    collapsed.collapsed_threads = true;
    apply(&mut a, &collapsed)?;
    let late = a.begin_channel_load(CHANNEL)?;
    let mut sparse = page(WindowSource::Since { since: 1 }, &[(F, 50)]);
    for id in [B, D] {
        sparse.order.push(id.into());
        sparse.changes.push(PostChange::Remove {
            id: id.into(),
            channel_id: CHANNEL.into(),
        });
    }
    apply(&mut b, &sparse)?;
    assert_eq!(
        a.apply_channel_window(late, &initial)?,
        PageWrite::Superseded
    );
    assert!(a.read_post(F)?.is_some());
    assert!(a.read_window_around(CHANNEL, false, F, 1, 1)?.is_none());
    for mode in [false, true] {
        let slice = a.read_latest_window(CHANNEL, mode, 8)?.unwrap();
        assert_eq!(ids(&slice), [C]);
        assert_eq!(slice.older, WindowEdge::Unknown);
    }
    assert!(a.read_post(A)?.is_none());
    assert!(a.read_post(B)?.is_none());
    let mut invalid = page(WindowSource::Latest, &[(E, 10)]);
    invalid.order.push(D.into());
    assert_eq!(apply(&mut a, &invalid), Err(HistoryError::InvalidPost));
    assert!(a.read_post(E)?.is_none());
    assert_eq!(ids(&a.read_latest_window(CHANNEL, false, 9)?.unwrap()), [C]);
    b.database.purge(&b.owner)?;
    assert_eq!(
        a.read_latest_window(CHANNEL, false, 8),
        Err(HistoryError::StaleOwner)
    );
    let mut fresh = AccountHistory::open(root, &identity)?;
    assert!(fresh.read_latest_window(CHANNEL, false, 8)?.is_none());
    fresh.read(|tx| {
        for sql in [
            "SELECT count(*) FROM history_window_post",
            "SELECT count(*) FROM history_window_neighbor",
            "SELECT count(*) FROM history_window",
        ] {
            assert_eq!(tx.query_row(sql, [], |r| r.get::<_, i64>(0))?, 0);
        }
        Ok(())
    })?;
    Ok(())
}

fn upgrade_and_plans(root: &Path) -> Result<(), HistoryError> {
    let identity = account(URL, ALICE);
    let mut v2 = HistoryDatabase::open_with(root, URL, &MIGRATIONS[..2])?;
    let owner = v2.restore(&identity)?;
    v2.write(&owner,|tx|tx.execute(
        "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
        VALUES(?1,?2,?3,1,1,0,'','v2 message','',0)",params![A,CHANNEL,ALICE]))?;
    let mut v3 = AccountHistory::open(root, &identity)?;
    assert_eq!(
        v2.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    assert_eq!(v3.read_post(A)?.unwrap().message, "v2 message");
    assert!(v3.read_window_around(CHANNEL, false, A, 5, 5)?.is_none());
    v3.write(|tx|{
        let window:i64=tx.query_row("INSERT INTO history_window(channel_id,collapsed,recent) VALUES(?1,0,1) RETURNING id",[CHANNEL],|r|r.get(0))?;
        tx.execute("WITH RECURSIVE s(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM s WHERE n<4096)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
            SELECT printf('%026d',n),?1,?2,n,n,0,'','indexed','',0 FROM s", params![CHANNEL,ALICE])?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,?1,create_at,1 FROM history_post WHERE id<>?2",params![window,A])?;
        tx.execute_batch("ANALYZE")?;
        let details=tx.prepare(&format!("EXPLAIN QUERY PLAN {}",crate::history::posts::THREAD_PREVIEW_LIMIT))?
            .query_map(params![A,CHANNEL,1], |row| row.get::<_,String>(3))?.collect::<Result<Vec<_>,_>>()?;
        for entry in ["history_body_access","history_signed_cutoff"] {
            assert!(details.iter().any(|step| step.contains(&format!("SEARCH {entry} USING PRIMARY KEY"))),"{details:?}");
        }
        for (sql,args) in [(LATEST,vec![window,61]),(OLDER,vec![window,2048,1,31]),(NEWER,vec![window,2048,1,31])] {
            let mut query=tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
            let plan=query.query_map(rusqlite::params_from_iter(args),|r|r.get::<_,String>(3))?.collect::<rusqlite::Result<Vec<_>>>()?.join(" ");
            assert!(plan.contains("history_window_order") && !plan.contains("TEMP B-TREE") && !plan.contains("SCAN history_window_post"),"{plan}");
        }
        Ok(())
    })?;
    v3.read(|tx| {
        let oldest_sql = crate::history::sync::OLDEST_MEMBER;
        let oldest: Option<i64> =
            tx.query_row(oldest_sql, params![CHANNEL, false], |r| r.get(0))?;
        assert_eq!(oldest, Some(1));
        // Flat-mode members cannot supply the collapsed-mode boundary.
        // The v2 point body at time 1 remains readable in either mode.
        assert_eq!(
            tx.query_row(oldest_sql, params![CHANNEL, true], |r| r
                .get::<_, Option<i64>>(0))?,
            Some(1)
        );
        let steps = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {oldest_sql}"))?
            .query_map(params![CHANNEL, false], |r| r.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            steps.contains("history_window_order")
                && steps.contains("history_body_time")
                && !steps.contains("SCAN history_window_post"),
            "{steps}"
        );
        let mut query = tx.prepare(&format!(
            "EXPLAIN QUERY PLAN {}",
            crate::history::sync::UNREAD_CONTINUATION
        ))?;
        let steps = query
            .query_map(params![CHANNEL, false, 1], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            steps.matches("history_window_order").count() >= 2
                && !steps.contains("TEMP B-TREE")
                && !steps.contains("SCAN history_window_post"),
            "{steps}"
        );
        let mut lookup = tx.prepare(&format!(
            "EXPLAIN QUERY PLAN {}",
            crate::history::posts::VISIBLE_VERSION_AT_LEAST
        ))?;
        let steps = lookup
            .query_map(params![A, 100], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            steps.contains("SEARCH p USING") && !steps.contains("SCAN p"),
            "{steps}"
        );
        let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {FIRST_UNREAD}"))?;
        let steps = plan
            .query_map(params![CHANNEL, false, 2048, ALICE], |r| {
                r.get::<_, String>(3)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            steps.contains("history_window_order")
                && !steps.contains("SCAN item")
                && !steps.contains("SCAN p "),
            "{steps}"
        );
        let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {SAVED_TAIL_ID}"))?;
        let steps = plan
            .query_map(params![CHANNEL, false], |r| r.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            steps.contains("history_window_by_channel")
                && steps.contains("history_window_order")
                && !steps.contains("SCAN item")
                && !steps.contains("SCAN p "),
            "{steps}"
        );
        Ok(())
    })?;
    let slice = v3
        .read_window_around(CHANNEL, false, &format!("{:026}", 2048), 30, 30)?
        .unwrap();
    assert_eq!(slice.posts.len(), 61);
    assert_eq!(slice.posts[30].create_at, 2048);
    Ok(())
}

#[test]
fn saved_tail_selects_the_latest_visible_historical_block_by_committed_order()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let mut view = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let mut older = page(focus(B), &[(B, 100), (C, 90)]);
    let mut newer = page(focus(A), &[(A, 100)]);
    older.next_post_id = Some(D.into());
    newer.next_post_id = Some(E.into());
    apply(&mut view, &older)?;
    apply(&mut view, &newer)?;
    assert!(view.read_latest_window(CHANNEL, false, 8)?.is_none());
    assert!(view.read_latest_saved_window(CHANNEL, true, 8)?.is_none());

    let saved = view.read_latest_saved_window(CHANNEL, false, 8)?.unwrap();
    let newest = view
        .read_window_around_first(CHANNEL, false, &[A.into(), B.into()], true, 0, 0)?
        .unwrap();
    assert_eq!(saved.posts.first().unwrap().id, newest.posts[0].id);
    assert_eq!(saved.newer, newest.newer);
    assert!(matches!(saved.newer, WindowEdge::More(_)));
    Ok(())
}

#[test]
fn first_unread_window_uses_committed_ties_and_scoped_ids() -> Result<(), HistoryError> {
    use crate::history::windows::read::AMONG;

    let root = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let identity = account(URL, ALICE);
    let mut view = AccountHistory::open(root.path(), &identity)?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(C, 100), (B, 100), (A, 100)]),
    )?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(A, 100), (C, 100)]),
    )?;
    let chosen = view
        .read_window_around_first(CHANNEL, false, &[C.into(), A.into(), B.into()], false, 2, 0)?
        .unwrap();
    assert_eq!(ids(&chosen), [A, C, B]);
    let newest = view
        .read_window_around_first(CHANNEL, false, &[C.into(), A.into(), B.into()], true, 0, 0)?
        .unwrap();
    assert_eq!(ids(&newest), [A]);
    assert!(
        view.read_window_around_first(CHANNEL, true, &[B.into()], false, 2, 0)?
            .is_none()
    );

    view.write(|tx| {
        let window: i64 = tx.prepare_cached(
            "INSERT INTO history_window(channel_id,collapsed,recent) VALUES(?1,0,0) RETURNING id",
        )?.query_row([D], |row| row.get(0))?;
        tx.execute("WITH RECURSIVE items(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM items WHERE n < 1100)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
            SELECT printf('%026d',n),?1,?2,200,200,0,'','unread','',0 FROM items", params![D, ALICE])?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,?1,create_at,CAST(id AS INTEGER) FROM history_post WHERE channel_id=?2", params![window, D])?;
        tx.execute_batch("ANALYZE")?;
        let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {AMONG} ORDER BY m.created,m.tie,m.post_id LIMIT 1"))?;
        let plan = plan.query_map(params!["[]",false,D], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?.join(" ");
        assert!(plan.contains("SEARCH m USING PRIMARY KEY (post_id=? AND collapsed=?)") && !plan.contains("SCAN m"), "{plan}");
        Ok(())
    })?;
    let expected = format!("{:026}", 1);
    for count in [31, 201, 1100] {
        let mut range: Vec<_> = (1..=count).rev().map(|n| format!("{n:026}")).collect();
        range.insert(0, B.into());
        range.insert(0, F.into());
        let chosen = view
            .read_window_around_first(D, false, &range, false, 30, 30)?
            .unwrap();
        assert_eq!(chosen.posts.last().map(|post| &post.id), Some(&expected));
        assert_eq!(chosen.posts.len(), 31);
        assert_eq!(
            ids(&view
                .read_window_around_first(CHANNEL, false, &range, false, 0, 0)?
                .unwrap()),
            [B]
        );
    }
    assert!(
        view.read_window_around_first(D, false, &[], false, 30, 30)?
            .is_none()
    );
    assert!(
        view.read_window_around_first(D, false, &[F.into()], false, 30, 30)?
            .is_none()
    );
    assert!(matches!(
        view.read_window_around_first(D, false, &["wrong id".into()], false, 30, 30),
        Err(HistoryError::InvalidPost)
    ));
    drop(view);
    let other_identity = account(URL, BOB);
    assert!(matches!(
        AccountHistory::open(root.path(), &other_identity),
        Err(HistoryError::OwnerConflict)
    ));
    HistoryDatabase::purge_account(root.path(), &identity)?;
    let mut other = AccountHistory::open(root.path(), &other_identity)?;
    assert!(
        other
            .read_window_around_first(D, false, &[expected], false, 30, 30)?
            .is_none()
    );
    Ok(())
}

fn unread_by_view_time(root: &Path) -> Result<(), HistoryError> {
    let identity = account(URL, ALICE);
    let mut view = AccountHistory::open(root, &identity)?;
    let mut saved = page(
        WindowSource::Unread,
        &[(A, 180), (B, 160), (C, 160), (D, 150), (E, 130)],
    );
    for index in [0, 1, 2, 4] {
        let PostChange::Save(post) = &mut saved.changes[index] else {
            unreachable!()
        };
        post.user_id = BOB.into();
    }
    saved.first_inaccessible_post_time = Some(120);
    saved.prev_post_id = Some(F.into());
    saved.next_post_id = Some(String::new());
    apply(&mut view, &saved)?;
    let mut other_block = page(focus(ROOT), &[(ROOT, 210)]);
    let PostChange::Save(post) = &mut other_block.changes[0] else {
        unreachable!()
    };
    post.user_id = BOB.into();
    apply(&mut view, &other_block)?;
    drop(view);
    let mut view = AccountHistory::open(root, &identity)?;
    let slice = view.read_unread_window(CHANNEL, false, 130, 1, 1)?.unwrap();
    // Own D is readable context; C wins the stored B/C tie.
    assert_eq!(ids(&slice), [B, C, D]);
    assert_eq!(slice.first_inaccessible_post_time, 120);
    assert_eq!(slice.older, WindowEdge::More(E.into()));
    assert_eq!(slice.newer, WindowEdge::More(A.into()));
    assert!(view.read_unread_window(CHANNEL, true, 0, 4, 4)?.is_none());
    assert!(view.read_unread_window(F, false, 0, 4, 4)?.is_none());
    assert!(
        view.read_unread_window(CHANNEL, false, 210, 4, 4)?
            .is_none()
    );
    let disconnected = view.read_unread_window(CHANNEL, false, 180, 4, 4)?.unwrap();
    assert_eq!(ids(&disconnected), [ROOT, A, B, C, D]);
    assert_eq!(disconnected.gaps_before, [ROOT]);
    let visited = view
        .read_visited_window(CHANNEL, false, C, 4, 4, &[ROOT.into()])?
        .unwrap();
    assert_eq!(ids(&visited), [ROOT, A, B, C, D, E]);
    assert_eq!(visited.gaps_before, [ROOT]);
    // The separately cached newer ROOT cannot replace this block's actual edge.
    let scoped = view
        .read_visited_window(CHANNEL, false, C, 4, 4, &[A.into(), E.into()])?
        .unwrap();
    assert_eq!(ids(&scoped), [A, B, C, D, E]);
    assert!(scoped.gaps_before.is_empty());
    assert_eq!(scoped.newer, WindowEdge::End);
    assert_eq!(scoped.older, WindowEdge::More(F.into()));
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 2)?.unwrap()),
        [A, B]
    );
    Ok(())
}

#[test]
fn unread_backfill_resumes_at_the_oldest_member_of_the_recent_window() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    apply(&mut view, &page(focus(A), &[(A, 10)]))?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(F, 60), (E, 50), (D, 40)]),
    )?;
    fn cursor(
        view: &mut AccountHistory,
        at: i64,
    ) -> Result<Option<(String, i64, String)>, HistoryError> {
        use rusqlite::OptionalExtension;
        view.read(|tx| {
            tx.query_row(
                crate::history::sync::UNREAD_CONTINUATION,
                params![CHANNEL, false, at],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
        })
    }
    let (pivot, oldest, window) = cursor(&mut view, 10)?.unwrap();
    assert_eq!((pivot, oldest), (E.into(), 40));
    apply(
        &mut view,
        &page(
            WindowSource::Before { post_id: E.into() },
            &[(D, 40), (C, 30), (B, 20)],
        ),
    )?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(cursor(&mut view, 10)?, Some((C.into(), 20, window.clone())));
    assert_eq!(cursor(&mut view, 20)?, None);
    let (x, y) = ("xxxxxxxxxxxxxxxxxxxxxxxxxx", "yyyyyyyyyyyyyyyyyyyyyyyyyy");
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(y, 210), (x, 200)]),
    )?;
    let (new_pivot, new_oldest, new_window) = cursor(&mut view, 10)?.unwrap();
    assert_eq!((new_pivot, new_oldest), (y.into(), 200));
    assert_ne!(window, new_window);
    Ok(())
}

#[test]
fn deleted_boundary_keeps_the_prepared_unread_range() -> Result<(), HistoryError> {
    use rusqlite::OptionalExtension;
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let mut head = page(WindowSource::Latest, &[(A, 180), (B, 100), (C, 90)]);
    head.prev_post_id = Some(D.into());
    for change in &mut head.changes[..2] {
        let PostChange::Save(post) = change else {
            unreachable!()
        };
        post.user_id = BOB.into();
    }
    apply(&mut db, &head)?;
    let mut deletion = page(WindowSource::Since { since: 1 }, &[]);
    deletion.changes.push(PostChange::Remove {
        id: C.into(),
        channel_id: CHANNEL.into(),
    });
    apply(&mut db, &deletion)?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let unread = db.read_unread_window(CHANNEL, false, 90, 3, 3)?.unwrap();
    assert_eq!(ids(&unread), [A, B]);
    db.read(|tx| {
        assert!(
            tx.query_row(
                crate::history::sync::UNREAD_CONTINUATION,
                params![CHANNEL, false, 90],
                |r| r.get::<_, String>(0)
            )
            .optional()?
            .is_none()
        );
        Ok(())
    })?;
    assert!(db.read_unread_window(CHANNEL, false, 200, 3, 3)?.is_none());
    Ok(())
}

#[test]
fn legacy_empty_channel_cursor_is_rechecked_without_losing_saved_rows() -> Result<(), HistoryError>
{
    use crate::history::schema::{self, Migration};
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..92])?;
    let token = old.restore(&owner)?;
    old.write(&token, |tx| {
        let w:i64=tx.query_row("INSERT INTO history_window(channel_id,collapsed,recent,older,newer,covered_from) VALUES(?1,0,1,'','',100) RETURNING id",[CHANNEL],|r|r.get(0))?;
        for (id,at) in [(A,101),(B,100)] {
            tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,?4,?4,0,'','cached','',0)",params![id,CHANNEL,BOB,at])?;
            tx.execute("INSERT INTO history_window_post(post_id,collapsed,window_id,created,tie) VALUES(?1,0,?2,?3,0)",params![id,w,at])?;
        }
        let single:i64=tx.query_row("INSERT INTO history_window(channel_id,collapsed,recent,older,newer,covered_from) VALUES(?1,1,1,'','',101) RETURNING id",[CHANNEL],|r|r.get(0))?;
        tx.execute("INSERT INTO history_window_post(post_id,collapsed,window_id,created,tie) VALUES(?1,1,?2,101,0)", params![A,single])?;
        Ok(())
    })?;
    drop(old);
    let mut broken: Vec<_> = MIGRATIONS
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    broken[93].statements = &[
        "UPDATE history_window SET older_pending=1",
        "SELECT * FROM missing_boundary_state",
    ];
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &broken),
        Err(HistoryError::Storage)
    ));
    let old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..92])?;
    assert_eq!(schema::version(&old.connection)?, 92);
    assert_eq!(
        old.connection
            .query_row("SELECT older FROM history_window", [], |r| r
                .get::<_, String>(0))?,
        ""
    );
    drop(old);
    let mut upgraded = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(unread_pivot(&mut upgraded, 90)?.as_deref(), Some(A));
    assert_eq!(
        ids(&upgraded.read_latest_window(CHANNEL, false, 3)?.unwrap()),
        [A, B]
    );
    let single_step = |db: &mut AccountHistory| {
        use rusqlite::OptionalExtension;
        db.read(|tx| {
            tx.query_row(
                crate::history::sync::UNREAD_CONTINUATION,
                params![CHANNEL, true, 90],
                |r| r.get::<_, Option<String>>(0),
            )
            .optional()
        })
    };
    assert_eq!(single_step(&mut upgraded)?, Some(None)); // refresh latest once
    let mut head = page(WindowSource::Latest, &[(A, 101)]);
    head.collapsed_threads = true;
    head.prev_post_id = Some(String::new());
    apply(&mut upgraded, &head)?;
    assert_eq!(single_step(&mut upgraded)?, None);
    assert_eq!(
        upgraded
            .read_latest_window(CHANNEL, true, 3)?
            .unwrap()
            .older,
        WindowEdge::End
    );
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..92]),
        Err(HistoryError::UnsupportedSchema)
    ));
    Ok(())
}

#[cfg(test)]
fn unread_pivot(db: &mut AccountHistory, at: i64) -> Result<Option<String>, HistoryError> {
    use rusqlite::OptionalExtension;
    db.read(|tx| {
        tx.query_row(
            crate::history::sync::UNREAD_CONTINUATION,
            params![CHANNEL, false, at],
            |row| row.get(0),
        )
        .optional()
    })
}

#[test]
fn full_head_at_channel_start_needs_one_overlap_only_for_an_uncovered_visit()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let peers: Vec<_> = (0..61).map(|id| format!("{id:026}")).collect();
    let rows: Vec<_> = peers
        .iter()
        .enumerate()
        .rev()
        .map(|(i, id)| (id.as_str(), 100 + i.saturating_sub(1) as i64))
        .collect();
    let mut head = page(WindowSource::Latest, &rows[..60]);
    head.prev_post_id = Some(String::new());
    head.next_post_id = Some(String::new());
    head.older_end_unverified = true;
    for change in &mut head.changes {
        if let PostChange::Save(post) = change {
            post.user_id = BOB.into();
        }
    }
    apply(&mut db, &head)?;
    let unread = db.read_unread_window(CHANNEL, false, 90, 4, 4)?.unwrap();
    assert_eq!(unread.older, WindowEdge::Unknown);
    assert_eq!(unread_pivot(&mut db, 100)?, None);
    let pivot = unread_pivot(&mut db, 90)?.unwrap();
    assert_eq!(pivot, peers[2]);
    let mut older = page(
        WindowSource::Before {
            post_id: pivot.clone(),
        },
        &rows[59..],
    );
    older.next_post_id = Some(pivot);
    older.prev_post_id = Some(String::new());
    for change in &mut older.changes {
        if let PostChange::Save(post) = change {
            post.user_id = BOB.into();
        }
    }
    apply(&mut db, &older)?;
    apply(&mut db, &head)?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(unread_pivot(&mut db, 90)?, None);
    let unread = db.read_unread_window(CHANNEL, false, 90, 70, 70)?.unwrap();
    assert_eq!(unread.posts.len(), 61);
    assert_eq!(unread.older, WindowEdge::End);
    Ok(())
}

#[test]
fn reordered_replay_preserves_only_an_unchanged_oldest_group() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let mut head = page(WindowSource::Latest, &[(D, 101), (C, 100), (A, 100)]);
    head.prev_post_id = Some(String::new());
    head.older_end_unverified = true;
    apply(&mut db, &head)?;
    let mut overlap = page(
        WindowSource::Before { post_id: D.into() },
        &[(A, 100), (B, 100), (C, 100)],
    );
    overlap.prev_post_id = Some(String::new());
    apply(&mut db, &overlap)?;
    assert_eq!(unread_pivot(&mut db, 90)?, None);
    apply(&mut db, &head)?;
    assert_eq!(unread_pivot(&mut db, 90)?, None);
    assert_eq!(
        db.read_latest_window(CHANNEL, false, 10)?.unwrap().older,
        WindowEdge::End
    );
    let mut changed = page(WindowSource::Latest, &[(D, 101), (E, 100), (A, 100)]);
    changed.prev_post_id = Some(String::new());
    changed.older_end_unverified = true;
    apply(&mut db, &changed)?;
    assert_eq!(unread_pivot(&mut db, 90)?.as_deref(), Some(D));
    Ok(())
}

#[test]
fn full_head_requires_an_overlap_before_joining_a_saved_cursor() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let mut earlier = page(focus(F), &[(F, 90)]);
    earlier.next_post_id = Some(A.into());
    apply(&mut db, &earlier)?;
    let mut head = page(WindowSource::Latest, &[(D, 101), (A, 100)]);
    head.prev_post_id = Some(F.into());
    head.older_end_unverified = true;
    apply(&mut db, &head)?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let head = db.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(ids(&head), [D, A]);
    assert_eq!(head.older, WindowEdge::More(F.into()));
    assert_eq!(unread_pivot(&mut db, 95)?.as_deref(), Some(D));
    let mut checked = page(
        WindowSource::Before { post_id: D.into() },
        &[(A, 100), (B, 100), (F, 90)],
    );
    checked.prev_post_id = Some(String::new());
    apply(&mut db, &checked)?;
    let joined = db.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(joined.posts.len(), 4);
    assert!(ids(&joined).contains(&B));
    assert_eq!(unread_pivot(&mut db, 95)?, None);
    Ok(())
}

#[test]
fn signed_older_cursor_reopens_a_reordered_timestamp_group() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let mut initial = page(WindowSource::Latest, &[(A, 100), (B, 100), (C, 100)]);
    initial.prev_post_id = Some(String::new());
    apply(&mut db, &initial)?;
    assert_eq!(unread_pivot(&mut db, 80)?, None);
    let mut replay = page(WindowSource::Latest, &[(D, 101), (C, 100), (A, 100)]);
    replay.prev_post_id = Some(F.into());
    apply(&mut db, &replay)?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let saved = db.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(saved.older, WindowEdge::More(F.into()));
    assert_eq!(unread_pivot(&mut db, 80)?.as_deref(), Some(D));
    Ok(())
}

#[test]
fn a_full_single_timestamp_head_survives_reopen_without_an_invented_start()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let peers: Vec<_> = (0..60).map(|id| format!("{id:026}")).collect();
    let rows: Vec<_> = peers.iter().map(|id| (id.as_str(), 200)).collect();
    let mut head = page(WindowSource::Latest, &rows);
    head.prev_post_id = Some(String::new());
    head.next_post_id = Some(String::new());
    head.older_end_unverified = true;
    for change in &mut head.changes {
        if let PostChange::Save(post) = change {
            post.user_id = BOB.into();
        }
    }
    apply(&mut db, &head)?;
    let mut empty = page(
        WindowSource::Before {
            post_id: peers[59].clone(),
        },
        &[],
    );
    empty.prev_post_id = Some(String::new());
    empty.older_end_unverified = true;
    apply(&mut db, &empty)?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(unread_pivot(&mut db, 100)?, None);
    let unread = db.read_unread_window(CHANNEL, false, 100, 65, 65)?.unwrap();
    assert_eq!(unread.older, WindowEdge::Unknown);
    assert_eq!(unread.posts.len(), 60);
    Ok(())
}

#[test]
fn all_unread_pages_join_the_channel_head_before_the_first_visit() -> Result<(), HistoryError> {
    use rusqlite::OptionalExtension;
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let ids_by_time: Vec<_> = (1..=209).map(|id| format!("{id:026}")).collect();
    let rows: Vec<_> = ids_by_time
        .iter()
        .enumerate()
        .rev()
        .map(|(i, id)| (id.as_str(), i as i64 + 1))
        .collect();
    let store_page =
        |view: &mut AccountHistory, source, start: usize| -> Result<(), HistoryError> {
            let end = (start + 60).min(rows.len());
            let mut incoming = page(source, &rows[start..end]);
            incoming.next_post_id = Some(start.checked_sub(1).map_or("", |i| rows[i].0).to_owned());
            incoming.prev_post_id = Some(rows.get(end).map_or("", |r| r.0).to_owned());
            for change in &mut incoming.changes {
                if let PostChange::Save(post) = change {
                    post.user_id = BOB.into();
                }
            }
            apply(view, &incoming)?;
            Ok(())
        };
    store_page(&mut view, WindowSource::Latest, 0)?;
    for _ in 0..3 {
        let pivot: String = view.read(|tx| {
            tx.query_row(
                crate::history::sync::UNREAD_CONTINUATION,
                params![CHANNEL, false, 10],
                |r| r.get(0),
            )
        })?;
        let start = rows.iter().position(|row| row.0 == pivot).unwrap() + 1;
        store_page(&mut view, WindowSource::Before { post_id: pivot }, start)?;
    }
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert!(
        view.read(|tx| tx
            .query_row(
                crate::history::sync::UNREAD_CONTINUATION,
                params![CHANNEL, false, 10],
                |r| r.get::<_, String>(0)
            )
            .optional())?
            .is_none()
    );
    let saved = view
        .read_unread_window(CHANNEL, false, 10, 198, 0)?
        .unwrap();
    assert_eq!(
        ids(&saved),
        rows[..199].iter().map(|row| row.0).collect::<Vec<_>>()
    );
    assert!(saved.gaps_before.is_empty());
    assert_eq!(saved.newer, WindowEdge::End);
    Ok(())
}

fn joined_visit_blocks(root: &Path) -> Result<(), HistoryError> {
    let identity = account(URL, ALICE);
    let mut view = AccountHistory::open(root, &identity)?;
    apply(&mut view, &page(focus(A), &[(A, 100)]))?;
    let mut later = page(WindowSource::Unread, &[(C, 140)]);
    let PostChange::Save(post) = &mut later.changes[0] else {
        unreachable!()
    };
    post.user_id = BOB.into();
    apply(&mut view, &later)?;
    drop(view);
    let mut view = AccountHistory::open(root, &identity)?;
    let saved = view.read_unread_window(CHANNEL, false, 105, 2, 2)?.unwrap();
    assert_eq!(ids(&saved), [C, A]);
    assert_eq!(saved.gaps_before, [C]);
    let mut bridge = page(WindowSource::Unread, &[(C, 140), (B, 120), (A, 100)]);
    for change in &mut bridge.changes[..2] {
        let PostChange::Save(post) = change else {
            unreachable!()
        };
        post.user_id = BOB.into();
    }
    apply(&mut view, &bridge)?;
    drop(view);
    let mut view = AccountHistory::open(root, &identity)?;
    let joined = view.read_unread_window(CHANNEL, false, 105, 2, 2)?.unwrap();
    assert_eq!(ids(&joined), [C, B, A]);
    assert!(joined.gaps_before.is_empty());
    assert_eq!(
        ids(&view.read_unread_window(CHANNEL, false, 105, 0, 0)?.unwrap()),
        [B]
    );
    Ok(())
}

#[test]
fn visited_projection_preserves_the_outer_cursor_after_a_separate_block_arrives()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    apply(&mut view, &page(WindowSource::Latest, &[(A, 50), (B, 49)]))?;
    let mut middle = page(focus(C), &[(C, 30), (D, 29)]);
    middle.prev_post_id = Some(ROOT.into());
    apply(&mut view, &middle)?;
    let known = [A.into(), B.into(), C.into(), D.into()];
    let mut older = page(focus(E), &[(E, 10), (F, 9)]);
    older.prev_post_id = Some(String::new());
    apply(&mut view, &older)?;
    let scope = view
        .read_visited_window(CHANNEL, false, A, 0, 59, &known)?
        .unwrap();
    assert_eq!(ids(&scope), [A, B, C, D]);
    assert_eq!(scope.gaps_before, [B]);
    assert_eq!(scope.older, WindowEdge::More(ROOT.into()));
    Ok(())
}

#[test]
fn finds_the_first_visible_foreign_post_after_the_saved_visit() {
    unread_by_view_time(tempfile::tempdir().unwrap().path()).unwrap();
}

#[test]
fn empty_restrictions_survive_reopen_and_only_fresh_signed_history_restores_access()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let mut cached = page(WindowSource::Latest, &[(A, 180), (B, 100), (C, 90)]);
    if let PostChange::Save(post) = &mut cached.changes[0] {
        post.root_id = Some(B.into());
    }
    cached.prev_post_id = Some(D.into());
    apply(&mut view, &cached)?;
    let stale = view.begin_channel_load(CHANNEL)?;
    let mut restricted = page(WindowSource::Latest, &[]);
    restricted.first_inaccessible_post_time = Some(150);
    apply(&mut view, &restricted)?;
    assert_eq!(
        view.apply_channel_window(stale, &cached)?,
        PageWrite::Superseded
    );
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let result = view.read_latest_window(CHANNEL, false, 10)?.unwrap();
    assert_eq!(ids(&result), [A]);
    assert_eq!(result.older, WindowEdge::End);
    assert_eq!(result.first_inaccessible_post_time, 150);
    assert!(view.read_post(B)?.is_none());
    assert!(view.read_window_around(CHANNEL, false, B, 1, 1)?.is_none());
    view.read(|tx| {
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM history_post WHERE channel_id=?1",
                [CHANNEL],
                |r| r.get::<_, i64>(0)
            )?,
            3
        );
        Ok(())
    })?;
    apply(&mut view, &page(WindowSource::Unread, &[]))?;
    assert!(view.read_post(B)?.is_none());
    apply(&mut view, &page(focus(B), &[(B, 100)]))?;
    assert!(view.read_post(B)?.is_some());
    assert!(view.read_post(C)?.is_none());
    let mut denied_thread = page(
        WindowSource::Thread {
            root_id: B.into(),
            page: None,
        },
        &[],
    );
    denied_thread.first_inaccessible_post_time = Some(120);
    assert_eq!(
        apply(&mut view, &denied_thread)?,
        PageWrite::Inaccessible {
            first_inaccessible_post_time: 120
        }
    );
    assert!(view.read_post(A)?.is_none() && view.read_post(B)?.is_none());
    let mut thread = page(
        WindowSource::Thread {
            root_id: B.into(),
            page: None,
        },
        &[(B, 100), (A, 180)],
    );
    thread.order.clear();
    if let PostChange::Save(reply) = &mut thread.changes[1] {
        reply.root_id = Some(B.into());
    }
    apply(&mut view, &thread)?;
    assert!(view.read_post(B)?.is_some() && view.read_post(A)?.is_some());
    Ok(())
}

fn scoped_focus_and_point_read(root: &Path) -> Result<(), HistoryError> {
    use crate::history::{CachedPostRead, PostObservation};
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(root, &owner)?;
    let mut cached = page(WindowSource::Latest, &[(A, 180), (B, 100), (C, 90)]);
    if let PostChange::Save(reply) = &mut cached.changes[0] {
        reply.root_id = Some(B.into());
    }
    apply(&mut view, &cached)?;
    let mut channel_limit = page(WindowSource::Unread, &[]);
    channel_limit.first_inaccessible_post_time = Some(150);
    apply(&mut view, &channel_limit)?;
    let point = view.begin_cached_post_observation(B.into())?;
    let slow = view.begin_channel_load(CHANNEL)?;
    let mut denied = page(
        WindowSource::Focused {
            post_id: A.into(),
            thread_root_id: Some(B.into()),
            thread_cutoff: 120,
        },
        &[],
    );
    let mut neighbor = save(C, 90);
    if let PostChange::Save(p) = &mut neighbor {
        p.update_at = 190;
        p.message = "Edited neighbor".into();
    }
    denied.changes.push(neighbor);
    assert_eq!(
        apply(&mut view, &denied)?,
        PageWrite::Inaccessible {
            first_inaccessible_post_time: 120
        }
    );
    drop(view);
    let mut view = AccountHistory::open(root, &owner)?;
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 8)?.unwrap()),
        [C]
    );
    assert_eq!(view.read_post(C)?.unwrap().message, "Edited neighbor");
    let response: PostObservation = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":100,"updateAt":100}),
    )
    .unwrap();
    assert_eq!(
        view.observe_cached_post(point, response)?,
        CachedPostRead::Superseded
    );
    assert_eq!(
        view.apply_channel_window(slow, &cached)?,
        PageWrite::Superseded
    );
    assert!(view.read_post(B)?.is_none() && view.read_post(A)?.is_none());
    // A point GET owns metadata and the live anchor, but cannot publish an older cached body.
    let point = view.begin_cached_post_observation(B.into())?;
    let edited = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":100,"updateAt":210}),
    )
    .unwrap();
    assert!(matches!(
        view.observe_cached_post(point, edited)?,
        CachedPostRead::Cached { .. }
    ));
    drop(view);
    let mut view = AccountHistory::open(root, &owner)?;
    assert!(view.read_post(B)?.is_none());
    let mut refreshed = page(WindowSource::Unread, &[(B, 100)]);
    if let PostChange::Save(post) = &mut refreshed.changes[0] {
        post.update_at = 210;
        post.message = "Restored version".into();
    }
    apply(&mut view, &refreshed)?;
    drop(view);
    let mut view = AccountHistory::open(root, &owner)?;
    assert_eq!(view.read_post(B)?.unwrap().message, "Restored version");
    assert!(view.read_post(B)?.is_some() && view.read_post(A)?.is_none());
    Ok(())
}

fn restoring_one_body_does_not_restore_its_neighbors(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(B, 110), (A, 100)]),
    )?;
    let ticket = view.begin_cached_post_observation(B.into())?;
    let edited = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":110,"updateAt":210}),
    )
    .unwrap();
    view.observe_cached_post(ticket, edited)?;
    let mut deny = page(WindowSource::Unread, &[]);
    deny.first_inaccessible_post_time = Some(150);
    apply(&mut view, &deny)?;
    let late = view.begin_channel_load(CHANNEL)?;
    let retained = page(WindowSource::Unread, &[(C, 115)]);
    view.apply_channel_page(late, &retained.changes)?;
    apply(&mut view, &page(WindowSource::Unread, &[(A, 100)]))?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert!(view.read_post(A)?.is_some() && view.read_post(B)?.is_none());
    assert!(view.read_post(C)?.is_none());
    apply(&mut view, &page(WindowSource::Unread, &[(B, 110)]))?;
    assert!(view.read_post(B)?.is_none());
    let mut full = page(WindowSource::Unread, &[(B, 110)]);
    if let PostChange::Save(post) = &mut full.changes[0] {
        post.update_at = 210;
        post.message = "Edited B".into();
    }
    apply(&mut view, &full)?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert_eq!(view.read_post(B)?.unwrap().message, "Edited B");
    Ok(())
}

fn delayed_cutoff_keeps_only_reconfirmed_bodies(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut denied = page(WindowSource::Unread, &[]);
    denied.first_inaccessible_post_time = Some(150);
    let partial = page(WindowSource::Unread, &[(A, 100)]);
    for first in [false, true] {
        let path = dir.join(if first { "denial-first" } else { "body-first" });
        let mut view = AccountHistory::open(&path, &owner)?;
        apply(
            &mut view,
            &page(WindowSource::Latest, &[(B, 110), (A, 100)]),
        )?;
        let denial = view.begin_channel_load(CHANNEL)?;
        let newer = view.begin_channel_load(CHANNEL)?;
        if first {
            let receipt = view.commit_channel_window(denial, &denied)?;
            assert_eq!(receipt.withheld, [A, B]);
            view.apply_channel_window(newer, &partial)?;
        } else {
            view.apply_channel_window(newer, &partial)?;
            let receipt = view.commit_channel_window(denial, &denied)?;
            assert_eq!(receipt.window, PageWrite::Superseded);
            assert_eq!(receipt.withheld, [B]);
            view.read(|tx| {
                let plan = tx
                    .prepare(&format!(
                        "EXPLAIN QUERY PLAN {}",
                        crate::history::posts::WITHHELD_BODIES
                    ))?
                    .query_map(params![CHANNEL, 2], |r| r.get::<_, String>(3))?
                    .collect::<Result<Vec<_>, _>>()?
                    .join(" ");
                assert!(
                    plan.contains("history_post_by_channel")
                        && plan.contains("SEARCH b USING PRIMARY KEY"),
                    "{plan}"
                );
                Ok(())
            })?;
        }
        drop(view);
        let mut view = AccountHistory::open(&path, &owner)?;
        assert!(view.read_post(A)?.is_some() && view.read_post(B)?.is_none());
        let latest = view.read_latest_window(CHANNEL, false, 10)?.unwrap();
        assert_eq!(ids(&latest), [A]);
        assert_eq!(latest.first_inaccessible_post_time, 99);
    }
    Ok(())
}

fn restore_distinct_bodies_in_any_completion_order(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for finish_order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let path = dir.join(format!("{finish_order:?}"));
        let mut view = AccountHistory::open(&path, &owner)?;
        apply(
            &mut view,
            &page(WindowSource::Latest, &[(C, 120), (B, 110), (A, 100)]),
        )?;
        let mut denial = page(WindowSource::Unread, &[]);
        denial.first_inaccessible_post_time = Some(150);
        let mut requests = Vec::new();
        for response in [
            denial,
            page(WindowSource::Unread, &[(A, 100)]),
            page(WindowSource::Unread, &[(B, 110)]),
        ] {
            requests.push(Some((view.begin_channel_load(CHANNEL)?, response)));
        }
        for index in finish_order {
            let (ticket, response) = requests[index].take().unwrap();
            view.apply_channel_window(ticket, &response)?;
        }
        drop(view);
        let mut view = AccountHistory::open(&path, &owner)?;
        assert!(
            view.read_post(A)?.is_some() && view.read_post(B)?.is_some(),
            "{finish_order:?}"
        );
        assert!(view.read_post(C)?.is_none(), "{finish_order:?}");
        assert_eq!(
            view.read_latest_window(CHANNEL, false, 10)?
                .unwrap()
                .first_inaccessible_post_time,
            99,
            "{finish_order:?}"
        );
    }
    Ok(())
}

fn superseded_cutoff_page_restores_its_independent_body(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for cached_a in [false, true] {
        for (a_first, b_cutoff) in [
            (true, None),
            (false, None),
            (true, Some(20)),
            (false, Some(20)),
        ] {
            let path = dir.join(format!(
                "cached-{cached_a}-a-first-{a_first}-b-cutoff-{b_cutoff:?}"
            ));
            let mut history = AccountHistory::open(&path, &owner)?;
            let cached = if cached_a {
                vec![(C, 160), (A, 100), (B, 40)]
            } else {
                vec![(C, 160), (B, 40)]
            };
            apply(&mut history, &page(WindowSource::Latest, &cached))?;
            let mut restricted = page(WindowSource::Unread, &[]);
            restricted.first_inaccessible_post_time = Some(150);
            apply(&mut history, &restricted)?;
            let a_ticket = history.begin_channel_load(CHANNEL)?;
            let b_ticket = history.begin_channel_load(CHANNEL)?;
            let mut a_page = page(WindowSource::Unread, &[(A, 100)]);
            a_page.first_inaccessible_post_time = Some(50);
            let mut b_page = page(WindowSource::Unread, &[(B, 40)]);
            b_page.first_inaccessible_post_time = b_cutoff;
            if a_first {
                history.apply_channel_window(a_ticket, &a_page)?;
                history.apply_channel_window(b_ticket, &b_page)?;
            } else {
                history.apply_channel_window(b_ticket, &b_page)?;
                let commit = history.commit_channel_window(a_ticket, &a_page)?;
                assert_eq!(commit.window, PageWrite::Superseded);
                assert_eq!(commit.confirmed, [A]);
            }
            drop(history);
            let mut history = AccountHistory::open(&path, &owner)?;
            assert!(
                history.read_post(A)?.is_some(),
                "A missing, a_first={a_first}"
            );
            assert!(
                history.read_post(B)?.is_some(),
                "B missing, a_first={a_first}"
            );
        }
    }
    Ok(())
}

fn first_seen_body_and_deletion_follow_their_signed_observations(
    dir: &Path,
) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for delete in [false, true] {
        for delayed in [false, true] {
            let path = dir.join(format!("delete-{delete}-delayed-{delayed}"));
            let mut view = AccountHistory::open(&path, &owner)?;
            let initial = if delete {
                vec![(C, 200), (A, 100)]
            } else {
                vec![(C, 200)]
            };
            apply(&mut view, &page(WindowSource::Latest, &initial))?;
            let old = view.begin_channel_load(CHANNEL)?;
            let newer = view.begin_channel_load(CHANNEL)?;
            let mut changed = page(WindowSource::Since { since: 1 }, &[(A, 100)]);
            if delete {
                changed.changes[0] = PostChange::Remove {
                    id: A.into(),
                    channel_id: CHANNEL.into(),
                };
            }
            let mut limited = page(WindowSource::Latest, &[(C, 200)]);
            limited.first_inaccessible_post_time = Some(50);
            let receipt = if delayed {
                view.apply_channel_window(newer, &limited)?;
                view.commit_channel_window(old, &changed)?
            } else {
                let receipt = view.commit_channel_window(old, &changed)?;
                view.apply_channel_window(newer, &limited)?;
                receipt
            };
            assert_eq!(receipt.confirmed, [A], "delete={delete}, delayed={delayed}");
            drop(view);
            let mut view = AccountHistory::open(&path, &owner)?;
            assert_eq!(view.read_post(A)?.is_some(), !delete);
            assert!(view.read_post(C)?.is_some());
        }
    }
    Ok(())
}

fn channel_cutoff_on_root_preserves_a_newer_reply(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for delayed in [false, true] {
        let path = dir.join(format!("delayed-{delayed}"));
        let mut view = AccountHistory::open(&path, &owner)?;
        apply(&mut view, &page(WindowSource::Latest, &[(C, 200), (A, 40)]))?;
        let old = view.begin_channel_load(CHANNEL)?;
        let newer = view.begin_channel_load(CHANNEL)?;
        let mut replies = page(WindowSource::Since { since: 1 }, &[(B, 100)]);
        if let PostChange::Save(reply) = &mut replies.changes[0] {
            reply.root_id = Some(A.into());
        }
        let mut limited = page(WindowSource::Latest, &[(C, 200)]);
        limited.first_inaccessible_post_time = Some(50);
        let receipt = if delayed {
            view.apply_channel_window(newer, &limited)?;
            view.commit_channel_window(old, &replies)?
        } else {
            let receipt = view.commit_channel_window(old, &replies)?;
            view.apply_channel_window(newer, &limited)?;
            receipt
        };
        assert_eq!(receipt.confirmed, [B], "delayed={delayed}");
        drop(view);
        let mut reopened = AccountHistory::open(&path, &owner)?;
        assert!(reopened.read_post(A)?.is_none() && reopened.read_post(B)?.is_some());
    }
    Ok(())
}

fn superseded_deletion_also_removes_its_new_reply(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(C, 200), (A, 100)]),
    )?;
    let old = view.begin_channel_load(CHANNEL)?;
    let mut limited = page(WindowSource::Latest, &[(C, 200)]);
    limited.first_inaccessible_post_time = Some(50);
    apply(&mut view, &limited)?;
    let mut changed = page(WindowSource::Since { since: 1 }, &[(A, 100), (B, 110)]);
    changed.changes[0] = PostChange::Remove {
        id: A.into(),
        channel_id: CHANNEL.into(),
    };
    if let PostChange::Save(reply) = &mut changed.changes[1] {
        reply.root_id = Some(A.into());
    }
    let receipt = view.commit_channel_window(old, &changed)?;
    assert_eq!(receipt.confirmed, [A]);
    drop(view);
    let mut reopened = AccountHistory::open(dir, &owner)?;
    assert!(reopened.read_post(A)?.is_none() && reopened.read_post(B)?.is_none());
    Ok(())
}

fn first_seen_body_cannot_cross_an_intervening_denial(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    apply(&mut view, &page(WindowSource::Latest, &[(C, 200)]))?;
    let old = view.begin_channel_load(CHANNEL)?;
    let mut high = page(WindowSource::Latest, &[]);
    high.first_inaccessible_post_time = Some(150);
    apply(&mut view, &high)?;
    let mut low = page(WindowSource::Latest, &[(B, 80)]);
    low.first_inaccessible_post_time = Some(50);
    apply(&mut view, &low)?;
    let late = page(WindowSource::Since { since: 1 }, &[(A, 100)]);
    assert!(view.commit_channel_window(old, &late)?.confirmed.is_empty());
    drop(view);
    let mut reopened = AccountHistory::open(dir, &owner)?;
    assert!(reopened.read_post(A)?.is_none() && reopened.read_post(B)?.is_some());
    // A request sent after both denials can independently restore A.
    apply(&mut reopened, &late)?;
    assert!(reopened.read_post(A)?.is_some());
    Ok(())
}

fn own_edit_checks_archive_before_publishing_the_body(dir: &Path) -> Result<(), HistoryError> {
    use crate::history::{PublishedPostTarget, PublishedPostWrite};
    let owner = account(URL, ALICE);
    let mut history = AccountHistory::open(dir, &owner)?;
    apply(&mut history, &page(WindowSource::Latest, &[(A, 100)]))?;
    let target = || PublishedPostTarget {
        id: A.into(),
        channel_id: CHANNEL.into(),
        user_id: ALICE.into(),
        root_id: None,
    };
    let old = history.begin_published_post_change(target())?;
    let denial = history.begin_cached_post_observation(A.into())?;
    history.archive_cached_post(denial)?;
    let mut edit = save(A, 100);
    if let PostChange::Save(p) = &mut edit {
        p.update_at = 120;
        p.message = "Edited text".into();
    }
    assert!(matches!(
        history.store_published_post_change(&old, &edit)?,
        PublishedPostWrite::Unavailable
    ));
    let fresh = history.begin_published_post_change(target())?;
    assert!(
        matches!(history.store_published_post_change(&fresh,&edit)?, PublishedPostWrite::Current {post} if post.message=="Edited text")
    );
    drop(history);
    assert_eq!(
        AccountHistory::open(dir, &owner)?
            .read_post(A)?
            .unwrap()
            .message,
        "Edited text"
    );
    Ok(())
}

fn lower_positive_cutoff_keeps_the_body_that_came_with_it(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for earlier_finishes_first in [true, false] {
        let path = dir.join(if earlier_finishes_first {
            "denial-first"
        } else {
            "body-first"
        });
        let mut view = AccountHistory::open(&path, &owner)?;
        apply(
            &mut view,
            &page(WindowSource::Latest, &[(C, 160), (B, 100), (A, 80)]),
        )?;
        let denial = view.begin_channel_load(CHANNEL)?;
        let newer = view.begin_channel_load(CHANNEL)?;
        let mut high = page(WindowSource::Unread, &[]);
        high.first_inaccessible_post_time = Some(150);
        let mut low = page(WindowSource::Unread, &[(B, 100)]);
        low.first_inaccessible_post_time = Some(50);
        if earlier_finishes_first {
            view.apply_channel_window(denial, &high)?;
            view.apply_channel_window(newer, &low)?;
        } else {
            view.apply_channel_window(newer, &low)?;
            view.apply_channel_window(denial, &high)?;
        }
        drop(view);
        let mut view = AccountHistory::open(&path, &owner)?;
        let latest = view.read_latest_window(CHANNEL, false, 10)?.unwrap();
        assert_eq!(latest.first_inaccessible_post_time, 50);
        assert_eq!(ids(&latest), [C, B]);
        assert!(view.read_post(C)?.is_some() && view.read_post(B)?.is_some());
        assert!(view.read_post(A)?.is_none());
    }
    Ok(())
}

fn signed_edit_that_loses_access_cannot_publish_its_reply(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    let mut initial = page(WindowSource::Latest, &[(B, 110), (A, 100)]);
    if let PostChange::Save(reply) = &mut initial.changes[0] {
        reply.root_id = Some(A.into());
    }
    apply(&mut view, &initial)?;
    let held = view.begin_channel_load(CHANNEL)?;
    let denial = view.begin_cached_post_observation(B.into())?;
    view.archive_cached_post(denial)?;
    if let PostChange::Save(reply) = &mut initial.changes[0] {
        reply.update_at = 210;
        reply.message = "Held edit".into();
    }
    let result = view.apply_channel_events(held, initial.changes, vec![], &[])?;
    assert!(
        matches!(result,crate::history::PostEventWrite::Applied{changes,archived,..}
        if archived==[B] && matches!(changes.as_slice(),[PostChange::Save(post)] if post.id==A))
    );
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert!(view.read_post(B)?.is_none());
    let mut reply = save(B, 110);
    if let PostChange::Save(p) = &mut reply {
        p.root_id = Some(A.into());
        p.update_at = 210;
        p.message = "Current signed edit".into();
    }
    let fresh = view.begin_channel_load(CHANNEL)?;
    let result = view.apply_channel_events(fresh, vec![reply], vec![], &[])?;
    assert!(
        matches!(result,crate::history::PostEventWrite::Applied{changes,archived,..}
        if archived.is_empty() && matches!(changes.as_slice(),[PostChange::Save(post)] if post.id==B))
    );
    drop(view);
    assert_eq!(
        AccountHistory::open(dir, &owner)?
            .read_post(B)?
            .unwrap()
            .message,
        "Current signed edit"
    );
    Ok(())
}

fn signed_edit_denial_preserves_known_version(dir: &Path) -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(B, 110), (A, 100)]),
    )?;
    let ticket = view.begin_cached_post_observation(B.into())?;
    let newer = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":110,"updateAt":210}),
    )
    .unwrap();
    view.observe_cached_post(ticket, newer)?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    let edit = view.begin_channel_load(CHANNEL)?;
    let result = view.apply_channel_events(edit, vec![], vec![B.into()], &[])?;
    assert!(
        matches!(result, crate::history::PostEventWrite::Applied { archived, .. } if archived==[B])
    );
    apply(&mut view, &page(WindowSource::Latest, &[(A, 100)]))?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert!(view.read_post(B)?.is_none());
    let mut page = page(WindowSource::Unread, &[(B, 110)]);
    apply(&mut view, &page)?;
    assert!(view.read_post(B)?.is_none());
    if let PostChange::Save(post) = &mut page.changes[0] {
        post.update_at = 210;
        post.message = "Confirmed edit".into();
    }
    apply(&mut view, &page)?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert_eq!(view.read_post(B)?.unwrap().message, "Confirmed edit");
    assert!(view.read_post(A)?.is_some());
    Ok(())
}

fn archived_point_is_ordered_and_survives_reopen(dir: &Path) -> Result<(), HistoryError> {
    use crate::history::CachedPostRead;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir, &owner)?;
    apply(
        &mut view,
        &page(WindowSource::Latest, &[(B, 110), (A, 100)]),
    )?;
    let old_page = view.begin_channel_load(CHANNEL)?;
    let older_get = view.begin_cached_post_observation(B.into())?;
    let denied = view.begin_cached_post_observation(B.into())?;
    view.archive_cached_post(denied)?;
    drop(view);
    let mut view = AccountHistory::open(dir, &owner)?;
    assert!(view.read_post(A)?.is_some() && view.read_post(B)?.is_none());
    let preview = |id: &str, time| crate::history::ThreadPreview {
        id: id.into(),
        channel_id: CHANNEL.into(),
        create_at: time,
        update_at: time,
    };
    let previews = [preview(A, 100), preview(B, 110), preview(C, 120)];
    let checked = view.check_thread_previews(&previews)?;
    assert_eq!(checked.len(), 1);
    assert!(checked[B].is_none());
    let result = view.apply_channel_window(old_page, &page(WindowSource::Unread, &[(B, 110)]))?;
    assert_eq!(result, PageWrite::Superseded);
    let late = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":110,"updateAt":110}),
    )
    .unwrap();
    assert_eq!(
        view.observe_cached_post(older_get, late)?,
        CachedPostRead::Superseded
    );
    let delayed_denial = view.begin_cached_post_observation(B.into())?;
    apply(&mut view, &page(WindowSource::Unread, &[(B, 110)]))?;
    assert_eq!(
        view.archive_cached_post(delayed_denial)?,
        CachedPostRead::Superseded
    );
    assert!(view.read_post(B)?.is_some());
    assert_eq!(
        view.check_thread_previews(&previews)?[B]
            .as_ref()
            .unwrap()
            .message,
        B
    );
    let mut stale = preview(B, 110);
    stale.update_at = 111;
    assert!(view.check_thread_previews(&[stale])?[B].is_none());
    Ok(())
}

#[test]
fn followed_thread_previews_respect_a_saved_cutoff_for_previously_unseen_roots()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let previews = [(A, 100), (B, 90), (C, 160)].map(|(id, time)| crate::history::ThreadPreview {
        id: id.into(),
        channel_id: CHANNEL.into(),
        create_at: time,
        update_at: time,
    });
    assert!(store.check_thread_previews(&previews)?.is_empty());
    let mut limit = page(WindowSource::Unread, &[]);
    limit.first_inaccessible_post_time = Some(150);
    apply(&mut store, &limit)?;
    apply(&mut store, &page(WindowSource::Unread, &[(A, 100)]))?;
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let checked = store.check_thread_previews(&previews)?;
    assert_eq!(checked[A].as_ref().unwrap().message, A);
    assert!(checked[B].is_none());
    assert!(!checked.contains_key(C));
    Ok(())
}

#[test]
fn older_denials_do_not_hide_a_newer_signed_post() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let channel_denial = view.begin_channel_load(CHANNEL)?;
    let thread_denial = view.begin_channel_load(CHANNEL)?;
    let mut denial = page(WindowSource::Unread, &[]);
    denial.first_inaccessible_post_time = Some(120);
    let mut signed = page(WindowSource::Unread, &[(C, 180), (B, 100)]);
    if let PostChange::Save(reply) = &mut signed.changes[0] {
        reply.root_id = Some(B.into());
    }
    signed.order.pop(); // The root is present in the signed map, outside the flat timeline order.
    apply(&mut view, &signed)?;
    assert_eq!(
        view.apply_channel_window(channel_denial, &denial)?,
        PageWrite::Superseded
    );
    denial.source = WindowSource::Thread {
        root_id: B.into(),
        page: None,
    };
    assert_eq!(
        view.apply_channel_window(thread_denial, &denial)?,
        PageWrite::Superseded
    );
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert!(view.read_post(B)?.is_some());
    // A newer page consisting of recent posts says nothing about older access.
    let older = view.begin_channel_load(CHANNEL)?;
    apply(&mut view, &page(focus(A), &[(A, 180)]))?;
    denial.source = WindowSource::Unread;
    assert!(matches!(
        view.apply_channel_window(older, &denial)?,
        PageWrite::Inaccessible { .. }
    ));
    assert!(view.read_post(B)?.is_none() && view.read_post(A)?.is_some());
    view.read(|tx| {
        let details = tx
            .prepare(&format!(
                "EXPLAIN QUERY PLAN {}",
                crate::history::read_access::NEWER_CHANNEL_PROOF
            ))?
            .query_map(params![CHANNEL, 2, 120], |r| r.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?;
        assert!(
            details
                .iter()
                .any(|line| line.contains("signed_post_access_order")),
            "{details:?}"
        );
        Ok(())
    })?;
    Ok(())
}

#[test]
fn empty_neighbors_finish_at_the_readable_edge_of_a_partly_hidden_block() -> Result<(), HistoryError>
{
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let mut initial = page(WindowSource::Latest, &[(A, 100), (B, 100)]);
    initial.prev_post_id = Some(C.into());
    apply(&mut view, &initial)?;
    let mut denied = page(
        WindowSource::Thread {
            root_id: B.into(),
            page: None,
        },
        &[],
    );
    denied.first_inaccessible_post_time = Some(120);
    apply(&mut view, &denied)?;
    let slice = view.read_latest_window(CHANNEL, false, 5)?.unwrap();
    assert_eq!(ids(&slice), [A]);
    assert_eq!(slice.older, WindowEdge::More(C.into()));
    let mut older = page(WindowSource::Before { post_id: A.into() }, &[]);
    older.prev_post_id = Some(String::new());
    apply(&mut view, &older)?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(
        view.read_latest_window(CHANNEL, false, 5)?.unwrap().older,
        WindowEdge::End
    );
    Ok(())
}

#[test]
fn migrates_a_hidden_body_with_its_last_observed_version() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let identity = account(URL, ALICE);
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..71])?;
    let owner = previous.restore(&identity)?;
    previous.write(&owner, |tx| {
        tx.execute("INSERT INTO history_hidden_body(post_id,channel_id,observation,min_version) VALUES(?1,?2,0,210)",params![B,CHANNEL])?;
        Ok(())
    })?;
    drop(previous);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let mut body = page(WindowSource::Unread, &[(B, 110)]);
    apply(&mut view, &body)?;
    assert!(view.read_post(B)?.is_none());
    if let PostChange::Save(post) = &mut body.changes[0] {
        post.update_at = 210;
    }
    apply(&mut view, &body)?;
    drop(view);
    assert_eq!(
        AccountHistory::open(dir.path(), &identity)?
            .read_post(B)?
            .unwrap()
            .update_at,
        210
    );
    Ok(())
}

#[test]
fn migrates_confirmed_window_cutoffs_from_existing_databases() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().map_err(|_| HistoryError::Storage)?;
    let identity = account(URL, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..65])?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO history_window(channel_id,collapsed,inaccessible) VALUES(?1,0,85),(?1,1,100),(?2,0,40)", params![CHANNEL, D])?;
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,100,100,0,'','old','',0)",params![A,CHANNEL,ALICE])?;
        Ok(())
    })?;
    // Fail after creating the objects and running the backfill. The upgrade must leave
    // both the v65 schema and the existing post available to the original client.
    use crate::history::schema::Migration;
    let mut broken = MIGRATIONS[..67]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken[66].statements = &[
        include_str!("../migrations/0067_backfill_history_access.sql"),
        "SELECT * FROM missing_backfill_table",
    ];
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &broken),
        Err(HistoryError::Storage)
    ));
    old.read(&owner, |tx| {
        assert_eq!(crate::history::schema::version(tx)?, 65);
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name='history_access'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        assert_eq!(
            tx.query_row("SELECT message FROM history_post WHERE id=?1", [A], |r| {
                r.get::<_, String>(0)
            })?,
            "old"
        );
        Ok(())
    })?;
    drop(old);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    assert!(view.read_post(A)?.is_none());
    view.read(|tx| {
        let cutoff = |id| {
            tx.query_row(crate::history::read_access::CHANNEL_CUTOFF, [id], |r| {
                r.get::<_, i64>(0)
            })
        };
        assert_eq!(cutoff(CHANNEL)?, 100);
        assert_eq!(cutoff(D)?, 40);
        Ok(())
    })?;
    drop(view);
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..65]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    assert!(view.read_post(A)?.is_none());
    Ok(())
}

pub(crate) fn round_trip(root: &Path) -> Result<(), HistoryError> {
    let root = root.join("stored-channel-windows");
    unread_by_view_time(&root.join("unread"))?;
    scoped_focus_and_point_read(&root.join("access"))?;
    restoring_one_body_does_not_restore_its_neighbors(&root.join("one-body"))?;
    delayed_cutoff_keeps_only_reconfirmed_bodies(&root.join("delayed-cutoff"))?;
    restore_distinct_bodies_in_any_completion_order(&root.join("independent-confirmations"))?;
    superseded_cutoff_page_restores_its_independent_body(&root.join("superseded-mixed"))?;
    first_seen_body_and_deletion_follow_their_signed_observations(
        &root.join("first-seen-and-deleted"),
    )?;
    superseded_deletion_also_removes_its_new_reply(&root.join("removed-root-and-reply"))?;
    first_seen_body_cannot_cross_an_intervening_denial(&root.join("intervening-denial"))?;
    channel_cutoff_on_root_preserves_a_newer_reply(&root.join("reply-above-limit"))?;
    own_edit_checks_archive_before_publishing_the_body(&root.join("owned-archive"))?;
    lower_positive_cutoff_keeps_the_body_that_came_with_it(&root.join("lower-signed-cutoff"))?;
    signed_edit_that_loses_access_cannot_publish_its_reply(&root.join("superseded-edit"))?;
    signed_edit_denial_preserves_known_version(&root.join("signed-edit-denial"))?;
    archived_point_is_ordered_and_survives_reopen(&root.join("point-denial"))?;
    joined_visit_blocks(&root.join("joined-visit"))?;
    ties_and_visibility(&root.join("ties"))?;
    explicit_neighbors(&root.join("neighbors"))?;
    replaced_neighbors(&root.join("replacement"))?;
    delayed_tie_edges(&root.join("delayed"))?;
    sparse_and_removal(&root.join("removal"))?;
    super::thread_summaries::run(&root.join("summaries"))?;
    super::attachments::run(&root.join("attachments"))?;
    upgrade_and_plans(&root.join("upgrade"))
}

#[test]
fn retains_only_observed_channel_connections_across_restarts() {
    round_trip(tempfile::tempdir().unwrap().path()).unwrap();
}

#[test]
fn held_thread_page_returns_newer_visible_rows_without_confirming_the_old_bodies()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut reader = AccountHistory::open(dir.path(), &owner)?;
    let mut editor = AccountHistory::open(dir.path(), &owner)?;
    let thread_page = |version: i64, text: &str| {
        let mut batch = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[(A, 100), (B, 101), (C, 102)],
        );
        batch.order.clear();
        for change in &mut batch.changes {
            let PostChange::Save(post) = change else {
                unreachable!()
            };
            post.root_id = (post.id != A).then(|| A.into());
            post.message = text.into();
            post.update_at = version;
        }
        batch
    };
    apply(&mut editor, &thread_page(190, "previous revision"))?;
    let deny = editor.begin_cached_post_observation(C.into())?;
    editor.archive_cached_post(deny)?;
    let held = reader.begin_channel_load(CHANNEL)?;
    let edit = editor.begin_channel_load(CHANNEL)?;
    let mut changes = thread_page(210, "current edit").changes;
    changes.truncate(2);
    editor.apply_channel_events(edit, changes, vec![], &[])?;
    let result = reader.commit_channel_window(held, &thread_page(110, "stale body"))?;
    let PageWrite::Thread { newer_bodies, .. } = result.window else {
        panic!("expected the original page cursor to remain usable")
    };
    assert!(result.confirmed.is_empty());
    assert_eq!(newer_bodies.len(), 2);
    for id in [A, B] {
        assert_eq!(newer_bodies[id].message, "current edit");
        assert_eq!(newer_bodies[id].update_at, 210);
    }
    for (version, confirms) in [(200, false), (210, true)] {
        let ticket = editor.begin_channel_load(CHANNEL)?;
        let result = editor.apply_channel_events(
            ticket,
            thread_page(version, "current edit")
                .changes
                .into_iter()
                .take(2)
                .collect(),
            vec![],
            &[],
        )?;
        let crate::history::PostEventWrite::Applied {
            changes, confirmed, ..
        } = result
        else {
            panic!("expected committed event");
        };
        assert_eq!(changes.len(), 2);
        assert!(
            changes
                .iter()
                .all(|c| matches!(c, PostChange::Save(p) if p.update_at == 210))
        );
        assert_eq!(confirmed, if confirms { vec![A, B] } else { vec![] });
    }
    assert!(reader.read_post(C)?.is_none());
    Ok(())
}

#[test]
fn an_exact_archive_routes_to_the_channel_known_only_from_a_thread_preview()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let ticket = store.begin_cached_post_observation(A.into())?;
    let previews = [super::super::ThreadPreview {
        id: A.into(),
        channel_id: CHANNEL.into(),
        create_at: 100,
        update_at: 100,
    }];
    assert!(store.check_thread_previews(&previews)?.is_empty());
    assert!(store.read_post(A)?.is_none());
    assert_eq!(
        store.archive_cached_post(ticket)?,
        crate::history::CachedPostRead::Archived {
            channel_id: Some(CHANNEL.into())
        }
    );
    assert!(store.check_thread_previews(&previews)?[A].is_none());
    Ok(())
}

#[test]
fn a_cutoff_receipt_covers_a_root_known_only_from_a_thread_preview() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let previews = [super::super::ThreadPreview {
        id: A.into(),
        channel_id: CHANNEL.into(),
        create_at: 40,
        update_at: 40,
    }];
    assert!(store.check_thread_previews(&previews)?.is_empty());
    let ticket = store.begin_channel_load(CHANNEL)?;
    let mut restricted = page(WindowSource::Latest, &[]);
    restricted.first_inaccessible_post_time = Some(50);
    let receipt = store.commit_with_previews(ticket, &restricted, &previews)?;
    assert!(store.check_thread_previews(&previews)?[A].is_none());
    let access = receipt.preview_access.unwrap();
    assert_eq!(access.channel_id, CHANNEL);
    assert_eq!(access.thread_id, None);
    assert!(access.bodies[A].is_none());
    Ok(())
}

#[test]
fn a_thread_limit_checks_only_its_mounted_root() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let previews = [A, B].map(|id| super::super::ThreadPreview {
        id: id.into(),
        channel_id: CHANNEL.into(),
        create_at: 40,
        update_at: 40,
    });
    let mut limited = page(
        WindowSource::Thread {
            root_id: A.into(),
            page: None,
        },
        &[],
    );
    limited.first_inaccessible_post_time = Some(50);
    let ticket = store.begin_channel_load(CHANNEL)?;
    let result = store.commit_with_previews(ticket, &limited, &previews)?;
    let access = result.preview_access.unwrap();
    assert_eq!(access.thread_id.as_deref(), Some(A));
    assert_eq!(access.bodies.len(), 1);
    assert!(access.bodies[A].is_none());
    assert!(!store.check_thread_previews(&previews)?.contains_key(B));
    Ok(())
}

#[test]
fn an_exact_denial_inside_a_signed_page_preserves_the_readable_sequence() -> Result<(), HistoryError>
{
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    for hidden in [C, B, A] {
        let visible: Vec<_> = [C, B, A].into_iter().filter(|id| *id != hidden).collect();
        for restrict_first in [true, false] {
            let path = dir.path().join(format!("{hidden}-{restrict_first}"));
            let mut store = AccountHistory::open(&path, &owner)?;
            let mut unread = page(WindowSource::Unread, &[(C, 100), (B, 90), (A, 40)]);
            unread.next_post_id = Some(String::new());
            for change in &mut unread.changes {
                if let PostChange::Save(post) = change {
                    post.user_id = B.into();
                }
            }
            let held = store.begin_channel_load(CHANNEL)?;
            let denial = store.begin_cached_post_observation(hidden.into())?;
            if restrict_first {
                store.archive_cached_post(denial)?;
                let result = store.commit_channel_window(held, &unread)?;
                assert_eq!(result.retained_order, visible);
            } else {
                store.commit_channel_window(held, &unread)?;
                store.archive_cached_post(denial)?;
            }
            drop(store);
            let mut view = AccountHistory::open(&path, &owner)?;
            for window in [
                view.read_latest_window(CHANNEL, false, 8)?,
                view.read_unread_window(CHANNEL, false, 1, 4, 4)?,
            ] {
                let window = window.unwrap();
                assert_eq!(ids(&window), visible);
                assert_eq!(window.newer, WindowEdge::End);
            }
        }
    }
    Ok(())
}

#[test]
fn the_signed_body_writer_updates_an_old_window_without_replacing_the_latest_page()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    apply(&mut store, &page(focus(A), &[(A, 10)]))?;
    apply(&mut store, &page(WindowSource::Latest, &[(B, 200)]))?;
    let load = store.begin_channel_load(CHANNEL)?;
    let PostChange::Save(mut edited) = save(A, 10) else {
        unreachable!()
    };
    edited.update_at = 150;
    edited.message = "edit outside the signed head".into();
    store.apply_channel_events(load, vec![PostChange::Save(edited)], vec![], &[])?;
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(
        store
            .read_window_around(CHANNEL, false, A, 0, 0)?
            .unwrap()
            .posts[0]
            .message,
        "edit outside the signed head"
    );
    assert_eq!(
        ids(&store.read_latest_window(CHANNEL, false, 1)?.unwrap()),
        [B]
    );
    Ok(())
}

#[test]
fn focused_reply_is_only_a_body_until_a_signed_page_confirms_its_edge() -> Result<(), HistoryError>
{
    use crate::history::CachedPostRead;
    use serde_json::json;
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    apply(&mut store, &page(WindowSource::Latest, &[(A, 100)]))?;
    let point = |id| {
        let PostChange::Save(mut reply) = save(id, 110) else {
            unreachable!()
        };
        reply.root_id = Some(A.into());
        serde_json::from_value(json!({"channelId":CHANNEL,"userId":ALICE,"rootId":A,
            "createAt":110,"updateAt":110,"focusedReply":reply}))
        .unwrap()
    };
    let ticket = store.begin_post_observation(B.into(), Some(CHANNEL.into()))?;
    assert!(matches!(
        store.observe_cached_post(ticket, point(B))?,
        CachedPostRead::Cached { changed: true, .. }
    ));
    let members = |store: &mut AccountHistory| {
        store.read(|tx| {
            tx.query_row(
                "SELECT count(*) FROM thread_window_member WHERE post_id=?1",
                [B],
                |r| r.get::<_, i64>(0),
            )
        })
    };
    assert!(store.read_post(B)?.is_some());
    assert_eq!(members(&mut store)?, 0);
    let source = serde_json::from_value(json!({"kind":"thread","rootId":A,
        "page":{"collapsed":true,"direction":"up","cursor":{"id":B,"createAt":110},"limit":60,"next":null}})).unwrap();
    let mut adjacent = page(source, &[(A, 100)]);
    adjacent.order.clear();
    apply(&mut store, &adjacent)?;
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(members(&mut store)?, 1);
    let held = store.begin_post_observation(C.into(), Some(CHANNEL.into()))?;
    let denied = store.begin_cached_post_observation(C.into())?;
    store.archive_cached_post(denied)?;
    assert!(matches!(
        store.observe_cached_post(held, point(C))?,
        CachedPostRead::Superseded | CachedPostRead::Unavailable
    ));
    assert!(store.read_post(C)?.is_none());
    Ok(())
}

#[test]
fn delayed_signed_point_checks_the_actual_cutoff() -> Result<(), HistoryError> {
    use crate::history::CachedPostRead;
    for (cutoff, expected) in [
        (50, CachedPostRead::Uncached),
        (100, CachedPostRead::Superseded),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut store = AccountHistory::open(dir.path(), &owner)?;
        let ticket = store.begin_cached_post_observation(A.into())?;
        let mut limited = page(WindowSource::Unread, &[]);
        limited.first_inaccessible_post_time = Some(cutoff);
        apply(&mut store, &limited)?;
        let point = serde_json::from_value(
            serde_json::json!({"channelId":CHANNEL,"createAt":100,"updateAt":100}),
        )
        .unwrap();
        assert_eq!(store.observe_cached_post(ticket, point)?, expected);
        assert!(store.read_post(A)?.is_none());
    }
    Ok(())
}

#[test]
fn superseded_channel_limit_reports_a_point_only_root() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let ticket = store.begin_cached_post_observation(A.into())?;
    let point = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"createAt":100,"updateAt":100}),
    )
    .unwrap();
    assert!(matches!(
        store.observe_cached_post(ticket, point)?,
        crate::history::CachedPostRead::Uncached
    ));
    let ticket = store.begin_channel_load(CHANNEL)?;
    apply(&mut store, &page(WindowSource::Latest, &[(B, 140)]))?;
    let mut cutoff = page(WindowSource::Unread, &[]);
    cutoff.first_inaccessible_post_time = Some(150);
    let receipt = store.commit_channel_window(ticket, &cutoff)?;
    assert_eq!(receipt.window, PageWrite::Superseded);
    assert_eq!(receipt.withheld, [A]);
    assert!(store.read_post(B)?.is_some());
    Ok(())
}

#[test]
fn disjoint_unread_tail_and_latest_keep_the_newer_requested_window() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    for reverse in [false, true] {
        let path = dir
            .path()
            .join(if reverse { "new-first" } else { "old-first" });
        let mut store = AccountHistory::open(&path, &owner)?;
        let mut old = page(WindowSource::Unread, &[(B, 100), (A, 90)]);
        let mut new = page(WindowSource::Latest, &[(D, 220), (C, 210)]);
        for row in &mut old.changes {
            if let PostChange::Save(post) = row {
                post.user_id = B.into();
            }
        }
        old.next_post_id = Some(String::new());
        new.next_post_id = Some(String::new());
        let first = store.begin_channel_load(CHANNEL)?;
        let second = store.begin_channel_load(CHANNEL)?;
        if reverse {
            store.apply_channel_window(second, &new)?;
            store.apply_channel_window(first, &old)?;
        } else {
            store.apply_channel_window(first, &old)?;
            store.apply_channel_window(second, &new)?;
        }
        drop(store);
        let mut store = AccountHistory::open(&path, &owner)?;
        let latest = store.read_latest_window(CHANNEL, false, 4)?.unwrap();
        assert_eq!(ids(&latest), [D, C]);
        assert_eq!(latest.newer, WindowEdge::End);
        let unread = store.read_unread_window(CHANNEL, false, 95, 2, 2)?.unwrap();
        assert_eq!(ids(&unread), [D, C, B, A]);
        assert_eq!(unread.gaps_before, [C]);
        assert_eq!(unread.newer, WindowEdge::End);
    }
    Ok(())
}

#[test]
fn existing_recent_window_survives_the_tail_observation_upgrade_and_failed_attempt()
-> Result<(), HistoryError> {
    use crate::history::schema::Migration;
    let dir = tempfile::tempdir().unwrap();
    let identity = account(URL, ALICE);
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..73])?;
    let owner = previous.restore(&identity)?;
    previous.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_window(channel_id,collapsed,recent,newer) VALUES(?1,0,1,'')",
            [CHANNEL],
        )?;
        Ok(())
    })?;
    let mut broken = MIGRATIONS
        .iter()
        .take(74)
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken[73].statements = &[
        include_str!("../migrations/0074_recent_observation.sql"),
        "SELECT * FROM missing_recent",
    ];
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &broken),
        Err(HistoryError::Storage)
    ));
    previous.read(&owner, |tx| {
        assert_eq!(super::super::schema::version(tx)?, 73);
        assert_eq!(
            tx.query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name='history_recent_observation'",
                [],
                |r| r.get::<_, i64>(0)
            )?,
            0
        );
        Ok(())
    })?;
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        view.read_latest_window(CHANNEL, false, 4)?.unwrap().newer,
        WindowEdge::End
    );
    assert_eq!(
        previous.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    let mut tail = page(WindowSource::Unread, &[(A, 100)]);
    tail.next_post_id = Some(String::new());
    apply(&mut view, &tail)?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        ids(&view.read_latest_window(CHANNEL, false, 4)?.unwrap()),
        [A]
    );
    Ok(())
}

#[test]
fn empty_latest_preserves_the_accessible_unread_tail() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    for (reverse, limit, oldest) in [
        (false, None, 90),
        (true, None, 90),
        (false, Some(50), 90),
        (true, Some(50), 90),
        (false, Some(50), 40),
        (true, Some(50), 40),
    ] {
        let path = dir.path().join(format!("{reverse}-{limit:?}-{oldest}"));
        let mut store = AccountHistory::open(&path, &owner)?;
        let mut unread = page(WindowSource::Unread, &[(B, 100), (A, oldest)]);
        for change in &mut unread.changes {
            if let PostChange::Save(post) = change {
                post.user_id = B.into();
            }
        }
        unread.next_post_id = Some(String::new());
        let mut empty = page(WindowSource::Latest, &[]);
        empty.first_inaccessible_post_time = limit;
        let first = store.begin_channel_load(CHANNEL)?;
        let second = store.begin_channel_load(CHANNEL)?;
        if reverse {
            store.apply_channel_window(second, &empty)?;
            store.apply_channel_window(first, &unread)?;
        } else {
            store.apply_channel_window(first, &unread)?;
            store.apply_channel_window(second, &empty)?;
        }
        drop(store);
        let mut view = AccountHistory::open(&path, &owner)?;
        let latest = view.read_latest_window(CHANNEL, false, 4)?.unwrap();
        let unread = view.read_unread_window(CHANNEL, false, 95, 2, 2)?.unwrap();
        for window in [latest, unread] {
            let expected = if limit.is_some_and(|t| t >= oldest) {
                vec![B]
            } else {
                vec![B, A]
            };
            assert_eq!(ids(&window), expected);
            assert_eq!(
                window.older,
                if limit.is_some_and(|cutoff| oldest <= cutoff) {
                    WindowEdge::End
                } else {
                    WindowEdge::Unknown
                },
                "reverse={reverse} limit={limit:?} oldest={oldest}",
            );
            assert_eq!(window.newer, WindowEdge::End);
        }
    }
    Ok(())
}

#[test]
fn a_new_exact_denial_filters_only_its_reply_from_a_held_thread_page() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let held = store.begin_channel_load(CHANNEL)?;
    let later = store.begin_cached_post_observation(C.into())?;
    store.archive_cached_post(later)?;
    let mut batch = page(
        WindowSource::Thread {
            root_id: A.into(),
            page: None,
        },
        &[(A, 100), (B, 101), (C, 102)],
    );
    batch.order.clear();
    for change in &mut batch.changes {
        if let PostChange::Save(post) = change {
            post.root_id = (post.id != A).then(|| A.into());
        }
    }
    let receipt = store.commit_channel_window(held, &batch)?;
    let PageWrite::Thread {
        cards, reactions, ..
    } = receipt.window
    else {
        panic!("one missing reply invalidated the thread cursor")
    };
    assert_eq!(receipt.confirmed, [A, B]);
    assert_eq!(cards.len(), 3);
    assert_eq!(reactions.len(), 3);
    assert!(cards[2].is_none() && reactions[2].is_none());
    drop(store);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    assert!(view.read_post(A)?.is_some());
    assert!(view.read_post(B)?.is_some());
    assert!(view.read_post(C)?.is_none());
    Ok(())
}

#[test]
fn held_thread_pagination_checks_the_signed_root_against_intervening_limits()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    for cutoff in [50, 100] {
        let path = dir.path().join(cutoff.to_string());
        let mut store = AccountHistory::open(&path, &owner)?;
        let held = store.begin_channel_load(CHANNEL)?;
        let mut limit = page(WindowSource::Unread, &[]);
        limit.first_inaccessible_post_time = Some(cutoff);
        apply(&mut store, &limit)?;
        let mut batch = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[(A, 100), (B, 110)],
        );
        batch.order.clear();
        if let PostChange::Save(reply) = &mut batch.changes[1] {
            reply.root_id = Some(A.into());
        }
        let receipt = store.commit_channel_window(held, &batch)?;
        assert_eq!(
            matches!(receipt.window, PageWrite::Thread { .. }),
            cutoff < 100
        );
        assert_eq!(receipt.confirmed.contains(&A.to_owned()), cutoff < 100);
        drop(store);
        let mut store = AccountHistory::open(&path, &owner)?;
        assert_eq!(store.read_post(A)?.is_some(), cutoff < 100);
        assert!(store.read_post(B)?.is_some());
    }
    Ok(())
}

#[test]
fn flat_focus_on_a_first_seen_reply_denies_its_known_root_and_siblings_after_restart()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let mut cached = page(WindowSource::Latest, &[(D, 200), (C, 115), (A, 100)]);
    if let PostChange::Save(reply) = &mut cached.changes[1] {
        reply.root_id = Some(A.into());
    }
    apply(&mut store, &cached)?;
    let ticket = store.begin_cached_post_observation(B.into())?;
    let observed = serde_json::from_value(
        serde_json::json!({"channelId":CHANNEL,"rootId":A,"createAt":110,"updateAt":110}),
    )
    .unwrap();
    assert!(matches!(
        store.observe_cached_post(ticket, observed)?,
        crate::history::CachedPostRead::Uncached
    ));
    let blocked = page(
        WindowSource::Focused {
            post_id: B.into(),
            thread_root_id: Some(A.into()),
            thread_cutoff: 105,
        },
        &[],
    );
    apply(&mut store, &blocked)?;
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    assert!(store.read_post(A)?.is_none() && store.read_post(C)?.is_none());
    assert!(store.read_post(D)?.is_some());
    Ok(())
}

#[test]
fn restored_body_uses_only_previously_readable_page_membership() -> Result<(), HistoryError> {
    let owner = account(URL, ALICE);
    for order in ["UDE", "UED", "DUE", "DEU", "EUD", "EDU"] {
        let path = tempfile::tempdir().unwrap();
        let mut store = AccountHistory::open(path.path(), &owner)?;
        let mut unread = page(WindowSource::Unread, &[(B, 100), (A, 40)]);
        unread.next_post_id = Some(String::new());
        let mut cutoff = page(WindowSource::Latest, &[]);
        cutoff.first_inaccessible_post_time = Some(50);
        let mut fresh = page(WindowSource::Latest, &[(B, 100), (A, 40)]);
        let PostChange::Save(post) = &mut fresh.changes[1] else {
            unreachable!()
        };
        post.update_at = 110;
        post.message = "Current".into();
        let mut edit = page(WindowSource::Since { since: 1 }, &[(A, 40)]).changes;
        let PostChange::Save(post) = &mut edit[0] else {
            unreachable!()
        };
        post.update_at = 110;
        post.message = "Current".into();
        let mut u = Some(store.begin_channel_load(CHANNEL)?);
        let mut d = Some(store.begin_channel_load(CHANNEL)?);
        let mut e = Some(store.begin_channel_load(CHANNEL)?);
        for step in order.chars() {
            match step {
                'U' => {
                    store.commit_channel_window(u.take().unwrap(), &unread)?;
                }
                'D' => {
                    store.commit_channel_window(d.take().unwrap(), &cutoff)?;
                }
                'E' => {
                    store.apply_channel_events(
                        e.take().unwrap(),
                        std::mem::take(&mut edit),
                        vec![],
                        &[],
                    )?;
                }
                _ => unreachable!(),
            }
        }
        drop(store);
        let mut store = AccountHistory::open(path.path(), &owner)?;
        assert_eq!(store.read_post(A)?.unwrap().message, "Current", "{order}");
        let latest = store.read_latest_window(CHANNEL, false, 8)?.unwrap();
        // Only DUE delivered the page while A was still inaccessible and had no saved position.
        assert_eq!(
            ids(&latest),
            if order == "DUE" {
                &[B][..]
            } else {
                &[B, A][..]
            },
            "{order}"
        );
        apply(&mut store, &fresh)?;
        drop(store);
        let mut store = AccountHistory::open(path.path(), &owner)?;
        assert_eq!(
            ids(&store.read_latest_window(CHANNEL, false, 8)?.unwrap()),
            [B, A],
            "{order}"
        );
    }
    Ok(())
}

#[test]
fn existing_window_coverage_starts_at_its_oldest_saved_post() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(URL, ALICE);
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..74])?;
    let owner = previous.restore(&identity)?;
    previous.write(&owner, |tx| {
        tx.execute("INSERT INTO history_window(channel_id,collapsed,recent,inaccessible) VALUES(?1,0,1,80)", [CHANNEL])?;
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,100,100,0,'','cached','',0)", params![B,CHANNEL,ALICE])?;
        tx.execute("INSERT INTO history_window_post(post_id,collapsed,window_id,created,tie) SELECT ?1,collapsed,id,100,1 FROM history_window WHERE channel_id=?2", params![B,CHANNEL])?;
        Ok(())
    })?;
    let mut store = AccountHistory::open(dir.path(), &identity)?;
    let mut restricted = page(WindowSource::Latest, &[]);
    restricted.first_inaccessible_post_time = Some(80);
    apply(&mut store, &restricted)?;
    let latest = store.read_latest_window(CHANNEL, false, 4)?.unwrap();
    assert_eq!(ids(&latest), [B]);
    assert_eq!(latest.older, WindowEdge::Unknown);
    store.read(|tx| {
        assert_eq!(
            tx.query_row(
                "SELECT covered_from FROM history_window WHERE channel_id=?1",
                [CHANNEL],
                |r| r.get::<_, i64>(0)
            )?,
            100
        );
        Ok(())
    })?;
    assert_eq!(
        previous.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    Ok(())
}

#[cfg(test)]
fn signed_thread_page(
    ids: &[(&str, i64)],
    direction: &str,
    cursor: Option<(&str, i64)>,
    next: Option<(&str, i64)>,
) -> ChannelHistoryPage {
    let wire_cursor = |(id, t)| serde_json::json!({"id":id,"createAt":t});
    let source = serde_json::from_value(serde_json::json!({"kind":"thread","rootId":A,"page":{
            "collapsed":true,"direction":direction,"limit":60,"cursor":cursor.map(wire_cursor),"next":next.map(wire_cursor)
        }})).unwrap();
    let mut batch = page(source, &[(A, 1)]);
    batch.order.clear();
    for &(id, t) in ids {
        let PostChange::Save(mut post) = save(id, t) else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        batch.changes.push(PostChange::Save(post));
    }
    batch
}

#[test]
fn a_newer_reply_refusal_preserves_the_saved_window_during_a_tail_check() -> Result<(), HistoryError>
{
    use crate::history::thread_windows::read::{Edge, Query, Slice};
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let team = "tttttttttttttttttttttttttt";
    db.write(|tx| {
        tx.execute(
            "INSERT INTO team_directory(owner,published) VALUES(1,1)",
            [],
        )?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",
            [team],
        )?;
        tx.execute(
            "INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,1)",
            params![CHANNEL, team],
        )?;
        Ok(())
    })?;
    apply(
        &mut db,
        &signed_thread_page(&[(B, 10), (C, 20), (D, 30)], "down", None, None),
    )?;
    let held = db.begin_channel_load(CHANNEL)?;
    let newer = db.begin_cached_post_observation(D.into())?;
    db.archive_cached_post(newer)?;
    let receipt = db.commit_channel_window(
        held,
        &signed_thread_page(&[(D, 30)], "down", Some((C, 20)), None),
    )?;
    assert_eq!(receipt.window, PageWrite::Superseded);
    assert!(!receipt.confirmed.iter().any(|id| id == D));
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let query = || -> Query {
        serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":{"kind":"around","postId":C},"limit":10})).unwrap()
    };
    let Slice::Ready {
        replies,
        down: Edge::Restricted,
        ..
    } = query().read(&mut db)?
    else {
        panic!("the previous replies should survive up to the refused reply");
    };
    assert_eq!(
        replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        [B, C]
    );
    apply(
        &mut db,
        &signed_thread_page(&[], "down", Some((C, 20)), None),
    )?;
    let Slice::Ready {
        replies,
        down: Edge::End,
        ..
    } = query().read(&mut db)?
    else {
        panic!("a new page should confirm the remaining tail");
    };
    assert_eq!(
        replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        [B, C]
    );
    assert!(db.read_post(D)?.is_none());
    Ok(())
}

#[test]
fn extending_or_rechecking_a_long_thread_writes_only_the_page() -> Result<(), HistoryError> {
    use crate::history::thread_windows::REPLACE_INTERVAL;
    let dir = tempfile::tempdir().unwrap();
    let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let ids: Vec<_> = (1..=1920).map(|i| format!("{i:026}")).collect();
    // Equal timestamps force the interval replacement to use both cursor fields.
    let rows: Vec<_> = ids.iter().map(|id| (id.as_str(), 10)).collect();
    db.write(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {REPLACE_INTERVAL}"))?
            .query_map(params![1, 10, B, 10, C, None::<String>], |r| {
                r.get::<_, String>(3)
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(plan.contains("thread_member_order"), "{plan}");
        tx.execute_batch(
            "CREATE TEMP TABLE writes(n INTEGER);
             INSERT INTO writes VALUES(0);
             CREATE TEMP TRIGGER added AFTER INSERT ON thread_window_member
             BEGIN UPDATE writes SET n=n+1; END;
             CREATE TEMP TRIGGER removed AFTER DELETE ON thread_window_member
             BEGIN UPDATE writes SET n=n+1; END;
             CREATE TEMP TRIGGER moved AFTER UPDATE ON thread_window_member
             BEGIN UPDATE writes SET n=n+1; END;",
        )
    })?;
    let check = |db: &mut AccountHistory, expected, writes| {
        db.write(|tx| {
            let counts = tx.query_row(
                "SELECT (SELECT count(*) FROM thread_window), (SELECT count(*) FROM thread_window_member), n FROM writes",
                [], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))
            )?;
            assert_eq!(counts,(1,expected,writes));
            tx.execute("UPDATE writes SET n=0", [])?;
            Ok(())
        })
    };
    let mut cursor = None;
    for (i, chunk) in rows.chunks(60).enumerate() {
        let next = if i == 31 { None } else { chunk.last().copied() };
        apply(&mut db, &signed_thread_page(chunk, "down", cursor, next))?;
        check(&mut db, (i as i64 + 1) * 60, 60)?;
        cursor = next;
    }
    let tail: Vec<_> = rows.iter().rev().take(60).copied().collect();
    apply(
        &mut db,
        &signed_thread_page(&tail, "up", None, tail.last().copied()),
    )?;
    check(&mut db, 1920, 120)
}

#[test]
fn signed_thread_pages_persist_continuation_without_bridging_disjoint_latest_reads()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let windows = |view: &mut AccountHistory| {
        view.read(|tx| {
        let mut q=tx.prepare("SELECT group_concat(post_id,',' ORDER BY created,post_id) FROM thread_window_member GROUP BY window_id ORDER BY min(created)")?;
        q.query_map([],|r|r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()
    })
    };
    // A failure in window membership must roll back the already written bodies.
    view.write(|tx| {
        tx.execute_batch(
            "CREATE TEMP TRIGGER reject_thread_member BEFORE INSERT ON thread_window_member
        BEGIN SELECT RAISE(FAIL,'injected failure'); END;",
        )
    })?;
    assert!(
        apply(
            &mut view,
            &signed_thread_page(&[(C, 5), (B, 5)], "up", None, Some((B, 5)))
        )
        .is_err()
    );
    assert!(view.read_post(A)?.is_none() && view.read_post(B)?.is_none());
    view.write(|tx| tx.execute_batch("DROP TRIGGER reject_thread_member"))?;
    let old_load = view.begin_channel_load(CHANNEL)?;
    apply(
        &mut view,
        &signed_thread_page(&[(C, 5), (B, 5)], "up", None, Some((B, 5))),
    )?;
    view.apply_channel_window(old_load, &signed_thread_page(&[(D, 10)], "up", None, None))?;
    assert_eq!(windows(&mut view)?, [format!("{B},{C}")]);
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    apply(
        &mut view,
        &signed_thread_page(&[(D, 10)], "down", Some((C, 5)), None),
    )?;
    assert_eq!(windows(&mut view)?, [format!("{B},{C},{D}")]);
    apply(
        &mut view,
        &signed_thread_page(&[(F, 42), (E, 41)], "up", None, Some((E, 41))),
    )?;
    assert_eq!(
        windows(&mut view)?,
        [format!("{B},{C},{D}"), format!("{E},{F}")]
    );
    apply(
        &mut view,
        &signed_thread_page(&[(E, 41)], "down", Some((D, 10)), Some((E, 41))),
    )?;
    assert_eq!(windows(&mut view)?, [format!("{B},{C},{D},{E},{F}")]);
    Ok(())
}

#[test]
fn stored_thread_reader_checks_scope_order_and_access_after_reopening() -> Result<(), HistoryError>
{
    use crate::history::thread_windows::read::{Edge, Query, Slice};
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let team = "tttttttttttttttttttttttttt";
    view.write(|tx| {
        tx.execute(
            "INSERT INTO team_directory(owner,published) VALUES(1,1)",
            [],
        )?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",
            [team],
        )?;
        tx.execute(
            "INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,1)",
            params![CHANNEL, team],
        )?;
        Ok(())
    })?;
    let read = |view: &mut AccountHistory, team: &str, position: serde_json::Value, limit: u16| {
        let q:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":position,"limit":limit})).unwrap();
        q.read(view)
    };
    let latest = || serde_json::json!({"kind":"latest"});
    assert!(matches!(
        read(&mut view, team, latest(), 1)?,
        Slice::Missing
    ));
    let source=serde_json::from_value(serde_json::json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"down","limit":60,"next":null}})).unwrap();
    let mut batch = page(source, &[(A, 1)]);
    batch.order.clear();
    apply(&mut view, &batch)?;
    let Slice::Ready {
        replies,
        up: Edge::End,
        down: Edge::End,
        ..
    } = read(&mut view, team, latest(), 10)?
    else {
        panic!("expected a confirmed empty thread")
    };
    assert!(replies.is_empty());
    for id in [B, C, D] {
        let PostChange::Save(mut post) = save(id, 5) else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        batch.changes.push(PostChange::Save(post));
    }
    apply(&mut view, &batch)?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &owner)?;
    let Slice::Ready {
        root,
        replies,
        up: Edge::Local { cursor },
        down: Edge::End,
    } = read(&mut view, team, latest(), 2)?
    else {
        panic!("missing tail")
    };
    assert_eq!(root.id, A);
    assert_eq!(
        replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        [C, D]
    );
    assert_eq!(cursor.id, C);
    let Slice::Ready {
        replies,
        up: Edge::End,
        ..
    } = read(
        &mut view,
        team,
        serde_json::json!({"kind":"before","cursor":cursor}),
        2,
    )?
    else {
        panic!("missing earlier page")
    };
    assert_eq!(replies[0].id, B);
    assert!(matches!(read(&mut view, E, latest(), 2)?, Slice::Missing));
    let denial = view.begin_cached_post_observation(C.to_owned())?;
    view.archive_cached_post(denial)?;
    let Slice::Ready {
        replies,
        up: Edge::Restricted,
        ..
    } = read(&mut view, team, latest(), 3)?
    else {
        panic!("expected a truncated tail")
    };
    assert_eq!(
        replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
        [D]
    );
    assert!(matches!(
        read(
            &mut view,
            team,
            serde_json::json!({"kind":"around","postId":C}),
            2
        )?,
        Slice::Unavailable { .. }
    ));
    apply(&mut view, &batch)?;
    view.set_permalink_membership(CHANNEL, false)?;
    assert!(matches!(
        read(&mut view, team, latest(), 2)?,
        Slice::Unavailable { .. }
    ));
    view.set_permalink_membership(CHANNEL, true)?;
    assert!(matches!(
        read(&mut view, team, latest(), 2)?,
        Slice::Missing
    ));
    apply(&mut view, &batch)?;
    let PostChange::Save(mut moved) = save(B, 5) else {
        unreachable!()
    };
    moved.update_at += 1;
    moved.root_id = Some(F.into());
    let load = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_events(load, vec![PostChange::Save(moved)], Vec::new(), &[])?;
    assert!(matches!(
        read(
            &mut view,
            team,
            serde_json::json!({"kind":"around","postId":B}),
            1
        )?,
        Slice::Missing
    ));
    view.remove_departed_team(team)?;
    assert!(matches!(
        read(&mut view, team, latest(), 2)?,
        Slice::Unavailable { .. }
    ));
    Ok(())
}

#[test]
fn destination_departure_closes_sibling_threads_and_cutoff_drops_unconfirmed_neighbors()
-> Result<(), HistoryError> {
    use crate::history::CachedPostRead;
    use crate::history::thread_windows::read::{Edge, Query, Slice};
    let owner = account(URL, ALICE);
    let team = "tttttttttttttttttttttttttt";
    for denied_team in [None, Some(team)] {
        let dir = tempfile::tempdir().unwrap();
        let mut view = AccountHistory::open(dir.path(), &owner)?;
        view.write(|tx| {
            tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)",[])?;
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",[team])?;
            tx.execute("INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,1)",params![CHANNEL,team])?;
            Ok(())
        })?;
        let batch = |root: &str, replies: &[(&str, i64)], next: Option<(&str, i64)>| {
            let source=serde_json::from_value(serde_json::json!({"kind":"thread","rootId":root,"page":{
                "collapsed":true,"direction":"up","limit":60,"next":next.map(|(id,t)|serde_json::json!({"id":id,"createAt":t}))}})).unwrap();
            let mut batch = page(source, &[(root, 100)]);
            batch.order.clear();
            for &(id, t) in replies {
                let PostChange::Save(mut post) = save(id, t) else {
                    unreachable!()
                };
                post.root_id = Some(root.into());
                batch.changes.push(PostChange::Save(post));
            }
            batch
        };
        let latest = |view: &mut AccountHistory, root: &str| {
            let q:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":root,"collapsedThreads":true,"position":{"kind":"latest"},"limit":10})).unwrap();
            q.read(view)
        };
        let up = view.begin_channel_load(CHANNEL)?;
        let down = view.begin_channel_load(CHANNEL)?;
        let half = |id, time, direction: &str, from| {
            let mut half = batch(A, &[(id, time)], None);
            half.source = serde_json::from_value(serde_json::json!({"kind":"thread","rootId":A,"page":{
                "collapsed":true,"direction":direction,"fromCreateAt":from,"limit":60,"next":null}})).unwrap();
            half
        };
        let earlier = half(B, 110, "up", 116);
        let later = half(C, 120, "down", 115);
        if denied_team.is_some() {
            view.commit_channel_window(down, &later)?;
            view.commit_channel_window(up, &earlier)?;
        } else {
            view.commit_channel_window(up, &earlier)?;
            view.commit_channel_window(down, &later)?;
        }
        let unread:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":{"kind":"unread","lastViewedAt":115},"limit":10})).unwrap();
        let Slice::Ready {
            replies,
            up: Edge::End,
            down: Edge::End,
            ..
        } = unread.read(&mut view)?
        else {
            panic!("expected both signed unread halves");
        };
        assert_eq!(
            replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            [B, C]
        );
        apply(&mut view, &batch(A, &[(D, 130), (C, 120), (B, 110)], None))?;
        apply(&mut view, &batch(E, &[], None))?;
        let q:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":{"kind":"unread","lastViewedAt":115},"limit":1})).unwrap();
        let Slice::Ready {
            up: Edge::Local { cursor },
            ..
        } = q.read(&mut view)?
        else {
            panic!("missing older local edge")
        };
        let q:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":{"kind":"before","cursor":cursor},"limit":1})).unwrap();
        let Slice::Ready { replies, .. } = q.read(&mut view)? else {
            panic!("invalid older cursor")
        };
        assert_eq!(replies[0].id, B);
        let mut denied = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[],
        );
        denied.first_inaccessible_post_time = Some(120);
        apply(&mut view, &denied)?;
        apply(&mut view, &batch(A, &[(D, 130)], Some((D, 130))))?;
        let Slice::Ready {
            replies,
            up: Edge::Remote { .. },
            ..
        } = latest(&mut view, A)?
        else {
            panic!("expected a fresh partial window")
        };
        assert_eq!(
            replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            [D]
        );
        assert!(matches!(latest(&mut view, E)?, Slice::Ready { .. }));
        let slow = view.begin_cached_post_observation(A.into())?;
        let newer = view.begin_cached_post_observation(E.into())?;
        view.observe_destination(newer, CHANNEL.into(), true, Some((team.into(), true)))?;
        assert!(matches!(
            view.observe_destination(
                slow,
                CHANNEL.into(),
                denied_team.is_some(),
                denied_team.map(|t| (t.into(), false))
            )?,
            CachedPostRead::Superseded
        ));
        assert!(matches!(latest(&mut view, E)?, Slice::Ready { .. }));
        let held = view.begin_channel_load(CHANNEL)?;
        let point = view.begin_cached_post_observation(A.into())?;
        view.observe_destination(
            point,
            CHANNEL.into(),
            denied_team.is_some(),
            denied_team.map(|t| (t.to_owned(), false)),
        )?;
        if denied_team.is_some() {
            view.commit_channel_window(held, &batch(E, &[(F, 110), (B, 105)], None))?;
            view.write(|tx| {
                tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",[team])?;
                Ok(())
            })?;
            let fresh=serde_json::from_value(serde_json::json!({"kind":"thread","rootId":E,"page":{"collapsed":true,"direction":"down","cursor":{"id":F,"createAt":110},"limit":60,"next":null}})).unwrap();
            let mut fresh_page = page(fresh, &[(E, 100)]);
            fresh_page.order.clear();
            apply(&mut view, &fresh_page)?;
            let Slice::Ready { replies, .. } = latest(&mut view, E)? else {
                panic!("expected a fresh window")
            };
            assert!(replies.is_empty());
            let left = view.begin_cached_post_observation(A.into())?;
            view.observe_destination(left, CHANNEL.into(), true, Some((team.into(), false)))?;
        }
        drop(view);
        let mut offline = AccountHistory::open(dir.path(), &owner)?;
        assert!(matches!(
            latest(&mut offline, E)?,
            Slice::Unavailable { .. }
        ));
        if denied_team.is_none() {
            let yes = offline.begin_cached_post_observation(E.into())?;
            offline.observe_destination(yes, CHANNEL.into(), true, Some((team.into(), true)))?;
            apply(&mut offline, &batch(E, &[(F, 130)], None))?;
            let Slice::Ready { replies, .. } = latest(&mut offline, E)? else {
                panic!("expected signed history after offline rejoin");
            };
            assert_eq!(replies.len(), 1);
            let held = offline.begin_channel_load(CHANNEL)?;
            let refusal = offline.begin_cached_post_observation(F.into())?;
            offline.archive_cached_post(refusal)?;
            let source = serde_json::from_value(serde_json::json!({
                "kind":"thread","rootId":E,"page":{"collapsed":true,"direction":"down",
                "cursor":{"id":F,"createAt":130},"limit":60,"next":null}
            }))
            .unwrap();
            let mut fresh_page = page(source, &[(E, 100)]);
            fresh_page.order.clear();
            offline.commit_channel_window(held, &fresh_page)?;
            let Slice::Ready {
                replies,
                up: Edge::Restricted,
                ..
            } = latest(&mut offline, E)?
            else {
                panic!("exposed a refused reply cursor");
            };
            assert!(replies.is_empty());
            drop(offline);
            let mut restarted = AccountHistory::open(dir.path(), &owner)?;
            for position in [
                serde_json::json!({"kind":"around","postId":F}),
                serde_json::json!({"kind":"before","cursor":{"id":F,"createAt":130}}),
                serde_json::json!({"kind":"after","cursor":{"id":F,"createAt":130}}),
            ] {
                let query:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":E,"collapsedThreads":true,"position":position,"limit":2})).unwrap();
                assert!(matches!(
                    query.read(&mut restarted)?,
                    Slice::Unavailable { .. }
                ));
            }
            offline = restarted;
        }
        let leave = offline.begin_cached_post_observation(A.into())?;
        let rejoin = offline.begin_cached_post_observation(E.into())?;
        offline.observe_destination(
            leave,
            CHANNEL.into(),
            denied_team.is_some(),
            denied_team.map(|t| (t.into(), false)),
        )?;
        assert!(matches!(
            offline.observe_destination(rejoin, CHANNEL.into(), true, Some((team.into(), true)))?,
            CachedPostRead::Uncached
        ));
    }
    Ok(())
}

#[test]
fn signed_team_proofs_and_rosters_agree_across_reordered_requests() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    let team = "tttttttttttttttttttttttttt";
    let teams =
        [
            serde_json::from_value(serde_json::json!({"id":team,"name":"dev","displayName":"Dev"}))
                .unwrap(),
        ];
    let initial = store.begin_team_directory_load()?;
    assert!(store.store_team_directory(initial, &teams, None)?);
    let held = store.begin_team_directory_load()?;
    let rejoined = store.begin_cached_post_observation(A.into())?;
    store.observe_destination(rejoined, CHANNEL.into(), true, Some((team.into(), true)))?;
    assert!(!store.store_team_directory(held, &[], None)?);
    drop(store);
    let mut store = AccountHistory::open(dir.path(), &owner)?;
    assert_eq!(store.read_team_directory()?.unwrap().teams, teams);
    let point = store.begin_cached_post_observation(A.into())?;
    let newer = store.begin_team_directory_load()?;
    assert!(store.store_team_directory(newer, &teams, None)?);
    assert!(matches!(
        store.observe_destination(point, CHANNEL.into(), true, Some((team.into(), true)))?,
        crate::history::CachedPostRead::Uncached
    ));
    Ok(())
}

#[test]
fn a_denied_shared_cursor_keeps_readable_thread_pages_apart_after_restart()
-> Result<(), HistoryError> {
    use crate::history::thread_windows::read::{Edge, Query, Slice};
    let dir = tempfile::tempdir().unwrap();
    let owner = account(URL, ALICE);
    let team = "tttttttttttttttttttttttttt";
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    db.write(|tx| {
        tx.execute(
            "INSERT INTO team_directory(owner,published) VALUES(1,1)",
            [],
        )?;
        tx.execute(
            "INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",
            [team],
        )?;
        tx.execute(
            "INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,1)",
            params![CHANNEL, team],
        )?;
        Ok(())
    })?;
    let make = |direction: &str, id: &str, created, anchored: bool| {
        let cursor = anchored.then(|| serde_json::json!({"id":C,"createAt":120}));
        let source=serde_json::from_value(serde_json::json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":direction,"cursor":cursor,"limit":60,"next":null}})).unwrap();
        let mut batch = page(source, &[(A, 100)]);
        batch.order.clear();
        let PostChange::Save(mut post) = save(id, created) else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        batch.changes.push(PostChange::Save(post));
        batch
    };
    apply(&mut db, &make("up", C, 120, false))?;
    let older = db.begin_channel_load(CHANNEL)?;
    let newer = db.begin_channel_load(CHANNEL)?;
    let refusal = db.begin_cached_post_observation(C.into())?;
    db.archive_cached_post(refusal)?;
    db.commit_channel_window(older, &make("up", B, 110, true))?;
    db.commit_channel_window(newer, &make("down", D, 130, true))?;
    drop(db);
    let mut db = AccountHistory::open(dir.path(), &owner)?;
    let query:Query=serde_json::from_value(serde_json::json!({"teamId":team,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":{"kind":"latest"},"limit":10})).unwrap();
    let Slice::Ready {
        replies,
        up: Edge::Restricted,
        ..
    } = query.read(&mut db)?
    else {
        panic!("expected a restricted bound")
    };
    assert_eq!(
        replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
        [D]
    );
    Ok(())
}

#[test]
fn team_denials_and_agreeing_sidebar_reads_keep_request_order() -> Result<(), HistoryError> {
    use crate::history::CachedPostRead;
    let dir = tempfile::tempdir().unwrap();
    let mut store = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let team = "tttttttttttttttttttttttttt";
    let teams =
        [
            serde_json::from_value(serde_json::json!({"id":team,"name":"dev","displayName":"Dev"}))
                .unwrap(),
        ];
    let initial = store.begin_team_directory_load()?;
    assert!(store.store_team_directory(initial, &teams, None)?);
    let held = store.begin_cached_post_observation(A.into())?;
    let newer = store.begin_cached_post_observation(B.into())?;
    let roster = store.begin_team_directory_load()?;
    store.observe_destination(newer, E.into(), true, Some((team.into(), false)))?;
    let departure = |store: &mut AccountHistory| {
        store.read(|tx| {
            tx.query_row(
                "SELECT observation FROM permalink_team_departure WHERE team_id=?1",
                [team],
                |row| row.get::<_, i64>(0),
            )
        })
    };
    let stamp = departure(&mut store)?;
    store.observe_destination(held, CHANNEL.into(), true, Some((team.into(), false)))?;
    assert_eq!(departure(&mut store)?, stamp);
    assert!(store.store_team_directory(roster, &teams, None)?);
    assert_eq!(store.read_team_directory()?.unwrap().teams, teams);

    let held = store.begin_cached_post_observation(C.into())?;
    store.write(|tx| {
        let sidebar = crate::history::posts::reserve_observation(tx)?;
        tx.execute(
            "INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,?3)",
            params![CHANNEL, team, sidebar],
        )?;
        Ok(())
    })?;
    assert!(matches!(
        store.observe_destination(held, CHANNEL.into(), true, Some((team.into(), true)))?,
        CachedPostRead::Uncached
    ));
    Ok(())
}

#[test]
fn a_new_body_revision_retires_a_later_requests_stale_sort_key() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut store = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let older = store.begin_channel_load(CHANNEL)?;
    let source=serde_json::from_value(serde_json::json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"up","limit":60,"next":null}})).unwrap();
    let mut snapshot = page(source, &[(A, 100)]);
    snapshot.order.clear();
    let reply = |time| {
        let PostChange::Save(mut post) = save(B, time) else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        PostChange::Save(post)
    };
    snapshot.changes.push(reply(110));
    apply(&mut store, &snapshot)?;
    let windows = |store: &mut AccountHistory| {
        store.read(|tx| {
            tx.query_row(
                "SELECT count(*) FROM thread_window WHERE root_id=?1",
                [A],
                |row| row.get::<_, i64>(0),
            )
        })
    };
    assert_eq!(windows(&mut store)?, 1);
    let mut changed = page(WindowSource::Since { since: 100 }, &[]);
    changed.changes.push(reply(130));
    changed.order.push(B.into());
    store.commit_channel_window(older, &changed)?;
    assert_eq!(windows(&mut store)?, 0);
    Ok(())
}

#[cfg(test)]
mod thread_evidence {
    use super::*;
    use crate::history::thread_windows::read::{Denial, Edge, Query, Slice};
    use serde_json::{Value, json};
    const TEAM: &str = "tttttttttttttttttttttttttt";

    fn setup(db: &mut AccountHistory) -> Result<(), HistoryError> {
        db.write(|tx| {
            tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)",[])?;
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,'dev','Dev')",[TEAM])?;
            tx.execute("INSERT INTO channel_team_observation(channel_id,team_id,observation) VALUES(?1,?2,1)",params![CHANNEL,TEAM])?;
            Ok(())
        })
    }

    fn read(db: &mut AccountHistory, position: Value, limit: u16) -> Result<Slice, HistoryError> {
        let q: Query = serde_json::from_value(json!({"teamId":TEAM,"channelId":CHANNEL,"rootId":A,"collapsedThreads":true,"position":position,"limit":limit})).unwrap();
        q.read(db)
    }

    fn signed_page(rows: &[(&str, i64)]) -> ChannelHistoryPage {
        let source = serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"up","limit":60,"next":null}})).unwrap();
        let mut batch = page(source, &[(A, 5)]);
        batch.order.clear();
        for &(id, time) in rows {
            let PostChange::Save(mut post) = save(id, time) else {
                unreachable!()
            };
            post.root_id = Some(A.into());
            batch.changes.push(PostChange::Save(post));
        }
        batch
    }

    #[test]
    fn offline_jump_keeps_the_newest_saved_intervals_forward_cursor() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        for (start, id, time) in [(700, C, 760), (100, B, 160)] {
            let mut segment = signed_page(&[(id, time)]);
            segment.source=serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{
               "collapsed":true,"direction":"down","fromCreateAt":start,"limit":1,"next":{"id":id,"createAt":time}}})).unwrap();
            apply(&mut db, &segment)?;
        }
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 60)?,
            Slice::Missing
        ));
        let saved = json!({"kind":"latest","includeOpen":true});
        let Slice::Ready { replies, down, .. } = read(&mut db, saved.clone(), 60)? else {
            panic!("missing saved interval")
        };
        assert_eq!(
            replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            [C]
        );
        assert!(matches!(down,Edge::Remote{cursor} if cursor.id==C && cursor.create_at==760));
        let denial = db.begin_cached_post_observation(C.into())?;
        db.archive_cached_post(denial)?;
        let Slice::Ready { replies, .. } = read(&mut db, saved, 60)? else {
            panic!("older readable interval lost")
        };
        assert_eq!(
            replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            [B]
        );
        Ok(())
    }

    #[test]
    fn a_reopened_unfollowed_thread_supplies_its_own_upgrade_baseline() -> Result<(), HistoryError>
    {
        use crate::history::sync::OLDEST_THREAD_MEMBER;
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        drop(db);
        AccountHistory::open(dir.path(), &owner)?.read(|tx| {
            let since: Option<i64> =
                tx.query_row(OLDEST_THREAD_MEMBER, params![CHANNEL, A, true], |r| {
                    r.get(0)
                })?;
            assert_eq!(since, Some(5));
            let other: Option<i64> = tx.query_row(
                OLDEST_THREAD_MEMBER,
                params![CHANNEL, "zzzzzzzzzzzzzzzzzzzzzzzzzz", true],
                |r| r.get(0),
            )?;
            assert_eq!(other, None);
            let plan = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {OLDEST_THREAD_MEMBER}"))?
                .query_map(params![CHANNEL, A, true], |r| r.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(
                plan.contains("SEARCH thread_window") && plan.contains("SEARCH history_post"),
                "{plan}"
            );
            Ok(())
        })
    }

    fn populate_channel(tx: &rusqlite::Transaction<'_>) -> rusqlite::Result<()> {
        tx.execute("WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<20000)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,root_id)
            SELECT printf('%026d',i),?1,?2,i,i,0,'','unrelated','',0,
                CASE WHEN i%2=0 THEN printf('%026d',i-1) END FROM n",
            params![CHANNEL, ALICE],
        )?;
        Ok(())
    }

    #[test]
    fn short_thread_recovery_is_bounded_in_a_large_channel() -> Result<(), HistoryError> {
        use crate::history::sync::THREAD_BODIES;
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(B, 10)]))?;
        db.write(|tx| {
            populate_channel(tx)?;
            for analyze in [false, true] {
                if analyze {
                    tx.execute_batch("ANALYZE")?;
                }
                let plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {THREAD_BODIES}"))?
                    .query_map(params![CHANNEL, "", A], |r| r.get::<_, String>(3))?
                    .collect::<Result<Vec<_>, _>>()?
                    .join(" ");
                assert!(
                    plan.contains("history_post_replies") && !plan.contains("TEMP B-TREE"),
                    "{plan}"
                );
                let mut query = tx.prepare(THREAD_BODIES)?;
                let rows = query.query_map(params![CHANNEL, "", A], |r| r.get::<_, String>(0))?
                    .collect::<Result<Vec<_>, _>>()?;
                assert_eq!(rows, [A, B]);
                let steps = query.get_status(rusqlite::StatementStatus::VmStep);
                assert!(steps < 1000, "{steps} instructions: {plan}");
            }
            tx.execute(
                "UPDATE history_post SET root_id=?1 WHERE create_at<=61 AND id<?1 AND channel_id=?2",
                params![A, CHANNEL],
            )?;
            tx.execute(
                "UPDATE history_body_access SET denied_at=confirmed_at WHERE post_id=?1 AND channel_id=?2",
                params![B, CHANNEL],
            )?;
            let mut query = tx.prepare(THREAD_BODIES)?;
            let mut page = |channel: &str, after: &str| {
                query.query_map(params![channel, after, A], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            };
            let first = page(CHANNEL, "")?;
            assert_eq!(first.len(), 60);
            assert_eq!(page(CHANNEL, &first[59])?, [format!("{:026}", 61), A.to_owned()]);
            assert!(page(CHANNEL, A)?.is_empty());
            assert!(page(BOB, "")?.is_empty());
            Ok(())
        })
    }

    #[test]
    fn delayed_thread_cutoff_keeps_a_withheld_reply_that_changed_parent() -> Result<(), HistoryError>
    {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(B, 10)]))?;
        let denial = db.begin_channel_load(CHANNEL)?;
        apply(&mut db, &page(WindowSource::Latest, &[(A, 5)]))?;
        let mut focused = page(
            WindowSource::Focused {
                post_id: D.into(),
                thread_root_id: Some(A.into()),
                thread_cutoff: 5,
            },
            &[(D, 20), (B, 10), (C, 6)],
        );
        if let PostChange::Save(target) = &mut focused.changes[0] {
            target.root_id = Some(A.into());
        }
        if let PostChange::Save(moved) = &mut focused.changes[1] {
            moved.root_id = Some(C.into());
            moved.update_at = 30;
        }
        let receipt = db.commit_channel_window(denial, &focused)?;
        assert_eq!(receipt.window, PageWrite::Superseded);
        assert!(db.read_post(A)?.is_some());
        assert!(db.read_post(B)?.is_none());
        let parent = db.read(|tx| {
            tx.query_row("SELECT root_id FROM history_post WHERE id=?1", [B], |r| {
                r.get::<_, String>(0)
            })
        })?;
        assert_eq!(parent, C);
        assert_eq!(receipt.withheld, [B]);
        Ok(())
    }

    #[test]
    fn thread_cutoff_work_depends_on_the_thread_not_the_channel() -> Result<(), HistoryError> {
        use crate::history::{
            posts::{THREAD_CANDIDATES, WITHHELD_THREAD},
            read_access::{EARLIEST_THREAD, HIDE_THREAD, HIDE_THREAD_POINT},
        };
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(B, 10)]))?;
        db.write(|tx| {
            populate_channel(tx)?;
            tx.execute(
                "INSERT INTO signed_post_access(channel_id,post_id,created,observation)
                 SELECT channel_id,id,create_at,1 FROM history_post WHERE id<?1",
                [A],
            )?;
            for analyze in [false, true] {
                if analyze {
                    tx.execute_batch("ANALYZE")?;
                }
                tx.execute_batch("SAVEPOINT cutoff")?;
                let mut candidates = String::new();
                for sql in [
                    EARLIEST_THREAD,
                    THREAD_CANDIDATES,
                    HIDE_THREAD,
                    HIDE_THREAD_POINT,
                    WITHHELD_THREAD,
                ] {
                    let mut stmt = tx.prepare(sql)?;
                    let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                    let mut details = plan.raw_query();
                    let mut steps = Vec::new();
                    while let Some(row) = details.next()? {
                        steps.push(row.get::<_, String>(3)?);
                    }
                    if sql == EARLIEST_THREAD {
                        let time: Option<i64> =
                            stmt.query_row(params![CHANNEL, 0, 5, A], |r| r.get(0))?;
                        assert_eq!(time, Some(5));
                    } else if sql == THREAD_CANDIDATES {
                        candidates = stmt.query_row(params![CHANNEL, A], |r| r.get(0))?;
                    } else if sql == WITHHELD_THREAD {
                        let ids = stmt
                            .query_map(params![candidates, 500], |r| r.get::<_, String>(0))?
                            .collect::<Result<Vec<_>, _>>()?;
                        assert_eq!(ids, [A, B]);
                    } else {
                        stmt.execute(params![CHANNEL, A, 5, 500])?;
                    }
                    let count = stmt.get_status(rusqlite::StatementStatus::VmStep);
                    assert!(count < 2000, "{count} instructions: {steps:?}");
                }
                tx.execute_batch("ROLLBACK TO cutoff; RELEASE cutoff")?;
            }
            Ok(())
        })
    }

    #[test]
    fn capped_recovery_checks_a_reply_after_its_thread_membership_disappears()
    -> Result<(), HistoryError> {
        use crate::history::sync::{CHANNEL_BODIES, THREAD_BODIES};
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        apply(&mut db, &signed_page(&[(C, 30)]))?;
        assert!(db.read_post(B)?.is_some());
        db.read(|tx| {
            assert_eq!(
                tx.query_row(
                    "SELECT count(*) FROM thread_window_member WHERE post_id=?1",
                    [B],
                    |r| r.get::<_, i64>(0)
                )?,
                0
            );
            let ids = tx
                .prepare(THREAD_BODIES)?
                .query_map(params![CHANNEL, "", A], |r| r.get(0))?
                .collect::<rusqlite::Result<Vec<String>>>()?;
            assert!(ids.iter().any(|id| id == B));
            let bodies = tx
                .prepare(CHANNEL_BODIES)?
                .query_map(params![CHANNEL, ""], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert!(bodies.contains(&(A.into(), false)));
            assert!(bodies.contains(&(B.into(), true)));
            let steps = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {CHANNEL_BODIES}"))?
                .query_map(params![CHANNEL, ""], |r| r.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(
                steps.contains("history_post_by_channel") && !steps.contains("TEMP B-TREE"),
                "{steps}"
            );
            Ok(())
        })?;
        let denial = db.begin_channel_load(CHANNEL)?;
        db.apply_channel_events(denial, vec![], vec![B.into()], &[])?;
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        assert!(db.read_post(B)?.is_none());
        assert!(
            db.read_post_for_team(B, Some(CHANNEL), Some("dev"))?
                .is_none()
        );
        let reply = read(&mut db, json!({"kind":"around","postId":B}), 10)?;
        assert!(matches!(reply, Slice::Unavailable { .. }));
        Ok(())
    }

    #[test]
    fn confirmed_api_deletions_order_pending_links_and_survive_offline_reads()
    -> Result<(), HistoryError> {
        use crate::history::{CachedPostRead, PublishedPostTarget, PublishedPostWrite};
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        let target = |id: &str, root: Option<&str>| PublishedPostTarget {
            id: id.into(),
            channel_id: CHANNEL.into(),
            user_id: ALICE.into(),
            root_id: root.map(str::to_owned),
        };
        let remove = |id: &str| PostChange::Remove {
            id: id.into(),
            channel_id: CHANNEL.into(),
        };
        let delete_reply = db.begin_published_post_change(target(B, Some(A)))?;
        assert!(matches!(
            db.store_published_post_change(&delete_reply, &remove(B))?,
            PublishedPostWrite::Removed { .. }
        ));
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":B}), 3)?,
            Slice::Unavailable {
                reason: Denial::Reply
            }
        ));
        for (kind, expected) in [("before", vec![]), ("after", vec![C])] {
            let Slice::Ready { replies, .. } = read(
                &mut db,
                json!({"kind":kind,"cursor":{"id":B,"createAt":10}}),
                3,
            )?
            else {
                panic!("missing {kind}")
            };
            assert_eq!(
                replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
                expected
            );
        }
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":D}), 3)?,
            Slice::Missing
        ));
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":C}), 3)?,
            Slice::Ready { .. }
        ));
        let delete_root = db.begin_published_post_change(target(A, None))?;
        let pending_root = db.begin_cached_post_observation(A.into())?;
        let pending_reply = db.begin_cached_post_observation(C.into())?;
        let other = db.begin_cached_post_observation(E.into())?;
        assert!(matches!(
            db.store_published_post_change(&delete_root, &remove(A))?,
            PublishedPostWrite::Removed { .. }
        ));
        for pending in [pending_root, pending_reply] {
            assert!(matches!(
                db.observe_destination(pending, CHANNEL.into(), true, Some((TEAM.into(), true)))?,
                CachedPostRead::Superseded
            ));
        }
        assert!(matches!(
            db.observe_destination(other, CHANNEL.into(), true, Some((TEAM.into(), true)))?,
            CachedPostRead::Uncached
        ));
        Ok(())
    }

    #[test]
    fn archived_unknown_root_survives_restart_and_a_new_confirmation_reopens_it()
    -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        let mut cutoff = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[],
        );
        cutoff.first_inaccessible_post_time = Some(25);
        apply(&mut db, &cutoff)?;
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Unavailable {
                reason: Denial::Root
            }
        ));
        apply(&mut db, &signed_page(&[(C, 30)]))?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Ready { .. }
        ));
        Ok(())
    }

    #[test]
    fn signed_root_deletion_survives_reopen_but_cannot_override_access() -> Result<(), HistoryError>
    {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(B, 10)]))?;
        let old_read = db.begin_cached_post_observation(A.into())?;
        let deletion = [(CHANNEL.to_owned(), A.to_owned(), true)];
        db.revoke_deleted_bodies(&deletion)?;
        db.archive_cached_post(old_read)?;
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":B}), 1)?,
            Slice::Unavailable {
                reason: Denial::Deleted
            }
        ));
        let newer = db.begin_cached_post_observation(A.into())?;
        db.archive_cached_post(newer)?;
        db.revoke_deleted_bodies(&deletion)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Unavailable {
                reason: Denial::Root
            }
        ));
        db.set_permalink_membership(CHANNEL, false)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Unavailable {
                reason: Denial::Channel
            }
        ));
        db.remove_departed_team(TEAM)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Unavailable {
                reason: Denial::Team
            }
        ));
        Ok(())
    }

    #[test]
    fn a_deleted_page_edge_resumes_from_its_sort_key_across_a_saved_gap() -> Result<(), HistoryError>
    {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        let key = json!({"id":C,"createAt":10});
        let mut tail = signed_page(&[(D, 10), (C, 10)]);
        tail.source = serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"up","limit":2,"next":key}})).unwrap();
        apply(&mut db, &tail)?;
        db.revoke_deleted_bodies(&[(CHANNEL.into(), C.into(), false)])?;
        let mut removal = page(WindowSource::Since { since: 9 }, &[]);
        removal.changes.push(PostChange::Remove {
            id: C.into(),
            channel_id: CHANNEL.into(),
        });
        apply(&mut db, &removal)?;
        let Slice::Ready { replies, up, .. } =
            read(&mut db, json!({"kind":"before","cursor":key}), 60)?
        else {
            panic!("lost terminal position")
        };
        assert!(replies.is_empty());
        assert!(matches!(up,Edge::Remote{cursor} if cursor.id == C && cursor.create_at == 10));
        let mut older = signed_page(&[(B, 10)]);
        older.source=serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"up","limit":60,"cursor":key,"next":null}})).unwrap();
        apply(&mut db, &older)?;
        let Slice::Ready {
            replies,
            up: Edge::End,
            down: Edge::End,
            ..
        } = read(&mut db, json!({"kind":"latest"}), 60)?
        else {
            panic!("gap still open")
        };
        assert_eq!(
            replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            [B, D]
        );
        Ok(())
    }

    #[test]
    fn deleted_position_uses_the_last_body_confirmation_for_cutoffs() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        let signed = signed_page(&[(D, 10), (C, 10), (B, 10)]);
        apply(&mut db, &signed)?;
        let mut cutoff = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[],
        );
        cutoff.first_inaccessible_post_time = Some(15);
        apply(&mut db, &cutoff)?;
        apply(&mut db, &signed)?;
        let mut removal = page(WindowSource::Since { since: 9 }, &[]);
        removal.changes.push(PostChange::Remove {
            id: C.into(),
            channel_id: CHANNEL.into(),
        });
        apply(&mut db, &removal)?;
        for (side, id) in [("before", B), ("after", D)] {
            let Slice::Ready { replies, .. } = read(
                &mut db,
                json!({"kind":side,"cursor":{"id":C,"createAt":10}}),
                60,
            )?
            else {
                panic!("previously restored {side} was lost")
            };
            assert_eq!(
                replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
                [id]
            );
        }
        apply(&mut db, &cutoff)?;
        assert!(matches!(
            read(
                &mut db,
                json!({"kind":"before","cursor":{"id":C,"createAt":10}}),
                60
            )?,
            Slice::Unavailable { .. }
        ));
        Ok(())
    }

    #[test]
    fn deleted_cursor_reads_its_saved_interval_by_exact_order_after_reopen()
    -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(D, 10), (C, 10), (B, 10)]))?;
        let mut removal = page(WindowSource::Since { since: 9 }, &[]);
        removal.changes.push(PostChange::Remove {
            id: C.into(),
            channel_id: CHANNEL.into(),
        });
        apply(&mut db, &removal)?;
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        let at = |kind: &str| json!({"kind":kind,"cursor":{"id":C,"createAt":10}});
        for (kind, expected) in [
            ("before", vec![B]),
            ("after", vec![D]),
            ("aroundCursor", vec![B, D]),
        ] {
            let Slice::Ready { replies, .. } = read(&mut db, at(kind), 60)? else {
                panic!("missing {kind}");
            };
            assert_eq!(
                replies.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
                expected
            );
        }
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":C}), 60)?,
            Slice::Unavailable {
                reason: Denial::Reply
            }
        ));
        let observation = db.begin_cached_post_observation(C.into())?;
        db.archive_cached_post(observation)?;
        for kind in ["before", "after", "aroundCursor"] {
            assert!(matches!(
                read(&mut db, at(kind), 60)?,
                Slice::Unavailable {
                    reason: Denial::Reply
                }
            ));
        }
        Ok(())
    }

    #[test]
    fn a_deleted_reply_cannot_authorize_a_deleted_root_and_a_cutoff_still_applies()
    -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(B, 10)]))?;
        db.revoke_deleted_bodies(&[(CHANNEL.into(), B.into(), false)])?;
        assert!(matches!(
            read(&mut db, json!({"kind":"around","postId":B}), 1)?,
            Slice::Unavailable {
                reason: Denial::Reply
            }
        ));
        let mut cutoff = page(
            WindowSource::Thread {
                root_id: A.into(),
                page: None,
            },
            &[],
        );
        cutoff.first_inaccessible_post_time = Some(25);
        apply(&mut db, &cutoff)?;
        db.revoke_deleted_bodies(&[(CHANNEL.into(), A.into(), true)])?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 1)?,
            Slice::Unavailable {
                reason: Denial::Root
            }
        ));
        Ok(())
    }

    #[test]
    fn one_unread_slot_skips_a_denied_side_without_crossing_it() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        let denial = db.begin_cached_post_observation(C.into())?;
        db.archive_cached_post(denial)?;
        let Slice::Ready {
            replies, up, down, ..
        } = read(&mut db, json!({"kind":"unread","lastViewedAt":20}), 1)?
        else {
            panic!("missing readable half")
        };
        assert_eq!(
            replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            [B]
        );
        assert!(matches!(up, Edge::End));
        assert!(matches!(down, Edge::Restricted));
        Ok(())
    }

    #[test]
    fn a_new_out_of_window_reply_withdraws_the_end_until_covered() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let owner = account(URL, ALICE);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        setup(&mut db)?;
        let initial = signed_page(&[(B, 10)]);
        apply(&mut db, &initial)?;
        let held = db.begin_channel_load(CHANNEL)?;
        let mut change = page(WindowSource::Since { since: 9 }, &[(C, 30)]);
        let PostChange::Save(post) = &mut change.changes[0] else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        apply(&mut db, &change)?;
        db.commit_channel_window(held, &initial)?;
        drop(db);
        let mut db = AccountHistory::open(dir.path(), &owner)?;
        let Slice::Ready { replies, down, .. } = read(&mut db, json!({"kind":"latest"}), 3)? else {
            panic!("old window lost")
        };
        assert_eq!(replies.len(), 1);
        assert!(matches!(down, Edge::PendingTail { cursor: Some(ref cursor) } if cursor.id == B));
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 3)?,
            Slice::Ready {
                down: Edge::End,
                ..
            }
        ));
        Ok(())
    }
    #[test]
    fn first_reply_after_an_empty_thread_needs_a_tail_check() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        apply(&mut db, &signed_page(&[]))?;
        let mut change = page(WindowSource::Since { since: 9 }, &[(C, 30)]);
        let PostChange::Save(post) = &mut change.changes[0] else {
            unreachable!()
        };
        post.root_id = Some(A.into());
        apply(&mut db, &change)?;
        assert!(matches!(
            read(&mut db, json!({"kind":"latest"}), 3)?,
            Slice::Ready {
                down: Edge::PendingTail { cursor: None },
                ..
            }
        ));
        apply(&mut db, &signed_page(&[(C, 30)]))?;
        assert!(
            matches!(read(&mut db,json!({"kind":"latest"}),3)?, Slice::Ready { down:Edge::End,replies,.. } if replies.len()==1)
        );
        Ok(())
    }
    #[test]
    fn leaving_one_team_keeps_a_shared_direct_thread_window() -> Result<(), HistoryError> {
        let dir = tempfile::tempdir().unwrap();
        let mut db = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
        setup(&mut db)?;
        let other = "oooooooooooooooooooooooooo";
        db.write(|tx| {
            tx.execute("UPDATE channel_team_observation SET team_id=NULL WHERE channel_id=?1",[CHANNEL])?;
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(1,?1,'other','Other')",[other])?;
            for team in [TEAM,other] {
                tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",[team])?;
                tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted) VALUES(?1,0,?2,'D','direct','Direct','','',0,0)",params![team,CHANNEL])?;
            }
            Ok(())
        })?;
        apply(&mut db, &signed_page(&[(C, 30), (B, 10)]))?;
        db.remove_departed_team(other)?;
        let mut tail = signed_page(&[(D, 40)]);
        tail.source=serde_json::from_value(json!({"kind":"thread","rootId":A,"page":{"collapsed":true,"direction":"down","cursor":{"id":C,"createAt":30},"limit":60,"next":null}})).unwrap();
        apply(&mut db, &tail)?;
        let Slice::Ready { replies, .. } = read(&mut db, json!({"kind":"latest"}), 5)? else {
            panic!("missing direct discussion")
        };
        assert_eq!(
            replies.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            [B, C, D]
        );
        Ok(())
    }
}

#[test]
fn destination_completion_is_scoped_to_its_target_root_and_membership() -> Result<(), HistoryError>
{
    use crate::history::CachedPostRead;
    let dir = tempfile::tempdir().unwrap();
    let mut store = AccountHistory::open(dir.path(), &account(URL, ALICE))?;
    let unseen_reply = store.begin_cached_post_observation(C.into())?;
    let mut initial = page(WindowSource::Latest, &[(C, 30), (B, 20), (A, 10)]);
    if let PostChange::Save(reply) = &mut initial.changes[0] {
        reply.root_id = Some(B.into());
    }
    apply(&mut store, &initial)?;
    let survivor = store.begin_cached_post_observation(A.into())?;
    let root = store.begin_cached_post_observation(B.into())?;
    let reply = store.begin_cached_post_observation(C.into())?;
    let mut change = page(WindowSource::Since { since: 1 }, &[]);
    change.order.push(B.into());
    change.changes.push(PostChange::Remove {
        id: B.into(),
        channel_id: CHANNEL.into(),
    });
    apply(&mut store, &change)?;
    assert!(matches!(
        store.observe_destination(survivor, CHANNEL.into(), true, None)?,
        CachedPostRead::Uncached
    ));
    for pending in [root, reply, unseen_reply] {
        assert!(matches!(
            store.observe_destination(pending, CHANNEL.into(), true, None)?,
            CachedPostRead::Superseded
        ));
    }
    let pending = store.begin_cached_post_observation(A.into())?;
    store.set_permalink_membership(CHANNEL, false)?;
    assert!(matches!(
        store.observe_destination(pending, CHANNEL.into(), true, None)?,
        CachedPostRead::Superseded
    ));
    Ok(())
}
