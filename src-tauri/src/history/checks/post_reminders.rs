use super::{
    ALICE, BOB, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite, PostChange,
    posts::{CachedPostRead, READ},
    schema::{MIGRATIONS, Migration},
};
use serde_json::{Value, json};

const BASE: &str = "https://history.example.test/reminders";
const REPLY: &str = "pppppppppppppppppppppppppp";
const TARGET_ROOT: &str = "tttttttttttttttttttttttttt";
const TARGET_REPLY: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const OTHER: &str = "zzzzzzzzzzzzzzzzzzzzzzzzzz";

fn target(id: &str, team: &str) -> Value {
    json!({ "kind": "target", "postId": id, "teamName": team, "username": "fixture.author" })
}

fn post(id: &str, version: i64, reminder_target: Option<&Value>) -> Value {
    let mut row = json!({
        "kind": "save", "id": id, "channelId": CHANNEL, "userId": ALICE,
        "rootId": (id == REPLY).then_some(ROOT), "createAt": if id == REPLY { 2 } else { 1 },
        "updateAt": version, "editAt": 0, "type": "reminder",
        "message": "cached reminder", "hashtags": "", "isPinned": false,
    });
    if let Some(value) = reminder_target {
        row["reminderTarget"] = value.clone();
    }
    row
}

fn window(source: Value, order: &[&str], changes: &[Value]) -> ChannelHistoryPage {
    serde_json::from_value(json!({
        "source": source, "channelId": CHANNEL, "collapsedThreads": false,
        "order": order, "changes": changes,
    }))
    .unwrap()
}

fn put(view: &mut AccountHistory, row: Value) -> Result<PageWrite, HistoryError> {
    let ticket = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(ticket, &[serde_json::from_value(row).unwrap()])
}

fn projection(view: &mut AccountHistory, id: &str) -> Result<Option<Value>, HistoryError> {
    Ok(view
        .read_post(id)?
        .and_then(|post| post.reminder_target)
        .map(|target| serde_json::to_value(target).unwrap()))
}

#[test]
fn reminder_projects_through_thread_point_and_cold_channel_without_overwriting_newer_observations()
-> Result<(), HistoryError> {
    let root_target = target(TARGET_ROOT, "engineering");
    let reply_target = target(TARGET_REPLY, "");
    let unavailable = json!({ "kind": "unavailable" });
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut channel = AccountHistory::open(dir.path(), &identity)?;
    let mut thread = AccountHistory::open(dir.path(), &identity)?;

    let seed = channel.begin_channel_load(CHANNEL)?;
    channel.apply_channel_window(
        seed,
        &window(
            json!({ "kind": "latest" }),
            &[REPLY, ROOT],
            &[
                post(ROOT, 10, Some(&root_target)),
                post(REPLY, 10, Some(&reply_target)),
            ],
        ),
    )?;
    assert_eq!(projection(&mut thread, ROOT)?, Some(root_target.clone()));
    let seeded_order = thread
        .read_post(ROOT)?
        .unwrap()
        .reminder_observation
        .unwrap();
    put(&mut channel, post(ROOT, 11, None))?;
    assert_eq!(projection(&mut thread, ROOT)?, Some(root_target.clone()));

    let delayed = channel.begin_channel_load(CHANNEL)?;
    let fresh = thread.begin_channel_load(CHANNEL)?;
    let PageWrite::Thread { reminders, .. } = thread.apply_channel_window(
        fresh,
        &window(
            json!({ "kind": "thread", "rootId": ROOT }),
            &[],
            &[post(ROOT, 11, Some(&unavailable)), post(REPLY, 10, None)],
        ),
    )?
    else {
        panic!("expected a thread projection");
    };
    let wire = serde_json::to_value(reminders).unwrap();
    let removed_order = wire[0]["reminderObservation"].as_str().unwrap();
    assert!(removed_order.parse::<i64>().unwrap() > seeded_order.parse::<i64>().unwrap());
    assert_eq!(
        wire,
        json!([
            { "reminderTarget": unavailable, "reminderObservation": removed_order, "reminderUpdateAt": 11 },
            { "reminderTarget": reply_target, "reminderObservation": seeded_order, "reminderUpdateAt": 10 },
        ])
    );
    channel.apply_channel_page(
        delayed,
        &[serde_json::from_value(post(ROOT, 11, Some(&root_target))).unwrap()],
    )?;
    assert_eq!(projection(&mut channel, ROOT)?, Some(unavailable.clone()));
    assert_eq!(
        channel
            .read_post(ROOT)?
            .unwrap()
            .reminder_observation
            .as_deref(),
        Some(removed_order)
    );

    // The earlier-started request can observe a strictly newer post at the server.
    let first = channel.begin_channel_load(CHANNEL)?;
    put(&mut thread, post(ROOT, 12, Some(&root_target)))?;
    channel.apply_channel_page(
        first,
        &[serde_json::from_value(post(ROOT, 13, Some(&unavailable))).unwrap()],
    )?;
    assert_eq!(projection(&mut channel, ROOT)?, Some(unavailable.clone()));

    let point = thread.begin_cached_post_observation(ROOT.into())?;
    let observed = thread.observe_cached_post(
        point,
        serde_json::from_value(json!({
            "createAt": 1, "channelId": CHANNEL, "updateAt": 14, "reminderTarget": root_target,
        }))
        .unwrap(),
    )?;
    assert!(matches!(
        observed,
        CachedPostRead::Cached { changed: true, .. }
    ));
    let observed = serde_json::to_value(observed).unwrap();
    assert_eq!(observed["reminderTarget"], root_target);
    let restored_order = observed["reminderObservation"].as_str().unwrap();
    assert!(restored_order.parse::<i64>().unwrap() > removed_order.parse::<i64>().unwrap());
    put(&mut channel, post(ROOT, 13, Some(&unavailable)))?;
    assert_eq!(projection(&mut channel, ROOT)?, Some(root_target.clone()));

    drop(channel);
    drop(thread);
    let mut cold = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(projection(&mut cold, REPLY)?, Some(reply_target));
    let saved = cold.read_latest_window(CHANNEL, false, 20)?.unwrap();
    let saved = saved.posts.iter().find(|post| post.id == ROOT).unwrap();
    let saved = serde_json::to_value(saved).unwrap();
    assert_eq!(saved["reminderTarget"], root_target);
    assert_eq!(saved["reminderObservation"], restored_order);

    assert_eq!(
        AccountHistory::open(dir.path(), &account(BASE, BOB)).err(),
        Some(HistoryError::OwnerConflict)
    );
    let mut other = AccountHistory::open(
        dir.path(),
        &account("https://history.example.test/elsewhere", BOB),
    )?;
    assert!(other.read_post(ROOT)?.is_none());
    let retire = cold.begin_channel_load(CHANNEL)?;
    cold.apply_channel_page(
        retire,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert!(cold.read_post(ROOT)?.is_none());
    assert!(cold.read_post(REPLY)?.is_none());
    put(&mut cold, post(OTHER, 15, Some(&root_target)))?;
    assert_eq!(projection(&mut cold, OTHER)?, Some(root_target));
    HistoryDatabase::purge_account(dir.path(), &identity)?;
    let mut replacement = AccountHistory::open(dir.path(), &account(BASE, BOB))?;
    assert!(replacement.read_post(OTHER)?.is_none());
    Ok(())
}

#[test]
fn explicit_target_and_partial_body_converge_in_both_commit_orders() -> Result<(), HistoryError> {
    for partial_first in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let identity = account(BASE, ALICE);
        let mut channel = AccountHistory::open(dir.path(), &identity)?;
        let mut thread = AccountHistory::open(dir.path(), &identity)?;
        let seed = target(TARGET_ROOT, "engineering");
        put(&mut channel, post(ROOT, 10, Some(&seed)))?;
        let ticket = thread.begin_channel_load(CHANNEL)?;
        if partial_first {
            put(&mut channel, post(ROOT, 13, None))?;
        }
        let unavailable = json!({"kind":"unavailable"});
        let page = window(
            json!({"kind":"thread","rootId":ROOT}),
            &[],
            &[post(ROOT, 12, Some(&unavailable))],
        );
        let PageWrite::Thread { reminders, .. } = thread.apply_channel_window(ticket, &page)?
        else {
            panic!("expected thread");
        };
        let observed = serde_json::to_value(reminders).unwrap();
        assert_eq!(observed[0]["reminderUpdateAt"], 12);
        assert_eq!(observed[0]["reminderTarget"], unavailable);
        if !partial_first {
            put(&mut channel, post(ROOT, 13, None))?;
        }
        drop(channel);
        drop(thread);
        let mut cold = AccountHistory::open(dir.path(), &identity)?;
        let saved = cold.read_post(ROOT)?.unwrap();
        assert_eq!(saved.update_at, 13);
        assert_eq!(saved.reminder_update_at, Some(12));
        assert_eq!(projection(&mut cold, ROOT)?, Some(unavailable));
    }
    Ok(())
}

#[test]
fn ordinary_post_never_inherits_a_previous_reminder_target() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
    let target = target(TARGET_ROOT, "");
    put(&mut view, post(ROOT, 10, Some(&target)))?;
    let mut ordinary = post(ROOT, 11, Some(&target));
    ordinary["type"] = "".into();
    assert_eq!(
        put(&mut view, ordinary.clone()).err(),
        Some(HistoryError::InvalidPost)
    );
    ordinary.as_object_mut().unwrap().remove("reminderTarget");
    put(&mut view, ordinary)?;
    put(&mut view, post(ROOT, 12, None))?;
    assert_eq!(projection(&mut view, ROOT)?, None);
    Ok(())
}

#[test]
fn stored_target_accepts_no_author_but_rejects_bad_names_and_self_links() -> Result<(), HistoryError>
{
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let saved = json!({ "kind": "target", "postId": TARGET_ROOT, "teamName": "" });
    put(&mut view, post(ROOT, 10, Some(&saved)))?;

    let mut bad_author = target(TARGET_ROOT, "engineering");
    bad_author["username"] = json!("untrusted / display");
    for invalid in [bad_author, target(ROOT, "engineering")] {
        assert_eq!(
            put(&mut view, post(ROOT, 11, Some(&invalid))).err(),
            Some(HistoryError::InvalidPost)
        );
    }
    drop(view);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(projection(&mut reopened, ROOT)?, Some(saved));
    Ok(())
}

#[test]
fn stored_team_names_match_the_link_route_contract() -> Result<(), HistoryError> {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../contracts/mattermost/fixtures/team-link-slugs.json"
    ))
    .unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(dir.path(), &account(BASE, ALICE))?;
    for (version, name) in fixture["allowed"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| name.as_str().unwrap())
        .chain([""])
        .enumerate()
    {
        let expected = target(TARGET_ROOT, name);
        put(
            &mut view,
            post(ROOT, i64::try_from(version).unwrap() + 1, Some(&expected)),
        )?;
        assert_eq!(projection(&mut view, ROOT)?, Some(expected), "{name:?}");
    }
    for name in fixture["rejected"].as_array().unwrap() {
        let name = name.as_str().unwrap();
        assert_eq!(
            put(&mut view, post(ROOT, 100, Some(&target(TARGET_ROOT, name)))).err(),
            Some(HistoryError::InvalidPost),
            "{name:?}",
        );
        assert_eq!(projection(&mut view, ROOT)?, Some(target(TARGET_ROOT, "")));
    }
    Ok(())
}

#[test]
fn populated_v59_migrates_atomically_and_an_old_client_preserves_v60() -> Result<(), HistoryError> {
    const PRIOR: &[Migration] = MIGRATIONS.split_at(59).0;
    const UPGRADE: &str = MIGRATIONS[59].statements[0];
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, PRIOR)?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<500)
             INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             SELECT CASE WHEN n=500 THEN ?1 ELSE printf('%026d',n) END,?2,?3,n,n,0,'reminder','cached reminder','',0 FROM seq",
            [ROOT, CHANNEL, ALICE],
        )?;
        tx.execute(
            "INSERT INTO history_post_attachment(post_id,payload) SELECT id,NULL FROM history_post",
            [],
        )?;
        Ok(())
    })?;
    let mut broken: Vec<_> = PRIOR
        .iter()
        .map(|migration| Migration {
            statements: migration.statements,
            objects: migration.objects,
        })
        .collect();
    broken.push(Migration {
        statements: &[UPGRADE, "INSERT INTO missing_table VALUES(1)"],
        objects: MIGRATIONS[59].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, &broken).err(),
        Some(HistoryError::Storage)
    );
    old.read(&owner, |tx| {
        assert_eq!(crate::history::schema::version(tx)?, 59);
        let columns: i64 = tx.query_row(
            "SELECT count(*) FROM pragma_table_info('history_post') WHERE name LIKE 'reminder_%'",
            [],
            |row| row.get(0),
        )?;
        assert_eq!(columns, 0);
        Ok(())
    })?;
    drop(old);

    let mut upgraded = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        upgraded.read_post(ROOT)?.unwrap().message,
        "cached reminder"
    );
    assert_eq!(projection(&mut upgraded, ROOT)?, None);
    let source = target(TARGET_ROOT, "");
    put(&mut upgraded, post(ROOT, 500, Some(&source)))?;
    upgraded.write(|tx| tx.execute_batch("ANALYZE"))?;
    upgraded.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {READ}"))?
            .query_map([ROOT], |row| row.get::<_, String>(3))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH p USING PRIMARY KEY") && !plan.contains("SCAN"),
            "{plan}"
        );
        println!("v60 {plan}");
        Ok(())
    })?;
    drop(upgraded);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, PRIOR).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(projection(&mut reopened, ROOT)?, Some(source));
    Ok(())
}
