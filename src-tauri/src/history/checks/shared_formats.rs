use super::{ALICE, BOB, account};
use crate::history::{
    AccountHistory, HistoryDatabase, HistoryError,
    composer_preferences::{RecentSchedule, RecentScheduleAction},
    filename,
    profiles::{ChannelProfile, ProfileQuery},
    schema::MIGRATIONS,
};
use rusqlite::params;
use serde_json::json;
use std::{fs, path::Path};
use tempfile::tempdir;

const SITE: &str = "https://shared-history-formats.example.test/chat";
const TEAM: &str = "tttttttttttttttttttttttttt";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const MIXED: &str = "mmmmmmmmmmmmmmmmmmmmmmmmmm";
const POST: &str = "pppppppppppppppppppppppppp";
const REMINDER_SOURCE: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const ATTEMPT: &str = "ssssssssssssssssssssssssss";
const PENDING: i64 = 1_900_000_000_000;

fn populated(root: &Path, version: usize) -> HistoryDatabase {
    let mut db = HistoryDatabase::open_with(root, SITE, &MIGRATIONS[..version]).unwrap();
    let owner = db.restore(&account(SITE, ALICE)).unwrap();
    db.write(&owner, |tx| {
        tx.execute_batch(
            "INSERT INTO team_directory(owner,published) VALUES (1,1);
             INSERT INTO history_post_observation(owner,priority) VALUES (1,50);
             INSERT INTO composer_recent_schedule(owner,scheduled_at,updated_at,write_revision)
             VALUES (1, 1900000000600, 40, 4);",
        )?;
        tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES (0,?1,'work','Work')", [TEAM])?;
        tx.execute("INSERT INTO sidebar_team(team_id,published) VALUES (?1,1)", [TEAM])?;
        tx.execute(
            "INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
             VALUES (?1,0,?2,'O','room','Room','','',0,0)",
            params![TEAM, CHANNEL],
        )?;
        tx.execute(
            "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,delete_at,
             last_picture_update,is_bot,is_guest,remote_username,name_observation,time_zone)
             VALUES (?1,'alice','Alice','','A','Maintainer',60,0,17,1,0,'',11,'Europe/Moscow')",
            [ALICE],
        )?;
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             VALUES (?1,?2,?3,10,20,0,'reminder','Original body','',0)",
            [POST, CHANNEL, ALICE],
        )?;
        tx.execute(
            "INSERT INTO schedule_attempt(channel_id,root_id,id,team_id,direct,scheduled_at,selected,file_ids)
             VALUES (?1,'',?2,?3,0,?4,'[]','[]')",
            params![CHANNEL, ATTEMPT, TEAM, PENDING],
        )?;
        if version >= 56 {
            tx.execute("UPDATE channel_profile SET bot_description='native fixture' WHERE id=?1", [ALICE])?;
        }
        if version >= 57 {
            tx.execute("UPDATE schedule_attempt SET manual_selected_at=31 WHERE id=?1", [ATTEMPT])?;
        }
        if version >= 58 {
            tx.execute(
                "INSERT INTO channel_profile_visibility(id,granted_observation,denied_observation) VALUES (?1,11,0),(?2,0,21)",
                [ALICE, BOB],
            )?;
        }
        if version >= 58 {
            tx.execute("INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,is_bot,is_guest,remote_username,name_observation) VALUES (?1,'mixed-alias','Current','','','Previous',100,1,0,'',30)",[MIXED])?;
            tx.execute("INSERT INTO channel_profile_visibility(id,granted_observation,denied_observation) VALUES (?1,30,20)",[MIXED])?;
        }
        if version >= 59 {
            tx.execute("INSERT INTO pending_recent_schedule(owner,scheduled_at,updated_at,phase) VALUES (1,?1,81,1)", [PENDING])?;
        }
        if version >= 60 {
            tx.execute(
                "UPDATE history_post SET reminder_observation=31,reminder_update_at=20,reminder_target=?2 WHERE id=?1",
                params![POST, json!({"postId":REMINDER_SOURCE,"teamName":"work"}).to_string()],
            )?;
        }
        // 61 and 62 shipped in the same commit, so a 61 fixture has the newly
        // added column but has never had a writer for it. A 62 fixture has.
        if version == 62 {
            tx.execute("UPDATE composer_recent_schedule SET latest_selection_at=95 WHERE owner=1", [])?;
        }
        Ok(())
    }).unwrap();
    db
}

fn verify_populated(root: &Path, source: usize) {
    let mut history = AccountHistory::open(root, &account(SITE, ALICE)).unwrap();
    let lookup = history
        .read_profiles(&ProfileQuery {
            ids: vec![ALICE.to_owned(), BOB.to_owned()],
            usernames: vec!["alice".to_owned()],
        })
        .unwrap();
    assert_eq!(
        lookup.usernames.get("alice").map(String::as_str),
        (source < 58).then_some(ALICE),
        "an older profile body survives even when the previous alias cannot be proven",
    );
    assert_eq!(
        lookup.profiles[ALICE].time_zone.as_deref(),
        Some("Europe/Moscow")
    );
    assert!(!lookup.profiles.contains_key(BOB));
    assert_eq!(
        lookup.profiles[ALICE].bot_description.as_deref(),
        (source >= 56).then_some("native fixture")
    );
    let reminder = history.read_post(POST).unwrap().unwrap();
    assert_eq!(reminder.message, "Original body");
    let target = json!({"kind":"target","postId":REMINDER_SOURCE,"teamName":"work"});
    assert_eq!(
        serde_json::to_value(reminder).unwrap()["reminderTarget"],
        if source >= 60 {
            target
        } else {
            serde_json::Value::Null
        }
    );
    let attempt = history
        .read_schedule_attempt(TEAM, CHANNEL, None)
        .unwrap()
        .unwrap();
    assert_eq!(attempt.id, ATTEMPT);
    assert_eq!(attempt.manual_selected_at, (source >= 57).then_some(31));
    let pending = (59..62).contains(&source);
    let expected = if pending {
        json!({"scheduledAt":PENDING,"updatedAt":81})
    } else {
        json!({"scheduledAt":1_900_000_000_600_i64,"updatedAt":40})
    };
    assert_eq!(
        serde_json::to_value(history.read_composer_preferences().unwrap()).unwrap()["recentSchedule"],
        expected
    );
    let pending_read = history.prepare_recent_schedule(None).unwrap();
    let expected_pending = if pending {
        Some((
            RecentSchedule::new(PENDING, 81),
            RecentScheduleAction::Check,
        ))
    } else {
        None
    };
    assert_eq!(pending_read, expected_pending);
    history.read(|tx| {
        let bot: Option<String> = tx.query_row("SELECT bot_description FROM channel_profile WHERE id=?1", [ALICE], |r| r.get(0))?;
        assert_eq!(bot.as_deref(), (source >= 56).then_some("native fixture"));
        let manual: Option<i64> = tx.query_row("SELECT manual_selected_at FROM schedule_attempt WHERE id=?1", [ATTEMPT], |r| r.get(0))?;
        assert_eq!(manual, (source >= 57).then_some(31));
        let stamp: Option<i64> = tx.query_row("SELECT name_observation FROM channel_profile WHERE id=?1",[ALICE],|r|r.get(0))?;
        assert_eq!(stamp,None);
        let mixed: i64 = tx.query_row("SELECT count(*) FROM channel_profile WHERE username='mixed-alias'",[],|r|r.get(0))?;
        assert_eq!(mixed,0);
        let barrier: i64 = tx.query_row("SELECT count(*) FROM channel_profile_visibility WHERE granted_observation=30 AND denied_observation=20",[],|r|r.get(0))?;
        assert_eq!(barrier, i64::from(source >= 58));
        let visible: i64 = tx.query_row("SELECT count(*) FROM channel_profile_visibility WHERE (granted_observation=11 AND denied_observation=0) OR (granted_observation=0 AND denied_observation=21)", [], |r| r.get(0))?;
        assert_eq!(visible, if source >= 58 { 2 } else { 0 });
        let pending: i64 = tx.query_row("SELECT count(*) FROM pending_recent_schedule WHERE scheduled_at=?1 AND updated_at=81 AND phase=1", [PENDING], |r| r.get(0))?;
        assert_eq!(pending, i64::from(source >= 59));
        let (target, observed, update): (Option<String>, Option<i64>, Option<i64>) = tx.query_row("SELECT reminder_target,reminder_observation,reminder_update_at FROM history_post WHERE id=?1", [POST], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
        let expected = json!({"postId":REMINDER_SOURCE,"teamName":"work"}).to_string();
        assert_eq!(target.as_deref(), (source >= 60).then_some(expected.as_str()));
        assert_eq!((observed, update), if source >= 60 { (Some(31), Some(20)) } else { (None, None) });
        let latest: i64 = tx.query_row("SELECT latest_selection_at FROM composer_recent_schedule WHERE owner=1", [], |r| r.get(0))?;
        assert_eq!(latest, if source == 62 { 95 } else { 40 });
        let integrity: String = tx.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
        assert_eq!(integrity, "ok");
        Ok(())
    }).unwrap();
}

#[test]
fn shared_formats_populated_55_through_62_upgrade_and_reject_all_older_openers() {
    for source in 55..=62 {
        let root = tempdir().unwrap();
        let mut original = populated(root.path(), source);
        let alice = account(SITE, ALICE);
        let owner = original.restore(&alice).unwrap();
        {
            let mut current = HistoryDatabase::open(root.path(), SITE).unwrap();
            assert_eq!(current.version as usize, MIGRATIONS.len());
            assert!(current.restore(&alice).unwrap() == owner);
        }
        assert_eq!(
            original.read(&owner, |_| Ok(())),
            Err(HistoryError::UnsupportedSchema)
        );
        assert_eq!(
            original.write(&owner, |tx| tx.execute("DELETE FROM channel_profile", [])),
            Err(HistoryError::UnsupportedSchema)
        );
        drop(original);
        let path = root.path().join("history").join(filename(SITE));
        let before = fs::read(&path).unwrap();
        for reader in 55..=62 {
            assert_eq!(
                HistoryDatabase::open_with(root.path(), SITE, &MIGRATIONS[..reader]).err(),
                Some(HistoryError::UnsupportedSchema),
                "source v{source}, reader v{reader}"
            );
        }
        assert_eq!(fs::read(path).unwrap(), before);
        verify_populated(root.path(), source);
        println!(
            "v{source} -> current: populated and owner intact, cached reads work, all 8 older openers reject without modifying the DB"
        );
    }
}

#[test]
fn shared_formats_only_a_complete_reply_restores_profiles_with_legacy_refusals() {
    let alice = account(SITE, ALICE);
    for (target, prior_grant) in [(BOB, 0), (MIXED, 30)] {
        let root = tempdir().unwrap();
        drop(populated(root.path(), 62));
        let mut history = AccountHistory::open(root.path(), &alice).unwrap();
        let load = history.begin_profile_load().unwrap();
        let partial = ChannelProfile {
            id: target.to_owned(),
            username: "partial-alias".to_owned(),
            first_name: "Provisional".to_owned(),
            last_name: String::new(),
            nickname: String::new(),
            position: String::new(),
            update_at: None,
            delete_at: None,
            last_picture_update: None,
            is_bot: true,
            is_guest: false,
            remote_username: String::new(),
            name_observation: None,
            time_zone: None,
            time_zone_automatic: None,
            bot_description: None,
        };
        let query = ProfileQuery {
            ids: vec![target.to_owned()],
            usernames: ["partial-alias", "mixed-alias", "restored-alias"]
                .map(str::to_owned)
                .to_vec(),
        };
        let observed = history.store_profiles(load, vec![partial.clone()]).unwrap();
        assert!(observed.profiles.is_empty(), "{target}: {observed:?}");
        drop(history);
        let mut history = AccountHistory::open(root.path(), &alice).unwrap();
        let read = history.read_profiles(&query).unwrap();
        assert!(
            read.profiles.is_empty() && read.usernames.is_empty(),
            "migrated profile became visible without a full response for {target}: {read:?}"
        );

        let load = history.begin_profile_load().unwrap();
        let mut current = ChannelProfile {
            username: "restored-alias".to_owned(),
            first_name: "Restored".to_owned(),
            position: "Only from the complete response".to_owned(),
            update_at: Some(1),
            last_picture_update: Some(17),
            bot_description: Some("Current description".to_owned()),
            ..partial
        };
        let observed = history.store_profiles(load, vec![current.clone()]).unwrap();
        let stamp = observed.profiles[0].name_observation.clone().unwrap();
        assert!(stamp.parse::<i64>().unwrap() > prior_grant);
        current.name_observation = Some(stamp);
        assert_eq!(observed.profiles, [current.clone()]);
        drop(history);
        let saved = AccountHistory::open(root.path(), &alice)
            .unwrap()
            .read_profiles(&query)
            .unwrap();
        assert_eq!(saved.profiles.values().collect::<Vec<_>>(), [&current]);
        assert_eq!(
            saved.usernames.into_iter().collect::<Vec<_>>(),
            [(current.username, current.id)]
        );
    }
}
