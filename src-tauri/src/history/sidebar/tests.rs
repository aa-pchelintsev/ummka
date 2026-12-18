use super::*;
use crate::history::{
    DirectoryTeam, HistoryDatabase,
    schema::{MIGRATIONS, Migration},
};
use crate::sessions::Account;
use SidebarSelectionMode::{ChooseActive, RestorePrevious};
use std::{path::Path, time::Instant};
use tempfile::tempdir;

const URL: &str = "https://sidebar.example.test/mm";
const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const TEAM: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const OTHER: &str = "cccccccccccccccccccccccccc";

fn account() -> Account {
    Account::new(URL, USER).unwrap()
}
fn open(root: &Path) -> AccountHistory {
    AccountHistory::open(root, &account()).unwrap()
}
fn teams(db: &mut AccountHistory, ids: &[&str]) {
    let load = db.begin_team_directory_load().unwrap();
    let rows = ids
        .iter()
        .map(|id| DirectoryTeam {
            id: (*id).into(),
            name: (*id).into(),
            display_name: (*id).into(),
            preference_rank: None,
            roles: Some("team_user".into()),
            group_constrained: None,
            last_team_icon_update: None,
        })
        .collect::<Vec<_>>();
    assert!(db.store_team_directory(load, &rows, None).unwrap());
}
fn sidebar(count: usize) -> SidebarData {
    let channels: Vec<_> = (0..count)
        .map(|n| SidebarChannel {
            id: format!("{n:026}"),
            kind: if n % 2 == 0 { "D" } else { "O" }.into(),
            name: format!("room-{n}"),
            display_name: format!("Room {n}"),
            header: "A header".into(),
            purpose: "Discussion".into(),
            create_at: Some(120),
            delete_at: 0,
            last_post_at: Some(379),
            last_root_post_at: Some(371),
            total_msg_count: Some(61),
            total_msg_count_root: Some(58),
            last_viewed_at: Some(295),
            msg_count: Some(55),
            msg_count_root: Some(54),
            mention_count: Some(2),
            mention_count_root: Some(1),
            urgent_mention_count: None,
            muted: n % 3 == 0,
            roles: Some("channel_user custom_writer".into()),
            shared: Some(n % 3 == 1),
            group_constrained: None,
        })
        .collect();
    let categories = if channels.is_empty() {
        Vec::new()
    } else {
        vec![SidebarCategory {
            id: "custom_category".into(),
            kind: "custom".into(),
            display_name: "Primary".into(),
            sorting: "manual".into(),
            collapsed: false,
            muted: true,
            channel_ids: channels.iter().rev().map(|row| row.id.clone()).collect(),
        }]
    };
    SidebarData {
        channels,
        categories,
    }
}
fn save(db: &mut AccountHistory, team: &str, data: &SidebarData) {
    let load = db.begin_sidebar_load(team).unwrap().unwrap();
    assert!(db.store_sidebar(load, data).unwrap());
}

#[test]
fn distinguishes_cold_and_empty_and_preserves_the_latest_committed_choice_per_team() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    let rows = sidebar(3);
    assert!(a.begin_sidebar_load(TEAM).unwrap().is_none());
    teams(&mut a, &[TEAM, OTHER]);
    assert_eq!(a.read_sidebar(TEAM).unwrap(), None);
    save(&mut a, TEAM, &sidebar(0));
    assert_eq!(b.read_sidebar(TEAM).unwrap().unwrap().data, sidebar(0));
    save(&mut a, TEAM, &rows);
    save(&mut b, OTHER, &rows);
    let earlier = a.begin_sidebar_load(TEAM).unwrap().unwrap();
    let latest = b.begin_sidebar_load(TEAM).unwrap().unwrap();
    assert!(
        a.select_sidebar_channel(TEAM, &rows.channels[2].id)
            .unwrap()
            .is_some()
    );
    assert!(
        b.select_sidebar_channel(OTHER, &rows.channels[1].id)
            .unwrap()
            .is_some()
    );
    assert!(a.select_sidebar_channel(TEAM, USER).unwrap().is_none());
    assert!(!a.store_sidebar(earlier, &sidebar(0)).unwrap());
    assert!(b.store_sidebar(latest, &rows).unwrap());
    teams(&mut a, &[OTHER, TEAM]);
    let saved = open(root.path()).read_sidebar(TEAM).unwrap().unwrap();
    assert_eq!(
        saved.selected_channel.as_deref(),
        Some(rows.channels[2].id.as_str())
    );
    assert_eq!(saved.data, rows);
    save(&mut a, TEAM, &sidebar(1));
    assert_eq!(
        b.read_sidebar(TEAM).unwrap().unwrap().selected_channel,
        None
    );
    assert_eq!(
        b.read_sidebar(OTHER).unwrap().unwrap().selected_channel,
        Some(rows.channels[1].id.clone())
    );
}

#[test]
fn membership_loss_and_new_logins_invalidate_outstanding_loads() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let rows = sidebar(2);
    teams(&mut db, &[TEAM, OTHER]);
    save(&mut db, TEAM, &rows);
    save(&mut db, OTHER, &rows);
    let excluded = db.begin_sidebar_load(TEAM).unwrap().unwrap();
    teams(&mut db, &[OTHER]);
    let mut offline = open(root.path());
    assert_eq!(offline.read_sidebar(TEAM).unwrap(), None);
    assert_eq!(offline.read_sidebar(OTHER).unwrap().unwrap().data, rows);
    teams(&mut db, &[TEAM, OTHER]);
    assert!(!db.store_sidebar(excluded, &rows).unwrap());
    let old = db.begin_sidebar_load(OTHER).unwrap().unwrap();
    db.database.new_login(&account()).unwrap();
    let mut fresh = open(root.path());
    assert_eq!(db.read_sidebar(OTHER), Err(HistoryError::StaleOwner));
    assert_eq!(
        fresh.store_sidebar(old, &rows),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(fresh.read_sidebar(OTHER).unwrap().unwrap().data, rows);
    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    assert_eq!(fresh.read_sidebar(OTHER), Err(HistoryError::StaleOwner));
    let mut new = open(root.path());
    for table in [
        "sidebar_team",
        "sidebar_channel",
        "sidebar_category",
        "sidebar_item",
    ] {
        assert_eq!(
            new.read(
                |tx| tx.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
            )
            .unwrap(),
            0
        );
    }
}

#[test]
fn invalid_or_partial_replacements_never_publish() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM]);
    let saved = sidebar(3);
    save(&mut db, TEAM, &saved);
    db.select_sidebar_channel(TEAM, &saved.channels[1].id)
        .unwrap();
    let before = db.read_sidebar(TEAM).unwrap();
    for change in [0, 1, 2, 3] {
        let mut bad = sidebar(2);
        match change {
            0 => bad.channels[1].id = bad.channels[0].id.clone(),
            1 => bad.channels[0].kind = "invalid".into(),
            2 => bad.categories[0].channel_ids[0] = USER.into(),
            _ => bad.channels[1].msg_count = Some(-1),
        }
        let load = db.begin_sidebar_load(TEAM).unwrap().unwrap();
        assert_eq!(
            db.store_sidebar(load, &bad),
            Err(HistoryError::InvalidDirectory)
        );
    }
    db.write(|tx|tx.execute_batch("CREATE TEMP TRIGGER fail_category BEFORE INSERT ON sidebar_category BEGIN SELECT RAISE(ABORT,'fixture'); END;")).unwrap();
    let load = db.begin_sidebar_load(TEAM).unwrap().unwrap();
    assert_eq!(
        db.store_sidebar(load, &sidebar(1)),
        Err(HistoryError::Storage)
    );
    drop(db);
    assert_eq!(open(root.path()).read_sidebar(TEAM).unwrap(), before);
}

#[test]
fn version_five_opens_populated_prior_formats_and_older_readers_preserve_the_new_data() {
    let rows = sidebar(1);
    for version in 1..=4 {
        let root = tempdir().unwrap();
        let mut previous =
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).unwrap();
        let owner = previous.restore(&account()).unwrap();
        if version >= 2 {
            previous.write(&owner,|tx|tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                    VALUES(?1,?2,?3,1,1,0,'','kept','',0)",params![USER,OTHER,USER])).unwrap();
        }
        if version == 4 {
            previous.write(&owner,|tx|tx.execute_batch("INSERT INTO team_directory(owner,published) VALUES(1,1);
                INSERT INTO joined_team(position,team_id,name,display_name,selected) VALUES(0,'bbbbbbbbbbbbbbbbbbbbbbbbbb','kept','Kept',1);")).unwrap();
        }
        drop(previous);
        let mut next = open(root.path());
        assert_eq!(next.read_sidebar(TEAM).unwrap(), None);
        if version == 4 {
            assert_eq!(
                next.read_team_directory()
                    .unwrap()
                    .unwrap()
                    .selected_team
                    .as_deref(),
                Some(TEAM)
            );
        } else {
            teams(&mut next, &[TEAM]);
        }
        save(&mut next, TEAM, &rows);
        drop(next);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]),
            Err(HistoryError::UnsupportedSchema)
        ));
        let mut reopened = open(root.path());
        assert_eq!(reopened.read_sidebar(TEAM).unwrap().unwrap().data, rows);
        if version >= 2 {
            assert_eq!(reopened.read_post(USER).unwrap().unwrap().message, "kept");
        }
    }
}

#[test]
fn upgrades_populated_directories_with_unknown_roles_and_restores_the_next_assignments() {
    for version in [5, 7, 12] {
        let root = tempdir().unwrap();
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner, |tx| {
            tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,selected)
                        VALUES(0,?1,'old-team','Old team',1)", [TEAM])?;
            tx.execute("INSERT INTO sidebar_team(team_id,published,selected_channel) VALUES(?1,1,?2)", [TEAM, OTHER])?;
            tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                        VALUES(?1,0,?2,'O','old-room','Old room','','',0,0)", [TEAM, OTHER])?;
            Ok(())
        }).unwrap();
        drop(old);
        if version == 12 {
            let mut broken: Vec<_> = MIGRATIONS[..12]
                .iter()
                .map(|m| Migration {
                    statements: m.statements,
                    objects: m.objects,
                })
                .collect();
            const INTERRUPTED: &[&str] = &[
                MIGRATIONS[12].statements[0],
                "ALTER TABLE missing ADD COLUMN roles TEXT",
            ];
            broken.push(Migration {
                statements: INTERRUPTED,
                objects: MIGRATIONS[12].objects,
            });
            assert!(matches!(
                HistoryDatabase::open_with(root.path(), URL, &broken),
                Err(HistoryError::Storage)
            ));
            // Validating the old fingerprint checks that the first ALTER rolled back.
            let prior = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..12]).unwrap();
            assert_eq!(prior.version, 12);
        }
        let mut next = open(root.path());
        let mut team = next.read_team_directory().unwrap().unwrap();
        let mut channels = next.read_sidebar(TEAM).unwrap().unwrap();
        assert_eq!(team.selected_team.as_deref(), Some(TEAM));
        assert_eq!(channels.selected_channel.as_deref(), Some(OTHER));
        assert_eq!(team.teams[0].name, "old-team");
        assert_eq!(channels.data.channels[0].name, "old-room");
        assert_eq!(team.teams[0].roles, None);
        assert_eq!(channels.data.channels[0].roles, None);
        let load = next.begin_team_directory_load().unwrap();
        team.teams[0].roles = Some(String::new());
        assert!(next.store_team_directory(load, &team.teams, None).unwrap());
        channels.data.channels[0].roles = Some("custom_writer channel_user".into());
        save(&mut next, TEAM, &channels.data);
        let updated = next.read_sidebar(TEAM).unwrap().unwrap();
        assert_ne!(channels.member_orders, updated.member_orders);
        channels.member_orders = updated.member_orders;
        assert_ne!(channels.total_orders, updated.total_orders);
        channels.total_orders = updated.total_orders;
        drop(next);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]),
            Err(HistoryError::UnsupportedSchema)
        ));
        let mut reopened = open(root.path());
        assert_eq!(reopened.read_team_directory().unwrap().unwrap(), team);
        assert_eq!(reopened.read_sidebar(TEAM).unwrap().unwrap(), channels);
    }
}

#[test]
fn sidebar_keeps_missing_read_state_distinct_from_zero_and_large_orders() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM]);
    let data = sidebar(2);
    save(&mut db, TEAM, &data);
    let absent = &data.channels[0].id;
    let present = &data.channels[1].id;
    db.write(|tx| {
        tx.execute(
            "DELETE FROM channel_read_state WHERE channel_id=?1",
            [absent],
        )?;
        tx.execute(
            "UPDATE channel_read_state SET member_order=0, total_order=?2 WHERE channel_id=?1",
            params![present, i64::MAX],
        )?;
        Ok(())
    })
    .unwrap();
    drop(db);
    let saved = open(root.path()).read_sidebar(TEAM).unwrap().unwrap();
    assert_eq!(saved.data.channels.len(), 2);
    assert_eq!(saved.data.channels[0].id, *absent);
    assert_eq!(saved.data.channels[0].msg_count, None);
    assert_eq!(saved.data.channels[1], data.channels[1]);
    assert_eq!(
        saved.member_orders,
        BTreeMap::from([(present.clone(), "0".into())])
    );
    assert_eq!(
        saved.total_orders,
        BTreeMap::from([(present.clone(), i64::MAX.to_string())])
    );
}

#[test]
fn scoped_order_and_id_lookups_use_indexes_at_workspace_sizes() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM, OTHER]);
    for count in [107, 5000] {
        let data = sidebar(count);
        let began = Instant::now();
        save(&mut db, TEAM, &data);
        let written = began.elapsed();
        let began = Instant::now();
        let saved = db.read_sidebar(TEAM).unwrap().unwrap();
        let read = began.elapsed();
        let began = Instant::now();
        assert!(
            db.select_sidebar_channel(TEAM, &data.channels[count / 2].id)
                .unwrap()
                .is_some()
        );
        let chosen = began.elapsed();
        assert_eq!(saved.data, data);
        eprintln!("sidebar {count} rows: write {written:?}, read {read:?}, select {chosen:?}");
    }
    db.read(|tx| {
        for (sql, table) in [
            (READ_CHANNELS, "sidebar_channel"),
            (READ_CATEGORIES, "sidebar_category"),
            (READ_ITEMS, "sidebar_item"),
            (PRIOR_SELECTION, "sidebar_channel"),
        ] {
            let mut stmt = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
            let args: Vec<&str> = if sql == PRIOR_SELECTION {
                vec![TEAM, USER]
            } else {
                vec![TEAM]
            };
            let steps = stmt
                .query_map(rusqlite::params_from_iter(args), |r| r.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(steps.contains(&format!("SEARCH {table} USING")), "{steps}");
            assert!(!steps.contains("TEMP B-TREE"), "{steps}");
            if sql == READ_CHANNELS {
                assert!(
                    steps.contains("SEARCH channel_read_state USING PRIMARY KEY (channel_id=?)"),
                    "{steps}"
                );
            }
            if sql == PRIOR_SELECTION {
                assert!(steps.contains("channel_id=?"), "{steps}");
            }
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn upgrades_v15_preserving_unknown_sharing_old_policy_and_drafts() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..15]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
        tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,roles) VALUES(0,?1,'old','Old','team_user')",[TEAM])?;
        tx.execute("INSERT INTO sidebar_team(team_id,published,selected_channel) VALUES(?1,1,?2)",[TEAM,OTHER])?;
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted,roles) VALUES(?1,0,?2,'D','dm','DM','','',0,0,'channel_user')",[TEAM,OTHER])?;
        tx.execute("INSERT INTO workspace_settings(owner,server) VALUES(1,?1)",[r#"{"collapsedThreads":"always_on","separateUnreads":false,"nameFormat":"username","lockNameFormat":true}"#])?;
        tx.execute("INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES(?1,'','keep draft',lower(hex(randomblob(16))))",[OTHER])?;
        Ok(())
    }).unwrap();
    drop(old);
    let mut broken: Vec<_> = MIGRATIONS[..15]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    const FAIL: &[&str] = &[
        MIGRATIONS[15].statements[0],
        "ALTER TABLE missing ADD COLUMN shared INTEGER",
    ];
    broken.push(Migration {
        statements: FAIL,
        objects: MIGRATIONS[15].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, &broken),
        Err(HistoryError::Storage)
    ));
    drop(HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..15]).unwrap());
    let mut db = open(root.path());
    let mut catalog = db.read_sidebar(TEAM).unwrap().unwrap().data;
    assert_eq!(catalog.channels[0].shared, None);
    assert_eq!(catalog.channels[0].roles.as_deref(), Some("channel_user"));
    assert_eq!(db.read_draft(OTHER, None).unwrap().message, "keep draft");
    let policy =
        serde_json::to_value(db.read_workspace_settings().unwrap().server.unwrap()).unwrap();
    assert_eq!(policy["lockNameFormat"], true);
    assert!(policy.get("sharedChannelDMs").is_none());
    for shared in [true, false] {
        catalog.channels[0].shared = Some(shared);
        save(&mut db, TEAM, &catalog);
        assert_eq!(
            open(root.path())
                .read_sidebar(TEAM)
                .unwrap()
                .unwrap()
                .data
                .channels[0]
                .shared,
            Some(shared)
        );
    }
    drop(db);
    let mut current = HistoryDatabase::open(root.path(), URL).unwrap();
    current.purge(&owner).unwrap();
    drop(current);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..15]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut empty = open(root.path());
    assert!(empty.read_sidebar(TEAM).unwrap().is_none());
    assert!(empty.read_workspace_settings().unwrap().server.is_none());
    assert!(empty.read_draft(OTHER, None).unwrap().message.is_empty());
}

#[test]
fn upgrades_v18_group_constraints_without_replacing_the_team_channel_or_draft() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..18]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
        tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,selected) VALUES(0,?1,'north','North',1)", [TEAM])?;
        tx.execute("INSERT INTO sidebar_team(team_id,published,selected_channel) VALUES(?1,1,?2)", [TEAM,OTHER])?;
        tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted) VALUES(?1,0,?2,'P','private','Private','','',0,0)", [TEAM,OTHER])?;
        tx.execute("INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES(?1,'','keep draft',lower(hex(randomblob(16))))", [OTHER])?;
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES(?1,?2,?3,10,10,0,'','keep post','',0)", [USER,OTHER,USER])?;
        Ok(())
    }).unwrap();
    drop(old);

    const BROKEN: &[&str] = &[
        MIGRATIONS[18].statements[0],
        "ALTER TABLE missing ADD COLUMN group_constrained INTEGER",
    ];
    let mut broken: Vec<_> = MIGRATIONS[..18]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    broken.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[18].objects,
    });
    assert!(HistoryDatabase::open_with(root.path(), URL, &broken).is_err());
    drop(HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..18]).unwrap());

    let mut current = open(root.path());
    let team = current.read_team_directory().unwrap().unwrap();
    let channel = current.read_sidebar(TEAM).unwrap().unwrap();
    assert_eq!(team.selected_team.as_deref(), Some(TEAM));
    assert_eq!(channel.selected_channel.as_deref(), Some(OTHER));
    assert_eq!(team.teams[0].group_constrained, None);
    assert_eq!(channel.data.channels[0].group_constrained, None);
    let mut rows = team.teams;
    let mut data = channel.data;
    for (team_flag, channel_flag) in [(true, false), (false, true)] {
        rows[0].group_constrained = Some(team_flag);
        data.channels[0].group_constrained = Some(channel_flag);
        let ticket = current.begin_team_directory_load().unwrap();
        assert!(current.store_team_directory(ticket, &rows, None).unwrap());
        save(&mut current, TEAM, &data);
        drop(current);
        current = open(root.path());
        assert_eq!(current.read_team_directory().unwrap().unwrap().teams, rows);
        assert_eq!(current.read_sidebar(TEAM).unwrap().unwrap().data, data);
    }
    assert_eq!(
        current.read_draft(OTHER, None).unwrap().message,
        "keep draft"
    );
    assert_eq!(
        current.read_post(USER).unwrap().unwrap().message,
        "keep post"
    );
}

fn selection(db: &mut AccountHistory, team: &str) -> SidebarSelection {
    db.read_sidebar(team).unwrap().unwrap().selection
}

fn version(selection: &SidebarSelection) -> &str {
    match selection {
        SidebarSelection::Initial { version }
        | SidebarSelection::Channel { version, .. }
        | SidebarSelection::List { version } => version,
    }
}

#[test]
fn upgrades_selected_and_initial_v36_teams_and_preserves_new_state_on_downgrade() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..36]).unwrap();
    let owner = old.restore(&account()).unwrap();
    let rows = sidebar(1);
    let chosen = &rows.channels[0].id;
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO sidebar_team(team_id,published,selected_channel) VALUES(?1,1,?2),(?3,1,NULL)", params![TEAM, chosen, OTHER])?;
        for team in [TEAM, OTHER] {
            tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,
                delete_at,last_post_at,last_root_post_at,total_msg_count,total_msg_count_root,last_viewed_at,msg_count,
                msg_count_root,mention_count,mention_count_root,muted,create_at,roles,shared)
                VALUES(?1,0,?2,'D','room-0','Room 0','A header','Discussion',0,379,371,61,58,295,55,54,2,1,1,120,'channel_user custom_writer',0)",
                params![team, chosen])?;
            tx.execute("INSERT INTO sidebar_category(team_id,position,category_id,kind,display_name,sorting,collapsed,muted)
                VALUES(?1,0,'custom_category','custom','Primary','manual',0,1)",[team])?;
            tx.execute("INSERT INTO sidebar_item(team_id,category_position,position,channel_id) VALUES(?1,0,0,?2)",params![team,chosen])?;
        }
        Ok(())
    }).unwrap();
    let mut interrupted = MIGRATIONS[..36]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    const BROKEN: &[&str] = &[
        MIGRATIONS[36].statements[0],
        "ALTER TABLE missing ADD COLUMN version TEXT",
    ];
    interrupted.push(Migration {
        statements: BROKEN,
        objects: MIGRATIONS[36].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, &interrupted).err(),
        Some(HistoryError::Storage)
    );
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..36])
            .unwrap()
            .version,
        36
    );

    let mut new = open(root.path());
    let selected = selection(&mut new, TEAM);
    let initial = selection(&mut new, OTHER);
    assert!(
        matches!(&selected, SidebarSelection::Channel { channel_id, .. } if channel_id == chosen)
    );
    assert!(matches!(initial, SidebarSelection::Initial { .. }));
    assert_ne!(version(&initial), version(&selected));
    assert_eq!(new.read_sidebar(TEAM).unwrap().unwrap().data, rows);
    assert!(
        new.replace_sidebar_selection(
            TEAM,
            version(&selected),
            &SidebarSelectionDestination::List,
            ChooseActive
        )
        .unwrap()
    );
    assert_eq!(
        old.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..36]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert!(matches!(
        selection(&mut open(root.path()), TEAM),
        SidebarSelection::List { .. }
    ));
    assert_eq!(selection(&mut new, OTHER), initial);
    new.read(assert_no_foreign_key_errors).unwrap();
}

fn assert_no_foreign_key_errors(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    let mut check = tx.prepare("PRAGMA foreign_key_check")?;
    assert!(check.query([])?.next()?.is_none());
    Ok(())
}

#[test]
fn superseded_channel_switch_restores_the_destination_stored_before_its_write() {
    use SidebarSelectionDestination::{Channel, Initial, List};
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    teams(&mut first, &[TEAM]);
    let rows = sidebar(3);
    save(&mut first, TEAM, &rows);
    let stale = &rows.channels[0].id;
    let other = &rows.channels[1].id;
    for prior in [
        Initial,
        List,
        Channel {
            channel_id: other.clone(),
        },
    ] {
        let start = selection(&mut second, TEAM);
        assert!(
            second
                .replace_sidebar_selection(TEAM, version(&start), &prior, ChooseActive)
                .unwrap()
        );
        let receipt = first.select_sidebar_channel(TEAM, stale).unwrap().unwrap();
        assert_eq!(receipt.previous, prior);
        assert!(
            first
                .replace_sidebar_selection(
                    TEAM,
                    &receipt.version,
                    &receipt.previous,
                    RestorePrevious
                )
                .unwrap()
        );
        let reopened = selection(&mut open(root.path()), TEAM);
        assert!(match (prior, reopened) {
            (Initial, SidebarSelection::Initial { .. }) | (List, SidebarSelection::List { .. }) =>
                true,
            (
                Channel { channel_id },
                SidebarSelection::Channel {
                    channel_id: restored,
                    ..
                },
            ) => channel_id == restored,
            _ => false,
        });
    }
}

#[test]
fn sidebar_selection_compares_versions_for_two_windows_and_keeps_other_teams_independent() {
    use SidebarSelectionDestination::{Channel, List};
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    teams(&mut first, &[TEAM, OTHER]);
    let rows = sidebar(3);
    let a = rows.channels[0].id.as_str();
    let b = rows.channels[1].id.as_str();
    save(&mut first, TEAM, &rows);
    save(&mut first, OTHER, &rows);
    let first_initial = selection(&mut first, TEAM);
    let other_initial = selection(&mut first, OTHER);
    assert_ne!(version(&first_initial), version(&other_initial));
    assert!(
        !second
            .replace_sidebar_selection(OTHER, version(&first_initial), &List, ChooseActive)
            .unwrap()
    );
    let receipt = first.select_sidebar_channel(TEAM, a).unwrap().unwrap();
    let old_a = selection(&mut first, TEAM);
    assert_eq!(receipt.version, version(&old_a));
    assert_eq!(receipt.previous, SidebarSelectionDestination::Initial);
    save(&mut second, TEAM, &rows);
    assert_eq!(selection(&mut first, TEAM), old_a);
    assert!(second.select_sidebar_channel(TEAM, b).unwrap().is_some());
    assert!(
        !first
            .replace_sidebar_selection(TEAM, version(&old_a), &List, ChooseActive)
            .unwrap()
    );
    assert!(second.select_sidebar_channel(TEAM, a).unwrap().is_some());
    assert!(
        !first
            .replace_sidebar_selection(TEAM, version(&old_a), &List, ChooseActive)
            .unwrap()
    );

    let newest_a = selection(&mut first, TEAM);
    assert!(second.select_team(OTHER).unwrap());
    assert_eq!(selection(&mut second, TEAM), newest_a);
    assert!(
        !first
            .replace_sidebar_selection(OTHER, version(&newest_a), &List, ChooseActive)
            .unwrap()
    );
    assert_eq!(selection(&mut first, OTHER), other_initial);
    assert!(
        first
            .replace_sidebar_selection(TEAM, version(&newest_a), &List, ChooseActive)
            .unwrap()
    );
    let list = selection(&mut second, TEAM);
    assert!(matches!(list, SidebarSelection::List { .. }));
    save(&mut second, TEAM, &rows);
    assert!(second.select_team(TEAM).unwrap());
    assert_eq!(selection(&mut open(root.path()), TEAM), list);
    assert!(second.select_sidebar_channel(TEAM, b).unwrap().is_some());
    assert!(
        !first
            .replace_sidebar_selection(TEAM, version(&newest_a), &List, ChooseActive)
            .unwrap()
    );
    let current = selection(&mut second, TEAM);
    assert!(matches!(&current, SidebarSelection::Channel { channel_id, .. } if channel_id == b));
    assert!(
        !first
            .replace_sidebar_selection(
                TEAM,
                version(&current),
                &Channel {
                    channel_id: USER.into()
                },
                ChooseActive
            )
            .unwrap()
    );
    assert!(
        first
            .replace_sidebar_selection(
                TEAM,
                version(&current),
                &Channel {
                    channel_id: a.into()
                },
                ChooseActive
            )
            .unwrap()
    );
    assert!(
        matches!(selection(&mut second, TEAM), SidebarSelection::Channel { channel_id, .. } if channel_id == a)
    );
}

#[test]
fn loss_of_selected_membership_invalidates_replacement_in_refresh_and_confirmed_departure() {
    use SidebarSelectionDestination::List;
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    teams(&mut first, &[TEAM]);
    let rows = sidebar(3);
    let chosen = rows
        .channels
        .iter()
        .find(|row| row.kind == "O")
        .unwrap()
        .id
        .as_str();
    save(&mut first, TEAM, &rows);
    assert!(
        first
            .select_sidebar_channel(TEAM, chosen)
            .unwrap()
            .is_some()
    );
    let old = selection(&mut second, TEAM);
    save(&mut first, TEAM, &sidebar(0));
    let empty = selection(&mut first, TEAM);
    assert!(matches!(empty, SidebarSelection::Initial { .. }));
    assert_ne!(version(&old), version(&empty));
    assert!(
        !second
            .replace_sidebar_selection(TEAM, version(&old), &List, ChooseActive)
            .unwrap()
    );
    save(&mut first, TEAM, &rows);
    assert!(
        first
            .select_sidebar_channel(TEAM, chosen)
            .unwrap()
            .is_some()
    );
    let old = selection(&mut second, TEAM);
    let update = first
        .begin_channel_membership_update(TEAM, chosen)
        .unwrap()
        .unwrap();
    assert!(
        first
            .finish_channel_membership_update(&update, false)
            .unwrap()
    );
    let empty = selection(&mut second, TEAM);
    assert!(matches!(empty, SidebarSelection::Initial { .. }));
    assert_ne!(version(&old), version(&empty));
    assert!(
        !second
            .replace_sidebar_selection(TEAM, version(&old), &List, ChooseActive)
            .unwrap()
    );
}

#[test]
fn sidebar_replacement_rejects_archived_targets_and_retired_history_owners() {
    use SidebarSelectionDestination::{Channel, List};
    let root = tempdir().unwrap();
    let mut stale = open(root.path());
    teams(&mut stale, &[TEAM]);
    let mut rows = sidebar(2);
    rows.channels[1].delete_at = 900;
    let archived = &rows.channels[1].id;
    save(&mut stale, TEAM, &rows);
    let initial = selection(&mut stale, TEAM);
    assert_eq!(
        stale.replace_sidebar_selection(TEAM, "", &List, ChooseActive),
        Err(HistoryError::InvalidDirectory)
    );
    assert!(
        !stale
            .replace_sidebar_selection(
                TEAM,
                version(&initial),
                &Channel {
                    channel_id: archived.clone()
                },
                ChooseActive
            )
            .unwrap()
    );
    assert!(
        stale
            .select_sidebar_channel(TEAM, archived)
            .unwrap()
            .is_some()
    );
    let active = &rows.channels[0].id;
    let switch = stale.select_sidebar_channel(TEAM, active).unwrap().unwrap();
    assert!(
        stale
            .replace_sidebar_selection(TEAM, &switch.version, &switch.previous, RestorePrevious)
            .unwrap()
    );
    assert_eq!(
        open(root.path())
            .read_sidebar(TEAM)
            .unwrap()
            .unwrap()
            .selected_channel
            .as_ref(),
        Some(archived)
    );
    let switch = stale.select_sidebar_channel(TEAM, active).unwrap().unwrap();
    save(&mut stale, TEAM, &sidebar(1));
    assert!(
        !stale
            .replace_sidebar_selection(TEAM, &switch.version, &switch.previous, RestorePrevious)
            .unwrap()
    );
    let chosen = selection(&mut stale, TEAM);
    HistoryDatabase::open(root.path(), URL)
        .unwrap()
        .new_login(&account())
        .unwrap();
    assert_eq!(
        stale.replace_sidebar_selection(TEAM, version(&chosen), &List, ChooseActive),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(selection(&mut open(root.path()), TEAM), chosen);
}

#[test]
fn replacement_by_team_and_member_uses_existing_indexes() {
    let root = tempdir().unwrap();
    open(root.path())
        .read(|tx| {
            let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {REPLACE_SELECTION}"))?;
            let operations = plan
                .query_map(params![TEAM, "0".repeat(32), OTHER, false, false], |row| {
                    row.get::<_, String>(3)
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert!(
                operations
                    .iter()
                    .any(|op| op.contains("SEARCH sidebar_team USING PRIMARY KEY")),
                "{operations:?}"
            );
            assert!(
                operations
                    .iter()
                    .any(|op| op.contains("SEARCH sidebar_channel USING INDEX")
                        && op.contains("team_id=? AND channel_id=?")),
                "{operations:?}"
            );
            Ok(())
        })
        .unwrap();
}

#[test]
fn upgrading_conflicting_team_marks_keeps_the_selected_teams_complete_row() {
    let dir = tempdir().unwrap();
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..76]).unwrap();
    let owner = previous.restore(&account()).unwrap();
    previous.write(&owner, |tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)", [])?;
        for (position, team, selected, viewed, mentions) in
            [(0, TEAM, false, 300, 0), (1, OTHER, true, 100, 2)] {
            tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,selected)
                VALUES(?1,?2,?2,?2,?3)", params![position,team,selected])?;
            tx.execute("INSERT INTO sidebar_team(team_id,published,selection_version)
                VALUES(?1,1,lower(hex(randomblob(16))))",[team])?;
            tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,
                delete_at,muted,last_viewed_at,msg_count,total_msg_count,mention_count)
                VALUES(?1,0,?2,'D','dm','DM','','',0,0,?3,?3,321,?4)",params![team,USER,viewed,mentions])?;
            tx.execute("INSERT INTO sidebar_category(team_id,position,category_id,kind,display_name,sorting,collapsed,muted)
                VALUES(?1,0,'personal','direct_messages','People','manual',0,0)",[team])?;
            tx.execute("INSERT INTO sidebar_item(team_id,category_position,position,channel_id)
                VALUES(?1,0,0,?2)",params![team,USER])?;
        }
        Ok(())
    }).unwrap();
    let mut broken = MIGRATIONS[..79]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    const BROKEN: &[&str] = &[MIGRATIONS[78].statements[0], "DROP TABLE missing_fixture"];
    broken[78].statements = BROKEN;
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), URL, &broken).err(),
        Some(HistoryError::Storage)
    );
    previous
        .read(&owner, |tx| {
            let marks = tx
                .prepare("SELECT last_viewed_at FROM sidebar_channel ORDER BY team_id")?
                .query_map([], |row| row.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            assert_eq!(marks, [300, 100]);
            Ok(())
        })
        .unwrap();
    let mut upgraded = open(dir.path());
    for team in [TEAM, OTHER] {
        let saved = upgraded.read_sidebar(team).unwrap().unwrap().data;
        assert_eq!(saved.channels[0].last_viewed_at, Some(100));
        assert_eq!(saved.channels[0].msg_count, Some(100));
        assert_eq!(saved.channels[0].mention_count, Some(2));
        assert_eq!(saved.channels[0].total_msg_count, Some(321));
        assert_eq!(saved.categories[0].channel_ids, [USER]);
    }
    assert_eq!(
        previous.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..76]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    assert_eq!(
        open(dir.path())
            .read_sidebar(TEAM)
            .unwrap()
            .unwrap()
            .data
            .channels[0]
            .last_viewed_at,
        Some(100)
    );
}

#[test]
fn bulk_read_reserves_its_order_between_in_flight_and_later_member_reads() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    teams(&mut db, &[TEAM]);
    let data = sidebar(1);
    save(&mut db, TEAM, &data);
    let channel = &data.channels[0].id;
    let member = |db: &mut AccountHistory| {
        db.begin_channel_member_load(TEAM.into(), channel.clone())
            .unwrap()
            .unwrap()
            .observation
    };
    let before = member(&mut db);
    let write = db
        .reserve_channel_read_order()
        .unwrap()
        .parse::<i64>()
        .unwrap();
    let after = member(&mut db);
    assert!(before < write && write < after);
}

#[test]
fn view_updates_shared_membership_without_superseding_catalog_or_its_newer_counts() {
    for kind in ["D", "G"] {
        let dir = tempdir().unwrap();
        let mut db = open(dir.path());
        teams(&mut db, &[TEAM, OTHER]);
        let mut data = sidebar(2);
        data.channels[0].kind = kind.into();
        let id = data.channels[0].id.clone();
        let counts = || ChannelMemberCounts {
            totals: None,
            team_id: None,
            channel_id: id.clone(),
            user_id: USER.into(),
            last_viewed_at: Some(395),
            msg_count: Some(61),
            msg_count_root: Some(58),
            mention_count: Some(0),
            mention_count_root: Some(0),
            urgent_mention_count: Some(0),
        };
        save(&mut db, TEAM, &data);
        save(&mut db, OTHER, &data);
        let catalog = db.begin_sidebar_load(TEAM).unwrap().unwrap();
        let view = db
            .begin_channel_member_load(TEAM.into(), id.clone())
            .unwrap()
            .unwrap();
        let order = db
            .store_channel_member_counts(view, None, counts())
            .unwrap()
            .unwrap();
        let total_order = catalog.observation.to_string();
        data.categories[0].display_name = "Renamed during visit".into();
        assert!(db.store_sidebar(catalog, &data).unwrap());
        drop(db);
        let mut db = open(dir.path());
        for team in [OTHER, TEAM] {
            let saved = db.read_sidebar(team).unwrap().unwrap();
            assert_eq!(saved.member_orders[&id], order.member_order);
            assert_eq!(saved.total_orders[&id], total_order);
            assert_eq!(saved.data.channels[0].last_viewed_at, Some(395));
            assert_eq!(
                saved.data.channels[0].total_msg_count,
                data.channels[0].total_msg_count
            );
            assert_eq!(saved.data.channels[1], data.channels[1]);
            if team == TEAM {
                assert_eq!(saved.data.categories, data.categories);
            }
        }
        let late = db
            .begin_channel_member_load(TEAM.into(), id.clone())
            .unwrap()
            .unwrap();
        save(&mut db, OTHER, &data);
        assert!(
            db.store_channel_member_counts(late, None, counts())
                .unwrap()
                .is_none()
        );
        let archived = db
            .begin_channel_member_load(TEAM.into(), id.clone())
            .unwrap()
            .unwrap();
        data.channels[0].delete_at = 400;
        save(&mut db, TEAM, &data);
        assert!(
            db.store_channel_member_counts(archived, None, counts())
                .unwrap()
                .is_none()
        );
    }
}

#[test]
fn addressed_unread_publishes_and_persists_both_observations_in_their_own_order() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    teams(&mut db, &[TEAM, OTHER]);
    let mut initial = sidebar(1);
    let room = &mut initial.channels[0];
    room.total_msg_count = Some(3);
    room.total_msg_count_root = Some(3);
    room.msg_count = Some(3);
    room.msg_count_root = Some(3);
    let id = room.id.clone();
    save(&mut db, TEAM, &initial);
    save(&mut db, OTHER, &initial);
    let reserve = |db: &mut AccountHistory| {
        db.begin_channel_member_load(TEAM.into(), id.clone())
            .unwrap()
            .unwrap()
    };
    let counts = |read: i64, total: Option<i64>| ChannelMemberCounts {
        totals: total.map(|n| ChannelTotals {
            total_msg_count: n,
            total_msg_count_root: n,
        }),
        team_id: None,
        channel_id: id.clone(),
        user_id: USER.into(),
        last_viewed_at: Some(50),
        msg_count: Some(read),
        msg_count_root: Some(read),
        mention_count: Some(0),
        mention_count_root: Some(0),
        urgent_mention_count: Some(0),
    };
    let old_catalog = db.begin_sidebar_load(OTHER).unwrap().unwrap();
    let load = reserve(&mut db);
    // A catalog can finish while the membership GET is pending. The totals
    // GET starts afterwards and observes the fourth post.
    save(&mut db, TEAM, &initial);
    let total = reserve(&mut db);
    let saved = db
        .store_channel_member_counts(load, Some(total), counts(3, Some(4)))
        .unwrap()
        .unwrap();
    assert_eq!(
        (
            saved.channel.msg_count_root,
            saved.channel.total_msg_count_root
        ),
        (Some(3), Some(4))
    );
    assert!(db.store_sidebar(old_catalog, &initial).unwrap());
    drop(db);
    let mut db = open(dir.path());
    for team in [TEAM, OTHER] {
        let saved = db.read_sidebar(team).unwrap().unwrap();
        let row = &saved.data.channels[0];
        assert_eq!((row.msg_count, row.total_msg_count), (Some(3), Some(4)));
        assert_eq!(
            (row.msg_count_root, row.total_msg_count_root),
            (Some(3), Some(4))
        );
    }
    let pending = reserve(&mut db);
    let newer = reserve(&mut db);
    let local = db
        .store_channel_member_counts(newer, None, counts(1, None))
        .unwrap()
        .unwrap();
    let total = reserve(&mut db);
    let crossed = db
        .store_channel_member_counts(pending, Some(total), counts(3, Some(5)))
        .unwrap()
        .unwrap();
    assert_eq!(crossed.member_order, local.member_order);
    assert_eq!(
        (crossed.channel.msg_count, crossed.channel.total_msg_count),
        (Some(1), Some(5))
    );
    let member = reserve(&mut db);
    let foreign = db
        .begin_channel_member_load(OTHER.into(), id.clone())
        .unwrap()
        .unwrap();
    assert!(matches!(
        db.store_channel_member_counts(member, Some(foreign), counts(3, Some(99))),
        Err(HistoryError::InvalidDirectory)
    ));
    let old = reserve(&mut db);
    let member = reserve(&mut db);
    assert!(matches!(
        db.store_channel_member_counts(member, Some(old), counts(3, Some(99))),
        Err(HistoryError::InvalidDirectory)
    ));
}

#[test]
fn persists_only_the_marked_membership_without_overwriting_a_newer_sidebar() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    teams(&mut db, &[TEAM, OTHER]);
    let data = sidebar(2);
    save(&mut db, TEAM, &data);
    let mut other_data = sidebar(2);
    other_data.channels[1].id = USER.into();
    other_data.categories[0].channel_ids[0] = USER.into();
    save(&mut db, OTHER, &other_data);
    let mark = ChannelMemberCounts {
        totals: None,
        team_id: Some(TEAM.into()),
        channel_id: data.channels[1].id.clone(),
        user_id: USER.into(),
        last_viewed_at: Some(20),
        msg_count: Some(7),
        msg_count_root: Some(4),
        mention_count: Some(1),
        mention_count_root: Some(0),
        urgent_mention_count: Some(0),
    };
    let send = db
        .begin_channel_member_load(TEAM.into(), mark.channel_id.clone())
        .unwrap()
        .unwrap();
    let pending = db.begin_sidebar_load(TEAM).unwrap().unwrap();
    assert!(
        db.store_channel_member_counts(send, None, mark.clone())
            .unwrap()
            .is_some()
    );
    assert!(db.store_sidebar(pending, &data).unwrap());
    drop(db);
    let mut db = open(dir.path());
    let saved = db.read_sidebar(TEAM).unwrap().unwrap().data;
    assert_eq!(saved.channels[0], data.channels[0]);
    assert_eq!(saved.categories, data.categories);
    assert_eq!(saved.channels[1].msg_count_root, Some(4));
    assert_eq!(saved.channels[1].last_viewed_at, Some(20));
    assert_eq!(db.read_sidebar(OTHER).unwrap().unwrap().data, other_data);
    let foreign = db
        .begin_channel_member_load(OTHER.into(), USER.into())
        .unwrap()
        .unwrap();
    assert!(matches!(
        db.store_channel_member_counts(foreign, None, mark),
        Err(HistoryError::InvalidDirectory)
    ));
}

#[test]
fn manually_moving_a_shared_read_mark_back_reaches_both_offline_catalogs() {
    for kind in ["D", "G"] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM, OTHER]);
        let mut data = sidebar(1);
        data.channels[0].kind = kind.into();
        let id = data.channels[0].id.clone();
        save(&mut db, TEAM, &data);
        save(&mut db, OTHER, &data);
        let older = db.begin_sidebar_load(TEAM).unwrap().unwrap();
        let mark = ChannelMemberCounts {
            totals: None,
            team_id: Some(String::new()),
            channel_id: id,
            user_id: USER.into(),
            last_viewed_at: Some(20),
            msg_count: Some(7),
            msg_count_root: Some(4),
            mention_count: Some(1),
            mention_count_root: Some(0),
            urgent_mention_count: Some(0),
        };
        let load = db
            .begin_channel_member_load(OTHER.into(), mark.channel_id.clone())
            .unwrap()
            .unwrap();
        assert!(
            db.store_channel_member_counts(load, None, mark.clone())
                .unwrap()
                .is_some()
        );
        assert!(db.store_sidebar(older, &data).unwrap());
        drop(db);
        let mut db = open(root.path());
        for team in [TEAM, OTHER] {
            let row = db
                .read_sidebar(team)
                .unwrap()
                .unwrap()
                .data
                .channels
                .remove(0);
            assert_eq!(row.last_viewed_at, mark.last_viewed_at);
            assert_eq!(row.mention_count, mark.mention_count);
        }
    }
}

#[test]
fn signed_channel_events_refresh_one_joined_catalog_for_each_known_channel() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    teams(&mut db, &[TEAM, OTHER]);
    let first = sidebar(2);
    let mut second = sidebar(2);
    second.channels[1].id = USER.into();
    second.categories[0].channel_ids[0] = USER.into();
    save(&mut db, TEAM, &first);
    save(&mut db, OTHER, &second);
    let shared = first.channels[0].id.clone();
    assert_eq!(
        db.read_state_teams(OTHER, Some(std::slice::from_ref(&shared)))
            .unwrap(),
        BTreeMap::from([(OTHER.into(), vec![shared.clone()])])
    );
    let addresses = [first.channels[1].id.clone(), shared.clone(), USER.into()];
    let mut matched = db.read_state_teams(OTHER, Some(&addresses)).unwrap();
    matched.get_mut(OTHER).unwrap().sort();
    assert_eq!(
        matched,
        BTreeMap::from([
            (OTHER.into(), vec![shared.clone(), USER.into()]),
            (TEAM.into(), vec![addresses[0].clone()])
        ])
    );
    assert!(db.read_state_teams(TEAM, Some(&[])).unwrap().is_empty());
    assert_eq!(
        db.read_state_teams(TEAM, None).unwrap(),
        BTreeMap::from([(TEAM.into(), vec![]), (OTHER.into(), vec![])])
    );
    teams(&mut db, &[TEAM]);
    let mut remaining = db.read_state_teams(OTHER, Some(&addresses)).unwrap();
    remaining.get_mut(TEAM).unwrap().sort();
    assert_eq!(
        remaining,
        BTreeMap::from([(TEAM.into(), vec![shared, addresses[0].clone()])])
    );
    assert_eq!(
        db.read_state_teams(TEAM, Some(&["bad".into()])),
        Err(HistoryError::InvalidDirectory)
    );
    db.read(|tx| {
        let ops = tx
            .prepare(&format!("EXPLAIN QUERY PLAN {READ_STATE_TEAMS}"))?
            .query_map(
                params![TEAM, serde_json::json!(addresses).to_string()],
                |r| r.get::<_, String>(3),
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .join(" ");
        assert!(ops.contains("team_id=? AND channel_id=?"), "{ops}");
        Ok(())
    })
    .unwrap();
}

#[test]
fn moved_channel_keeps_its_new_team_across_crossed_reads_and_roster_cleanup() {
    for departed in [TEAM, OTHER] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM, OTHER]);
        let mut data = sidebar(2);
        data.channels[1].kind = "P".into();
        let channel = &data.channels[1].id;
        save(&mut db, TEAM, &data);
        let pending = db
            .begin_channel_membership_update(TEAM, channel)
            .unwrap()
            .unwrap();
        let earlier = db.begin_sidebar_load(TEAM).unwrap().unwrap();
        let moved = db.begin_sidebar_load(OTHER).unwrap().unwrap();
        let moved_order = moved.observation;
        assert!(db.store_sidebar(moved, &data).unwrap());
        assert!(db.store_sidebar(earlier, &data).unwrap());
        assert!(
            !db.finish_channel_membership_update(&pending, false)
                .unwrap()
        );
        assert!(matches!(
            db.begin_channel_membership_update(TEAM, channel),
            Err(HistoryError::InvalidDirectory)
        ));
        assert!(
            db.begin_channel_membership_update(OTHER, channel)
                .unwrap()
                .is_some()
        );

        let stale = db.begin_sidebar_load(departed).unwrap().unwrap();
        db.remove_departed_team(departed).unwrap();
        let remaining = if departed == TEAM { OTHER } else { TEAM };
        teams(&mut db, &[remaining]);
        teams(&mut db, &[TEAM, OTHER]);
        assert!(!db.store_sidebar(stale, &data).unwrap());
        drop(db);
        let mut reopened = open(root.path());
        let scope = |db: &mut AccountHistory, id: &str| {
            db.read(|tx| {
                tx.query_row(
                    "SELECT team_id, observation FROM channel_team_observation WHERE channel_id=?1",
                    [id],
                    |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, i64>(1)?)),
                )
            })
            .unwrap()
        };
        assert_eq!(
            scope(&mut reopened, channel),
            (Some(OTHER.to_owned()), moved_order)
        );
        assert_eq!(
            scope(&mut reopened, &data.channels[0].id),
            (None, moved_order)
        );
    }
}

#[test]
fn v80_sidebars_migrate_only_unambiguous_channel_scopes() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..80]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        for team in [TEAM, OTHER] {
            tx.execute("INSERT INTO sidebar_team(team_id,published,selection_version) VALUES (?1,1,lower(hex(randomblob(16))))", [team])?;
            let mut add = tx.prepare("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
               VALUES (?1,?2,?3,?4,'room','Room','','',0,0)")?;
            add.execute(params![team,0,"direct","D"])?;
            add.execute(params![team,1,"conflict","P"])?;
            if team == TEAM {
                add.execute(params![team,2,"room","O"])?;
                add.execute(params![team,3,"old-membership","P"])?;
            }
        }
        tx.execute("UPDATE sidebar_channel SET delete_at=100 WHERE team_id=?1 AND channel_id IN ('conflict','room')",[TEAM])?;
        tx.execute("INSERT INTO history_channel_deletion(channel_id,revision,observation) VALUES('old-membership',1,34)", [])?;
        tx.execute("INSERT INTO channel_membership_change(channel_id,team_id,departed,empty_revision) VALUES('old-membership',?1,1,lower(hex(randomblob(16))))", [OTHER])?;
        Ok(())
    }).unwrap();
    drop(old);
    let mut migrations: Vec<_> = MIGRATIONS[..81]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    migrations.push(Migration {
        statements: &[
            include_str!("../migrations/0082_observe_saved_channel_teams.sql"),
            "SELECT * FROM missing_table",
        ],
        objects: MIGRATIONS[81].objects,
    });
    assert!(HistoryDatabase::open_with(root.path(), URL, &migrations).is_err());
    let mut db = open(root.path());
    db.read(|tx| {
        let mut q = tx.prepare("SELECT channel_id, team_id, observation FROM channel_team_observation ORDER BY channel_id")?;
        let rows = q.query_map([], |r| Ok((r.get::<_,String>(0)?, r.get::<_,Option<String>>(1)?,r.get::<_,i64>(2)?)))?.collect::<rusqlite::Result<Vec<_>>>()?;
        assert_eq!(rows, vec![("direct".into(),None,0),("room".into(),Some(TEAM.into()),0)]);
        let departure: (String, i64) = tx.query_row("SELECT departed_team,departed_order FROM channel_membership_change WHERE channel_id='old-membership'", [], |row| Ok((row.get(0)?,row.get(1)?)))?;
        assert_eq!(departure, (OTHER.into(),34));
        Ok(())
    }).unwrap();
    drop(db);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..80]),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert!(open(root.path()).read_sidebar(TEAM).unwrap().is_some());
}

#[test]
fn old_draft_revisions_survive_the_server_membership_upgrade_and_rollback() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..82]).unwrap();
    let owner = old.restore(&account()).unwrap();
    let channel = "cccccccccccccccccccccccccc";
    let token = "1".repeat(32);
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO channel_membership_change(channel_id,team_id,empty_revision) VALUES(?1,?2,?3)",
            params![channel, TEAM, token])?;
        Ok(())
    }).unwrap();
    let mut broken = MIGRATIONS[..82]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken.push(Migration {
        statements: &[
            include_str!("../migrations/0083_channel_membership_revision.sql"),
            "SELECT * FROM missing_table",
        ],
        objects: MIGRATIONS[82].objects,
    });
    assert!(HistoryDatabase::open_with(root.path(), URL, &broken).is_err());
    old.read(&owner, |tx| {
        assert_eq!(super::super::schema::version(tx)?, 82);
        assert!(
            !tx.prepare("SELECT 1 FROM sqlite_schema WHERE name='channel_membership_revision'")?
                .exists([])?
        );
        Ok(())
    })
    .unwrap();
    let mut db = open(root.path());
    assert_eq!(
        db.read_draft(channel, None).unwrap().revision.as_deref(),
        Some(token.as_str())
    );
    assert!(matches!(
        old.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    ));
    let before = db.card_image_visibility(channel, USER).unwrap();
    assert_eq!(before.membership_revision, None);
    db.set_permalink_membership(channel, false).unwrap();
    let changed = db
        .card_image_visibility(channel, USER)
        .unwrap()
        .membership_revision;
    assert!(changed.is_some());
    drop(db);
    let mut db = open(root.path());
    assert_eq!(
        db.card_image_visibility(channel, USER)
            .unwrap()
            .membership_revision,
        changed
    );
    assert_eq!(db.read_draft(channel, None).unwrap().revision, Some(token));
}

#[test]
fn migrated_observer_leave_reopens_only_after_a_new_destination_request() {
    let root = tempdir().unwrap();
    let rows = sidebar(6);
    let channel = &rows.channels[1].id;
    let same_source = &rows.channels[3].id;
    let different_sources = &rows.channels[5].id;
    let other = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
    let deleted = "pppppppppppppppppppppppppp";
    let mut database = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..82]).unwrap();
    let owner = database.restore(&account()).unwrap();
    let mut old = AccountHistory {
        database,
        owner,
        originals: crate::history::originals::OriginalLocations::new(
            root.path(),
            &root.path().join("cache"),
            &account(),
        ),
    };
    // Seed the format-82 roster with the columns present before migration.
    old.write(|tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)",[])?;
        tx.execute("INSERT INTO joined_team(position,team_id,name,display_name) VALUES(0,?1,?1,?1),(1,?2,?2,?2)",params![TEAM,OTHER])?;
        Ok(())
    }).unwrap();
    save(&mut old, TEAM, &rows);
    let previous = old.begin_sidebar_load(OTHER).unwrap().unwrap();
    old.write(|tx| {
        tx.execute(
            "INSERT INTO permalink_restriction(channel_id,post_id) VALUES(?1,''),(?1,?2),(?3,''),(?4,''),(?5,'')",
            params![channel, deleted, other, same_source, different_sources],
        )?;
        for (id, source) in [(same_source, TEAM), (different_sources, OTHER)] {
            tx.execute(
                "INSERT INTO channel_membership_change(channel_id,team_id,departed,
                      empty_revision,departed_team,departed_order)
                 VALUES(?1,?2,1,lower(hex(randomblob(16))),?2,1)",
                params![id, source],
            )?;
        }
        Ok(())
    })
    .unwrap();
    let mut broken = MIGRATIONS[..83]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken.push(Migration {
        statements: &[
            include_str!("../migrations/0084_observe_saved_channel_leaves.sql"),
            "SELECT * FROM missing_table",
        ],
        objects: MIGRATIONS[83].objects,
    });
    assert!(HistoryDatabase::open_with(root.path(), URL, &broken).is_err());
    old.read(|tx| {
        assert_eq!(super::super::schema::version(tx)?, 82);
        assert!(
            !tx.prepare("SELECT 1 FROM channel_membership_change WHERE channel_id=?1")?
                .exists([channel])?
        );
        Ok(())
    })
    .unwrap();
    drop(old);
    let mut db = open(root.path());
    let restricted = |db: &mut AccountHistory, id: &str, post: &str| {
        db.read(|tx| {
            tx.prepare("SELECT 1 FROM permalink_restriction WHERE channel_id=?1 AND post_id=?2")?
                .exists(params![id, post])
        })
        .unwrap()
    };
    assert!(db.store_sidebar(previous, &rows).unwrap());
    for id in [channel, same_source, different_sources] {
        assert!(restricted(&mut db, id, ""));
    }
    save(&mut db, TEAM, &rows);
    assert!(restricted(&mut db, channel, ""));
    save(&mut db, OTHER, &rows);
    drop(db);
    let mut db = open(root.path());
    assert!(!restricted(&mut db, channel, ""));
    assert!(!restricted(&mut db, same_source, ""));
    assert!(restricted(&mut db, different_sources, ""));
    db.set_permalink_membership(different_sources, true)
        .unwrap();
    assert!(!restricted(&mut db, different_sources, ""));
    assert!(restricted(&mut db, channel, deleted));
    assert!(restricted(&mut db, other, ""));
}

#[test]
fn replaying_a_membership_notice_preserves_a_subsequent_signed_sidebar() {
    use crate::realtime::{IncomingFrame, read_frame};
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM, OTHER]);
    let data = sidebar(2);
    let channel = &data.channels[1].id;
    save(&mut db, TEAM, &data);
    let IncomingFrame::Event { after: start, .. } = read_frame(
        br#"{"event":"hello","seq":0,"data":{"connection_id":"ssssssssssssssssssssssssss"},"broadcast":{}}"#, None,
    ).unwrap() else { panic!("expected queue"); };
    let IncomingFrame::Event { after: leave, .. } = read_frame(
        br#"{"event":"user_removed","seq":1,"data":{},"broadcast":{}}"#,
        Some(&start),
    )
    .unwrap() else {
        panic!("expected membership frame");
    };

    let mut committed = None;
    leave
        .clone()
        .apply_once(&mut committed, || {
            db.set_permalink_membership(channel, false)
        })
        .unwrap();
    let after_leave = db.card_image_visibility(channel, USER).unwrap();
    assert!(after_leave.membership_revision.is_some());
    save(&mut db, OTHER, &data);
    let restored = db.card_image_visibility(channel, USER).unwrap();
    leave
        .apply_once(&mut committed, || {
            db.set_permalink_membership(channel, false)
        })
        .unwrap();
    let replayed = db.card_image_visibility(channel, USER).unwrap();
    assert_ne!(
        after_leave.membership_revision,
        restored.membership_revision
    );
    assert!(db.begin_permalink_rejoin(OTHER, channel).unwrap().is_none());
    assert_eq!(replayed.membership_revision, restored.membership_revision);
}

#[test]
fn destination_membership_after_a_completed_leave_restores_the_moved_channel() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM, OTHER]);
    let data = sidebar(2);
    let channel = &data.channels[1].id;
    save(&mut db, TEAM, &data);
    let stale = db.begin_sidebar_load(OTHER).unwrap().unwrap();
    let leave = db
        .begin_channel_membership_update(TEAM, channel)
        .unwrap()
        .unwrap();
    db.set_permalink_membership(channel, false).unwrap();
    let removed = "pppppppppppppppppppppppppp";
    db.revoke_deleted_bodies(&[(channel.clone(), removed.into(), true)])
        .unwrap();
    assert!(db.finish_channel_membership_update(&leave, false).unwrap());
    save(&mut db, TEAM, &data);
    assert_eq!(
        db.read_sidebar(TEAM).unwrap().unwrap().data.channels.len(),
        1
    );
    assert!(db.store_sidebar(stale, &data).unwrap());
    assert_eq!(
        db.read_sidebar(OTHER).unwrap().unwrap().data.channels.len(),
        1
    );
    save(&mut db, OTHER, &data);
    assert_eq!(
        db.read_sidebar(OTHER).unwrap().unwrap().data.channels,
        data.channels
    );
    assert!(db.begin_permalink_rejoin(OTHER, channel).unwrap().is_none());
    db.read(|tx| {
        assert!(
            tx.prepare("SELECT 1 FROM permalink_restriction WHERE channel_id=?1 AND post_id=?2")?
                .exists(params![channel, removed])?
        );
        Ok(())
    })
    .unwrap();
    let leave = db
        .begin_channel_membership_update(OTHER, channel)
        .unwrap()
        .unwrap();
    assert!(db.finish_channel_membership_update(&leave, false).unwrap());
    save(&mut db, OTHER, &data);
    assert_eq!(
        db.read_sidebar(OTHER).unwrap().unwrap().data.channels.len(),
        1
    );
}

#[test]
fn observed_leave_uses_its_team_and_order_across_sidebar_loads() {
    for leave_again_in_destination in [false, true] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM, OTHER]);
        let rows = sidebar(2);
        let channel = &rows.channels[1].id;
        save(&mut db, TEAM, &rows);
        let crossed = db.begin_sidebar_load(OTHER).unwrap().unwrap();
        db.set_permalink_membership(channel, false).unwrap();
        assert!(db.store_sidebar(crossed, &rows).unwrap());
        drop(db);
        let mut db = open(root.path());
        assert!(db.begin_permalink_rejoin(OTHER, channel).unwrap().is_some());
        let next = db.begin_sidebar_load(OTHER).unwrap().unwrap();
        if leave_again_in_destination {
            db.set_permalink_membership(channel, false).unwrap();
        }
        assert!(db.store_sidebar(next, &rows).unwrap());
        save(&mut db, OTHER, &rows);
        assert_eq!(
            db.begin_permalink_rejoin(OTHER, channel).unwrap().is_some(),
            leave_again_in_destination
        );
    }
}

#[test]
fn observed_and_confirmed_joins_retire_server_operations_and_keep_the_draft_editor() {
    for confirmed in [false, true] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM]);
        let rows = sidebar(2);
        let channel = &rows.channels[1].id;
        save(&mut db, TEAM, &rows);
        let draft_before = db.read_draft(channel, None).unwrap();
        let post = "pppppppppppppppppppppppppp";
        let target = || crate::history::PublishedPostTarget {
            id: post.into(),
            user_id: USER.into(),
            channel_id: channel.clone(),
            root_id: None,
        };
        let row: crate::history::PostChange = serde_json::from_value(serde_json::json!({
            "kind":"save","id":post,"channelId":channel,"userId":USER,
            "createAt":1,"updateAt":2,"editAt":2,"type":"","message":"Original","hashtags":"","isPinned":false
        })).unwrap();
        let seed = db.begin_channel_load(channel).unwrap();
        db.apply_channel_page(seed, std::slice::from_ref(&row))
            .unwrap();
        let edit = db.begin_published_post_change(target()).unwrap();
        db.set_permalink_membership(channel, false).unwrap();
        let held = db.begin_channel_load(channel).unwrap();
        if confirmed {
            let join = db.begin_permalink_rejoin(TEAM, channel).unwrap().unwrap();
            assert!(db.finish_channel_membership_update(&join, true).unwrap());
        } else {
            db.set_permalink_membership(channel, true).unwrap();
        }
        assert_eq!(
            db.apply_channel_page(held, &[]).unwrap(),
            crate::history::PageWrite::Superseded
        );
        let draft_after = db.read_draft(channel, None).unwrap();
        assert_eq!(draft_before.message, draft_after.message);
        assert_eq!(draft_before.revision, draft_after.revision);
        assert!(matches!(
            db.save_draft(
                channel,
                None,
                draft_before.revision.as_deref(),
                "Continue typing"
            )
            .unwrap(),
            crate::history::DraftSave::Saved(_)
        ));
        assert!(matches!(
            db.store_published_post_change(&edit, &row).unwrap(),
            crate::history::PublishedPostWrite::Unavailable
        ));
        let current = db.begin_published_post_change(target()).unwrap();
        assert!(matches!(
            db.store_published_post_change(&current, &row).unwrap(),
            crate::history::PublishedPostWrite::Current { .. }
        ));
    }
}

#[test]
fn crossed_move_separates_new_team_receipts_from_the_confirmed_departure() {
    for explicit_join in [true, false] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM, OTHER]);
        let rows = sidebar(2);
        let channel = &rows.channels[1].id;
        save(&mut db, TEAM, &rows);
        let crossed = db.begin_sidebar_load(OTHER).unwrap().unwrap();
        let leave = db
            .begin_channel_membership_update(TEAM, channel)
            .unwrap()
            .unwrap();
        assert!(db.finish_channel_membership_update(&leave, false).unwrap());
        let stale_join = db
            .begin_channel_membership_update(TEAM, channel)
            .unwrap()
            .unwrap();
        assert!(db.store_sidebar(crossed, &rows).unwrap());
        drop(db);
        let mut db = open(root.path());
        assert!(
            !db.finish_channel_membership_update(&stale_join, true)
                .unwrap()
        );
        assert_eq!(
            db.read_sidebar(OTHER).unwrap().unwrap().data.channels.len(),
            1
        );
        let fresh = db.begin_sidebar_load(OTHER).unwrap().unwrap();
        let pending = db
            .begin_channel_membership_update(OTHER, channel)
            .unwrap()
            .unwrap();
        if explicit_join {
            assert!(db.finish_channel_membership_update(&pending, true).unwrap());
            assert!(!db.store_sidebar(fresh, &rows).unwrap());
            save(&mut db, OTHER, &rows);
        } else {
            // Evicting posts on an event overflow is independent of membership.
            db.discard_channel_history(channel).unwrap();
            assert!(db.store_sidebar(fresh, &rows).unwrap());
        }
        assert!(
            !db.read(|tx| super::super::departure::is_departed(tx, channel))
                .unwrap()
        );
        assert_eq!(
            db.read_sidebar(OTHER).unwrap().unwrap().data.channels,
            rows.channels
        );
        if !explicit_join {
            // The refresh reopened B; a later leave reserved in B must still complete.
            assert!(
                db.finish_channel_membership_update(&pending, false)
                    .unwrap()
            );
            save(&mut db, OTHER, &rows);
            assert_eq!(
                db.read_sidebar(OTHER).unwrap().unwrap().data.channels.len(),
                1
            );
        }
    }
}

#[test]
fn a_quote_keeps_reading_the_confirmed_channel_after_its_original_team_changes() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM, OTHER]);
    let rows = sidebar(2);
    let channel = &rows.channels[1].id;
    let post = "pppppppppppppppppppppppppp";
    save(&mut db, TEAM, &rows);
    let load = db.begin_channel_load(channel).unwrap();
    let change = serde_json::from_value(serde_json::json!({
        "kind":"save","id":post,"channelId":channel,"userId":USER,
        "createAt":12,"updateAt":12,"editAt":0,"type":"","message":"quoted body",
        "hashtags":"","isPinned":false
    }))
    .unwrap();
    db.apply_channel_page(load, &[change]).unwrap();
    save(&mut db, OTHER, &rows);
    assert!(db.begin_permalink_rejoin(TEAM, channel).unwrap().is_none());
    db.remove_departed_team(TEAM).unwrap();
    assert!(
        db.read_post_for_team(post, Some(channel), Some(TEAM))
            .unwrap()
            .is_some()
    );
    db.set_permalink_membership(channel, false).unwrap();
    assert!(
        db.read_post_for_team(post, Some(channel), Some(TEAM))
            .unwrap()
            .is_none()
    );
    let rejoin = db.begin_permalink_rejoin(TEAM, channel).unwrap().unwrap();
    assert!(db.finish_channel_membership_update(&rejoin, true).unwrap());
    assert!(
        db.read_post_for_team(post, Some(channel), Some(TEAM))
            .unwrap()
            .is_some()
    );
    db.remove_departed_team(OTHER).unwrap();
    assert!(
        db.read_post_for_team(post, Some(channel), Some(TEAM))
            .unwrap()
            .is_none()
    );
}

#[test]
fn fresh_document_open_uses_restored_membership_and_previous_open_stays_retired() {
    use crate::history::DocumentAccess;
    let post = "pppppppppppppppppppppppppp";
    let file = "ffffffffffffffffffffffffff";
    for moved in [false, true] {
        let root = tempdir().unwrap();
        let mut db = open(root.path());
        teams(&mut db, &[TEAM, OTHER]);
        let rows = sidebar(2);
        let channel = &rows.channels[1].id;
        save(&mut db, TEAM, &rows);
        let previous = db.document_observation().unwrap();
        db.set_permalink_membership(channel, false).unwrap();
        if moved {
            let leave = db
                .begin_channel_membership_update(TEAM, channel)
                .unwrap()
                .unwrap();
            assert!(db.finish_channel_membership_update(&leave, false).unwrap());
            save(&mut db, OTHER, &rows);
        } else {
            db.set_permalink_membership(channel, true).unwrap();
        }
        let current = db.document_observation().unwrap();
        let request = |opened| crate::history::AttachmentRequest {
            post: Some(post.to_string()),
            file: file.to_string(),
            descriptor_channel: Some(channel.to_string()),
            opened,
            format: crate::history::AttachmentFormat::TextDocument,
        };
        assert!(matches!(db.attachment_access(&request(current)).unwrap(),
            DocumentAccess::RefreshPost(id) if id == *channel));
        let load = db.begin_channel_load(channel).unwrap();
        let restored = serde_json::from_value(serde_json::json!({
            "kind":"save","id":post,"channelId":channel,"userId":USER,
            "createAt":12,"updateAt":12,"editAt":0,"type":"","message":"Restored",
            "hashtags":"","isPinned":false,
            "attachments":{"fileIds":[file],"files":[{"id":file,"name":"notes.md"}]}
        }))
        .unwrap();
        db.apply_channel_page(load, &[restored]).unwrap();
        assert!(matches!(
            db.attachment_access(&request(previous)).unwrap(),
            DocumentAccess::Denied
        ));
        assert!(matches!(
            db.attachment_access(&request(current)).unwrap(),
            DocumentAccess::Granted { .. }
        ));
    }
}

#[test]
fn archived_channel_retains_its_signed_team_after_cleanup() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    teams(&mut db, &[TEAM, OTHER]);
    let mut rows = sidebar(2);
    rows.channels[1].delete_at = 42;
    save(&mut db, OTHER, &rows);
    teams(&mut db, &[TEAM]);
    drop(db);
    let mut db = open(root.path());
    let owner: String = db
        .read(|tx| {
            tx.query_row(
                "SELECT team_id FROM channel_team_observation WHERE channel_id=?1",
                [&rows.channels[1].id],
                |row| row.get(0),
            )
        })
        .unwrap();
    assert_eq!(owner, OTHER);
}
