use super::*;
use crate::history::{
    DirectoryTeam, HistoryDatabase,
    schema::{MIGRATIONS, Migration},
};
use crate::sessions::Account;
use serde_json::json;
use std::path::Path;
use tempfile::tempdir;

const URL: &str = "https://settings.example.test/mm";
const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

fn account() -> Account {
    Account::new(URL, ME).unwrap()
}
fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}
fn policy() -> ServerPolicy {
    ServerPolicy {
        available_display_languages: None,
        default_display_language: None,
        scheduled_posts_enabled: false,
        recurring_scheduled_posts_enabled: false,
        user_statuses_enabled: true,
        allow_post_username_override: None,
        allow_post_icon_override: None,
        hide_guest_tags: None,
        dm_recipient_scope: Some(RecipientScope::Team),
        collapsed_threads: ThreadMode::DefaultOn,
        separate_unreads: false,
        name_format: NameFormat::FullName,
        lock_name_format: true,
        shared_channel_dms: Some(true),
        search: Some(SearchSettings {
            all_teams: true,
            files: true,
            archived_channels: false,
        }),
        unique_reaction_limit: Some("-2".into()),
        post_edit_limit_seconds: Some("30".into()),
        mentions: Some(MentionSettings {
            confirm_notifications: true,
            max_notifications_per_channel: i64::MAX.to_string(),
            custom_groups: false,
            ldap_groups: true,
        }),
    }
}
fn preferences() -> SidebarPreferences {
    SidebarPreferences {
        limit: Some(25),
        name_format: Some(NameFormat::Username),
        direct_shown: BTreeMap::from([(OTHER.into(), true)]),
        view_times: BTreeMap::from([(ME.into(), 78)]),
        ..Default::default()
    }
}
fn team() -> DirectoryTeam {
    DirectoryTeam {
        id: ME.into(),
        name: "north".into(),
        display_name: "North".into(),
        preference_rank: None,
        roles: Some("team_user".into()),
        group_constrained: None,
        last_team_icon_update: None,
    }
}

#[test]
fn webhook_policy_survives_reopening_and_clears_disabled_overrides() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let legacy = serde_json::to_value(policy()).unwrap();
    for (name, icon) in [
        (false, false),
        (true, false),
        (false, true),
        (true, true),
        (false, false),
    ] {
        let mut raw = legacy.clone();
        if name {
            raw["allowPostUsernameOverride"] = json!(true);
        }
        if icon {
            raw["allowPostIconOverride"] = json!(true);
        }
        let confirmed = serde_json::from_value(raw.clone()).unwrap();
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &confirmed).unwrap());
        drop(db);
        db = open(root.path());
        let saved = db.read_workspace_settings().unwrap().server.unwrap();
        assert_eq!(serde_json::to_value(saved).unwrap(), raw);
    }
}

#[test]
fn legacy_presence_policy_is_enabled_and_a_saved_disable_survives_reopening() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let initial = policy();
    let load = db.begin_server_policy_load().unwrap();
    assert!(db.store_server_policy(load, &initial).unwrap());
    let mut legacy = serde_json::to_value(&initial).unwrap();
    legacy
        .as_object_mut()
        .unwrap()
        .remove("userStatusesEnabled")
        .unwrap();
    db.write(|tx| {
        tx.execute(
            "UPDATE workspace_settings SET server=?1 WHERE owner=1",
            [legacy.to_string()],
        )
    })
    .unwrap();
    drop(db);
    let mut db = open(root.path());
    assert_eq!(
        db.read_workspace_settings().unwrap().server.unwrap(),
        initial
    );
    let mut disabled = policy();
    disabled.user_statuses_enabled = false;
    let load = db.begin_server_policy_load().unwrap();
    assert!(db.store_server_policy(load, &disabled).unwrap());
    drop(db);
    let mut db = open(root.path());
    assert_eq!(
        db.read_workspace_settings().unwrap().server.unwrap(),
        disabled
    );
    let load = db.begin_server_policy_load().unwrap();
    assert!(db.store_server_policy(load, &initial).unwrap());
    assert_eq!(
        db.read_workspace_settings().unwrap().server.unwrap(),
        initial
    );
}

#[test]
fn scheduling_policy_upgrades_v48_and_preserves_the_database_on_downgrade() {
    let root = tempdir().unwrap();
    let previous = &MIGRATIONS[..48];
    let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
    let owner = old.restore(&account()).unwrap();
    let mut legacy = serde_json::to_value(policy()).unwrap();
    let fields = legacy.as_object_mut().unwrap();
    fields.remove("scheduledPostsEnabled").unwrap();
    fields.remove("recurringScheduledPostsEnabled").unwrap();
    let legacy = legacy.to_string();
    old.write(&owner, |tx| {
        preferences().publish(tx)?;
        tx.execute(
            "UPDATE workspace_settings SET server=?1 WHERE owner=1",
            [&legacy],
        )?;
        tx.execute(
            "INSERT INTO composer_draft(channel_id,root_id,message,revision)
             VALUES(?1,'','preserved',lower(hex(randomblob(16))))",
            [OTHER],
        )?;
        Ok(())
    })
    .unwrap();

    let open_v49 = || {
        let migrations = MIGRATIONS
            .get(..49)
            .expect("Scheduling policy requires the version 49 marker");
        let mut database = HistoryDatabase::open_with(root.path(), URL, migrations).unwrap();
        let owner = database.restore(&account()).unwrap();
        AccountHistory {
            database,
            owner,
            originals: crate::history::originals::OriginalLocations::new(
                root.path(),
                &root.path().join("cache"),
                &account(),
            ),
        }
    };
    let mut db = open_v49();
    let initial = db.read_workspace_settings().unwrap();
    assert_eq!(initial.preferences, Some(preferences()));
    assert_eq!(initial.server, Some(policy()));
    let migrated = db
        .read(|tx| {
            let saved = tx.query_row("SELECT server FROM workspace_settings", [], |row| {
                row.get::<_, String>(0)
            })?;
            Ok((crate::history::schema::version(tx)?, saved))
        })
        .unwrap();
    assert_eq!(migrated, (49, legacy));
    assert_eq!(
        old.write(&owner, |tx| tx
            .execute("DELETE FROM workspace_settings", [])),
        Err(HistoryError::UnsupportedSchema)
    );
    drop(old);

    let file = root
        .path()
        .join("history")
        .join(crate::history::filename(URL));
    for enabled in [true, false] {
        let mut confirmed = policy();
        confirmed.scheduled_posts_enabled = enabled;
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &confirmed).unwrap());
        drop(db);

        let before = std::fs::read(&file).unwrap();
        assert_eq!(
            HistoryDatabase::open_with(root.path(), URL, previous).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        assert_eq!(std::fs::read(&file).unwrap(), before);

        db = open_v49();
        let reopened = db.read_workspace_settings().unwrap();
        assert_eq!(reopened.preferences, Some(preferences()));
        assert_eq!(reopened.server, Some(confirmed));
        // This fixture deliberately stays on v49. Read the field available there.
        let draft = db
            .read(|tx| {
                tx.query_row(
                    "SELECT message FROM composer_draft WHERE channel_id=?1 AND root_id=''",
                    [OTHER],
                    |row| row.get::<_, String>(0),
                )
            })
            .unwrap();
        assert_eq!(draft, "preserved");
    }
}

#[test]
fn v51_keeps_populated_v48_v49_and_v50_drafts_and_requires_a_confirmed_recurrence_flag() {
    for version in [48, 49, 50] {
        let root = tempdir().unwrap();
        let prior = &MIGRATIONS[..version];
        let mut old = HistoryDatabase::open_with(root.path(), URL, prior).unwrap();
        let owner = old.restore(&account()).unwrap();
        let mut baseline = policy();
        baseline.scheduled_posts_enabled = version >= 49;
        let mut legacy = serde_json::to_value(&baseline).unwrap();
        let fields = legacy.as_object_mut().unwrap();
        fields.remove("recurringScheduledPostsEnabled").unwrap();
        if version == 48 {
            fields.remove("scheduledPostsEnabled").unwrap();
        }
        let adopted = json!({"files": [], "props": {"fixture": "preserve"}});
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO workspace_settings(owner,server) VALUES(1,?1)",
                [legacy.to_string()],
            )?;
            tx.execute(
                "INSERT INTO composer_draft(channel_id,root_id,message,revision,edited_at)
                 VALUES (?1,'','my draft',lower(hex(randomblob(16))),25)",
                [OTHER],
            )?;
            if version == 50 {
                tx.execute(
                    "UPDATE composer_draft SET adopted_content=?1",
                    [adopted.to_string()],
                )?;
            }
            Ok(())
        })
        .unwrap();

        let file = root
            .path()
            .join("history")
            .join(crate::history::filename(URL));
        let mut current = open(root.path());
        assert_eq!(
            current.read_workspace_settings().unwrap().server,
            Some(baseline)
        );
        for enabled in [true, false] {
            let mut confirmed = policy();
            confirmed.scheduled_posts_enabled = true;
            confirmed.recurring_scheduled_posts_enabled = enabled;
            let ticket = current.begin_server_policy_load().unwrap();
            assert!(current.store_server_policy(ticket, &confirmed).unwrap());
            drop(current);
            let preserved = std::fs::read(&file).unwrap();
            assert!(matches!(
                HistoryDatabase::open_with(root.path(), URL, prior),
                Err(HistoryError::UnsupportedSchema)
            ));
            assert_eq!(std::fs::read(&file).unwrap(), preserved);
            current = open(root.path());
            assert_eq!(
                current.read_workspace_settings().unwrap().server,
                Some(confirmed)
            );
            let draft = current.read_draft(OTHER, None).unwrap();
            assert_eq!(draft.message, "my draft");
            assert_eq!(
                draft
                    .adopted
                    .map(|entry| serde_json::to_value(entry).unwrap()),
                (version == 50).then(|| adopted.clone())
            );
        }
    }
}

#[test]
fn publishes_two_independent_sources_and_rejects_stale_or_partial_updates() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    assert_eq!(
        a.read_workspace_settings().unwrap(),
        WorkspaceSettings::default()
    );
    let late = a.begin_server_policy_load().unwrap();
    let newest = b.begin_server_policy_load().unwrap();
    let late_teams = a.begin_team_directory_load().unwrap();
    let new_teams = b.begin_team_directory_load().unwrap();
    assert!(
        b.store_team_directory(new_teams, &[team()], Some(&preferences()))
            .unwrap()
    );
    assert!(
        !a.store_team_directory(late_teams, &[], Some(&SidebarPreferences::default()))
            .unwrap()
    );
    assert_eq!(a.read_workspace_settings().unwrap().server, None);
    assert!(b.store_server_policy(newest, &policy()).unwrap());
    assert!(!a.store_server_policy(late, &policy()).unwrap());
    drop(b);
    let mut restarted = open(root.path());
    assert_eq!(
        restarted.read_workspace_settings().unwrap(),
        WorkspaceSettings {
            preferences: Some(preferences()),
            server: Some(policy()),
            conversation_visibility: ConversationVisibility {
                view_times: preferences().view_times,
                ..Default::default()
            },
        }
    );
    a.write(|tx| tx.execute_batch("CREATE TEMP TRIGGER refuse_new_team BEFORE INSERT ON joined_team BEGIN SELECT RAISE(ABORT,'fixture rejection'); END")).unwrap();
    let load = a.begin_team_directory_load().unwrap();
    assert_eq!(
        a.store_team_directory(load, &[team()], Some(&SidebarPreferences::default())),
        Err(HistoryError::Storage)
    );
    assert_eq!(
        restarted.read_workspace_settings().unwrap().preferences,
        Some(preferences())
    );
    let zero = restarted.begin_team_directory_load().unwrap();
    assert!(
        restarted
            .store_team_directory(zero, &[], Some(&SidebarPreferences::default()))
            .unwrap()
    );
    assert_eq!(
        restarted.read_workspace_settings().unwrap().preferences,
        Some(SidebarPreferences::default())
    );
    let abandoned = a.begin_server_policy_load().unwrap();
    let newer = a.begin_server_policy_load().unwrap();
    drop(newer);
    assert!(!a.store_server_policy(abandoned, &policy()).unwrap());
    let old_login = a.begin_server_policy_load().unwrap();
    HistoryDatabase::retire_existing(root.path(), &account(), true).unwrap();
    assert_eq!(a.read_workspace_settings(), Err(HistoryError::StaleOwner));
    let mut fresh = open(root.path());
    assert_eq!(
        fresh.store_server_policy(old_login, &policy()),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        fresh.read_workspace_settings().unwrap().server,
        Some(policy())
    );
    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    let mut next = AccountHistory::open(root.path(), &Account::new(URL, OTHER).unwrap()).unwrap();
    assert_eq!(
        next.read_workspace_settings().unwrap(),
        WorkspaceSettings::default()
    );
}

#[test]
fn accepts_only_known_settings_and_indexes_an_owner_lookup() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut prefs = preferences();
    for (map, value) in [
        ("directShown", json!({"bad":true})),
        ("groupShown", json!({(ME):false})),
        ("viewTimes", json!({(ME):9007199254740992_u64})),
        ("limit", json!(9007199254740992_u64)),
    ] {
        let mut raw = serde_json::to_value(&prefs).unwrap();
        raw[map] = value;
        let bad = serde_json::from_value(raw).unwrap();
        let load = db.begin_team_directory_load().unwrap();
        assert_eq!(
            db.store_team_directory(load, &[], Some(&bad)),
            Err(HistoryError::InvalidDirectory)
        );
    }
    let mut raw = serde_json::to_value(&prefs).unwrap();
    raw["email"] = json!("private");
    assert!(serde_json::from_value::<SidebarPreferences>(raw).is_err());
    for malformed in [
        json!({"sendOnCtrlEnter":true}),
        json!({"sendOnCtrlEnter":"true","codeBlockOnCtrlEnter":false}),
        json!({"sendOnCtrlEnter":true,"codeBlockOnCtrlEnter":false,"other":true}),
    ] {
        let mut raw = serde_json::to_value(&prefs).unwrap();
        raw["composerKeys"] = malformed;
        assert!(serde_json::from_value::<SidebarPreferences>(raw).is_err());
    }
    let mut raw = serde_json::to_value(policy()).unwrap();
    raw["dmRecipientScope"] = json!("unrecognised-value");
    assert!(serde_json::from_value::<ServerPolicy>(raw).is_err());
    let mut raw = serde_json::to_value(policy()).unwrap();
    raw["nameFormat"] = json!("unrecognised-value");
    assert!(serde_json::from_value::<ServerPolicy>(raw).is_err());
    for n in 0..5000 {
        prefs.view_times.insert(format!("{n:026}"), n);
    }
    let load = db.begin_team_directory_load().unwrap();
    assert!(
        db.store_team_directory(load, &[team()], Some(&prefs))
            .unwrap()
    );
    assert_eq!(
        db.read_workspace_settings().unwrap().preferences,
        Some(prefs)
    );
    db.read(|tx| {
        let plan: String =
            tx.query_row(&format!("EXPLAIN QUERY PLAN {READ}"), [], |row| row.get(3))?;
        assert!(
            plan.contains("INTEGER PRIMARY KEY") && !plan.contains("SCAN"),
            "{plan}"
        );
        Ok(())
    })
    .unwrap();
}

#[test]
fn upgrades_settings_and_drafts_and_protects_the_new_policy() {
    for version in [17, 19, 21, 22, 24, 25] {
        let root = tempdir().unwrap();
        let previous = &MIGRATIONS[..version];
        let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
        let owner = old.restore(&account()).unwrap();
        let mut legacy = policy();
        legacy.dm_recipient_scope = None;
        if version < 25 {
            legacy.post_edit_limit_seconds = None;
        }
        if version < 23 {
            legacy.search = None;
        }
        if version < 20 {
            legacy.unique_reaction_limit = None;
        }
        if version == 17 {
            legacy.mentions = None;
        }
        let saved = serde_json::to_string(&legacy).unwrap();
        old.write(&owner, |tx| {
            tx.execute("INSERT INTO workspace_settings(owner,server) VALUES(1,?1)", [&saved])?;
            tx.execute("INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES(?1,'','preserved',lower(hex(randomblob(16))))", [OTHER])?;
            Ok(())
        }).unwrap();
        let mut db = open(root.path());
        assert_eq!(db.read_workspace_settings().unwrap().server, Some(legacy));
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &policy()).unwrap());
        assert_eq!(
            old.write(&owner, |tx| tx
                .execute("DELETE FROM workspace_settings", [])),
            Err(HistoryError::UnsupportedSchema)
        );
        drop(db);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, previous),
            Err(HistoryError::UnsupportedSchema)
        ));
        let mut reopened = open(root.path());
        assert_eq!(
            reopened.read_workspace_settings().unwrap().server,
            Some(policy())
        );
        assert_eq!(
            reopened.read_draft(OTHER, None).unwrap().message,
            "preserved"
        );
    }
}

#[test]
fn guest_tag_policy_upgrades_v31_and_survives_downgrade_refusals() {
    let root = tempdir().unwrap();
    let prior = &MIGRATIONS[..31];
    let open_v32 = || {
        let mut database = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..32]).unwrap();
        let owner = database.restore(&account()).unwrap();
        AccountHistory {
            database,
            owner,
            originals: crate::history::originals::OriginalLocations::new(
                root.path(),
                &root.path().join("cache"),
                &account(),
            ),
        }
    };
    let read_v32 = |db: &mut AccountHistory| {
        db.read(|tx| tx.query_row(READ, [], |row| Ok((stored(row, 0)?, stored(row, 1)?))))
            .unwrap()
    };
    let mut old = HistoryDatabase::open_with(root.path(), URL, prior).unwrap();
    let owner = old.restore(&account()).unwrap();
    let legacy = policy();
    let saved = serde_json::to_string_pretty(&legacy).unwrap();
    let prefs = preferences();
    old.write(&owner, |tx| {
        prefs.publish(tx)?;
        tx.execute("UPDATE workspace_settings SET server=?1 WHERE owner=1", [&saved])?;
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             VALUES(?1,?2,?1,5,5,0,'','prior post','',0)",
            [ME, OTHER],
        )?;
        Ok(())
    })
    .unwrap();

    let mut db = open_v32();
    assert_eq!(read_v32(&mut db), (Some(prefs), Some(legacy)));
    let migrated: (i64, String) = db
        .read(|tx| {
            Ok((
                crate::history::schema::version(tx)?,
                tx.query_row("SELECT server FROM workspace_settings", [], |row| {
                    row.get(0)
                })?,
            ))
        })
        .unwrap();
    assert_eq!(migrated, (32, saved));
    assert_eq!(
        old.write(&owner, |_| -> rusqlite::Result<()> { panic!("old writer") }),
        Err(HistoryError::UnsupportedSchema)
    );
    drop(old);

    let file = root
        .path()
        .join("history")
        .join(crate::history::filename(URL));
    for hidden in [false, true, false] {
        let mut confirmed = policy();
        confirmed.hide_guest_tags = Some(hidden);
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &confirmed).unwrap());
        drop(db);
        let before = std::fs::read(&file).unwrap();
        assert_eq!(
            HistoryDatabase::open_with(root.path(), URL, prior).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        assert_eq!(std::fs::read(&file).unwrap(), before);
        db = open_v32();
        assert_eq!(read_v32(&mut db), (Some(preferences()), Some(confirmed)));
        // This connection deliberately uses an older post schema.
        let prior_message: String = db
            .read(|tx| {
                tx.query_row(
                    "SELECT message FROM history_post WHERE id=?1",
                    [ME],
                    |row| row.get(0),
                )
            })
            .unwrap();
        assert_eq!(prior_message, "prior post");
    }
    drop(db);
    let mut db = open(root.path());
    let mut final_policy = policy();
    final_policy.hide_guest_tags = Some(false);
    assert_eq!(
        db.read_workspace_settings().unwrap(),
        WorkspaceSettings {
            preferences: Some(preferences()),
            server: Some(final_policy),
            conversation_visibility: ConversationVisibility {
                view_times: preferences().view_times,
                ..Default::default()
            },
        }
    );
    assert_eq!(db.read_post(ME).unwrap().unwrap().message, "prior post");
}

#[test]
fn strict_guest_tag_policy_only_accepts_absence_or_a_boolean() {
    let mut raw = serde_json::to_value(policy()).unwrap();
    assert!(raw.get("hideGuestTags").is_none());
    assert_eq!(
        serde_json::from_value::<ServerPolicy>(raw.clone())
            .unwrap()
            .hide_guest_tags,
        None
    );
    for hidden in [false, true] {
        raw["hideGuestTags"] = json!(hidden);
        let decoded: ServerPolicy = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(decoded.hide_guest_tags, Some(hidden));
        assert_eq!(serde_json::to_value(decoded).unwrap(), raw);
    }
    for invalid in [json!(null), json!("false"), json!(0), json!([])] {
        raw["hideGuestTags"] = invalid;
        assert!(serde_json::from_value::<ServerPolicy>(raw.clone()).is_err());
    }
}

#[test]
fn invalid_edit_limit_preserves_the_last_policy_after_restart() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut value = policy();
    value.post_edit_limit_seconds = Some(i64::MAX.to_string());
    let load = db.begin_server_policy_load().unwrap();
    assert!(db.store_server_policy(load, &value).unwrap());
    for raw in [
        "-0",
        "+7",
        "12.5",
        "9223372036854775808",
        "-9223372036854775809",
    ] {
        let mut bad = policy();
        bad.post_edit_limit_seconds = Some(raw.into());
        let load = db.begin_server_policy_load().unwrap();
        assert_eq!(
            db.store_server_policy(load, &bad),
            Err(HistoryError::InvalidDirectory)
        );
    }
    drop(db);
    assert_eq!(
        open(root.path()).read_workspace_settings().unwrap().server,
        Some(value)
    );
}

#[test]
fn invalid_mention_limits_never_replace_the_last_policy() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let load = db.begin_server_policy_load().unwrap();
    assert!(db.store_server_policy(load, &policy()).unwrap());
    for invalid in ["0", "-1", "+20", "01", "2x", "9223372036854775808"] {
        let mut bad = policy();
        bad.mentions.as_mut().unwrap().max_notifications_per_channel = invalid.into();
        let next = db.begin_server_policy_load().unwrap();
        assert_eq!(
            db.store_server_policy(next, &bad),
            Err(HistoryError::InvalidDirectory)
        );
        assert_eq!(db.read_workspace_settings().unwrap().server, Some(policy()));
    }
}

#[test]
fn v16_keeps_the_draft_and_unknown_shortcuts_until_this_account_refreshes() {
    let root = tempdir().unwrap();
    let v16 = &MIGRATIONS[..16];
    let mut old = HistoryDatabase::open_with(root.path(), URL, v16).unwrap();
    let owner = old.restore(&account()).unwrap();
    let legacy = serde_json::to_string(&preferences()).unwrap();
    assert!(!legacy.contains("composerKeys"));
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO workspace_settings(owner,preferences) VALUES(1,?1)", [&legacy])?;
        tx.execute("INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES(?1,'','my draft',lower(hex(randomblob(16))))", [OTHER])?;
        Ok(())
    }).unwrap();
    let mut db = open(root.path());
    assert_eq!(
        db.read_workspace_settings().unwrap().preferences,
        Some(preferences())
    );
    let mut choice = preferences();
    choice.composer_keys = Some(ComposerKeys {
        send_on_ctrl_enter: true,
        code_block_on_ctrl_enter: false,
    });
    let load = db.begin_team_directory_load().unwrap();
    assert!(
        db.store_team_directory(load, &[team()], Some(&choice))
            .unwrap()
    );
    assert_eq!(
        old.write(&owner, |tx| tx
            .execute("DELETE FROM workspace_settings", [])),
        Err(HistoryError::UnsupportedSchema)
    );
    drop(db);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, v16),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut reopened = open(root.path());
    assert_eq!(
        reopened.read_workspace_settings().unwrap().preferences,
        Some(choice)
    );
    assert_eq!(
        reopened.read_draft(OTHER, None).unwrap().message,
        "my draft"
    );
}

#[test]
fn v87_defaults_existing_avatar_presence_and_protects_the_confirmed_value() {
    let root = tempdir().unwrap();
    let v86 = &MIGRATIONS[..86];
    let mut previous = HistoryDatabase::open_with(root.path(), URL, v86).unwrap();
    let owner = previous.restore(&account()).unwrap();
    let mut preferences = preferences();
    preferences.display = Some(DisplayPreferences {
        collapse_previews: Some(true),
        link_previews: None,
        show_post_presence: None,
        click_to_reply: None,
        render_emoticons: None,
        use_military_time: false,
        one_click_reactions_enabled: true,
    });
    previous
        .write(&owner, |tx| preferences.publish(tx))
        .unwrap();

    let mut app = open(root.path());
    assert_eq!(
        app.read_workspace_settings().unwrap().preferences.as_ref(),
        Some(&preferences)
    );
    preferences.display.as_mut().unwrap().show_post_presence = Some(false);
    let load = app.begin_team_directory_load().unwrap();
    assert!(
        app.store_team_directory(load, &[team()], Some(&preferences))
            .unwrap()
    );
    drop(app);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, v86),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert_eq!(
        open(root.path())
            .read_workspace_settings()
            .unwrap()
            .preferences,
        Some(preferences)
    );
}

#[test]
fn click_to_reply_uses_the_previous_default_and_preserves_a_confirmed_offline_value() {
    let root = tempdir().unwrap();
    let v88 = &MIGRATIONS[..88];
    let mut previous = HistoryDatabase::open_with(root.path(), URL, v88).unwrap();
    let owner = previous.restore(&account()).unwrap();
    let mut snapshot = preferences();
    snapshot.display = Some(DisplayPreferences {
        collapse_previews: None,
        link_previews: None,
        show_post_presence: Some(false),
        click_to_reply: None,
        render_emoticons: None,
        use_military_time: false,
        one_click_reactions_enabled: true,
    });
    previous.write(&owner, |tx| snapshot.publish(tx)).unwrap();

    let mut account = open(root.path());
    assert_eq!(
        account
            .read_workspace_settings()
            .unwrap()
            .preferences
            .as_ref(),
        Some(&snapshot)
    );
    snapshot.display.as_mut().unwrap().click_to_reply = Some(false);
    let load = account.begin_team_directory_load().unwrap();
    assert!(
        account
            .store_team_directory(load, &[team()], Some(&snapshot))
            .unwrap()
    );
    drop(account);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, v88),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert_eq!(
        open(root.path())
            .read_workspace_settings()
            .unwrap()
            .preferences,
        Some(snapshot)
    );
}

#[test]
fn sync_upgrade_preserves_v89_click_preference_through_rollback_and_reopening()
-> Result<(), HistoryError> {
    let dir = tempdir().unwrap();
    let v89 = &MIGRATIONS[..89];
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, v89)?;
    let owner = previous.restore(&account())?;
    let mut snapshot = preferences();
    snapshot.display = Some(DisplayPreferences {
        collapse_previews: None,
        link_previews: None,
        show_post_presence: Some(false),
        click_to_reply: Some(false),
        render_emoticons: None,
        use_military_time: false,
        one_click_reactions_enabled: true,
    });
    previous.write(&owner, |tx| snapshot.publish(tx))?;
    drop(previous);

    let mut broken = MIGRATIONS[..90]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    broken[89].statements = &[
        include_str!("../migrations/0090_history_sync_work.sql"),
        "SELECT * FROM missing_sync_checkpoint",
    ];
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &broken),
        Err(HistoryError::Storage)
    ));
    let mut previous = HistoryDatabase::open_with(dir.path(), URL, v89)?;
    previous.read(&owner, |tx| {
        let partial: i64 = tx.query_row("SELECT count(*) FROM sqlite_schema WHERE name IN ('history_sync_work','history_sync_checkpoint')", [], |row| row.get(0))?;
        assert_eq!(partial, 0);
        Ok(())
    })?;
    drop(previous);
    let mut current = open(dir.path());
    assert_eq!(
        current.read_workspace_settings()?.preferences.as_ref(),
        Some(&snapshot)
    );
    current.write(|tx| {
        tx.execute("INSERT INTO history_sync_work(channel_id,post_id,operation,revision) VALUES(?1,?2,'edited',7)", [ME, OTHER])?;
        tx.execute("INSERT INTO history_sync_checkpoint(channel_id,collapsed,updated,boundary_ids) VALUES(?1,1,123,'[]')", [ME])?;
        Ok(())
    })?;
    drop(current);
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, v89),
        Err(HistoryError::UnsupportedSchema)
    ));
    let mut current = open(dir.path());
    assert_eq!(
        current.read_workspace_settings()?.preferences.as_ref(),
        Some(&snapshot)
    );
    current.read(|tx| {
        let receipt: (i64, i64) = tx.query_row("SELECT revision,updated FROM history_sync_work JOIN history_sync_checkpoint USING(channel_id) WHERE channel_id=?1 AND post_id=?2", [ME,OTHER], |row| Ok((row.get(0)?,row.get(1)?)))?;
        assert_eq!(receipt, (7,123));
        Ok(())
    })?;
    Ok(())
}

#[test]
fn v92_caches_the_confirmed_account_language_and_rejects_stale_profiles() -> Result<(), HistoryError>
{
    let root = tempdir().unwrap();
    let old = &MIGRATIONS[..91];
    let mut previous = HistoryDatabase::open_with(root.path(), URL, old)?;
    let owner = previous.restore(&account())?;
    let original = preferences();
    previous.write(&owner, |tx| original.publish(tx))?;
    drop(previous);

    let mut current = open(root.path());
    assert_eq!(current.read_account_display_language()?, None);
    assert_eq!(
        current.store_account_display_language("es", 10)?.locale,
        "es"
    );
    assert_eq!(
        current.store_account_display_language("ru", 9)?,
        SavedDisplayLanguage {
            locale: "es".into(),
            profile_updated_at: 10
        }
    );
    assert_eq!(
        current.store_account_display_language("en", 11)?.locale,
        "en"
    );
    assert_eq!(
        current.store_account_display_language("invalid locale", 12),
        Err(HistoryError::InvalidDirectory)
    );
    assert_eq!(current.store_account_display_language("", 12)?.locale, "");
    assert_eq!(current.store_account_display_language("ru", 11)?.locale, "");
    let mut restricted = policy();
    restricted.available_display_languages = Some(vec![DisplayLanguage::En]);
    restricted.default_display_language = Some(DisplayLanguage::En);
    let load = current.begin_server_policy_load()?;
    assert!(current.store_server_policy(load, &restricted)?);
    drop(current);
    let mut reopened = open(root.path());
    assert_eq!(
        reopened.read_account_display_language()?,
        Some(SavedDisplayLanguage {
            locale: String::new(),
            profile_updated_at: 12
        })
    );
    let stored = reopened.read_workspace_settings()?;
    assert_eq!(stored.preferences, Some(original));
    assert_eq!(stored.server, Some(restricted));
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, old),
        Err(HistoryError::UnsupportedSchema)
    ));
    Ok(())
}

#[test]
fn v91_preserves_the_emoticon_preference_after_reopening() -> Result<(), HistoryError> {
    let root = tempdir().unwrap();
    let v90 = &MIGRATIONS[..90];
    let mut previous = HistoryDatabase::open_with(root.path(), URL, v90)?;
    let owner = previous.restore(&account())?;
    let mut snapshot = preferences();
    snapshot.display = Some(DisplayPreferences {
        collapse_previews: None,
        link_previews: None,
        show_post_presence: Some(false),
        click_to_reply: Some(false),
        render_emoticons: None,
        use_military_time: false,
        one_click_reactions_enabled: true,
    });
    previous.write(&owner, |tx| snapshot.publish(tx))?;
    drop(previous);

    let mut account = open(root.path());
    assert_eq!(
        account.read_workspace_settings()?.preferences.as_ref(),
        Some(&snapshot)
    );
    snapshot.display.as_mut().unwrap().render_emoticons = Some(false);
    let load = account.begin_team_directory_load()?;
    assert!(account.store_team_directory(load, &[team()], Some(&snapshot))?);
    drop(account);

    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, v90),
        Err(HistoryError::UnsupportedSchema)
    ));
    assert_eq!(
        open(root.path()).read_workspace_settings()?.preferences,
        Some(snapshot)
    );
    Ok(())
}

#[test]
fn v47_preserves_workspace_data_until_display_preferences_are_confirmed_for_each_account() {
    let root = tempdir().unwrap();
    let v46 = &MIGRATIONS[..46];
    let mut old = HistoryDatabase::open_with(root.path(), URL, v46).unwrap();
    let owner = old.restore(&account()).unwrap();
    let legacy = preferences();
    old.write(&owner, |tx| legacy.publish(tx)).unwrap();

    let mut app = open(root.path());
    let initial = app.read_workspace_settings().unwrap().preferences.unwrap();
    assert_eq!(initial, legacy);
    assert!(
        !serde_json::to_value(&initial)
            .unwrap()
            .as_object()
            .unwrap()
            .contains_key("display")
    );

    let mut explicit = preferences();
    explicit.display = Some(DisplayPreferences {
        collapse_previews: None,
        link_previews: None,
        show_post_presence: None,
        click_to_reply: None,
        render_emoticons: None,
        use_military_time: true,
        one_click_reactions_enabled: false,
    });
    let load = app.begin_team_directory_load().unwrap();
    assert!(
        app.store_team_directory(load, &[team()], Some(&explicit))
            .unwrap()
    );
    assert_eq!(
        old.write(&owner, |tx| legacy.publish(tx)),
        Err(HistoryError::UnsupportedSchema)
    );
    drop(app);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, v46),
        Err(HistoryError::UnsupportedSchema)
    ));

    let mut cold = open(root.path());
    assert_eq!(
        cold.read_workspace_settings().unwrap().preferences,
        Some(explicit)
    );
    let foreign = Account::new("https://other-settings.example.test", OTHER).unwrap();
    let mut peer = AccountHistory::open(root.path(), &foreign).unwrap();
    assert_eq!(peer.read_workspace_settings().unwrap().preferences, None);

    let mut defaults = preferences();
    defaults.display = Some(DisplayPreferences {
        collapse_previews: None,
        link_previews: None,
        show_post_presence: None,
        click_to_reply: None,
        render_emoticons: None,
        use_military_time: false,
        one_click_reactions_enabled: true,
    });
    let release = cold.begin_team_directory_load().unwrap();
    assert!(
        cold.store_team_directory(release, &[team()], Some(&defaults))
            .unwrap()
    );
    assert_eq!(
        cold.read_workspace_settings().unwrap().preferences,
        Some(defaults)
    );
    assert_eq!(peer.read_workspace_settings().unwrap().preferences, None);
    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    assert_eq!(
        cold.read_workspace_settings(),
        Err(HistoryError::StaleOwner)
    );
    let mut next = AccountHistory::open(root.path(), &Account::new(URL, OTHER).unwrap()).unwrap();
    assert_eq!(next.read_workspace_settings().unwrap().preferences, None);
}

#[test]
fn upgrades_populated_v1_through_v6_preserving_content_and_unknown_creation_time() {
    for version in 1..=6 {
        let root = tempdir().unwrap();
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner,|tx|{
            if version>=2 {
                tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                    VALUES(?1,?1,?1,5,5,0,'','prior post','',0)",[ME])?;
            }
            if version>=4 {
                tx.execute("INSERT INTO team_directory(owner,published) VALUES(1,1)",[])?;
                tx.execute("INSERT INTO joined_team(position,team_id,name,display_name,selected) VALUES(0,?1,'north','North',1)",[ME])?;
            }
            if version>=5 {
                tx.execute("INSERT INTO sidebar_team(team_id,published,selected_channel) VALUES(?1,1,?2)",[ME,OTHER])?;
                tx.execute("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,delete_at,muted)
                    VALUES(?1,0,?2,'O','general','General','','',0,0)",[ME,OTHER])?;
            }
            if version==6 {
                tx.execute("INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,is_bot,is_guest,remote_username)
                            VALUES(?1,'alex','','','','',0,0,'')",[ME])?;
            }
            Ok(())
        }).unwrap();
        drop(old);
        if version == 6 {
            let mut broken: Vec<_> = MIGRATIONS[..6]
                .iter()
                .map(|m| Migration {
                    statements: m.statements,
                    objects: m.objects,
                })
                .collect();
            broken.push(Migration {
                statements: &[
                    "ALTER TABLE sidebar_channel ADD COLUMN create_at INTEGER",
                    "CREATE INDEX broken ON missing_table(col)",
                ],
                objects: MIGRATIONS[6].objects,
            });
            assert!(matches!(
                HistoryDatabase::open_with(root.path(), URL, &broken),
                Err(HistoryError::Storage)
            ));
            let mut rolled_back =
                HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..6]).unwrap();
            assert_eq!(
                rolled_back.restore(&account()).unwrap().generation,
                owner.generation
            );
        }
        let mut db = open(root.path());
        assert_eq!(db.owner.generation, owner.generation);
        assert_eq!(
            db.read_workspace_settings().unwrap(),
            WorkspaceSettings::default()
        );
        if version >= 2 {
            assert_eq!(db.read_post(ME).unwrap().unwrap().message, "prior post");
        }
        if version >= 4 {
            assert_eq!(
                db.read_team_directory()
                    .unwrap()
                    .unwrap()
                    .selected_team
                    .as_deref(),
                Some(ME)
            );
        }
        if version >= 5 {
            let snap = db.read_sidebar(ME).unwrap().unwrap();
            assert_eq!(snap.selected_channel.as_deref(), Some(OTHER));
            assert_eq!(snap.data.channels[0].create_at, None);
            let mut data = snap.data;
            data.channels[0].create_at = Some(1000);
            let load = db.begin_sidebar_load(ME).unwrap().unwrap();
            assert!(db.store_sidebar(load, &data).unwrap());
            assert_eq!(
                open(root.path()).read_sidebar(ME).unwrap().unwrap().data,
                data
            );
        }
        if version == 6 {
            db.read(|tx| {
                tx.query_row(
                    "SELECT username FROM channel_profile WHERE id=?1",
                    [ME],
                    |r| {
                        assert_eq!(r.get::<_, String>(0)?, "alex");
                        Ok(())
                    },
                )
            })
            .unwrap();
        }
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &policy()).unwrap());
        drop(db);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]),
            Err(HistoryError::UnsupportedSchema)
        ));
        assert_eq!(
            open(root.path()).read_workspace_settings().unwrap().server,
            Some(policy())
        );
    }
}

#[test]
fn reaction_limits_preserve_signed_values_and_reject_invalid_refreshes() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut value = policy();
    for raw in ["0", "-9223372036854775808", "500", "9223372036854775807"] {
        value.unique_reaction_limit = Some(raw.into());
        let load = db.begin_server_policy_load().unwrap();
        assert!(db.store_server_policy(load, &value).unwrap());
        assert_eq!(
            db.read_workspace_settings().unwrap().server,
            Some(policy_with_limit(raw))
        );
    }
    for raw in [
        "",
        "1.0",
        "-0",
        "+1",
        "-9223372036854775809",
        "9223372036854775808",
    ] {
        let load = db.begin_server_policy_load().unwrap();
        assert_eq!(
            db.store_server_policy(load, &policy_with_limit(raw)),
            Err(HistoryError::InvalidDirectory)
        );
    }
    assert_eq!(db.read_workspace_settings().unwrap().server, Some(value));
}

fn policy_with_limit(raw: &str) -> ServerPolicy {
    let mut value = policy();
    value.unique_reaction_limit = Some(raw.into());
    value
}
