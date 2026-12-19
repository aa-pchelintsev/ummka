use super::*;
use crate::{
    history::{
        HistoryDatabase, filename,
        schema::{MIGRATIONS, Migration},
    },
    sessions::Account,
};
use std::{fs, path::Path, sync::Barrier, thread};
use tempfile::tempdir;

const BASE: &str = "https://chat.example.test/one";
const USER: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const PEER: &str = "vvvvvvvvvvvvvvvvvvvvvvvvvv";
const ICON: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const LONG_STANDARD: &str =
    "man_and_woman_holding_hands_medium_light_skin_tone_medium_dark_skin_tone";

fn account() -> Account {
    Account::new(BASE, USER).unwrap()
}

fn open(path: &Path) -> AccountHistory {
    AccountHistory::open(path, &account()).unwrap()
}

fn standard(name: &str) -> RecentEmoji {
    RecentEmoji::Standard { name: name.into() }
}

fn custom(id: &str, name: &str) -> RecentEmoji {
    RecentEmoji::Custom {
        id: id.into(),
        name: name.into(),
    }
}

fn physical_rows(view: &mut AccountHistory) -> i64 {
    view.read(|tx| tx.query_row("SELECT count(*) FROM recent_emoji", [], |r| r.get(0)))
        .unwrap()
}

#[test]
fn mixed_selections_use_exact_identities_and_rename_without_duplicates() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    assert!(db.read_recent_emoji().unwrap().is_empty());
    for choice in [
        standard("+1"),
        custom(ICON, "aurora"),
        standard("+1_dark_skin_tone"),
        standard("+1"),
        custom(ICON, "renamed"),
        standard(LONG_STANDARD),
        standard(LONG_STANDARD),
        standard(ICON),
    ] {
        db.remember_recent_emoji(&choice).unwrap();
    }
    assert_eq!(
        db.read_recent_emoji().unwrap(),
        [
            standard(ICON),
            standard(LONG_STANDARD),
            custom(ICON, "renamed"),
            standard("+1"),
            standard("+1_dark_skin_tone"),
        ]
    );
    assert_eq!(physical_rows(&mut db), 5);
    for bad in [
        standard(""),
        standard("text not emoji"),
        standard("emoji\0"),
        standard(&"x".repeat(129)),
        custom("invalid", "aurora"),
        custom(ICON, &"x".repeat(65)),
    ] {
        assert_eq!(
            db.remember_recent_emoji(&bad),
            Err(HistoryError::InvalidRecentEmoji)
        );
    }
    assert_eq!(physical_rows(&mut db), 5);
    let before = db.read_recent_emoji().unwrap();
    drop(db);
    let mut reopened = open(dir.path());
    assert_eq!(reopened.read_recent_emoji().unwrap(), before);
}

#[test]
fn the_twenty_eighth_choice_evicts_physically_and_a_failed_trim_rolls_back() {
    let dir = tempdir().unwrap();
    let mut db = open(dir.path());
    for n in 0..27 {
        db.remember_recent_emoji(&standard(&format!("name-{n}")))
            .unwrap();
    }
    assert_eq!(physical_rows(&mut db), 27);
    let before = db.read_recent_emoji().unwrap();
    assert_eq!(before.last(), Some(&standard("name-0")));
    db.write(|tx| tx.execute_batch(
        "CREATE TEMP TRIGGER reject_emoji_trim BEFORE DELETE ON recent_emoji BEGIN SELECT RAISE(ABORT, 'fixture'); END",
    )).unwrap();
    assert_eq!(
        db.remember_recent_emoji(&standard("name-27")),
        Err(HistoryError::Storage)
    );
    assert_eq!(db.read_recent_emoji().unwrap(), before);
    assert_eq!(physical_rows(&mut db), 27);
    db.write(|tx| tx.execute_batch("DROP TRIGGER reject_emoji_trim"))
        .unwrap();
    db.remember_recent_emoji(&standard("name-27")).unwrap();
    assert_eq!(physical_rows(&mut db), 27);
    assert_eq!(
        db.read_recent_emoji().unwrap(),
        (1..28)
            .rev()
            .map(|n| standard(&format!("name-{n}")))
            .collect::<Vec<_>>()
    );

    db.read(|tx| {
        let mut plan = tx.prepare(&format!("EXPLAIN QUERY PLAN {LIST}"))?;
        let steps = plan
            .query_map([LIMIT], |row| row.get::<_, String>(3))?
            .collect::<Result<Vec<_>, _>>()?;
        assert_eq!(steps, ["SCAN recent_emoji"]);
        let mut explain = tx.prepare(&format!("EXPLAIN {LIST}"))?;
        let operations = explain
            .query_map([LIMIT], |row| row.get::<_, String>(1))?
            .collect::<Result<Vec<_>, _>>()?;
        assert!(operations.iter().any(|op| op == "Last"));
        assert!(operations.iter().any(|op| op == "Prev"));
        assert!(operations.iter().any(|op| op == "DecrJumpZero"));
        Ok(())
    })
    .unwrap();
}

#[test]
fn simultaneous_windows_share_the_mru_and_sign_out_purges_both_generations() {
    let dir = tempdir().unwrap();
    let path = dir.path();
    let mut first = open(path);
    let mut second = open(path);
    let other_installation = Account::new("https://chat.example.test/two", USER).unwrap();
    let mut other = AccountHistory::open(path, &other_installation).unwrap();
    other.remember_recent_emoji(&standard("tada")).unwrap();
    let peer = Account::new(BASE, PEER).unwrap();
    assert_eq!(
        AccountHistory::open(path, &peer).err(),
        Some(HistoryError::OwnerConflict)
    );

    let start = Barrier::new(2);
    thread::scope(|scope| {
        for (prefix, db) in [("left", &mut first), ("right", &mut second)] {
            let start = &start;
            scope.spawn(move || {
                start.wait();
                for n in 0..13 {
                    db.remember_recent_emoji(&standard(&format!("{prefix}-{n}")))
                        .unwrap();
                }
            });
        }
    });
    let entries = first.read_recent_emoji().unwrap();
    assert_eq!(entries.len(), 26);
    assert_eq!(second.read_recent_emoji().unwrap(), entries);
    for prefix in ["left", "right"] {
        let owned: Vec<_> = entries
            .iter()
            .filter_map(|row| match row {
                RecentEmoji::Standard { name } if name.starts_with(prefix) => Some(name.as_str()),
                _ => None,
            })
            .collect();
        assert_eq!(
            owned,
            (0..13)
                .rev()
                .map(|n| format!("{prefix}-{n}"))
                .collect::<Vec<_>>()
        );
    }
    first
        .remember_recent_emoji(&custom(ICON, "private_selection_identifier"))
        .unwrap();
    assert_eq!(physical_rows(&mut second), 27);
    assert_eq!(other.read_recent_emoji().unwrap(), [standard("tada")]);
    HistoryDatabase::purge_account(path, &account()).unwrap();
    let bytes = fs::read(path.join("history").join(filename(BASE))).unwrap();
    let marker = b"private_selection_identifier";
    assert!(!bytes.windows(marker.len()).any(|value| value == marker));
    assert_eq!(first.read_recent_emoji(), Err(HistoryError::StaleOwner));
    assert_eq!(
        second.remember_recent_emoji(&standard("late")),
        Err(HistoryError::StaleOwner)
    );
    let mut next = AccountHistory::open(path, &peer).unwrap();
    assert_eq!(first.read_recent_emoji(), Err(HistoryError::StaleOwner));
    assert_eq!(
        second.remember_recent_emoji(&standard("after_login")),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(physical_rows(&mut next), 0);
    assert!(next.read_recent_emoji().unwrap().is_empty());
    assert_eq!(other.read_recent_emoji().unwrap(), [standard("tada")]);
}

#[test]
fn an_interrupted_0042_keeps_the_populated_0041_and_an_older_client_refuses_the_upgrade() {
    let dir = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..41]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO team_directory(owner,published) VALUES (1,1)", [])?;
        tx.execute("INSERT INTO joined_team(team_id,name,display_name,selected,last_team_icon_update)
            VALUES (?1,'north','North',1,120)", [PEER])?;
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES (?1,?2,?3,1,1,0,'','old post','',0)", params![ICON,PEER,USER])?;
        Ok(())
    }).unwrap();
    drop(old);
    let mut broken: Vec<_> = MIGRATIONS[..41]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    broken.push(Migration {
        statements: &[
            include_str!("../migrations/0042_recent_emoji.sql"),
            "CREATE INDEX broken_emoji_index ON absent(position)",
        ],
        objects: MIGRATIONS[41].objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, &broken).err(),
        Some(HistoryError::Storage)
    );
    let old = HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..41]).unwrap();
    assert_eq!(old.version, 41);
    let untouched: (i64, String) = old.connection.query_row(
        "SELECT (SELECT COUNT(*) FROM sqlite_schema WHERE name = 'recent_emoji'), message FROM history_post WHERE id = ?1",
        [ICON], |row| Ok((row.get(0)?, row.get(1)?)),
    ).unwrap();
    assert_eq!(untouched, (0, "old post".to_owned()));
    drop(old);

    let mut db = open(dir.path());
    assert_eq!(db.database.version, MIGRATIONS.len() as i64);
    assert_eq!(db.owner.generation, owner.generation);
    assert_eq!(db.read_post(ICON).unwrap().unwrap().message, "old post");
    let directory = db.read_team_directory().unwrap().unwrap();
    assert_eq!(directory.selected_team.as_deref(), Some(PEER));
    assert_eq!(directory.teams[0].last_team_icon_update, Some(120));
    assert!(db.read_recent_emoji().unwrap().is_empty());
    db.remember_recent_emoji(&standard("wave")).unwrap();
    drop(db);
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), BASE, &MIGRATIONS[..41]).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let mut reopened = open(dir.path());
    assert_eq!(reopened.read_recent_emoji().unwrap(), [standard("wave")]);
    assert_eq!(
        reopened.read_post(ICON).unwrap().unwrap().message,
        "old post"
    );
}

#[test]
fn deleted_emoji_excludes_a_late_save_across_upgrade_and_restart() {
    for version in [102, 104] {
        let dir = tempdir().unwrap();
        let path = dir.path();
        let mut old = HistoryDatabase::open_with(path, BASE, &MIGRATIONS[..version]).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO recent_emoji(emoji_id,name) VALUES (?,'from_history'),(NULL,'wave')",
                [ICON],
            )?;
            Ok(())
        })
        .unwrap();
        drop(old);
        let mut broken: Vec<_> = MIGRATIONS[..104]
            .iter()
            .map(|m| Migration {
                statements: m.statements,
                objects: m.objects,
            })
            .collect();
        broken.push(Migration {
            statements: &[
                include_str!("../migrations/0105_deleted_emoji.sql"),
                "DELETE FROM absent",
            ],
            objects: MIGRATIONS[104].objects,
        });
        assert_eq!(
            HistoryDatabase::open_with(path, BASE, &broken).err(),
            Some(HistoryError::Storage)
        );
        let old = HistoryDatabase::open_with(path, BASE, &MIGRATIONS[..104]).unwrap();
        assert_eq!(
            old.connection
                .query_row("SELECT count(*) FROM recent_emoji", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            2
        );
        drop(old);
        let mut first = open(path);
        assert_eq!(
            first.read_recent_emoji().unwrap(),
            [standard("wave"), custom(ICON, "from_history")]
        );
        let mut queued = open(path);
        first.discard_emoji(ICON).unwrap();
        queued
            .remember_recent_emoji(&custom(ICON, "from_history"))
            .unwrap();
        drop((first, queued));
        assert_eq!(
            HistoryDatabase::open_with(path, BASE, &MIGRATIONS[..104]).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        assert_eq!(open(path).read_recent_emoji().unwrap(), [standard("wave")]);
        HistoryDatabase::purge_account(path, &account()).unwrap();
        let mut next = open(path);
        next.remember_recent_emoji(&custom(ICON, "restored"))
            .unwrap();
        assert_eq!(
            next.read_recent_emoji().unwrap(),
            [custom(ICON, "restored")]
        );
    }
}
