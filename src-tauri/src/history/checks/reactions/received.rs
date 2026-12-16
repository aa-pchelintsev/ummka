use super::{ALICE, BASE, BOB, CHANNEL, REPLY, ROOT, account, post, reaction};
use crate::history::{
    AccountHistory, HistoryDatabase, HistoryError, ReactionRead,
    received::CANDIDATES,
    schema::{MIGRATIONS, Migration},
};
use rusqlite::params;
use serde_json::json;

const TEAM: &str = "tttttttttttttttttttttttttt";
const OTHER: &str = "oooooooooooooooooooooooooo";

fn catalog(view: &mut AccountHistory) -> Result<(), HistoryError> {
    view.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
        for (i, team) in (0_i64..).zip([TEAM, OTHER]) {
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(?1,?2,?2,?2)",params![i,team])?;
            tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",[team])?;
        }
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                    VALUES(?1,0,?2,'P','channel','Channel','','',0,0)", params![TEAM,CHANNEL])?;
        Ok(())
    })
}

#[test]
fn received_reactions_follow_the_accepted_snapshot_and_access() -> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    let older = view.begin_channel_load(CHANNEL)?;
    let load = view.begin_channel_load(CHANNEL)?;
    let mut latest = reaction(REPLY, BOB, "wave", CHANNEL);
    latest["updateAt"] = json!(1_795_970_051_300_i64);
    let changes = [
        post(
            ROOT,
            10,
            Some(json!([reaction(ROOT, ALICE, "wave", CHANNEL)])),
        ),
        post(
            REPLY,
            10,
            Some(json!([
                reaction(REPLY, ALICE, "wave", CHANNEL),
                latest,
                reaction(REPLY, BOB, "heart", "")
            ])),
        ),
    ]
    .map(|p| serde_json::from_value(p).unwrap());
    view.apply_channel_page(load, &changes)?;
    view.apply_channel_page(
        older,
        &[serde_json::from_value(post(REPLY, 10, Some(json!([])))).unwrap()],
    )?;
    let partial = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_page(
        partial,
        &[serde_json::from_value(post(REPLY, 11, None)).unwrap()],
    )?;
    drop(view);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let page = view.read_received_reactions(TEAM, None, 30)?;
    assert_eq!(page.items.len(), 1);
    assert_eq!(page.items[0].at, 1_795_970_051_300);
    assert_eq!(page.items[0].post.reactions.as_ref().unwrap().len(), 2);
    assert_eq!(view.read_post(REPLY)?.unwrap().reactions.unwrap().len(), 3);
    assert!(
        view.read_received_reactions(OTHER, None, 30)?
            .items
            .is_empty()
    );
    let address = crate::realtime::PostReactionAddress {
        channel_id: CHANNEL.into(),
        post_id: REPLY.into(),
    };
    let ReactionRead::Needed { load } = view.begin_live_reaction_load(address, true)? else {
        panic!()
    };
    view.store_live_reactions(
        load,
        serde_json::from_value(json!([reaction(REPLY, BOB, "heart", "")])).unwrap(),
    )?;
    assert_eq!(
        view.read_received_reactions(TEAM, None, 1)?.items[0].at,
        1_795_970_051_245
    );
    view.write(|tx| {
        tx.execute(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,?2,1,1)",
            [CHANNEL, ROOT],
        )
    })?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    view.write(|tx| tx.execute("DELETE FROM history_access", []))?;
    view.revoke_deleted_bodies(&[(CHANNEL.into(), ROOT.into(), true)])?;
    assert!(
        view.read_received_reactions(TEAM, None, 30)?
            .items
            .is_empty()
    );
    Ok(())
}

#[test]
fn received_migration_retries_and_pages_by_index_across_denied_neighbors()
-> Result<(), HistoryError> {
    let dir = tempfile::tempdir().unwrap();
    let identity = account(BASE, ALICE);
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..98])?;
    let owner = old.restore(&identity)?;
    old.write(&owner,|tx|{
        tx.execute("WITH RECURSIVE numbers(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM numbers WHERE i<5000)
            INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,
            reactions,reaction_update_at,reaction_observation,from_webhook)
            SELECT printf('%026d',i),?1,CASE WHEN i=65 THEN ?3 ELSE ?2 END,1,100,0,CASE WHEN i=64 THEN 'system_join_channel' ELSE '' END,'saved','',0,
            CASE WHEN i<=65 THEN json_array(json_array(?3,'wave',1,80,json('false'),null)) END,100,1,i=63 FROM numbers",
            params![CHANNEL,ALICE,BOB])?;
        tx.execute("INSERT INTO permalink_restriction(channel_id,post_id) VALUES(?1,printf('%026d',35))",[CHANNEL])?;
        Ok(())
    })?;
    let mut steps = MIGRATIONS[..99]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    const BROKEN: &[&str] = &[MIGRATIONS[99].statements[0], "SELECT * FROM missing_table"];
    steps.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[99].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &steps),
        Err(HistoryError::Storage)
    ));
    assert_eq!(
        old.read(&owner, |tx| tx.query_row(
            "SELECT count(*) FROM history_post",
            [],
            |r| r.get::<_, i64>(0)
        ))?,
        5000
    );
    drop(old);
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    catalog(&mut view)?;
    view.write(|tx| tx.execute_batch("ANALYZE"))?;
    view.read(|tx| {
        let plan = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {CANDIDATES}"))?
            .query_map(params![TEAM, 81, ""], |r| r.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?
            .join(" ");
        assert!(
            plan.contains("SEARCH p USING INDEX history_received_order")
                && !plan.contains("TEMP B-TREE"),
            "{plan}"
        );
        Ok(())
    })?;
    drop(view);
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..98]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut view = AccountHistory::open(dir.path(), &identity)?;
    let mut before = None;
    let mut ids = Vec::new();
    for count in [30, 30, 1] {
        let page = view.read_received_reactions(TEAM, before, 30)?;
        assert_eq!(page.items.len(), count);
        ids.extend(
            page.items
                .into_iter()
                .map(|item| item.post.id.parse::<i32>().unwrap()),
        );
        before = page.next;
    }
    assert!(before.is_none());
    assert_eq!(ids, (1..=62).rev().filter(|n| *n != 35).collect::<Vec<_>>());
    Ok(())
}
