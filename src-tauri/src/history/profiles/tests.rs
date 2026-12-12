use super::*;
use crate::history::{
    HistoryDatabase,
    schema::{MIGRATIONS, Migration},
};
use crate::sessions::Account;
use std::path::Path;
use std::time::Instant;
use tempfile::tempdir;

const URL: &str = "https://profiles.example.test/chat";
const ME: &str = "mmmmmmmmmmmmmmmmmmmmmmmmmm";

fn account() -> Account {
    Account::new(URL, ME).unwrap()
}
fn open(root: &Path) -> AccountHistory {
    AccountHistory::open(root, &account()).unwrap()
}

fn person(index: usize, time: Option<i64>) -> ChannelProfile {
    ChannelProfile {
        id: format!("{index:026}"),
        username: format!("user-{index}"),
        first_name: "Имя".into(),
        last_name: "Last".into(),
        nickname: String::new(),
        position: "Engineer".into(),
        update_at: time,
        delete_at: Some(0),
        last_picture_update: Some(73),
        is_bot: false,
        is_guest: true,
        remote_username: String::new(),
        name_observation: None,
        time_zone: None,
        time_zone_automatic: None,
        bot_description: None,
    }
}
fn lookup(ids: &[&str], names: &[&str]) -> ProfileQuery {
    ProfileQuery {
        ids: ids.iter().map(|s| (*s).into()).collect(),
        usernames: names.iter().map(|s| (*s).into()).collect(),
    }
}

fn store(
    db: &mut AccountHistory,
    rows: &[ChannelProfile],
) -> Result<Vec<ChannelProfile>, HistoryError> {
    let load = db.begin_profile_load()?;
    db.store_profiles(load, rows.to_vec())
        .map(|result| result.profiles)
}

fn fields(mut profile: ChannelProfile) -> ChannelProfile {
    profile.name_observation = None;
    profile
}

#[test]
fn commit_reports_request_order_when_a_later_body_or_denial_wins() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let user = person(1, Some(100));
    let first = db.begin_profile_load().unwrap();
    let order = first.order.to_string();
    let current = store(&mut db, std::slice::from_ref(&user)).unwrap();
    let stale = db.store_profiles(first, vec![user.clone()]).unwrap();
    assert_eq!(stale.observation, order);
    assert_eq!(stale.profiles, current);
    assert_ne!(stale.profiles[0].name_observation.as_ref(), Some(&order));
    let older = db.begin_profile_load().unwrap();
    let refused = db.begin_profile_load().unwrap();
    db.deny_profile(refused, &user.id).unwrap();
    let late = db.store_profiles(older, vec![user.clone()]).unwrap();
    assert!(late.profiles.is_empty());
    assert!(
        late.visibility[&user.id]
            .denied_through
            .parse::<i64>()
            .unwrap()
            > late.observation.parse::<i64>().unwrap()
    );
}

#[test]
fn updates_are_atomic_and_keep_the_latest_started_snapshot_after_reopening() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut current = person(10, None);
    let query = lookup(&[&current.id], &[]);
    assert_eq!(db.read_profiles(&query).unwrap(), ProfileLookup::default());
    store(&mut db, &[current.clone()]).unwrap();
    let mut partial = current.clone();
    partial.first_name.clear();
    partial.position.clear();
    store(&mut open(root.path()), &[partial]).unwrap();
    assert_eq!(
        fields(db.read_profiles(&query).unwrap().profiles[&current.id].clone()),
        current
    );
    current.update_at = Some(0);
    current.username = "new-name".into();
    current.is_bot = true;
    store(&mut db, &[current.clone()]).unwrap();
    let mut other = open(root.path());
    store(&mut other, &[person(10, None)]).unwrap();
    assert_eq!(
        fields(other.read_profiles(&query).unwrap().profiles[&current.id].clone()),
        current
    );
    current.update_at = Some(85);
    current.last_picture_update = Some(-85);
    current.delete_at = Some(86);
    current.remote_username = "remote-user".into();
    let older = db.begin_profile_load().unwrap();
    let same_millisecond = db.begin_profile_load().unwrap();
    store(&mut other, &[current.clone()]).unwrap();
    db.store_profiles(older, vec![person(10, Some(84))])
        .unwrap();
    assert_eq!(
        fields(db.read_profiles(&query).unwrap().profiles[&current.id].clone()),
        current
    );
    let mut same = current.clone();
    same.position = "Earlier response arriving late".into();
    db.store_profiles(same_millisecond, vec![same]).unwrap();
    assert_eq!(
        fields(other.read_profiles(&query).unwrap().profiles[&current.id].clone()),
        current
    );
    current.update_at = Some(87);
    current.position = "New title".into();
    store(&mut db, &[current.clone()]).unwrap();
    store(&mut db, &[]).unwrap();
    db.write(|tx|tx.execute_batch("CREATE TEMP TRIGGER reject_profile BEFORE INSERT ON channel_profile WHEN NEW.username='user-20' BEGIN SELECT RAISE(ABORT,'fixture'); END")).unwrap();
    assert_eq!(
        store(&mut db, &[person(10, Some(99)), person(20, Some(1))]),
        Err(HistoryError::Storage)
    );
    drop(db);
    let total = open(root.path())
        .read_profiles(&lookup(&[&current.id], &["new-name", "user-20"]))
        .unwrap();
    assert_eq!(
        total
            .profiles
            .into_iter()
            .map(|(id, profile)| (id, fields(profile)))
            .collect::<BTreeMap<_, _>>(),
        BTreeMap::from([(current.id.clone(), current.clone())])
    );
    assert!(
        total.usernames.is_empty(),
        "the inactive profile remains available only by ID"
    );
}

#[test]
fn names_resolve_only_when_unambiguous_even_for_a_mixed_query() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut a = person(1, Some(10));
    let mut b = person(2, Some(300));
    b.username.clone_from(&a.username);
    let load = db.begin_profile_load().unwrap();
    let receipt = db.store_profiles(load, vec![a.clone(), b.clone()]).unwrap();
    assert_eq!(receipt.name_claims.get(&a.username), Some(&None));
    let mixed = db
        .read_profiles(&lookup(
            &[&a.id, &a.id],
            &[&a.username, "missing", &a.username],
        ))
        .unwrap();
    assert_eq!(
        mixed.ambiguous_usernames,
        BTreeSet::from([a.username.clone()])
    );
    assert_eq!(receipt.ambiguous_usernames, mixed.ambiguous_usernames);
    assert_eq!(mixed.profiles.len(), 1);
    assert_eq!(fields(mixed.profiles[&a.id].clone()), a);
    assert!(mixed.usernames.is_empty());
    assert!(
        db.read_profiles(&lookup(&[], &[&b.username]))
            .unwrap()
            .profiles
            .is_empty()
    );
    a.username = "renamed".into();
    a.update_at = Some(301);
    let load = db.begin_profile_load().unwrap();
    let renamed = db.store_profiles(load, vec![a.clone()]).unwrap();
    assert_eq!(renamed.name_claims[&b.username], Some(b.id.clone()));
    assert_eq!(fields(renamed.surviving_profiles[&b.id].clone()), b);
    assert_eq!(renamed.profiles.len(), 1);
    assert!(renamed.ambiguous_usernames.is_empty());
    let next = db
        .read_profiles(&lookup(&[&a.id], &[&b.username, &a.username]))
        .unwrap();
    assert_eq!(next.profiles.len(), 2);
    assert_eq!(next.usernames[&a.username], a.id);
    assert_eq!(next.usernames[&b.username], b.id);
}

#[test]
fn surviving_name_revisions_follow_commit_order_when_rivals_rename_in_reverse_request_order() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let owner = person(1, Some(10));
    let mut first = person(2, Some(20));
    let mut second = person(3, Some(30));
    first.username.clone_from(&owner.username);
    second.username.clone_from(&owner.username);
    store(&mut db, &[owner.clone(), first.clone(), second.clone()]).unwrap();
    let earlier = db.begin_profile_load().unwrap();
    let later = db.begin_profile_load().unwrap();
    first.username = "new-first".into();
    second.username = "new-second".into();
    let still_ambiguous = db.store_profiles(later, vec![second]).unwrap();
    let query = lookup(&[], &[&owner.username]);
    let intermediate = db.read_profiles(&query).unwrap();
    assert!(intermediate.ambiguous_usernames.contains(&owner.username));
    assert_eq!(
        intermediate.ownership_revision,
        still_ambiguous.ownership_revision
    );
    let unique = db.store_profiles(earlier, vec![first]).unwrap();
    assert!(
        unique.observation.parse::<u64>().unwrap()
            < still_ambiguous.observation.parse::<u64>().unwrap()
    );
    assert!(
        unique
            .ownership_revision
            .as_ref()
            .unwrap()
            .parse::<u64>()
            .unwrap()
            > intermediate
                .ownership_revision
                .unwrap()
                .parse::<u64>()
                .unwrap()
    );
    let saved = db.read_profiles(&query).unwrap();
    assert_eq!(saved.ownership_revision, unique.ownership_revision);
    assert_eq!(saved.usernames[&owner.username], owner.id);
    assert_eq!(
        saved.profiles[&owner.id],
        unique.surviving_profiles[&owner.id]
    );
}

#[test]
fn displaced_profile_bodies_and_echoes_report_the_actual_owner() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let a = person(1, Some(1));
    let mut b = person(2, Some(1));
    b.username.clone_from(&a.username);
    store(&mut db, std::slice::from_ref(&a)).unwrap();
    let echo = db.begin_profile_load().unwrap();
    let displaced = db.begin_profile_load().unwrap();
    let winner = db.begin_profile_load().unwrap();
    let saved = db.read_profiles(&lookup(&[], &[&a.username])).unwrap();
    assert_eq!(saved.usernames[&a.username], a.id);
    db.store_profiles(winner, vec![b.clone()]).unwrap();
    for ticket in [displaced, echo] {
        let receipt = db.store_profiles(ticket, vec![a.clone()]).unwrap();
        assert_eq!(receipt.profiles[0].id, a.id);
        assert_eq!(receipt.name_claims[&a.username], Some(b.id.clone()));
        assert_eq!(fields(receipt.surviving_profiles[&b.id].clone()), b);
        assert!(
            receipt.ownership_revision.unwrap().parse::<u64>().unwrap()
                > saved
                    .ownership_revision
                    .as_ref()
                    .unwrap()
                    .parse::<u64>()
                    .unwrap()
        );
    }
}

#[test]
fn names_follow_dispatch_order_per_author_across_two_connections_and_restarts() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    let mut author = person(1, Some(100));
    author.time_zone = Some("Asia/Tokyo".into());
    let neighbor = person(2, Some(100));
    let unknown = person(3, None);
    store(&mut a, &[author.clone(), neighbor.clone(), unknown.clone()]).unwrap();
    let earlier = a.begin_profile_load().unwrap();
    let later = b.begin_profile_load().unwrap();
    let mut hidden = author.clone();
    hidden.first_name.clear();
    hidden.last_name.clear();
    hidden.time_zone = None;
    hidden.position.clear();
    hidden.username = "current-same-revision-name".into();
    let accepted = b
        .store_profiles(later, vec![hidden])
        .unwrap()
        .profiles
        .remove(0);
    assert!(accepted.name_observation.is_some());
    let mut still_visible = neighbor.clone();
    still_visible.first_name = "Changed neighbor".into();
    let mut unversioned = unknown.clone();
    unversioned.first_name.clear();
    let published = a
        .store_profiles(earlier, vec![author.clone(), still_visible, unversioned])
        .unwrap();
    let published = published.profiles;
    assert_eq!(published[0].first_name, "");
    assert_eq!(published[0].last_name, "");
    assert_eq!(published[0].time_zone, None);
    assert_eq!(published[0].name_observation, accepted.name_observation);
    drop((a, b));

    let mut cold = open(root.path());
    let snapshot = cold
        .read_profiles(&lookup(
            &[&neighbor.id, &unknown.id],
            &[&author.username, &accepted.username],
        ))
        .unwrap();
    let saved = &snapshot.profiles[&author.id];
    assert_eq!(saved, &accepted);
    assert_eq!(
        snapshot.usernames,
        BTreeMap::from([(accepted.username, author.id.clone())])
    );
    assert_eq!(
        snapshot.profiles[&neighbor.id].first_name,
        "Changed neighbor"
    );
    assert_eq!(snapshot.profiles[&unknown.id], unknown);

    let restored = store(&mut cold, std::slice::from_ref(&author))
        .unwrap()
        .remove(0);
    assert_eq!(restored.first_name, author.first_name);
    assert_eq!(restored.time_zone, author.time_zone);
    let observation = cold.begin_profile_load().unwrap();
    let mut renamed = author.clone();
    renamed.update_at = Some(101);
    renamed.username = "renamed".into();
    renamed.position = "New position".into();
    let mut other = open(root.path());
    store(&mut other, std::slice::from_ref(&author)).unwrap();
    cold.store_profiles(observation, vec![renamed.clone()])
        .unwrap();
    let recent = other
        .read_profiles(&lookup(
            &[&author.id],
            &[&renamed.username, &author.username],
        ))
        .unwrap();
    assert_eq!(
        recent.usernames,
        BTreeMap::from([(author.username.clone(), author.id.clone())])
    );
    assert_eq!(fields(recent.profiles[&author.id].clone()), author);
}

#[test]
fn reports_the_accepted_row_when_an_older_request_arrives_late() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    let mut old = person(1, Some(110));
    old.time_zone = Some("Asia/Tokyo".into());
    let delayed = first.begin_profile_load().unwrap();
    let mut hidden = person(1, Some(101));
    hidden.time_zone = Some("UTC".into());
    hidden.username = "new-login".into();
    hidden.first_name.clear();
    hidden.last_name.clear();
    hidden.nickname = "New nickname".into();
    hidden.position = "New position".into();
    hidden.is_guest = false;
    hidden.is_bot = true;
    let accepted = store(&mut second, std::slice::from_ref(&hidden))
        .unwrap()
        .remove(0);

    let neighbor = person(2, Some(8));
    let returned = first
        .store_profiles(delayed, vec![old.clone(), neighbor.clone()])
        .unwrap();
    let returned = returned.profiles;
    assert_eq!(returned[0], accepted);
    assert_eq!(fields(returned[1].clone()), neighbor);
    old.update_at = Some(100);
    let published = store(&mut first, std::slice::from_ref(&old)).unwrap();
    assert_eq!(fields(published[0].clone()), old);

    let earlier_same = first.begin_profile_load().unwrap();
    let mut fresh = hidden.clone();
    fresh.nickname = "Current signed nickname".into();
    let fresh = store(&mut second, &[fresh]).unwrap().remove(0);
    let mut same = hidden.clone();
    same.first_name = old.first_name.clone();
    same.last_name = old.last_name.clone();
    same.position = "Same revision signed position".into();
    same.time_zone = None;
    let same_result = first
        .store_profiles(earlier_same, vec![same.clone()])
        .unwrap()
        .profiles
        .remove(0);
    assert_eq!(same_result, fresh);

    let undated = person(1, None);
    assert_eq!(
        store(&mut first, std::slice::from_ref(&undated)).unwrap(),
        vec![fresh.clone()]
    );
    let cold = open(root.path())
        .read_profiles(&lookup(&[&hidden.id, &neighbor.id], &[]))
        .unwrap();
    assert_eq!(cold.profiles[&hidden.id], fresh);
    assert_eq!(fields(cold.profiles[&neighbor.id].clone()), neighbor);
}

#[test]
fn validates_batches_and_expires_old_accounts_and_views() {
    let root = tempdir().unwrap();
    let mut old = open(root.path());
    let a = person(1, Some(3));
    store(&mut old, std::slice::from_ref(&a)).unwrap();
    for bad in [
        ChannelProfile {
            id: "bad".into(),
            ..person(2, Some(4))
        },
        ChannelProfile {
            username: " ".into(),
            ..person(2, Some(4))
        },
        ChannelProfile {
            last_picture_update: Some(-(1_i64 << 53)),
            ..person(2, Some(4))
        },
        ChannelProfile {
            last_picture_update: Some(1_i64 << 53),
            ..person(2, Some(4))
        },
        ChannelProfile {
            delete_at: Some(-1),
            ..person(2, Some(4))
        },
        person(2, Some(-2)),
        a.clone(),
    ] {
        assert_eq!(
            store(&mut old, &[a.clone(), bad]),
            Err(HistoryError::InvalidDirectory)
        );
    }
    for bad in [lookup(&["short"], &[]), lookup(&[], &[" "])] {
        assert_eq!(old.read_profiles(&bad), Err(HistoryError::InvalidDirectory));
    }
    let query = lookup(&[&a.id], &[&a.username]);
    let late = old.begin_profile_load().unwrap();
    HistoryDatabase::retire_existing(root.path(), &account(), true).unwrap();
    assert_eq!(old.read_profiles(&query), Err(HistoryError::StaleOwner));
    assert_eq!(
        store(&mut old, &[person(1, Some(9))]),
        Err(HistoryError::StaleOwner)
    );
    let mut current = open(root.path());
    assert_eq!(
        current.store_profiles(late, vec![person(1, Some(9))]),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        fields(current.read_profiles(&query).unwrap().profiles[&a.id].clone()),
        a
    );
    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    let next = Account::new(URL, "nnnnnnnnnnnnnnnnnnnnnnnnnn").unwrap();
    assert_eq!(
        AccountHistory::open(root.path(), &next)
            .unwrap()
            .read_profiles(&query)
            .unwrap(),
        ProfileLookup {
            ownership_revision: Some("0".into()),
            ..ProfileLookup::default()
        }
    );
}

#[test]
fn upgrades_populated_versions_and_rolls_back_a_failed_index() {
    for version in 1..=5 {
        let root = tempdir().unwrap();
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).unwrap();
        let owner = old.restore(&account()).unwrap();
        if version >= 2 {
            old.write(&owner,|tx|tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                VALUES(?1,?1,?1,1,2,0,'','preserved','',0)",[ME])).unwrap();
        }
        if version >= 4 {
            old.write(&owner,|tx|tx.execute_batch("INSERT INTO team_directory(owner,published) VALUES(1,1);
                INSERT INTO joined_team(position,team_id,name,display_name,selected) VALUES(0,'mmmmmmmmmmmmmmmmmmmmmmmmmm','prior','Prior',1)")).unwrap();
        }
        if version == 5 {
            old.write(&owner, |tx| {
                tx.execute(
                    "INSERT INTO sidebar_team(team_id,published) VALUES(?1,1)",
                    [ME],
                )
            })
            .unwrap();
        }
        drop(old);
        if version == 5 {
            let mut faulty: Vec<_> = MIGRATIONS[..5]
                .iter()
                .map(|m| Migration {
                    statements: m.statements,
                    objects: m.objects,
                })
                .collect();
            faulty.push(Migration {
                statements: &[
                    include_str!("../migrations/0006_channel_profile.sql"),
                    "CREATE INDEX broken ON missing_table(id)",
                ],
                objects: MIGRATIONS[5].objects,
            });
            assert!(matches!(
                HistoryDatabase::open_with(root.path(), URL, &faulty),
                Err(HistoryError::Storage)
            ));
            let mut previous =
                HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..5]).unwrap();
            assert_eq!(
                previous.restore(&account()).unwrap().generation,
                owner.generation
            );
        }
        let mut current = open(root.path());
        assert_eq!(current.owner.generation, owner.generation);
        if version >= 2 {
            assert_eq!(current.read_post(ME).unwrap().unwrap().message, "preserved");
        }
        if version >= 4 {
            assert_eq!(
                current
                    .read_team_directory()
                    .unwrap()
                    .unwrap()
                    .selected_team
                    .as_deref(),
                Some(ME)
            );
        }
        if version == 5 {
            assert!(current.read_sidebar(ME).unwrap().is_some());
        }
        let new = person(6, Some(10));
        store(&mut current, std::slice::from_ref(&new)).unwrap();
        drop(current);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]),
            Err(HistoryError::UnsupportedSchema)
        ));
        assert_eq!(
            fields(
                open(root.path())
                    .read_profiles(&lookup(&[], &[&new.username]))
                    .unwrap()
                    .profiles[&new.id]
                    .clone()
            ),
            new
        );
    }
}

#[test]
fn migrates_populated_format_38_and_preserves_its_profile_and_index() {
    let root = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..38]).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,is_bot,is_guest,remote_username)
             VALUES(?1,'reader','Allowed','Author','','Role',100,0,0,'')",
            [ME],
        )?;
        Ok(())
    }).unwrap();
    drop(old);
    let mut current = open(root.path());
    let query = lookup(&[], &["reader"]);
    let mut profile = current.read_profiles(&query).unwrap().profiles[ME].clone();
    assert_eq!(profile.first_name, "Allowed");
    assert_eq!(profile.name_observation, None);
    profile.first_name.clear();
    profile.last_name.clear();
    store(&mut current, &[profile]).unwrap();
    drop(current);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..38]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let saved = open(root.path()).read_profiles(&query).unwrap();
    assert_eq!(saved.profiles[ME].first_name, "");
    assert_eq!(saved.profiles[ME].last_name, "");
}

#[test]
fn migrates_populated_format_54_without_inventing_a_timezone() {
    let root = tempdir().unwrap();
    let previous = &MIGRATIONS[..54];
    let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,is_bot,is_guest,remote_username,name_observation)
             VALUES(?1,'reader','Known','Recipient','','Role',100,0,0,'',NULL)",
            [ME],
        )?;
        Ok(())
    }).unwrap();
    drop(old);
    let query = lookup(&[ME], &["reader"]);
    let mut upgraded = open(root.path());
    assert_eq!(upgraded.owner.generation, owner.generation);
    let snapshot = upgraded.read_profiles(&query).unwrap();
    assert_eq!(snapshot.usernames["reader"], ME);
    let mut profile = snapshot.profiles[ME].clone();
    assert_eq!(profile.first_name, "Known");
    assert_eq!(profile.time_zone, None);
    let legacy_payload = serde_json::to_value(&profile).unwrap();
    assert!(legacy_payload.get("timeZone").is_none());
    assert!(legacy_payload.get("timeZoneAutomatic").is_none());
    assert_eq!(
        serde_json::from_value::<ChannelProfile>(legacy_payload).unwrap(),
        profile
    );
    profile.time_zone = Some("UTC".into());
    profile.time_zone_automatic = Some(false);
    let accepted = store(&mut upgraded, &[profile]).unwrap().remove(0);
    drop(upgraded);
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, previous),
        Err(HistoryError::UnsupportedSchema)
    ));
    let saved = open(root.path()).read_profiles(&query).unwrap();
    assert_eq!(saved.profiles[ME], accepted);
    assert_eq!(saved.profiles[ME].time_zone.as_deref(), Some("UTC"));
    assert_eq!(saved.profiles[ME].time_zone_automatic, Some(false));
}

#[test]
fn bot_description_follows_full_observations_and_survives_reopening() {
    let root = tempdir().unwrap();
    let mut a = open(root.path());
    let mut b = open(root.path());
    let mut bot = person(1, Some(100));
    bot.is_bot = true;
    let text = "Сборка и проверка\n**Запуск** на следующей строке.";
    bot.bot_description = Some(text.to_owned());
    let query = lookup(&[&bot.id], &[&bot.username]);
    let confirmed = store(&mut a, std::slice::from_ref(&bot)).unwrap().remove(0);
    let partial = ChannelProfile {
        update_at: None,
        is_bot: false,
        bot_description: None,
        ..bot.clone()
    };
    let published = store(&mut b, &[partial]).unwrap().remove(0);
    assert_eq!(published, confirmed);
    assert_eq!(
        b.read_profiles(&query).unwrap().profiles[&bot.id]
            .bot_description
            .as_deref(),
        Some(text)
    );

    let stale = a.begin_profile_load().unwrap();
    let requested = b.begin_profile_load().unwrap();
    let cleared = ChannelProfile {
        bot_description: None,
        ..bot.clone()
    };
    let accepted = b
        .store_profiles(requested, vec![cleared])
        .unwrap()
        .profiles
        .remove(0);
    let delayed = a
        .store_profiles(stale, vec![bot.clone()])
        .unwrap()
        .profiles
        .remove(0);
    assert_eq!(delayed, accepted);
    assert_eq!(accepted.bot_description, None);
    let partial = ChannelProfile {
        update_at: None,
        ..bot.clone()
    };
    let partial = store(&mut a, &[partial]).unwrap().remove(0);
    assert_eq!(partial, accepted);
    assert_eq!(a.read_profiles(&query).unwrap().profiles[&bot.id], accepted);
    let restored = store(&mut a, std::slice::from_ref(&bot)).unwrap().remove(0);
    drop((a, b));
    let mut cold = open(root.path());
    let snapshot = cold.read_profiles(&query).unwrap();
    assert_eq!(snapshot.usernames[&bot.username], bot.id);
    assert_eq!(snapshot.profiles[&bot.id], restored);
    assert_eq!(
        snapshot.profiles[&bot.id].bot_description.as_deref(),
        Some(text)
    );
    let abandoned = cold.begin_profile_load().unwrap();
    HistoryDatabase::purge_account(root.path(), &account()).unwrap();
    let next = Account::new(URL, "nnnnnnnnnnnnnnnnnnnnnnnnnn").unwrap();
    let mut other = AccountHistory::open(root.path(), &next).unwrap();
    assert_eq!(
        other.read_profiles(&query).unwrap(),
        ProfileLookup {
            ownership_revision: Some("0".into()),
            ..ProfileLookup::default()
        }
    );
    assert_eq!(
        cold.store_profiles(abandoned, vec![bot]),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(
        other.read_profiles(&query).unwrap(),
        ProfileLookup {
            ownership_revision: Some("0".into()),
            ..ProfileLookup::default()
        }
    );
}

#[test]
fn exact_denial_removes_profile_and_username_across_connections_and_restarts() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    let mut bot = person(1, Some(100));
    bot.is_bot = true;
    bot.bot_description = Some("Confirmed description".into());
    let neighbor = person(2, Some(100));
    store(&mut first, &[bot.clone(), neighbor.clone()]).unwrap();
    let older_success = first.begin_profile_load().unwrap();
    let later_denial = second.begin_profile_load().unwrap();
    let first_refusal = second.deny_profile(later_denial, &bot.id).unwrap();
    assert!(first_refusal.profiles.is_empty());
    assert!(first_refusal.visibility.contains_key(&bot.id));
    let query = lookup(&[&bot.id, &neighbor.id], &[&bot.username]);
    let later = open(root.path()).read_profiles(&query).unwrap();
    assert_eq!(later.visibility, first_refusal.visibility);
    assert!(!later.profiles.contains_key(&bot.id));
    assert!(!later.usernames.contains_key(&bot.username));
    assert!(later.profiles.contains_key(&neighbor.id));

    // A later completion can carry a higher server revision and still predate the refusal.
    let mut stale = bot.clone();
    stale.update_at = Some(200);
    let profile = first
        .store_profiles(older_success, vec![stale.clone()])
        .unwrap();
    assert!(profile.profiles.is_empty());
    assert_eq!(profile.visibility, first_refusal.visibility);
    let mut partial = bot.clone();
    partial.update_at = None;
    assert!(store(&mut first, &[partial]).unwrap().is_empty());
    let reopened = open(root.path()).read_profiles(&query).unwrap();
    assert_eq!(reopened.profiles, later.profiles);
    assert_eq!(reopened.usernames, later.usernames);
    assert_eq!(reopened.ambiguous_usernames, later.ambiguous_usernames);
    assert_eq!(reopened.visibility, later.visibility);

    // Restoring visibility requires a new versioned observation. Its server
    // revision is deliberately lower than the stale request's response.
    let later_visible = first.begin_profile_load().unwrap();
    let before_restore = second.begin_profile_load().unwrap();
    let second_denial = first.begin_profile_load().unwrap();
    let refusal = first.deny_profile(second_denial, &bot.id).unwrap();
    assert!(refusal.profiles.is_empty());
    let mut restored = bot.clone();
    restored.bot_description = Some("Currently visible description".into());
    let fresh = second.begin_profile_load().unwrap();
    let mut restoration = second.store_profiles(fresh, vec![restored]).unwrap();
    assert_eq!(
        restoration.visibility[&bot.id].denied_through,
        refusal.visibility[&bot.id].denied_through
    );
    assert!(
        restoration.visibility[&bot.id]
            .granted_through
            .parse::<i64>()
            .unwrap()
            > refusal.visibility[&bot.id]
                .denied_through
                .parse::<i64>()
                .unwrap()
    );
    let accepted = restoration.profiles.remove(0);
    assert_eq!(
        first
            .store_profiles(later_visible, vec![stale.clone()])
            .unwrap()
            .profiles,
        vec![accepted.clone()]
    );
    assert_eq!(
        first
            .store_profiles(before_restore, vec![stale])
            .unwrap()
            .profiles,
        vec![accepted.clone()]
    );
    assert_eq!(
        open(root.path()).read_profiles(&query).unwrap().profiles[&bot.id],
        accepted
    );

    let outsider = Account::new(URL, "nnnnnnnnnnnnnnnnnnnnnnnnnn").unwrap();
    let other_directory = tempdir().unwrap();
    let mut outside = AccountHistory::open(other_directory.path(), &outsider).unwrap();
    let visible = store(&mut outside, &[bot.clone()]).unwrap().remove(0);
    let goodbye = first.begin_profile_load().unwrap();
    first.deny_profile(goodbye, &bot.id).unwrap();
    assert_eq!(
        outside.read_profiles(&query).unwrap().profiles[&bot.id],
        visible
    );
}

#[test]
fn a_delayed_denial_cannot_erase_a_newer_grant_even_with_an_older_server_revision() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    let initial = person(1, Some(200));
    store(&mut first, std::slice::from_ref(&initial)).unwrap();
    let denial = first.begin_profile_load().unwrap();
    let mut newer = initial.clone();
    newer.update_at = Some(100);
    let accepted = store(&mut second, std::slice::from_ref(&newer))
        .unwrap()
        .remove(0);
    assert_eq!(fields(accepted.clone()), newer);
    assert_eq!(
        first.deny_profile(denial, &initial.id).unwrap().profiles,
        vec![accepted.clone()]
    );
    assert_eq!(
        first
            .read_profiles(&lookup(&[&initial.id], &[]))
            .unwrap()
            .profiles[&initial.id],
        accepted
    );
}

#[test]
fn restores_fields_and_aliases_from_the_same_visibility_interval_in_both_commit_orders() {
    for refusal_first in [true, false] {
        let root = tempdir().unwrap();
        let mut first = open(root.path());
        let mut second = open(root.path());
        let mut initial = person(1, Some(200));
        initial.is_bot = true;
        initial.username = "old-build".into();
        initial.bot_description = Some("Before the exact refusal".into());
        store(&mut first, std::slice::from_ref(&initial)).unwrap();
        let denial = first.begin_profile_load().unwrap();
        let grant = second.begin_profile_load().unwrap();
        let current = ChannelProfile {
            username: "current-build".into(),
            update_at: Some(100),
            last_picture_update: Some(0),
            bot_description: None,
            ..initial.clone()
        };
        if refusal_first {
            first.deny_profile(denial, &initial.id).unwrap();
            second.store_profiles(grant, vec![current.clone()]).unwrap();
        } else {
            second.store_profiles(grant, vec![current.clone()]).unwrap();
            first.deny_profile(denial, &initial.id).unwrap();
        }
        drop((first, second));
        let query = lookup(&[&initial.id], &[&initial.username, &current.username]);
        let reopened = open(root.path()).read_profiles(&query).unwrap();
        assert_eq!(
            fields(reopened.profiles[&initial.id].clone()),
            current,
            "refusal committed first: {refusal_first}"
        );
        assert_eq!(
            reopened.usernames,
            BTreeMap::from([(current.username, initial.id)])
        );
    }
}

const COMPLETION_ORDERS: [[usize; 3]; 6] = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
];

#[test]
fn the_latest_started_full_profile_is_stored_whole_in_all_commit_orders() {
    for update_at in [100, 300] {
        for completion in COMPLETION_ORDERS {
            let root = tempdir().unwrap();
            let mut first = open(root.path());
            let mut second = open(root.path());
            let mut before = person(1, Some(300));
            before.is_bot = true;
            before.bot_description = Some("Hidden after the next full response".into());
            store(&mut first, std::slice::from_ref(&before)).unwrap();
            let earliest = first.begin_profile_load().unwrap();
            let denial = second.begin_profile_load().unwrap();
            let latest = first.begin_profile_load().unwrap();
            let order = latest.order;
            let mut tickets = [Some(earliest), Some(denial), Some(latest)];
            let earlier = ChannelProfile {
                username: "stale-alias".into(),
                update_at: Some(300),
                ..before.clone()
            };
            let expected = ChannelProfile {
                username: "current-alias".into(),
                first_name: "Current".into(),
                nickname: "New nickname".into(),
                position: "New position".into(),
                update_at: Some(update_at),
                last_picture_update: Some(0),
                is_guest: false,
                bot_description: None,
                ..before.clone()
            };
            for case in completion {
                let ticket = tickets[case].take().unwrap();
                match case {
                    0 => first.store_profiles(ticket, vec![earlier.clone()]).unwrap(),
                    1 => second.deny_profile(ticket, &before.id).unwrap(),
                    _ => first
                        .store_profiles(ticket, vec![expected.clone()])
                        .unwrap(),
                };
            }
            let partial = ChannelProfile {
                update_at: None,
                username: "partial-alias".into(),
                ..earlier.clone()
            };
            let reported = store(&mut second, std::slice::from_ref(&partial)).unwrap();
            assert_eq!(reported.len(), 1);
            assert_eq!(fields(reported[0].clone()), expected, "{completion:?}");
            drop((first, second));
            let query = lookup(
                &[&expected.id],
                &[
                    &before.username,
                    &earlier.username,
                    &expected.username,
                    &partial.username,
                ],
            );
            let cold = open(root.path()).read_profiles(&query).unwrap();
            let mut expected = expected;
            expected.name_observation = Some(order.to_string());
            assert_eq!(cold.profiles[&expected.id], expected, "{completion:?}");
            assert_eq!(
                cold.usernames,
                BTreeMap::from([(expected.username, expected.id)])
            );
        }
    }
}

#[test]
fn the_latest_started_refusal_stays_in_effect_in_all_commit_orders() {
    for completion in COMPLETION_ORDERS {
        let root = tempdir().unwrap();
        let mut first = open(root.path());
        let mut second = open(root.path());
        let saved = person(1, Some(300));
        store(&mut first, std::slice::from_ref(&saved)).unwrap();
        let mut tickets = [
            Some(first.begin_profile_load().unwrap()),
            Some(second.begin_profile_load().unwrap()),
            Some(first.begin_profile_load().unwrap()),
        ];
        let refusal_order = tickets[2].as_ref().unwrap().order.to_string();
        let earlier = ChannelProfile {
            username: "earlier-alias".into(),
            update_at: Some(350),
            ..saved.clone()
        };
        let second_grant = ChannelProfile {
            username: "second-alias".into(),
            update_at: Some(100),
            ..saved.clone()
        };
        for case in completion {
            let ticket = tickets[case].take().unwrap();
            match case {
                0 => first.store_profiles(ticket, vec![earlier.clone()]).unwrap(),
                1 => second
                    .store_profiles(ticket, vec![second_grant.clone()])
                    .unwrap(),
                _ => first.deny_profile(ticket, &saved.id).unwrap(),
            };
        }
        drop((first, second));
        let cold = open(root.path())
            .read_profiles(&lookup(
                &[&saved.id],
                &[&saved.username, &earlier.username, &second_grant.username],
            ))
            .unwrap();
        assert!(
            cold.profiles.is_empty() && cold.usernames.is_empty(),
            "{completion:?}"
        );
        assert_eq!(
            cold.visibility[&saved.id].denied_through, refusal_order,
            "{completion:?}"
        );
    }
}

#[test]
fn upgrades_published_profile_and_schedule_databases_to_the_visibility_schema() {
    let attempted = "g".repeat(26);
    for version in [55, 56, 57] {
        let root = tempdir().unwrap();
        let previous = &MIGRATIONS[..version];
        let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,is_bot,is_guest,remote_username)
                 VALUES(?1,'build','Build','Bot','','',100,1,0,'')",
                [ME],
            )?;
            if version >= 56 {
                tx.execute("UPDATE channel_profile SET bot_description='Stored description' WHERE id=?1", [ME])?;
            }
            tx.execute(
                "INSERT INTO schedule_attempt(channel_id,root_id,id,team_id,direct,scheduled_at,selected,file_ids,checked_missing)
                 VALUES (lower(hex(randomblob(13))),'',?1,lower(hex(randomblob(13))),0,1800000,'[]','[]',1)",
                [&attempted],
            )?;
            if version == 57 {
                tx.execute("UPDATE schedule_attempt SET manual_selected_at=1750000 WHERE id=?1", [&attempted])?;
            }
            Ok(())
        }).unwrap();
        drop(old);
        let query = lookup(&[ME], &["build"]);
        let mut current = open(root.path());
        assert_eq!(current.owner.generation, owner.generation);
        let row = current.read_profiles(&query).unwrap();
        assert_eq!(row.usernames["build"], ME);
        assert_eq!(
            row.profiles[ME].bot_description.as_deref(),
            (version >= 56).then_some("Stored description")
        );
        let attempt = current.read(|tx| {
            tx.query_row("SELECT checked_missing,scheduled_at,manual_selected_at FROM schedule_attempt WHERE id=?1",
                [&attempted], |row| Ok((row.get::<_, bool>(0)?, row.get::<_, i64>(1)?, row.get::<_, Option<i64>>(2)?)))
        }).unwrap();
        assert_eq!(attempt, (true, 1800000, (version == 57).then_some(1750000)));
        let ticket = current.begin_profile_load().unwrap();
        let denied = current.deny_profile(ticket, ME).unwrap();
        drop(current);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, previous),
            Err(HistoryError::UnsupportedSchema)
        ));
        let cold = open(root.path()).read_profiles(&query).unwrap();
        assert!(cold.profiles.is_empty() && cold.usernames.is_empty());
        assert_eq!(cold.visibility, denied.visibility);
    }
}

#[test]
fn migrates_populated_profiles_through_format_56_and_preserves_new_values_from_old_clients() {
    for version in [54, 55] {
        let root = tempdir().unwrap();
        let previous = &MIGRATIONS[..version];
        let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
        let owner = old.restore(&account()).unwrap();
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,is_bot,is_guest,remote_username,name_observation)
                 VALUES(?1,'build','Build','Bot','Runner','Engineer',100,1,0,'',NULL)",
                [ME],
            )?;
            if version == 55 {
                tx.execute("UPDATE channel_profile SET time_zone='Asia/Tokyo'", [])?;
            }
            Ok(())
        })
        .unwrap();
        drop(old);
        if version == 55 {
            let mut faulty: Vec<_> = previous
                .iter()
                .map(|migration| Migration {
                    statements: migration.statements,
                    objects: migration.objects,
                })
                .collect();
            faulty.push(Migration {
                statements: &[
                    "ALTER TABLE channel_profile ADD COLUMN bot_description TEXT",
                    "CREATE INDEX invalid_description ON missing_table(id)",
                ],
                objects: MIGRATIONS[55].objects,
            });
            assert!(matches!(
                HistoryDatabase::open_with(root.path(), URL, &faulty),
                Err(HistoryError::Storage)
            ));
            let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
            assert_eq!(
                old.restore(&account()).unwrap().generation,
                owner.generation
            );
        }

        let query = lookup(&[ME], &["build"]);
        let mut upgraded = open(root.path());
        assert_eq!(upgraded.owner.generation, owner.generation);
        let original = upgraded.read_profiles(&query).unwrap();
        let previous_profile = &original.profiles[ME];
        assert_eq!(original.usernames["build"], ME);
        assert_eq!(previous_profile.first_name, "Build");
        assert_eq!(previous_profile.position, "Engineer");
        assert_eq!(
            previous_profile.time_zone.as_deref(),
            (version == 55).then_some("Asia/Tokyo")
        );
        assert_eq!(previous_profile.bot_description, None);
        let serialized = serde_json::to_value(previous_profile).unwrap();
        assert!(serialized.get("botDescription").is_none());
        assert_eq!(
            serde_json::from_value::<ChannelProfile>(serialized).unwrap(),
            *previous_profile
        );
        let described = ChannelProfile {
            bot_description: Some("first\nsecond".to_owned()),
            ..previous_profile.clone()
        };
        let saved = store(&mut upgraded, &[described]).unwrap().remove(0);
        drop(upgraded);
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, previous),
            Err(HistoryError::UnsupportedSchema)
        ));
        assert_eq!(
            open(root.path()).read_profiles(&query).unwrap().profiles[ME],
            saved
        );
    }
}

#[test]
fn indexed_reads_cover_the_visible_subset_at_workspace_sizes() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    for count in [100, 5000] {
        let rows: Vec<_> = (0..count).map(|n| person(n, Some(2))).collect();
        let started = Instant::now();
        store(&mut db, &rows).unwrap();
        let write = started.elapsed();
        let query = ProfileQuery {
            ids: rows.iter().rev().take(50).map(|p| p.id.clone()).collect(),
            usernames: rows.iter().take(50).map(|p| p.username.clone()).collect(),
        };
        let started = Instant::now();
        let result = db.read_profiles(&query).unwrap();
        let read = started.elapsed();
        assert_eq!(result.profiles.len(), 100);
        assert_eq!(result.usernames.len(), 50);
        let started = Instant::now();
        store(&mut db, &rows[..100]).unwrap();
        let same_version = started.elapsed();
        eprintln!(
            "profiles {count} rows: write {write:?}, read 100 {read:?}, refresh 100 {same_version:?}"
        );
    }
    db.read(|tx| {
        for (sql, table, index) in [
            (BY_ID, "channel_profile", "PRIMARY KEY"),
            (BY_NAME, "channel_profile", "channel_profile_by_username"),
            (VISIBILITY, "channel_profile_visibility", "PRIMARY KEY"),
        ] {
            let mut query = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
            let plan = query
                .query_map([ME], |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                .join(" ");
            assert!(
                plan.contains(&format!("SEARCH {table} USING")) && plan.contains(index),
                "{plan}"
            );
            assert!(!plan.contains("TEMP B-TREE"), "{plan}");
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn a_batch_without_a_shared_dm_member_preserves_the_saved_profile_and_alias() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let mut exact_window = open(root.path());
    let mut bot = person(1, Some(10));
    bot.is_bot = true;
    bot.bot_description = Some("Shared DM bot".into());
    let peer = person(2, Some(10));
    let known = store(&mut exact_window, std::slice::from_ref(&bot)).unwrap();
    let partial = db.begin_profile_load().unwrap();
    let batch = db.store_profiles(partial, vec![peer.clone()]).unwrap();
    assert_eq!(
        batch.profiles.iter().map(|p| &p.id).collect::<Vec<_>>(),
        vec![&peer.id]
    );
    assert_eq!(batch.visibility[&peer.id].denied_through, "0");
    assert!(!batch.visibility.contains_key(&bot.id));
    let query = lookup(&[&bot.id, &peer.id], &[&bot.username]);
    let saved = open(root.path()).read_profiles(&query).unwrap();
    assert_eq!(saved.profiles[&bot.id], known[0]);
    assert_eq!(saved.usernames[&bot.username], bot.id);
    assert!(saved.profiles.contains_key(&peer.id));
}

#[test]
fn a_refused_replacement_does_not_restore_the_former_owner_after_reopen() {
    let root = tempdir().unwrap();
    let mut first = open(root.path());
    let mut second = open(root.path());
    let former = person(1, Some(100));
    let neighbor = person(4, Some(100));
    store(&mut first, &[former.clone(), neighbor.clone()]).unwrap();
    let held = first.begin_profile_load().unwrap();
    let mut replacement = person(2, Some(100));
    replacement.username.clone_from(&former.username);
    store(&mut second, &[replacement.clone()]).unwrap();
    assert_eq!(
        second
            .read_profiles(&lookup(&[], &[&former.username]))
            .unwrap()
            .usernames[&former.username],
        replacement.id,
    );
    let refused = second.begin_profile_load().unwrap();
    second.deny_profile(refused, &replacement.id).unwrap();
    drop(second);
    let mut reopened = open(root.path());
    let query = lookup(&[&former.id], &[&former.username, &neighbor.username]);
    let after_refusal = reopened.read_profiles(&query).unwrap();
    assert_eq!(
        after_refusal.usernames,
        BTreeMap::from([(neighbor.username.clone(), neighbor.id.clone())])
    );
    assert_eq!(fields(after_refusal.profiles[&former.id].clone()), former);
    first.store_profiles(held, vec![former.clone()]).unwrap();
    assert_eq!(
        reopened.read_profiles(&query).unwrap().usernames,
        after_refusal.usernames
    );
    store(&mut first, std::slice::from_ref(&former)).unwrap();
    assert_eq!(
        reopened.read_profiles(&query).unwrap().usernames[&former.username],
        former.id
    );
}

#[test]
fn a_later_inactive_profile_removes_the_alias_without_erasing_the_old_profile() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let former = person(1, Some(100));
    let neighbor = person(2, Some(100));
    store(&mut db, &[former.clone(), neighbor.clone()]).unwrap();
    let held = db.begin_profile_load().unwrap();
    let inactive = ChannelProfile {
        username: former.username.clone(),
        delete_at: Some(50),
        ..person(3, Some(100))
    };
    let load = db.begin_profile_load().unwrap();
    let withdrawal = db.store_profiles(load, vec![inactive.clone()]).unwrap();
    assert_eq!(withdrawal.name_claims.get(&former.username), Some(&None));
    db.store_profiles(held, vec![former.clone()]).unwrap();
    drop(db);
    let mut reopened = open(root.path());
    let saved = reopened
        .read_profiles(&lookup(
            &[&former.id, &inactive.id],
            &[&former.username, &neighbor.username],
        ))
        .unwrap();
    assert_eq!(
        saved.usernames,
        BTreeMap::from([(neighbor.username, neighbor.id)])
    );
    assert_eq!(fields(saved.profiles[&former.id].clone()), former);
    assert_eq!(fields(saved.profiles[&inactive.id].clone()), inactive);
}

#[test]
fn alias_upgrade_keeps_proven_aliases_and_rejects_legacy_writers() {
    for with_refusal in [false, true] {
        let root = tempdir().unwrap();
        let previous = &MIGRATIONS[..63];
        let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
        let owner = old.restore(&account()).unwrap();
        let former = person(1, Some(100));
        let latest = person(2, Some(100));
        let neighbor = person(3, Some(100));
        let read_back = person(4, Some(100));
        old.write(&owner, |tx| {
            for (id, name, order, deleted) in [
                (&former.id, "shared", 20, 0),
                (&latest.id, "shared", 50, 40),
                (&neighbor.id, "anna", 10, 0),
                (&read_back.id, "recent", 50, 0),
            ] {
                tx.execute(
                    "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,delete_at,
                       is_bot,is_guest,remote_username,name_observation) VALUES(?1,?2,'Synthetic','','','',100,?3,0,0,'',?4)",
                    params![id, name, deleted, order],
                )?;
            }
            // The last owner of "shared" was renamed before the old client closed.
            tx.execute(
                "UPDATE channel_profile SET username = 'release', delete_at = 0 WHERE id = ?1",
                [&latest.id],
            )?;
            if with_refusal {
                tx.execute(
                    "INSERT INTO channel_profile_visibility(id,denied_observation) VALUES(?1,25)",
                    ["d".repeat(26)],
                )?;
            }
            Ok(())
        }).unwrap();
        let query = lookup(&[&former.id], &["shared", "anna", "recent"]);
        let mut current = open(root.path());
        let before = current.read_profiles(&query).unwrap();
        assert!(!before.usernames.contains_key("anna"));
        assert_eq!(before.usernames.get("recent"), Some(&read_back.id));
        assert!(!before.usernames.contains_key("shared"));
        assert_eq!(before.profiles[&former.id].username, "shared");
        assert!(matches!(
            HistoryDatabase::open_with(root.path(), URL, previous),
            Err(HistoryError::UnsupportedSchema)
        ));
        assert_eq!(
            old.read(&owner, |tx| tx.query_row(
                "SELECT count(*) FROM channel_profile",
                [],
                |row| row.get::<_, i64>(0)
            )),
            Err(HistoryError::UnsupportedSchema)
        );
        assert_eq!(
            old.write(&owner, |tx| tx.execute("DELETE FROM channel_profile", [])),
            Err(HistoryError::UnsupportedSchema)
        );
        drop(current);
        assert_eq!(open(root.path()).read_profiles(&query).unwrap(), before);
    }
}

#[test]
fn a_later_inactive_full_answer_blocks_an_earlier_first_alias_claim() {
    let root = tempdir().unwrap();
    let mut db = open(root.path());
    let held = db.begin_profile_load().unwrap();
    let former = person(1, Some(100));
    let inactive = ChannelProfile {
        username: former.username.clone(),
        delete_at: Some(50),
        ..person(2, Some(100))
    };
    store(&mut db, &[inactive]).unwrap();
    db.store_profiles(held, vec![former.clone()]).unwrap();
    let saved = db
        .read_profiles(&lookup(&[&former.id], &[&former.username]))
        .unwrap();
    assert!(saved.usernames.is_empty());
    assert_eq!(fields(saved.profiles[&former.id].clone()), former);
}

#[test]
fn interrupted_alias_backfill_rolls_back_both_lookup_and_account_floor() {
    let root = tempdir().unwrap();
    let previous = &MIGRATIONS[..64];
    let mut old = HistoryDatabase::open_with(root.path(), URL, previous).unwrap();
    let owner = old.restore(&account()).unwrap();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO channel_profile(id,username,first_name,last_name,nickname,position,update_at,delete_at,
               is_bot,is_guest,remote_username,name_observation) VALUES(?1,'build','Build','','','',100,0,0,0,'',30)",
            [ME],
        )?;
        tx.execute(
            "INSERT INTO channel_profile_visibility(id,denied_observation) VALUES(?1,25)",
            ["d".repeat(26)],
        )?;
        Ok(())
    }).unwrap();
    let mut forced_failure: Vec<_> = previous
        .iter()
        .map(|prior| Migration {
            statements: prior.statements,
            objects: prior.objects,
        })
        .collect();
    forced_failure.push(Migration {
        objects: MIGRATIONS[64].objects,
        statements: &[
            include_str!("../migrations/0065_backfill_profile_alias_authority.sql"),
            "UPDATE missing_fixture_table SET invalid = 1",
        ],
    });
    assert!(matches!(
        HistoryDatabase::open_with(root.path(), URL, &forced_failure),
        Err(HistoryError::Storage)
    ));
    let unchanged: (i64, i64) = old
        .read(&owner, |tx| {
            tx.query_row(
                "SELECT profile_alias_floor, alias_allowed FROM history_owner, channel_profile",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
        })
        .unwrap();
    assert_eq!(unchanged, (0, 0));
    let saved = open(root.path())
        .read_profiles(&lookup(&[], &["build"]))
        .unwrap();
    assert_eq!(saved.usernames["build"], ME);
}
