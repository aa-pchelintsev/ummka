use super::{
    ALICE, BOB, account,
    posts::{CHANNEL, ROOT},
};
use crate::history::{
    AccountHistory, ChannelHistoryPage, HistoryDatabase, HistoryError, PageWrite, PostChange,
    posts::READ,
    schema::{MIGRATIONS, Migration},
    windows::read::LATEST,
};
use rusqlite::params;
use serde_json::{Value, json};

mod received;

const BASE: &str = "https://history.example.test/reactions";
const REPLY: &str = "pppppppppppppppppppppppppp";
const OTHER_CHANNEL: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";

fn reaction(post: &str, user: &str, name: &str, channel: &str) -> Value {
    json!({
        "postId": post,
        "channelId": channel,
        "userId": user,
        "emojiName": name,
        "createAt": 1_795_970_051_235_i64,
        "updateAt": 1_795_970_051_245_i64,
        "deleteAt": 0,
        "remoteId": if channel.is_empty() { None } else { Some("remote") },
    })
}

fn post(id: &str, version: i64, reactions: Option<Value>) -> Value {
    let mut row = json!({
        "kind": "save", "id": id, "channelId": CHANNEL, "userId": ALICE,
        "rootId": (id == REPLY).then_some(ROOT), "createAt": 1, "updateAt": version,
        "editAt": 0, "type": "", "message": "cached", "hashtags": "", "isPinned": false,
    });
    if let Some(reactions) = reactions {
        row["reactions"] = reactions;
    }
    row
}

fn window(source: Value, order: &[&str], changes: &[Value]) -> ChannelHistoryPage {
    serde_json::from_value(json!({
        "source": source,
        "channelId": CHANNEL,
        "collapsedThreads": false,
        "order": order,
        "changes": changes,
    }))
    .unwrap()
}

fn stored(view: &mut AccountHistory, id: &str) -> Result<Option<Value>, HistoryError> {
    Ok(view.read_post(id)?.and_then(|post| {
        serde_json::to_value(post)
            .unwrap()
            .get("reactions")
            .cloned()
    }))
}

#[test]
fn restores_channel_and_thread_reactions_and_orders_equal_versions_across_owners()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut channel = AccountHistory::open(dir.path(), &identity)?;
    let mut thread = AccountHistory::open(dir.path(), &identity)?;
    let first = json!([
        reaction(ROOT, ALICE, "thumbsup_tone3", CHANNEL),
        reaction(ROOT, BOB, "thumbsup_tone3", ""),
        reaction(ROOT, ALICE, "release_ok", ""),
    ]);
    let reply = json!([reaction(REPLY, BOB, "release_ok", CHANNEL)]);
    let earlier = channel.begin_channel_load(CHANNEL)?;
    let later = thread.begin_channel_load(CHANNEL)?;
    let thread_first = window(
        json!({"kind": "thread", "rootId": ROOT}),
        &[],
        &[
            post(ROOT, 10, Some(first.clone())),
            post(REPLY, 10, Some(reply.clone())),
        ],
    );
    assert!(matches!(
        thread.apply_channel_window(later, &thread_first)?,
        PageWrite::Thread { .. }
    ));
    let stale = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 10, Some(json!([])))],
    );
    let stale_commit = channel.commit_channel_window(earlier, &stale)?;
    assert_eq!(stale_commit.window, PageWrite::Applied);
    assert!(stale_commit.reaction_updates.is_none());

    let latest = channel.begin_channel_load(CHANNEL)?;
    let partial = window(
        json!({"kind": "latest"}),
        &[REPLY, ROOT],
        &[post(ROOT, 11, None), post(REPLY, 11, None)],
    );
    assert_eq!(
        channel.apply_channel_window(latest, &partial)?,
        PageWrite::Applied
    );
    drop(thread);
    drop(channel);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut reopened, ROOT)?, Some(first.clone()));
    assert_eq!(stored(&mut reopened, REPLY)?, Some(reply.clone()));
    let recent = reopened.read_latest_window(CHANNEL, false, 60)?.unwrap();
    let recent = serde_json::to_value(recent.posts).unwrap();
    assert_eq!(recent[0]["id"], REPLY);
    assert_eq!(recent[0]["reactions"], reply);
    assert_eq!(recent[1]["id"], ROOT);
    assert_eq!(recent[1]["reactions"], first);

    let complete = reopened.begin_channel_load(CHANNEL)?;
    let older_version = reopened.begin_channel_load(CHANNEL)?;
    let empty = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 11, Some(json!([])))],
    );
    let fresh_commit = reopened.commit_channel_window(complete, &empty)?;
    assert_eq!(fresh_commit.window, PageWrite::Applied);
    let updates = fresh_commit.reaction_updates.unwrap();
    assert_eq!(updates.post_ids, [ROOT]);
    assert_eq!(
        reopened.read_post(ROOT)?.unwrap().reaction_observation,
        Some(updates.observation),
    );
    let stale = window(
        json!({"kind": "latest"}),
        &[ROOT],
        &[post(ROOT, 10, Some(first))],
    );
    let stale_commit = reopened.commit_channel_window(older_version, &stale)?;
    assert_eq!(stale_commit.window, PageWrite::Applied);
    assert!(stale_commit.reaction_updates.is_none());
    drop(reopened);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut reopened, ROOT)?, Some(json!([])));
    assert_eq!(stored(&mut reopened, REPLY)?, Some(reply));
    Ok(())
}

#[test]
fn rejects_bad_reaction_rows_atomically_and_does_not_resurrect_a_deleted_thread()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let original = json!([reaction(ROOT, ALICE, "+1", CHANNEL)]);
    let load = view.begin_channel_load(CHANNEL)?;
    let original_post = post(ROOT, 10, Some(original.clone()));
    view.apply_channel_page(load, &[serde_json::from_value(original_post).unwrap()])?;

    let mut inactive = reaction(ROOT, BOB, "thumbsup", CHANNEL);
    inactive["deleteAt"] = json!(50);
    let row = reaction(ROOT, BOB, "wave", CHANNEL);
    for invalid in [
        json!([reaction(ROOT, BOB, "wave", OTHER_CHANNEL)]),
        json!([reaction(REPLY, BOB, "wave", CHANNEL)]),
        json!([reaction(ROOT, "invalid", "wave", CHANNEL)]),
        json!([reaction(ROOT, BOB, "👋", CHANNEL)]),
        json!([row.clone(), row]),
        json!([inactive]),
    ] {
        let ticket = view.begin_channel_load(CHANNEL)?;
        let page = window(
            json!({"kind": "latest"}),
            &[ROOT, REPLY],
            &[
                post(REPLY, 11, Some(json!([]))),
                post(ROOT, 11, Some(invalid)),
            ],
        );
        assert_eq!(
            view.apply_channel_window(ticket, &page),
            Err(HistoryError::InvalidPost)
        );
        assert_eq!(stored(&mut view, ROOT)?, Some(original.clone()));
        assert!(view.read_post(REPLY)?.is_none(), "all changes rolled back");
    }
    let outstanding = view.begin_channel_load(CHANNEL)?;
    let current = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        current,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    let stale = window(
        json!({"kind": "thread", "rootId": ROOT}),
        &[],
        &[
            post(ROOT, 11, Some(original)),
            post(REPLY, 11, Some(json!([reaction(REPLY, BOB, "wave", "")]))),
        ],
    );
    assert_eq!(
        view.apply_channel_window(outstanding, &stale)?,
        PageWrite::Superseded
    );
    assert!(view.read_post(ROOT)?.is_none());
    assert!(view.read_post(REPLY)?.is_none());
    Ok(())
}

#[test]
fn upgrades_populated_history_after_a_rolled_back_reaction_schema_change()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let v43 = &MIGRATIONS[..43];
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, v43)?;
    let owner = old.restore(&identity)?;
    old.write(&owner, |tx| {
        tx.execute(
            "WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<4000)
             INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             SELECT CASE WHEN n=4000 THEN ?1 ELSE printf('%026d',n) END,?2,?3,n,n,0,'','cached','',0 FROM seq",
            params![ROOT, CHANNEL, ALICE],
        )?;
        tx.execute(
            "INSERT INTO history_window(id,channel_id,collapsed,recent) VALUES(1,?1,0,1)",
            [CHANNEL],
        )?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,1,create_at,0 FROM history_post", [])?;
        tx.execute("INSERT INTO history_post_attachment(post_id,payload) SELECT id,NULL FROM history_post", [])?;
        Ok(())
    })?;

    let mut interrupted: Vec<_> = v43
        .iter()
        .map(|step| Migration {
            statements: step.statements,
            objects: step.objects,
        })
        .collect();
    const BROKEN: &[&str] = &[
        MIGRATIONS[43].statements[0],
        MIGRATIONS[43].statements[1],
        "INSERT INTO missing_table VALUES(1)",
    ];
    interrupted.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[43].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &interrupted),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM history_post",
            [],
            |row| row.get::<_, u32>(0)
        ))?,
        4_000
    );
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM pragma_table_info('history_post') WHERE name LIKE 'reaction%'",
            [],
            |row| row.get::<_, u32>(0)
        ))?,
        0
    );

    let mut upgraded = AccountHistory::open(dir.path(), &identity)?;
    let recent = upgraded.read_latest_window(CHANNEL, false, 60)?.unwrap();
    assert_eq!(recent.posts[0].id, ROOT);
    assert!(recent.posts.iter().all(|post| post.reactions.is_none()));
    assert_eq!(recent.posts[0].message, "cached");
    assert_eq!(
        old.write(&owner, |_| -> rusqlite::Result<()> {
            panic!("old writer opened v44")
        }),
        Err(HistoryError::UnsupportedSchema)
    );
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, v43),
        Err(HistoryError::UnsupportedSchema)
    ));

    let load = upgraded.begin_channel_load(CHANNEL)?;
    let change = post(
        ROOT,
        4_000,
        Some(json!([reaction(ROOT, BOB, "wave", CHANNEL)])),
    );
    upgraded.apply_channel_page(load, &[serde_json::from_value(change).unwrap()])?;
    upgraded.write(|tx| tx.execute_batch("ANALYZE"))?;
    upgraded.read(|tx| {
        let payload: String = tx.query_row(
            "SELECT reactions FROM history_post WHERE id=?1",
            [ROOT],
            |row| row.get(0),
        )?;
        assert!(!payload.contains(ROOT));
        assert!(!payload.contains(CHANNEL));
        assert!(payload.contains(BOB));
        for (sql, values, index) in [
            (READ, vec![ROOT], "USING PRIMARY KEY"),
            (LATEST, vec!["1", "60"], "history_window_order"),
        ] {
            let plan = tx
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params_from_iter(values), |row| {
                    row.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(plan.contains(index) && !plan.contains("SCAN"), "{plan}");
        }
        Ok(())
    })?;
    drop(upgraded);
    let mut reopened = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(
        stored(&mut reopened, ROOT)?,
        Some(json!([reaction(ROOT, BOB, "wave", CHANNEL)]))
    );
    Ok(())
}

#[test]
fn live_invalidation_keeps_high_version_old_pages_out_of_both_known_and_unknown_reactions()
-> Result<(), HistoryError> {
    use crate::{history::ReactionRead, realtime::PostReactionAddress};
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut first = AccountHistory::open(dir.path(), &identity)?;
    let mut second = AccountHistory::open(dir.path(), &identity)?;
    let root = PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
    };
    let reply = PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: REPLY.into(),
    };
    let mut absent = root.clone();
    absent.post_id = OTHER_CHANNEL.into();
    let before = json!([reaction(ROOT, ALICE, "heart", CHANNEL)]);
    let latest = json!({"kind":"latest"});
    let initial = window(
        latest.clone(),
        &[REPLY, ROOT],
        &[
            post(ROOT, 100, Some(before.clone())),
            post(REPLY, 100, None),
        ],
    );
    let load = first.begin_channel_load(CHANNEL)?;
    assert_eq!(
        first.apply_channel_window(load, &initial)?,
        PageWrite::Applied
    );

    let delayed_page = first.begin_channel_load(CHANNEL)?;
    assert_eq!(
        second.invalidate_post_reactions(vec![
            root.clone(),
            root.clone(),
            reply.clone(),
            absent.clone(),
        ])?,
        vec![root.clone(), reply.clone(), absent]
    );
    let stale = window(
        latest.clone(),
        &[REPLY, ROOT],
        &[
            post(ROOT, 500, Some(json!([]))),
            post(REPLY, 500, Some(json!([]))),
        ],
    );
    assert_eq!(
        first.apply_channel_window(delayed_page, &stale)?,
        PageWrite::Applied
    );
    assert_eq!(stored(&mut first, ROOT)?, Some(before));
    assert_eq!(stored(&mut first, REPLY)?, None);

    let ReactionRead::Needed { load: stopped } =
        first.begin_live_reaction_load(root.clone(), false)?
    else {
        panic!("visible root stayed dirty");
    };
    second.invalidate_post_reactions(vec![root.clone()])?;
    assert!(first.store_live_reactions(stopped, vec![])?.is_none());
    let ReactionRead::Needed { load: winning } =
        second.begin_live_reaction_load(root.clone(), false)?
    else {
        panic!("new event requires a fresh scoped read");
    };
    let ReactionRead::Needed { load: overlapping } =
        first.begin_live_reaction_load(root.clone(), false)?
    else {
        panic!("two windows can share the stored winner");
    };
    let earlier_body = first.begin_channel_load(CHANNEL)?;
    let accepted = second.store_live_reactions(winning, vec![])?.unwrap();
    let older = json!([reaction(ROOT, ALICE, "heart", CHANNEL)]);
    let current = first
        .store_live_reactions(overlapping, serde_json::from_value(older.clone()).unwrap())?
        .expect("second reader receives the authoritative stored result");
    assert_eq!(current.reactions, accepted.reactions);
    let stale = window(latest.clone(), &[ROOT], &[post(ROOT, 800, Some(older))]);
    first.apply_channel_window(earlier_body, &stale)?;
    assert_eq!(stored(&mut first, ROOT)?, Some(json!([])));
    assert!(matches!(
        first.begin_live_reaction_load(root.clone(), false)?,
        ReactionRead::Confirmed { .. }
    ));

    let unchanged = first.read(crate::history::reactions::projection)?;
    for _ in 0..3 {
        assert!(matches!(
            first.begin_live_reaction_load(root.clone(), false)?,
            ReactionRead::Confirmed { .. }
        ));
    }
    assert_eq!(
        first.read(crate::history::reactions::projection)?,
        unchanged
    );

    let actual_reply = json!([
        reaction(REPLY, ALICE, "wave", CHANNEL),
        reaction(REPLY, BOB, "tada", CHANNEL)
    ]);
    let ReactionRead::Needed { load } = first.begin_live_reaction_load(reply.clone(), false)?
    else {
        panic!("partial reply must be read before it can become complete");
    };
    assert!(
        first
            .store_live_reactions(load, serde_json::from_value(actual_reply.clone()).unwrap())?
            .is_some()
    );

    drop(first);
    drop(second);
    let mut cold = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut cold, ROOT)?, Some(json!([])));
    assert_eq!(stored(&mut cold, REPLY)?, Some(actual_reply));
    let aperture = cold.begin_channel_load(CHANNEL)?;
    let stale = window(
        json!({"kind":"thread","rootId":ROOT}),
        &[],
        &[post(
            ROOT,
            700,
            Some(json!([reaction(ROOT, ALICE, "heart", CHANNEL)])),
        )],
    );
    let PageWrite::Thread { reactions, .. } = cold.apply_channel_window(aperture, &stale)? else {
        panic!("thread query returns committed projections");
    };
    assert_eq!(
        serde_json::to_value(&reactions[0]).unwrap()["reactions"],
        json!([])
    );

    cold.invalidate_post_reactions(vec![reply.clone()])?;
    let ReactionRead::Needed { load } = cold.begin_live_reaction_load(reply.clone(), false)? else {
        panic!("reply unexpectedly clean");
    };
    let removal = cold.begin_channel_load(CHANNEL)?;
    cold.apply_channel_page(
        removal,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert!(cold.store_live_reactions(load, vec![])?.is_none());
    assert!(matches!(
        cold.begin_live_reaction_load(reply, false)?,
        ReactionRead::Unavailable
    ));
    Ok(())
}

#[test]
fn exact_reactions_commit_without_socket_and_fence_previous_window_reads()
-> Result<(), HistoryError> {
    use crate::{history::ReactionRead, realtime::PostReactionAddress};

    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut first = AccountHistory::open(dir.path(), &identity)?;
    let mut second = AccountHistory::open(dir.path(), &identity)?;
    let address = PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: ROOT.into(),
    };
    let stale = json!([reaction(ROOT, BOB, "wave", CHANNEL)]);
    let current = json!([reaction(ROOT, ALICE, "heart", CHANNEL)]);
    let latest = json!({"kind": "latest"});
    let seed = first.begin_channel_load(CHANNEL)?;
    first.apply_channel_window(
        seed,
        &window(latest.clone(), &[ROOT], &[post(ROOT, 10, Some(json!([])))]),
    )?;
    let original = first.read_latest_window(CHANNEL, false, 10)?.unwrap();
    let original_order: i64 = original.posts[0]
        .reaction_observation
        .as_deref()
        .unwrap()
        .parse()
        .unwrap();
    let older_page = first.begin_channel_load(CHANNEL)?;
    let ReactionRead::Needed { load: older } =
        first.begin_live_reaction_load(address.clone(), true)?
    else {
        panic!("the selected post requires a signed exact read without an event");
    };
    let ReactionRead::Needed { load: held } =
        first.begin_live_reaction_load(address.clone(), false)?
    else {
        panic!("an event reader can also have the previous watermark");
    };
    let ReactionRead::Needed { load: later } =
        second.begin_live_reaction_load(address.clone(), true)?
    else {
        panic!("a subsequent exact observation needs its own ticket");
    };
    assert!(first.store_live_reactions(older, vec![])?.is_none());
    let newer = second
        .store_live_reactions(later, serde_json::from_value(current.clone()).unwrap())?
        .expect("the latest window has committed the exact projection");
    let committed = serde_json::to_value(&newer).unwrap();
    let cache = first.read_latest_window(CHANNEL, false, 10)?.unwrap();
    let public = serde_json::to_value(&cache.posts[0]).unwrap();
    assert_eq!(public["reactionObservation"], committed["observation"]);
    assert!(
        public["reactionObservation"]
            .as_str()
            .unwrap()
            .parse::<i64>()
            .unwrap()
            > original_order
    );
    assert_eq!(public["reactions"], current);
    assert_eq!(
        first.store_live_reactions(held, serde_json::from_value(stale.clone()).unwrap())?,
        Some(newer)
    );
    first.apply_channel_window(
        older_page,
        &window(latest, &[ROOT], &[post(ROOT, 50, Some(stale))]),
    )?;
    assert!(matches!(
        first.begin_live_reaction_load(address.clone(), false)?,
        ReactionRead::Confirmed { snapshot } if serde_json::to_value(&snapshot.reactions).unwrap() == current
    ));
    drop(first);
    drop(second);
    let mut cold = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut cold, ROOT)?, Some(current));
    assert!(matches!(
        AccountHistory::open(dir.path(), &account(BASE, BOB)),
        Err(HistoryError::OwnerConflict)
    ));

    let ReactionRead::Needed { load } = cold.begin_live_reaction_load(address.clone(), true)?
    else {
        panic!("the post was visible before the response was held");
    };
    let remove = cold.begin_channel_load(CHANNEL)?;
    cold.apply_channel_page(
        remove,
        &[PostChange::Remove {
            id: ROOT.into(),
            channel_id: CHANNEL.into(),
        }],
    )?;
    assert!(cold.store_live_reactions(load, vec![])?.is_none());
    let before = cold.read(crate::history::reactions::projection)?;
    assert!(matches!(
        cold.begin_live_reaction_load(address, true)?,
        ReactionRead::Unavailable
    ));
    assert_eq!(cold.read(crate::history::reactions::projection)?, before);
    Ok(())
}

#[test]
fn watermark_migration_preserves_v45_reactions_and_old_writer_cannot_reopen()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..45])?;
    let owner = old.restore(&identity)?;
    let row = reaction(ROOT, BOB, "wave", CHANNEL);
    let event = json!([row.clone()]);
    let typed: Vec<crate::history::PostReaction> = serde_json::from_value(event.clone()).unwrap();
    let payload = crate::history::reactions::encode(&typed, ROOT, CHANNEL)?;
    old.write(&owner, |tx| {
        let clock = crate::history::posts::reserve_observation(tx)?;
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
                                      reactions,reaction_update_at,reaction_observation)
             VALUES (?1,?2,?3,1,100,0,'','cached','',0,?4,100,?5)",
            params![ROOT, CHANNEL, ALICE, payload, clock],
        )?;
        Ok(())
    })?;
    let mut interrupted = MIGRATIONS[..45]
        .iter()
        .map(|step| Migration {
            statements: step.statements,
            objects: step.objects,
        })
        .collect::<Vec<_>>();
    const BROKEN: &[&str] = &[
        MIGRATIONS[45].statements[0],
        "INSERT INTO missing_table VALUES (1)",
    ];
    interrupted.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[45].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &interrupted),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT reactions FROM history_post WHERE id=?1",
            [ROOT],
            |row| row.get::<_, String>(0)
        ))?,
        payload,
    );
    let mut current = AccountHistory::open(dir.path(), &identity)?;
    assert_eq!(stored(&mut current, ROOT)?, Some(event));
    current.read(|tx| {
        let watermark: Option<i64> = tx.query_row(
            "SELECT reaction_event_observation FROM history_post WHERE id=?1",
            [ROOT],
            |row| row.get(0),
        )?;
        assert_eq!(watermark, None);
        for predicate in [
            "reaction_event_observation <= coalesce(reaction_observation,0)",
            "reaction_event_observation > coalesce(reaction_observation,0)",
        ] {
            let sql = format!(
                "EXPLAIN QUERY PLAN SELECT reactions FROM history_post WHERE id=?1 AND channel_id=?2 AND {predicate}"
            );
            let plan: String = tx.query_row(&sql, params![ROOT, CHANNEL], |row| row.get(3))?;
            assert!(plan.contains("USING PRIMARY KEY") && !plan.contains("SCAN"), "{plan}");
        }
        Ok(())
    })?;
    assert!(matches!(
        old.write(&owner, |_| panic!("v45 attempted to write v46")),
        Err::<(), _>(HistoryError::UnsupportedSchema)
    ));
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..45]),
        Err(HistoryError::UnsupportedSchema)
    ));
    Ok(())
}
