use super::{
    ALICE, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, CachedPostRead, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite,
    PostChange, PostObservation,
    posts::{QUOTE_DELETED, QUOTE_PARENT_REVOKED, READ, VISIBLE_CHANGE},
    schema::{MIGRATIONS, Migration},
    windows::read::LATEST,
};
use rusqlite::params;
use serde_json::{Value, json};

const BASE: &str = "https://history.example.test/cards";
const REPLY: &str = "pppppppppppppppppppppppppp";
const TEAM: &str = "tttttttttttttttttttttttttt";

fn card(title: &str) -> Value {
    json!([{
        "title": title,
        "text": "**Build passed**",
        "fields": [{"title":"Target", "value":"Android", "short":true}],
        "image":{"url":"https://images.example.test/build.png", "metadata":{"width":4,"height":3,"frameCount":0}}
    }])
}

fn post(id: &str, parent: Option<&str>, version: i64, cards: Value) -> Value {
    json!({
        "kind":"save", "id":id,"channelId":CHANNEL,"userId":ALICE,"rootId":parent,
        "createAt":version,"updateAt":version,"editAt":0,"type":"","message":"",
        "hashtags":"","isPinned":false,"cards":cards
    })
}

fn root(version: i64, cards: Value) -> PostChange {
    serde_json::from_value(post(ROOT, None, version, cards)).unwrap()
}

fn point(version: i64, cards: Value) -> PostObservation {
    serde_json::from_value(
        json!({"channelId":CHANNEL,"createAt":version,"updateAt":version,"cards":cards}),
    )
    .unwrap()
}

fn get(view: &mut AccountHistory, id: &str) -> Option<Value> {
    let row = view.read_post(id).unwrap()?;
    serde_json::to_value(row).unwrap().get("cards").cloned()
}

#[test]
fn first_get_reads_cards_from_a_post_that_arrived_during_the_request() -> Result<(), HistoryError> {
    for (point_version, current_cards) in [(20, card("thread")), (30, json!([]))] {
        let temp = tempfile::tempdir().unwrap();
        let account = account(BASE, ALICE);
        let mut point_reader = AccountHistory::open(temp.path(), &account)?;
        let mut thread_reader = AccountHistory::open(temp.path(), &account)?;
        let uncached = point_reader.begin_cached_post_observation(ROOT.into())?;
        assert_eq!(
            point_reader.observe_cached_post(uncached, point(20, card("only REST")))?,
            CachedPostRead::Uncached
        );
        assert!(point_reader.read_post(ROOT)?.is_none());
        let first = point_reader.begin_cached_post_observation(ROOT.into())?;
        let page: ChannelHistoryPage = serde_json::from_value(json!({
            "source":{"kind":"thread","rootId":ROOT}, "channelId":CHANNEL, "collapsedThreads":false,
            "order":[], "changes":[post(ROOT, None, 30, current_cards.clone())]
        }))
        .unwrap();
        let load = thread_reader.begin_channel_load(CHANNEL)?;
        assert!(matches!(
            thread_reader.apply_channel_window(load, &page)?,
            PageWrite::Thread { .. }
        ));
        let result = point_reader.observe_cached_post(first, point(point_version, card("old")))?;
        assert!(matches!(
            result,
            CachedPostRead::Cached { changed: false, .. }
        ));
        assert_eq!(
            serde_json::to_value(result).unwrap()["cards"]["cards"],
            current_cards
        );
        assert_eq!(get(&mut point_reader, ROOT), Some(current_cards));
    }
    Ok(())
}

#[test]
fn late_get_distinguishes_a_missing_post_from_a_channel_invalidation() -> Result<(), HistoryError> {
    for created in [false, true] {
        let temp = tempfile::tempdir().unwrap();
        let account = account(BASE, ALICE);
        let mut view = AccountHistory::open(temp.path(), &account)?;
        let first = view.begin_cached_post_observation(ROOT.into())?;
        if created {
            let load = view.begin_channel_load(CHANNEL)?;
            view.apply_channel_page(load, &[root(30, card("through thread"))])?;
        }
        let load = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(
            load,
            &[PostChange::Remove {
                id: ROOT.into(),
                channel_id: CHANNEL.into(),
            }],
        )?;
        assert_eq!(
            view.observe_cached_post(first, point(20, card("old")))?,
            CachedPostRead::Superseded
        );
        assert!(view.read_post(ROOT)?.is_none());

        let unknown = view.begin_cached_post_observation(ROOT.into())?;
        let load = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(
            load,
            &[PostChange::Remove {
                id: REPLY.into(),
                channel_id: CHANNEL.into(),
            }],
        )?;
        assert_eq!(
            view.observe_cached_post(unknown, point(20, card("unrelated")))?,
            CachedPostRead::Superseded
        );
        let retry = view.begin_cached_post_observation(ROOT.into())?;
        assert_eq!(
            view.observe_cached_post(retry, point(20, card("fresh")))?,
            CachedPostRead::Uncached
        );

        let load = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(load, &[root(30, card("available"))])?;
        let known = view.begin_cached_post_observation(ROOT.into())?;
        let load = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(
            load,
            &[PostChange::Remove {
                id: REPLY.into(),
                channel_id: CHANNEL.into(),
            }],
        )?;
        assert_eq!(
            view.observe_cached_post(known, point(30, card("available")))?,
            CachedPostRead::Superseded
        );
        assert_eq!(get(&mut view, ROOT), Some(card("available")));
    }
    Ok(())
}

#[test]
fn an_unknown_anchor_respects_departure_and_owner_replacement() -> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    view.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change(channel_id,team_id) VALUES(?1,?2)",
            [CHANNEL, TEAM],
        )
    })?;
    let departed = view.begin_cached_post_observation(ROOT.into())?;
    let leave = view
        .begin_channel_membership_update(TEAM, CHANNEL)?
        .unwrap();
    assert!(view.finish_channel_membership_update(&leave, false)?);
    assert_eq!(
        view.observe_cached_post(departed, point(20, card("forbidden")))?,
        CachedPostRead::Unavailable
    );
    let retired = view.begin_cached_post_observation(ROOT.into())?;
    HistoryDatabase::purge_account(temp.path(), &identity)?;
    let mut current = AccountHistory::open(temp.path(), &identity)?;
    assert_eq!(
        current.observe_cached_post(retired, point(20, card("retired"))),
        Err(HistoryError::StaleOwner)
    );
    Ok(())
}

#[test]
fn ordered_cards_survive_partial_reads_and_accept_explicit_clearance() -> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let account = account(BASE, ALICE);
    let mut first = AccountHistory::open(temp.path(), &account)?;
    let mut second = AccountHistory::open(temp.path(), &account)?;

    let earlier = first.begin_channel_load(CHANNEL)?;
    let later = second.begin_channel_load(CHANNEL)?;
    second.apply_channel_page(later, &[root(20, card("latest"))])?;
    first.apply_channel_page(earlier, &[root(20, card("late older dispatch"))])?;
    assert_eq!(get(&mut first, ROOT), Some(card("latest")));

    let newer = second.begin_channel_load(CHANNEL)?;
    let partial = first.begin_channel_load(CHANNEL)?;
    first.apply_channel_page(partial, &[root(30, Value::Null)])?;
    assert_eq!(get(&mut first, ROOT), Some(card("latest")));
    second.apply_channel_page(newer, &[root(30, card("replacement"))])?;
    assert_eq!(get(&mut second, ROOT), Some(card("replacement")));

    let delayed = first.begin_channel_load(CHANNEL)?;
    let direct = second.begin_cached_post_observation(ROOT.into())?;
    assert!(matches!(
        second.observe_cached_post(direct, point(40, card("direct")))?,
        CachedPostRead::Cached { changed: true, .. }
    ));
    assert_eq!(second.read_post(ROOT)?.unwrap().update_at, 30);
    let unknown = first.begin_channel_load(CHANNEL)?;
    first.apply_channel_page(unknown, &[root(35, Value::Null)])?;
    first.apply_channel_page(delayed, &[root(35, card("older than direct"))])?;
    assert_eq!(get(&mut first, ROOT), Some(card("direct")));

    let latest_text = first.begin_channel_load(CHANNEL)?;
    first.apply_channel_page(latest_text, &[root(50, Value::Null)])?;
    let stale_direct = second.begin_cached_post_observation(ROOT.into())?;
    let stale = second.observe_cached_post(stale_direct, point(45, card("older than text")))?;
    assert!(matches!(
        stale,
        CachedPostRead::Cached { changed: false, .. }
    ));
    assert_eq!(
        serde_json::to_value(stale).unwrap()["cards"]["cards"],
        card("direct")
    );
    assert_eq!(get(&mut first, ROOT), Some(card("direct")));
    let obsolete = first.begin_channel_load(CHANNEL)?;
    let clear = second.begin_cached_post_observation(ROOT.into())?;
    assert!(matches!(
        second.observe_cached_post(clear, point(50, json!([])))?,
        CachedPostRead::Cached { changed: true, .. }
    ));
    first.apply_channel_page(obsolete, &[root(50, card("older dispatch"))])?;
    let late_thread: ChannelHistoryPage = serde_json::from_value(json!({
        "source":{"kind":"thread","rootId":ROOT}, "channelId":CHANNEL, "collapsedThreads":false, "order":[],
        "changes":[post(ROOT,None,50,card("old thread")),post(REPLY,Some(ROOT),50,card("reply"))]
    })).unwrap();
    let stale = first.begin_channel_load(CHANNEL)?;
    let clear = second.begin_cached_post_observation(ROOT.into())?;
    second.observe_cached_post(clear, point(50, json!([])))?;
    let response = first.apply_channel_window(stale, &late_thread)?;
    let response = serde_json::to_value(response).unwrap();
    assert_eq!(response["kind"], "thread");
    assert_eq!(response["cards"][0]["cards"], json!([]));
    assert_eq!(response["cards"][1]["cards"], card("reply"));
    drop(first);
    drop(second);
    let mut reopened = AccountHistory::open(temp.path(), &account)?;
    assert_eq!(get(&mut reopened, ROOT), Some(json!([])));
    Ok(())
}

#[test]
fn thread_membership_stays_out_of_windows_and_invalid_cards_roll_back() -> Result<(), HistoryError>
{
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let latest: ChannelHistoryPage = serde_json::from_value(json!({
        "source":{"kind":"latest"}, "channelId":CHANNEL, "collapsedThreads":false, "order":[ROOT],
        "changes":[post(ROOT, None, 10, card("original"))]
    }))
    .unwrap();
    let load = view.begin_channel_load(CHANNEL)?;
    let published = view.apply_channel_window(load, &latest)?;
    assert_eq!(
        serde_json::to_string(&published).unwrap(),
        r#"{"kind":"applied"}"#
    );
    let thread = |reply_cards| {
        serde_json::from_value::<ChannelHistoryPage>(json!({
            "source":{"kind":"thread","rootId":ROOT}, "channelId":CHANNEL, "collapsedThreads":false,
            "order":[],
            "changes":[post(ROOT,None,10,card("thread root")),post(REPLY,Some(ROOT),20,reply_cards)]
        }))
        .unwrap()
    };
    let invalid = json!([{"fields":[], "image":{"url":"https://image.example.test/x","metadata":{"width":0,"height":1}}}]);
    let load = view.begin_channel_load(CHANNEL)?;
    assert_eq!(
        view.apply_channel_window(load, &thread(invalid)),
        Err(HistoryError::InvalidPost)
    );
    assert_eq!(get(&mut view, ROOT), Some(card("original")));
    assert!(view.read_post(REPLY)?.is_none());

    let load = view.begin_channel_load(CHANNEL)?;
    let mut page = post(REPLY, Some(ROOT), 20, card("reply"));
    page["message"] = json!("versioned message ".repeat(8192));
    let mut thread_page = thread(card("reply"));
    thread_page.changes[1] = serde_json::from_value(page).unwrap();
    let published = view.apply_channel_window(load, &thread_page)?;
    assert!(serde_json::to_string(&published).unwrap().len() < 1000);
    let latest = view.read_latest_window(CHANNEL, false, 60)?.unwrap();
    assert_eq!(
        latest
            .posts
            .iter()
            .map(|post| post.id.as_str())
            .collect::<Vec<_>>(),
        [ROOT]
    );
    assert_eq!(get(&mut view, ROOT), Some(card("thread root")));
    assert_eq!(get(&mut view, REPLY), Some(card("reply")));
    let stale_thread = view.begin_channel_load(CHANNEL)?;
    let stale_point = view.begin_cached_post_observation(ROOT.into())?;
    let delete = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        delete,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert_eq!(
        view.apply_channel_window(stale_thread, &thread(card("deleted")))?,
        PageWrite::Superseded
    );
    assert!(view.read_post(ROOT)?.is_none());
    assert!(view.read_post(REPLY)?.is_none());
    assert_eq!(
        view.observe_cached_post(stale_point, point(30, card("deleted")))?,
        CachedPostRead::Unavailable
    );

    let stored = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_window(stored, &thread(card("for purge")))?;
    let stale_owner = view.begin_channel_load(CHANNEL)?;
    let stale_point = view.begin_cached_post_observation(ROOT.into())?;
    HistoryDatabase::purge_account(temp.path(), &identity)?;
    let mut reopened = AccountHistory::open(temp.path(), &identity)?;
    assert!(reopened.read_post(ROOT)?.is_none());
    assert!(reopened.read_post(REPLY)?.is_none());
    assert_eq!(
        reopened.apply_channel_window(stale_owner, &thread(card("retired"))),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        reopened.observe_cached_post(stale_point, point(90, card("retired"))),
        Err(HistoryError::StaleOwner)
    );
    Ok(())
}

#[test]
fn migrates_v30_without_adding_cards_and_preserves_the_indexed_timeline() -> Result<(), HistoryError>
{
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path();
    let identity = account(BASE, ALICE);
    let prior = &MIGRATIONS[..30];
    let mut old = HistoryDatabase::open_with(path, BASE, prior)?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<10000)
             INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             SELECT CASE WHEN n=10000 THEN ?1 ELSE printf('%026d',n) END,?2,?3,n,n,0,'','cached','',0 FROM seq",
            params![ROOT, CHANNEL, ALICE],
        )?;
        tx.execute("INSERT INTO history_window(id,channel_id,collapsed,recent) VALUES(1,?1,0,1)", [CHANNEL])?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,1,create_at,0 FROM history_post", [])?;
        tx.execute("INSERT INTO history_channel_deletion(channel_id,revision) VALUES(?1,123456)", [CHANNEL])?;
        Ok(())
    })?;
    let mut broken = prior
        .iter()
        .map(|step| Migration {
            statements: step.statements,
            objects: step.objects,
        })
        .collect::<Vec<_>>();
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[30].statements[0],
        "INSERT INTO missing VALUES(1)",
    ];
    broken.push(Migration {
        statements: INTERRUPTED,
        objects: MIGRATIONS[30].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(path, BASE, &broken),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM history_post",
            [],
            |row| row.get::<_, u32>(0)
        ))?,
        10_000
    );

    let mut upgraded = AccountHistory::open(path, &identity)?;
    let legacy = upgraded.read_latest_window(CHANNEL, false, 60)?.unwrap();
    assert_eq!(legacy.posts[0].message, "cached");
    assert!(legacy.posts.iter().all(|post| post.cards.is_none()));
    let first = upgraded.begin_cached_post_observation(REPLY.into())?;
    assert_eq!(
        upgraded.observe_cached_post(first, point(100, card("only in REST")))?,
        CachedPostRead::Uncached
    );
    assert!(matches!(
        HistoryDatabase::open_with(path, BASE, prior),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert_eq!(
        old.write(&owner, |_| -> rusqlite::Result<()> { panic!("old writer") }),
        Err(HistoryError::UnsupportedSchema)
    );

    upgraded.write(|tx| tx.execute_batch("UPDATE history_post SET cards='[]'; ANALYZE;"))?;
    upgraded.read(|tx| {
        for (sql, values, index) in [
            (READ, vec![ROOT], "USING PRIMARY KEY"),
            (
                QUOTE_PARENT_REVOKED,
                vec![CHANNEL, ROOT],
                "USING PRIMARY KEY",
            ),
            (
                QUOTE_DELETED,
                vec![CHANNEL, REPLY, ROOT],
                "USING PRIMARY KEY",
            ),
            (LATEST, vec!["1", "60"], "history_window_order"),
        ] {
            let plan = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params_from_iter(values), |row| {
                    row.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert!(plan.iter().any(|row| row.contains(index)));
            assert!(
                plan.iter()
                    .all(|row| !row.starts_with("SCAN ") && !row.contains("TEMP B-TREE"))
            );
            println!("SQLite v31: {plan:?}");
        }
        assert!(!tx.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    })?;
    let load = upgraded.begin_channel_load(CHANNEL)?;
    upgraded.apply_channel_page(load, &[root(10_000, card("persisted"))])?;
    assert!(matches!(
        HistoryDatabase::open_with(path, BASE, prior),
        Err(HistoryError::UnsupportedSchema)
    ));
    drop(upgraded);
    let mut reopened = AccountHistory::open(path, &identity)?;
    assert_eq!(get(&mut reopened, ROOT), Some(card("persisted")));
    Ok(())
}

#[test]
fn permalink_source_requires_its_own_channel_and_is_hidden_after_departure()
-> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let load = view.begin_channel_load(CHANNEL)?;
    let reference = json!([{"fields":[], "linkPreview":{"kind":"permalink","postId":REPLY,"channelId":CHANNEL,"team":"sever","channelName":"releases","channelType":"P"}}]);
    view.apply_channel_page(load, &[root(11, reference.clone())])?;
    drop(view);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    assert_eq!(get(&mut view, ROOT), Some(reference));
    assert!(view.read_post_for_channel(ROOT, Some(CHANNEL))?.is_some());
    assert!(view.read_post_for_channel(ROOT, Some(TEAM))?.is_none());
    view.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change(channel_id,team_id) VALUES(?1,?2)",
            [CHANNEL, TEAM],
        )
    })?;
    let leave = view
        .begin_channel_membership_update(TEAM, CHANNEL)?
        .unwrap();
    assert!(view.finish_channel_membership_update(&leave, false)?);
    drop(view);
    let mut offline = AccountHistory::open(temp.path(), &identity)?;
    assert!(
        offline
            .read_post_for_channel(ROOT, Some(CHANNEL))?
            .is_none()
    );
    offline.set_permalink_membership(CHANNEL, true)?;
    let refresh = offline.begin_channel_load(CHANNEL)?;
    offline.apply_channel_page(refresh, &[root(12, json!([]))])?;
    assert!(
        offline
            .read_post_for_channel(ROOT, Some(CHANNEL))?
            .is_some()
    );
    Ok(())
}

fn source_team() -> super::super::DirectoryTeam {
    super::super::DirectoryTeam {
        id: TEAM.into(),
        name: "source".into(),
        display_name: "Source".into(),
        preference_rank: None,
        roles: None,
        group_constrained: None,
        last_team_icon_update: None,
    }
}

#[test]
fn cross_team_quote_requires_a_current_parent_but_can_fetch_an_unseen_source_after_rejoin()
-> Result<(), HistoryError> {
    const OTHER: &str = "oooooooooooooooooooooooooo";
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let parent = super::super::DirectoryTeam {
        id: "m".repeat(26),
        name: "parent".into(),
        ..source_team()
    };
    let teams = [source_team(), parent];
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &teams, None)?);
    view.write(|tx| {
        tx.execute(
            "INSERT INTO channel_team_observation(channel_id,team_id,observation)
             VALUES(?1,?2,1),(?3,?4,1)",
            params![CHANNEL, teams[1].id, OTHER, TEAM],
        )
    })?;
    let link = json!([{"fields":[], "linkPreview":{"kind":"permalink","postId":REPLY,"channelId":OTHER,"team":"source","channelName":"releases","channelType":"P"}}]);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_events(page, vec![root(12, link.clone())], vec![], &[])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_some());
    view.remove_departed_team(&teams[1].id)?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &teams, None)?);
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_events(page, vec![root(13, link.clone())], vec![], &[])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_some());
    view.remove_departed_team(TEAM)?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &teams, None)?);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_events(page, vec![root(14, link)], vec![], &[])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_some());
    Ok(())
}

#[test]
fn only_a_current_visible_link_to_a_missing_original_can_start_a_read() -> Result<(), HistoryError>
{
    const OTHER: &str = "oooooooooooooooooooooooooo";
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let link = json!([{"fields":[], "linkPreview":{"kind":"permalink","postId":REPLY,"channelId":OTHER,"team":"source","channelName":"releases","channelType":"P"}}]);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(12, link.clone())])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &[source_team()], None)?);
    let operation = crate::history::sync::Operation::MissingQuote {
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
    };
    assert_eq!(
        serde_json::to_value(operation.apply(&mut view)?).unwrap(),
        json!({"channelId":OTHER, "postId":REPLY, "sourceTeam":"source"})
    );
    assert!(view.missing_quote(OTHER, ROOT)?.is_none());
    view.set_permalink_membership(OTHER, false)?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    view.set_permalink_membership(OTHER, true)?;
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(13, json!([]))])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(14, link)])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_some());
    view.revoke_deleted_bodies(&[(OTHER.into(), REPLY.into(), true)])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    Ok(())
}

#[test]
fn deleted_root_blocks_a_quote_of_a_point_only_reply() -> Result<(), HistoryError> {
    point_only_reply(false)
}

#[test]
fn signed_thread_cutoff_blocks_a_quote_of_a_point_only_reply() -> Result<(), HistoryError> {
    point_only_reply(true)
}

fn point_only_reply(cutoff: bool) -> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let parent = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    let ticket = view.begin_cached_post_observation(REPLY.into())?;
    let mut reply = point(11, json!([]));
    reply.root_id = Some(parent.into());
    reply.user_id = Some(ALICE.into());
    assert_eq!(
        view.observe_cached_post(ticket, reply)?,
        CachedPostRead::Uncached
    );
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &[source_team()], None)?);
    let link = json!([{"fields":[], "linkPreview":{"kind":"permalink","postId":REPLY,"channelId":CHANNEL,"team":"source","channelName":"releases","channelType":"P"}}]);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(12, link.clone())])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_some());
    if cutoff {
        let denial = serde_json::from_value(json!({
            "source":{"kind":"thread","rootId":parent}, "channelId":CHANNEL,
            "collapsedThreads":false,"order":[], "changes":[], "firstInaccessiblePostTime":11,
        }))
        .unwrap();
        view.write(|tx| {
            let order = crate::history::posts::reserve_observation(tx)?;
            crate::history::read_access::observe(tx, &denial, order)
        })?;
    } else {
        view.revoke_deleted_bodies(&[(CHANNEL.into(), parent.into(), true)])?;
    }
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(13, link)])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    Ok(())
}

#[test]
fn saved_original_is_available_offline_without_another_background_read() -> Result<(), HistoryError>
{
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let link = json!([{"fields":[], "linkPreview":{"kind":"permalink","postId":REPLY,"channelId":CHANNEL,"team":"source","channelName":"releases","channelType":"O"}}]);
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &[source_team()], None)?);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(12, link)])?;
    let reference = view.missing_quote(CHANNEL, ROOT)?.unwrap();
    // A denied GET must not be repeated by another parent or page.
    let denied = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_events(denied, vec![], vec![REPLY.into()], &[])?;
    assert!(view.missing_quote(CHANNEL, ROOT)?.is_none());
    // A later signed read can make the original available again.
    let page = view.begin_channel_load(CHANNEL)?;
    let original = serde_json::from_value(post(REPLY, None, 11, card("full metadata"))).unwrap();
    view.apply_channel_events(page, vec![original], vec![], &[])?;
    drop(view);
    let mut reopened = AccountHistory::open(temp.path(), &identity)?;
    assert!(reopened.missing_quote(CHANNEL, ROOT)?.is_none());
    assert!(reopened.read_saved_quotes(&[reference])?[0].is_some());
    assert_eq!(get(&mut reopened, REPLY), Some(card("full metadata")));
    Ok(())
}

#[test]
fn team_departure_revokes_cached_quotes_before_acknowledgement() -> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(temp.path(), &identity)?;
    let teams = [source_team()];
    let load = view.begin_team_directory_load()?;
    assert!(view.store_team_directory(load, &teams, None)?);
    let page = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(page, &[root(12, json!([]))])?;
    assert!(
        view.read_post_for_team(ROOT, Some(CHANNEL), Some("source"))?
            .is_some()
    );
    let references: Vec<crate::history::QuoteReference> = serde_json::from_value(json!([
        {"channelId": CHANNEL, "postId": ROOT, "sourceTeam": "source"},
        {"channelId": ROOT, "postId": ROOT, "sourceTeam": "source"}
    ]))
    .unwrap();
    let quotes = view.read_saved_quotes(&references)?;
    assert_eq!(quotes[0].as_ref().map(|post| post.id.as_str()), Some(ROOT));
    assert!(quotes[1].is_none());
    view.set_permalink_membership(CHANNEL, false)?;
    // Reopen the quoting conversation first. A signed membership check can
    // reserve this source even if the source team's sidebar wasn't loaded.
    let rejoin = view.begin_permalink_rejoin("source", CHANNEL)?.unwrap();
    assert!(view.finish_channel_membership_update(&rejoin, true)?);
    assert!(view.begin_permalink_rejoin("source", CHANNEL)?.is_none());
    let stale = view.begin_team_directory_load()?;
    assert!(view.remove_departed_team(TEAM)?.is_empty());
    assert!(!view.store_team_directory(stale, &teams, None)?);
    drop(view);
    let mut reopened = AccountHistory::open(temp.path(), &identity)?;
    assert!(
        reopened
            .read_post_for_team(ROOT, Some(CHANNEL), Some("source"))?
            .is_none()
    );
    assert!(
        reopened
            .read_saved_quotes(&references)?
            .iter()
            .all(Option::is_none)
    );
    let fresh = reopened.begin_team_directory_load()?;
    assert!(reopened.store_team_directory(fresh, &teams, None)?);
    assert!(
        reopened
            .read_post_for_team(ROOT, Some(CHANNEL), Some("source"))?
            .is_none()
    );
    let page = reopened.begin_channel_load(CHANNEL)?;
    reopened.apply_channel_events(page, vec![root(12, json!([]))], vec![], &[])?;
    assert!(
        reopened
            .read_post_for_team(ROOT, Some(CHANNEL), Some("source"))?
            .is_some()
    );
    // A roster refresh can be the first observation of a departure while offline.
    for roster in [&[][..], teams.as_slice()] {
        let load = reopened.begin_team_directory_load()?;
        assert!(reopened.store_team_directory(load, roster, None)?);
    }
    assert!(
        reopened
            .read_post_for_team(ROOT, Some(CHANNEL), Some("source"))?
            .is_none()
    );
    Ok(())
}

#[test]
fn signed_closed_channel_invalidations_win_over_in_flight_quotes_and_survive_reopen()
-> Result<(), HistoryError> {
    for membership_loss in [true, false] {
        let temp = tempfile::tempdir().unwrap();
        let identity = account(BASE, ALICE);
        let mut view = AccountHistory::open(temp.path(), &identity)?;
        let load = view.begin_channel_load(CHANNEL)?;
        let reply: PostChange =
            serde_json::from_value(post(REPLY, Some(ROOT), 12, json!([]))).unwrap();
        view.apply_channel_page(load, &[root(11, json!([])), reply])?;
        assert!(view.read_post_for_channel(REPLY, Some(CHANNEL))?.is_some());
        let in_flight = view.begin_channel_load(CHANNEL)?;
        if membership_loss {
            view.write(|tx| {
                tx.execute(
                    "INSERT INTO channel_membership_change(channel_id,team_id) VALUES(?1,?2)",
                    [CHANNEL, TEAM],
                )
            })?;
            let older_member = view
                .begin_channel_membership_update(TEAM, CHANNEL)?
                .unwrap();
            view.set_permalink_membership(CHANNEL, false)?;
            assert!(!view.finish_channel_membership_update(&older_member, true)?);
        } else {
            view.revoke_deleted_bodies(&[(CHANNEL.into(), ROOT.into(), true)])?;
        }
        view.apply_channel_events(in_flight, vec![root(11, json!([]))], vec![], &[])?;
        assert!(view.read_post_for_channel(ROOT, Some(CHANNEL))?.is_none());
        assert!(view.read_post_for_channel(REPLY, Some(CHANNEL))?.is_none());
        let newer = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(newer, &[root(14, json!([]))])?;
        drop(view);
        let mut offline = AccountHistory::open(temp.path(), &identity)?;
        assert!(
            offline
                .read_post_for_channel(ROOT, Some(CHANNEL))?
                .is_none()
        );
        assert!(
            offline
                .read_post_for_channel(REPLY, Some(CHANNEL))?
                .is_none()
        );
        if membership_loss {
            offline.set_permalink_membership(CHANNEL, true)?;
            assert!(
                offline
                    .read_post_for_channel(ROOT, Some(CHANNEL))?
                    .is_some()
            );
        }
    }
    Ok(())
}

#[test]
fn published_actions_follow_card_order_and_cannot_reappear_from_an_old_read()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path();
    let identity = account(BASE, ALICE);
    let prior = &MIGRATIONS[..97];
    let mut old = HistoryDatabase::open_with(path, BASE, prior)?;
    let owner = old.restore(&identity)?;
    let plain = card("Daily");
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,cards,card_update_at,card_observation)
             VALUES (?1,?2,?3,10,10,0,'slack_attachment','','',0,?4,10,1)",
            params![ROOT, CHANNEL, ALICE, plain.to_string()],
        )?;
        Ok(())
    })?;
    let mut active = plain.clone();
    active[0]["actions"] = json!([
        {"kind":"button","id":"1234","name":"Ann","disabled":false},
        {"kind":"button","id":"4321","name":"Alex","disabled":true,"style":"good","tooltip":"Done"},
        {"kind":"options","id":"stage","name":"Stage","disabled":false,"options":[{"text":"Test","value":"qa"}],"defaultOption":"qa"},
        {"kind":"users","id":"who","name":"Owner","disabled":false},
        {"kind":"channels","id":"where","name":"Team","disabled":false}
    ]);
    {
        let mut view = AccountHistory::open(path, &identity)?;
        assert_eq!(get(&mut view, ROOT), Some(plain.clone()));
        let update = view.begin_channel_load(CHANNEL)?;
        view.apply_channel_page(update, &[root(20, active.clone())])?;
    }
    assert!(matches!(
        HistoryDatabase::open_with(path, BASE, prior),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut view = AccountHistory::open(path, &identity)?;
    assert_eq!(get(&mut view, ROOT), Some(active.clone()));
    let delayed = view.begin_channel_load(CHANNEL)?;
    let mut remaining = active.clone();
    remaining[0]["actions"].as_array_mut().unwrap().remove(0);
    let fresh = view.begin_cached_post_observation(ROOT.into())?;
    view.observe_cached_post(fresh, point(30, remaining.clone()))?;
    view.apply_channel_page(delayed, &[root(30, active)])?;
    assert_eq!(get(&mut view, ROOT), Some(remaining.clone()));
    let revision = |db: &mut AccountHistory| {
        let saved = serde_json::to_value(db.read_post(ROOT).unwrap().unwrap()).unwrap();
        assert_eq!(saved["cardRevision"]["updateAt"], 30);
        saved["cardRevision"]["dispatch"].as_i64().unwrap()
    };
    let before = revision(&mut view);
    let next = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(next, &[root(30, remaining)])?;
    assert!(revision(&mut view) > before);
    let clear = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(clear, &[root(40, plain.clone())])?;
    drop(view);
    assert_eq!(
        get(&mut AccountHistory::open(path, &identity)?, ROOT),
        Some(plain)
    );
    Ok(())
}

#[test]
fn private_integration_fields_are_rejected_at_the_history_boundary() {
    for key in ["cookie", "integration", "context", "url"] {
        let mut button = json!({"kind":"button","id":"1234","name":"Ann","disabled":false});
        button[key] = json!("private");
        let row = post(ROOT, None, 10, json!([{"fields":[],"actions":[button]}]));
        assert!(serde_json::from_value::<PostChange>(row).is_err());
    }
}

#[test]
fn channel_page_reports_the_winning_cards_to_open_threads() -> Result<(), HistoryError> {
    let temp = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(temp.path(), &account(BASE, ALICE))?;
    let old = view.begin_channel_load(CHANNEL)?;
    let current = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(current, &[root(20, json!([]))])?;
    let mut page = super::windows::page(crate::history::WindowSource::Latest, &[(ROOT, 20)]);
    page.changes = vec![root(20, card("obsolete"))];
    let committed = view.commit_channel_window(old, &page)?;
    let data = serde_json::to_value(committed).unwrap();
    let winner = &data["cardSnapshots"][ROOT];
    assert_eq!(winner["cards"], json!([]));
    assert_eq!(winner["updateAt"], 20);
    assert!(winner["dispatch"].as_i64().unwrap() > 0);
    view.read(|tx| {
        let plan: String = tx.query_row(
            &format!("EXPLAIN QUERY PLAN {VISIBLE_CHANGE}"),
            params![ROOT, 20],
            |row| row.get(3),
        )?;
        assert!(plan.contains("USING PRIMARY KEY"), "{plan}");
        Ok(())
    })
}
