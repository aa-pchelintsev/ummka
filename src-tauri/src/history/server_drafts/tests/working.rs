use super::*;
use crate::history::{
    DeliveryPost, DeliverySource, RetryPost,
    working_drafts::{
        WorkingDraftChange, WorkingDraftFiles, WorkingDraftRevision, WorkingDraftWrite,
        working_address_visible, working_draft, working_drafts,
    },
};
use serde_json::{Value, json};

const SECOND_ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const OTHER_FILE: &str = "ssssssssssssssssssssssssss";

fn projected(
    view: &mut AccountHistory,
    team: &str,
    channel: &str,
    root: Option<&str>,
    files: WorkingDraftFiles,
) -> (Value, Option<Value>) {
    view.read(|tx| {
        let state = state(tx, team)?;
        let detail = working_address_visible(tx, team, channel)?
            .then(|| working_draft(tx, team, channel, root, &files, state))
            .transpose()?;
        let summaries = working_drafts(
            tx,
            team,
            [((channel.to_owned(), root.map(str::to_owned)), files)]
                .into_iter()
                .filter(|(_, selection)| !selection.selected_ids.is_empty()),
            state,
        )?;
        let detail = serde_json::to_value(detail).unwrap();
        let wanted = serde_json::to_value(summaries)
            .unwrap()
            .as_array()
            .unwrap()
            .iter()
            .find(|row| row["channelId"] == channel && row["rootId"] == json!(root))
            .cloned();
        if let Some(row) = wanted.as_ref() {
            assert_eq!(detail["origin"], row["origin"]);
            let server = &detail["serverDraft"];
            let selectable = server["message"]
                .as_str()
                .is_some_and(crate::history::has_text)
                || server["fileIds"]
                    .as_array()
                    .is_some_and(|ids| !ids.is_empty());
            assert_eq!(
                selectable && detail["origin"] != "server",
                !row["serverAlternative"].is_null()
            );
        }
        Ok((detail, wanted))
    })
    .unwrap()
}

fn address(view: &mut AccountHistory, channel: &str, root: Option<&str>) -> (Value, Option<Value>) {
    projected(view, TEAM, channel, root, WorkingDraftFiles::default())
}

fn plain(channel: &str, root: Option<&str>, updated: i64, message: &str) -> ServerDraft {
    ServerDraft {
        r#type: None,
        props: None,
        metadata: None,
        priority: None,
        file_ids: Vec::new(),
        ..draft(channel, root, updated, message)
    }
}

fn write_working(
    view: &mut AccountHistory,
    team: &str,
    root: Option<&str>,
    expected_revision: Option<&str>,
    change: WorkingDraftChange<'_>,
) -> WorkingDraftWrite {
    view.change_working_draft(
        WorkingDraftRevision {
            team,
            channel: ROOM,
            root,
            local_revision: expected_revision,
        },
        &WorkingDraftFiles::default(),
        change,
        |_| Ok(Some(())),
    )
    .unwrap()
}

fn full_working(message: &str) -> ServerDraft {
    let mut source = draft(ROOM, None, 1000, message);
    source.r#type = None;
    source.file_ids = vec![OTHER_FILE.into(), FILE.into()];
    source.priority = Some(
        json!({"priority":"important","requestedAck":false,"persistentNotifications":true})
            .as_object()
            .unwrap()
            .clone(),
    );
    source
}

#[test]
fn adopts_the_shown_version_then_saves_and_queues_the_full_copy() {
    let dir = tempdir().unwrap();
    let mut window = open(dir.path());
    let mut other = open(dir.path());
    seed(&mut window);
    let before = saved(
        other
            .save_draft(ROOM, None, None, "Explicitly replace this local text")
            .unwrap(),
    );
    let source = full_working("Continue the confirmed server copy");
    let load = begin(&mut window, TEAM);
    publish(&mut window, load, vec![source]);
    let (detail, list) = address(&mut window, ROOM, None);
    let observed = detail["serverVersion"].as_str().unwrap();
    assert_eq!(
        list.unwrap()["serverAlternative"]["serverVersion"],
        observed,
    );
    let WorkingDraftWrite::Adopted { draft: adopted } = write_working(
        &mut window,
        TEAM,
        None,
        before.revision.as_deref(),
        WorkingDraftChange::AdoptServer(observed),
    ) else {
        panic!("the explicitly selected alternative must be adopted");
    };
    assert_ne!(adopted.revision, before.revision);
    let restored = other.read_draft(ROOM, None).unwrap();
    assert_eq!(restored, adopted);
    let payload = json!({
        "files": [
            {"id": OTHER_FILE, "name": null, "size": null},
            {"id": FILE, "name": "demo.txt", "size": 30}
        ],
        "props": {"items":[0,false,null]},
        "priority": {"priority":"important","requestedAck":false,"persistentNotifications":true}
    });
    assert_eq!(serde_json::to_value(&adopted).unwrap()["adopted"], payload);
    let blank = saved(
        other
            .save_draft(ROOM, None, adopted.revision.as_deref(), "")
            .unwrap(),
    );
    assert_eq!(serde_json::to_value(&blank).unwrap()["adopted"], payload);
    let (detail, list) = address(&mut window, ROOM, None);
    assert_eq!(detail["local"]["adopted"], payload);
    assert_eq!(detail["origin"], "local");
    assert!(detail["serverDraft"].is_null());
    assert_eq!(list.unwrap()["fileCount"], 2);
    let edited = saved(
        other
            .save_draft(
                ROOM,
                None,
                blank.revision.as_deref(),
                "Edited text before staging",
            )
            .unwrap(),
    );
    drop(window);
    let mut window = open(dir.path());
    assert_eq!(window.read_draft(ROOM, None).unwrap(), edited);
    let StagePost::Created {
        post,
        draft: cleared,
    } = window
        .stage_post(ROOM, None, edited.revision.as_deref().unwrap())
        .unwrap()
    else {
        panic!("the adopted copy must use the existing queue");
    };
    assert!(cleared.adopted.is_none() && cleared.message.is_empty());
    assert_eq!(serde_json::to_value(&post.files).unwrap(), payload["files"]);
    assert_eq!(
        serde_json::to_value(&post.publication).unwrap(),
        json!({
            "props": payload["props"], "priority": payload["priority"]
        })
    );
    let next = saved(
        other
            .save_draft(ROOM, None, cleared.revision.as_deref(), "New version B")
            .unwrap(),
    );
    drop(window);
    let mut window = open(dir.path());
    assert_eq!(window.pending_posts(ROOM, None, 0, 10).unwrap(), [*post]);
    let [post]: [crate::history::PendingPost; 1] = window
        .pending_posts(ROOM, None, 0, 10)
        .unwrap()
        .try_into()
        .unwrap();
    let retry = window
        .retry_post(&post.pending_id, 1, RetryPost::DespiteUnknownDelivery)
        .unwrap()
        .unwrap();
    assert_eq!(retry.attempt, 2);
    assert_eq!(
        (
            &retry.pending_id,
            &retry.message,
            &retry.files,
            &retry.publication
        ),
        (
            &post.pending_id,
            &post.message,
            &post.files,
            &post.publication
        )
    );
    assert!(
        window
            .confirm_delivery(
                DeliverySource::Response {
                    request_pending_id: post.pending_id.clone()
                },
                None,
                &DeliveryPost {
                    id: ROOT.into(),
                    user_id: USER.into(),
                    channel_id: ROOM.into(),
                    root_id: None
                },
            )
            .unwrap()
    );
    assert_eq!(window.read_draft(ROOM, None).unwrap(), next);
}

#[test]
fn stale_choices_leave_both_versions_and_a_fresh_discard_keeps_the_other_server_copy() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![full_working("Server version A")]);
    let (detail, _) = address(&mut a, ROOM, None);
    let a_version = detail["serverVersion"].as_str().unwrap();
    let saved_a = saved(
        b.save_draft(ROOM, None, None, "Concurrent local edit")
            .unwrap(),
    );
    assert!(matches!(
        write_working(
            &mut a,
            TEAM,
            None,
            None,
            WorkingDraftChange::AdoptServer(a_version)
        ),
        WorkingDraftWrite::Conflict
    ));
    assert_eq!(a.read_draft(ROOM, None).unwrap(), saved_a);
    let load = begin(&mut b, TEAM);
    let mut new = full_working("");
    new.file_ids = vec![OTHER_FILE.into()];
    new.priority
        .as_mut()
        .unwrap()
        .insert("persistentNotifications".into(), false.into());
    publish(&mut b, load, vec![new]);
    assert!(matches!(
        write_working(
            &mut a,
            TEAM,
            None,
            saved_a.revision.as_deref(),
            WorkingDraftChange::AdoptServer(a_version)
        ),
        WorkingDraftWrite::Conflict
    ));
    let (detail, _) = address(&mut a, ROOM, None);
    let current = detail["serverVersion"].as_str().unwrap();
    for (team, root) in [(OTHER, None), (TEAM, Some(ROOT))] {
        assert!(matches!(
            write_working(
                &mut a,
                team,
                root,
                saved_a.revision.as_deref(),
                WorkingDraftChange::AdoptServer(current)
            ),
            WorkingDraftWrite::Conflict
        ));
    }
    let WorkingDraftWrite::Adopted { draft: file_only } = write_working(
        &mut a,
        TEAM,
        None,
        saved_a.revision.as_deref(),
        WorkingDraftChange::AdoptServer(current),
    ) else {
        panic!("a single already-uploaded file with no text is a working draft");
    };
    let current = file_only.revision.as_deref().unwrap();
    let StagePost::Created {
        post,
        draft: cleared,
    } = a.stage_post(ROOM, None, current).unwrap()
    else {
        panic!("a confirmed file needs no second upload to stage");
    };
    assert_eq!(post.files[0].id, OTHER_FILE);
    assert_eq!(
        post.publication
            .as_ref()
            .unwrap()
            .priority
            .as_ref()
            .unwrap()["persistentNotifications"],
        false
    );

    let load = begin(&mut b, TEAM);
    publish(&mut b, load, vec![full_working("Server version C")]);
    let (observed, _) = address(&mut a, ROOM, None);
    let WorkingDraftWrite::Adopted { draft: next } = write_working(
        &mut a,
        TEAM,
        None,
        cleared.revision.as_deref(),
        WorkingDraftChange::AdoptServer(observed["serverVersion"].as_str().unwrap()),
    ) else {
        panic!("could not adopt the next exact source");
    };
    let load = begin(&mut b, TEAM);
    publish(&mut b, load, vec![full_working("Server version D")]);
    let edited = saved(
        b.save_draft(ROOM, None, next.revision.as_deref(), "Revised adopted text")
            .unwrap(),
    );
    assert!(matches!(
        write_working(
            &mut a,
            TEAM,
            None,
            next.revision.as_deref(),
            WorkingDraftChange::DiscardLocal
        ),
        WorkingDraftWrite::Conflict
    ));
    assert_eq!(a.read_draft(ROOM, None).unwrap(), edited);
    let WorkingDraftWrite::Cleared { draft } = write_working(
        &mut a,
        TEAM,
        None,
        edited.revision.as_deref(),
        WorkingDraftChange::DiscardLocal,
    ) else {
        panic!("the matched explicit clear must apply");
    };
    assert_eq!(draft, b.read_draft(ROOM, None).unwrap());
    assert!(draft.message.is_empty() && draft.adopted.is_none());
    assert_eq!(
        address(&mut a, ROOM, None).0["serverDraft"]["message"],
        "Server version D"
    );
    assert_eq!(a.pending_posts(ROOM, None, 0, 10).unwrap().len(), 1);
}

#[test]
fn undisplayable_publication_types_remain_untouched_in_the_signed_source() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    seed(&mut a);
    let mut special = full_working("Special post");
    special.r#type = Some("burn_on_read".into());
    let mut reply = full_working("Reply with priority");
    reply.root_id = Some(ROOT.into());
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![special, reply]);
    for root in [None, Some(ROOT)] {
        let (detail, _) = address(&mut a, ROOM, root);
        assert_eq!(detail["serverAdoption"]["kind"], "unsupported");
        assert!(matches!(
            write_working(
                &mut a,
                TEAM,
                root,
                None,
                WorkingDraftChange::AdoptServer(detail["serverVersion"].as_str().unwrap())
            ),
            WorkingDraftWrite::Unsupported
        ));
        assert_eq!(address(&mut a, ROOM, root).0, detail);
        assert!(a.read_draft(ROOM, root).unwrap().revision.is_none());
        assert!(a.pending_posts(ROOM, root, 0, 10).unwrap().is_empty());
    }
}

#[test]
fn whitespace_on_this_device_does_not_create_a_second_selectable_source() {
    let dir = tempdir().unwrap();
    let mut window = open(dir.path());
    seed(&mut window);
    let local = saved(window.save_draft(ROOM, None, None, " \t\u{feff}").unwrap());
    let load = begin(&mut window, TEAM);
    publish(
        &mut window,
        load,
        vec![plain(ROOM, None, 200, "From another device")],
    );

    let (detail, row) = address(&mut window, ROOM, None);
    assert_eq!(detail["origin"], "empty");
    assert_eq!(detail["local"]["message"], local.message);
    assert_eq!(detail["serverAdoption"]["kind"], "ready");
    assert_eq!(
        row.unwrap()["serverAlternative"]["message"],
        "From another device"
    );
    assert!(matches!(
        write_working(
            &mut window, TEAM, None, local.revision.as_deref(),
            WorkingDraftChange::AdoptServer(detail["serverVersion"].as_str().unwrap())
        ),
        WorkingDraftWrite::Adopted { draft } if draft.message == "From another device"
    ));
}

#[test]
fn taking_a_draft_does_not_show_its_hidden_direct_channel() {
    let dir = tempdir().unwrap();
    let mut window = open(dir.path());
    seed(&mut window);
    let partner = "p".repeat(26);
    window
        .write(|tx| {
            let mut participants = [USER, partner.as_str()];
            participants.sort_unstable();
            tx.execute(
                "UPDATE sidebar_channel SET name=?1 WHERE channel_id=?2",
                params![participants.join("__"), DIRECT],
            )?;
            tx.execute(
                "INSERT INTO conversation_visibility(kind,name,version,shown)
                 VALUES ('direct',?1,1,0)",
                [&partner],
            )?;
            Ok(())
        })
        .unwrap();
    let before = window
        .read_workspace_settings()
        .unwrap()
        .conversation_visibility;
    assert_eq!(before.direct_shown.get(&partner), Some(&false));
    let load = begin(&mut window, TEAM);
    publish(
        &mut window,
        load,
        vec![plain(DIRECT, None, 200, "Direct draft")],
    );
    let (detail, row) = address(&mut window, DIRECT, None);
    assert_eq!(row.unwrap()["channelId"], DIRECT);
    let accepted = window
        .change_working_draft(
            WorkingDraftRevision {
                team: TEAM,
                channel: DIRECT,
                root: None,
                local_revision: None,
            },
            &WorkingDraftFiles::default(),
            WorkingDraftChange::AdoptServer(detail["serverVersion"].as_str().unwrap()),
            |_| Ok(Some(())),
        )
        .unwrap();
    assert!(
        matches!(accepted, WorkingDraftWrite::Adopted { draft } if draft.message == "Direct draft")
    );
    assert_eq!(
        window
            .read_workspace_settings()
            .unwrap()
            .conversation_visibility,
        before
    );
    assert!(
        window
            .pending_posts(DIRECT, None, 0, 10)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn the_adopted_copy_survives_a_failed_queue_write_and_reclaims_with_its_owner() {
    let dir = tempdir().unwrap();
    let mut window = open(dir.path());
    seed(&mut window);
    let source = full_working("Exact content belongs to this login");
    let load = begin(&mut window, TEAM);
    publish(&mut window, load, vec![source]);
    let (detail, _) = address(&mut window, ROOM, None);
    let WorkingDraftWrite::Adopted { draft } = write_working(
        &mut window,
        TEAM,
        None,
        None,
        WorkingDraftChange::AdoptServer(detail["serverVersion"].as_str().unwrap()),
    ) else {
        panic!("the version should have become a full working copy");
    };
    let revision = draft.revision.as_deref().unwrap();
    window
        .write(|tx| {
            tx.execute_batch(
                "CREATE TEMP TRIGGER fail_adopted_file BEFORE INSERT ON pending_post_file
         WHEN NEW.position = 1 BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END",
            )
        })
        .unwrap();
    assert_eq!(
        window.stage_post(ROOM, None, revision),
        Err(HistoryError::Storage)
    );
    assert_eq!(window.read_draft(ROOM, None).unwrap(), draft);
    assert!(window.pending_posts(ROOM, None, 0, 10).unwrap().is_empty());
    window
        .write(|tx| tx.execute_batch("DROP TRIGGER fail_adopted_file"))
        .unwrap();
    let uploaded = crate::rest::file_upload::UploadedFile {
        image: Default::default(),
        id: "z".repeat(26),
        name: "Device file".into(),
        size: 1,
    };
    let StagePost::Created { post, .. } = window
        .stage_post_with_files(ROOM, None, Some(revision), &[uploaded])
        .unwrap()
    else {
        panic!("the complete composition could not be staged");
    };
    assert_eq!(
        post.files
            .iter()
            .map(|file| file.id.as_str())
            .collect::<Vec<_>>(),
        [OTHER_FILE, FILE, "zzzzzzzzzzzzzzzzzzzzzzzzzz"]
    );
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    assert_eq!(
        window.pending_posts(ROOM, None, 0, 10),
        Err(HistoryError::StaleOwner)
    );
    let mut current = open(dir.path());
    assert!(current.pending_posts(ROOM, None, 0, 10).unwrap().is_empty());
    assert_eq!(
        current.read_draft(ROOM, None).unwrap(),
        ComposerDraft::default()
    );
}

#[test]
fn populated_v48_and_v49_upgrade_the_draft_queue_atomically_to_v50() {
    for version in [48, 49] {
        check_working_draft_upgrade(version);
    }
}

fn check_working_draft_upgrade(version: usize) {
    use crate::history::{filename, schema};

    let dir = tempdir().unwrap();
    let previous = &MIGRATIONS[..version];
    let mut old = HistoryDatabase::open_with(dir.path(), URL, previous).unwrap();
    let owner = old.new_login(&account()).unwrap();
    let revision = "a".repeat(32);
    let mut policy = json!({
        "collapsedThreads": "default_on",
        "separateUnreads": true,
        "nameFormat": "full_name",
        "lockNameFormat": true,
    });
    if version == 49 {
        policy["scheduledPostsEnabled"] = json!(true);
    }
    let policy = policy.to_string();
    let appointment = json!({
        "id": PRIVATE, "userId": USER, "channelId": ROOM, "rootId": "",
        "message": "Scheduled before the upgrade", "createAt": 12, "updateAt": 12,
        "deleteAt": 0, "scheduledAt": 3600, "processedAt": 0, "errorCode": "",
        "props": null, "fileIds": [FILE],
    })
    .to_string();
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES (?1,'','Legacy draft',?2)",
            params![ROOM, revision],
        )?;
        tx.execute(
            "INSERT INTO pending_post(pending_id,channel_id,root_id,message,login_generation)
             VALUES ('older',?1,'','Legacy queued post',?2)",
            params![ROOM, owner.generation],
        )?;
        tx.execute(
            "INSERT INTO pending_post_file VALUES ('older',0,?1,'Stored attachment',67)",
            [FILE],
        )?;
        tx.execute("INSERT INTO workspace_settings(owner,server) VALUES (1,?1)", [&policy])?;
        tx.execute("INSERT INTO schedule_scope(scope,observation) VALUES (?1,1)", [TEAM])?;
        tx.execute(
            "INSERT INTO scheduled_post(scope,id,scheduled_at,created_at,payload) VALUES (?1,?2,3600,12,?3)",
            params![TEAM, PRIVATE, appointment],
        )?;
        Ok(())
    }).unwrap();
    let snapshot = |tx: &Transaction<'_>| {
        let contents = tx.query_row(
            "SELECT (SELECT message FROM composer_draft),
                (SELECT message FROM pending_post), (SELECT name FROM pending_post_file),
                (SELECT server FROM workspace_settings), (SELECT payload FROM scheduled_post)",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                ))
            },
        )?;
        Ok((schema::version(tx)?, contents))
    };
    let before = old.read(&owner, snapshot).unwrap();
    assert_eq!(before.0, i64::try_from(version).unwrap());
    let format = &MIGRATIONS[49];
    let faulty = format
        .statements
        .iter()
        .copied()
        .chain(["INSERT INTO missing_table VALUES ('rollback after moving files')"])
        .collect::<Vec<_>>();
    let mut failing = MIGRATIONS[..49]
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect::<Vec<_>>();
    failing.push(Migration {
        statements: faulty.leak(),
        objects: format.objects,
    });
    assert_eq!(
        HistoryDatabase::open_with(dir.path(), URL, &failing).err(),
        Some(HistoryError::Storage),
    );
    assert_eq!(old.read(&owner, snapshot).unwrap(), before);
    let mut reopened = HistoryDatabase::open_with(dir.path(), URL, previous).unwrap();
    assert_eq!(reopened.read(&owner, snapshot).unwrap(), before);
    drop(reopened);

    // Exercise the draft-format migration without applying later settings formats.
    let mut database = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..50]).unwrap();
    let identity = account();
    let mut migrated = AccountHistory {
        owner: database.restore(&identity).unwrap(),
        database,
        originals: crate::history::originals::OriginalLocations::new(
            dir.path(),
            &dir.path().join("cache"),
            &identity,
        ),
    };
    assert_eq!(migrated.read(snapshot).unwrap(), (50, before.1));
    let settings = serde_json::to_value(migrated.read_workspace_settings().unwrap()).unwrap();
    assert_eq!(settings["server"]["scheduledPostsEnabled"], version == 49);
    assert_eq!(settings["server"]["separateUnreads"], true);
    let schedule = serde_json::to_value(migrated.read_schedule(TEAM).unwrap()).unwrap();
    assert_eq!(schedule["team"][0]["id"], PRIVATE);
    assert_eq!(schedule["team"][0]["fileIds"], json!([FILE]));
    let local = migrated.read_draft(ROOM, None).unwrap();
    assert_eq!(local.message, "Legacy draft");
    assert_eq!(local.revision.as_deref(), Some(revision.as_str()));
    assert!(local.adopted.is_none());
    let pending = migrated.pending_posts(ROOM, None, 0, 10).unwrap();
    assert_eq!(pending[0].message, "Legacy queued post");
    assert_eq!(
        pending[0].files[0].name.as_deref(),
        Some("Stored attachment")
    );
    assert_eq!(pending[0].files[0].size, Some(67));
    assert!(pending[0].publication.is_none());

    assert_eq!(
        old.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema),
    );
    drop(old);
    drop(migrated);
    let database = dir.path().join("history").join(filename(URL));
    let bytes = std::fs::read(&database).unwrap();
    for unsupported_version in [48, 49] {
        assert_eq!(
            HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..unsupported_version]).err(),
            Some(HistoryError::UnsupportedSchema),
        );
        assert_eq!(std::fs::read(&database).unwrap(), bytes);
    }
}

fn stage(view: &mut AccountHistory, root: Option<&str>, message: &str) -> Value {
    let current = saved(view.save_draft(ROOM, root, None, message).unwrap());
    let StagePost::Created { post, .. } = view
        .stage_post_with_files(
            ROOM,
            root,
            current.revision.as_deref(),
            &[crate::rest::file_upload::UploadedFile {
                image: Default::default(),
                id: OTHER_FILE.into(),
                name: "selected.txt".into(),
                size: 17,
            }],
        )
        .unwrap()
    else {
        panic!("claim must stage");
    };
    serde_json::to_value(post).unwrap()
}

#[test]
fn known_clear_survives_late_and_repeated_remote_snapshots_without_touching_pending() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let prior = begin(&mut a, TEAM);
    let mut original = plain(ROOM, Some(ROOT), 200, "Already sent");
    original.file_ids = vec![OTHER_FILE.into()];
    let saved_remote = serde_json::to_value(&original).unwrap();
    publish(&mut a, prior, vec![original]);

    let late = begin(&mut a, TEAM);
    let pending = stage(&mut b, Some(ROOT), "Already sent");
    let unknown = stage(&mut b, Some(SECOND_ROOT), "May be an old replica");
    let (details, summary) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(details["origin"], "empty");
    assert!(details["serverDraft"].is_null());
    assert!(summary.is_none());

    let mut replay = saved_remote.clone();
    replay["metadata"] = json!({"files":[{"id":OTHER_FILE,"name":"incomplete now.txt","size":79}]});
    replay["type"] = json!("");
    replay["props"] = json!({});
    replay["priority"] = json!({});
    replay["updateAt"] = json!(999);
    publish(
        &mut a,
        late,
        vec![
            serde_json::from_value(replay.clone()).unwrap(),
            draft(ROOM, Some(SECOND_ROOT), 200, "May be an old replica"),
        ],
    );
    let (details, summary) = address(&mut b, ROOM, Some(ROOT));
    assert!(details["serverDraft"].is_null());
    assert!(summary.is_none());
    let (details, summary) = address(&mut b, ROOM, Some(SECOND_ROOT));
    assert_eq!(details["origin"], "empty");
    assert_eq!(details["serverDraft"]["message"], "May be an old replica");
    assert!(
        summary.is_some(),
        "an ambiguous remote version is still discoverable"
    );

    let omitted = begin(&mut a, TEAM);
    publish(&mut a, omitted, Vec::new());
    drop(b);
    let mut cold = open(dir.path());
    let repeated = begin(&mut a, TEAM);
    publish(
        &mut a,
        repeated,
        vec![serde_json::from_value(replay.clone()).unwrap()],
    );
    assert!(address(&mut cold, ROOM, Some(ROOT)).1.is_none());

    let other = begin(&mut a, TEAM);
    replay["updateAt"] = saved_remote["updateAt"].clone();
    replay["priority"] = json!({"priority":"urgent","requestedAck":false});
    replay["fileIds"] = json!([FILE, OTHER_FILE, FILE]);
    publish(&mut a, other, vec![serde_json::from_value(replay).unwrap()]);
    let (changed, summary) = address(&mut cold, ROOM, Some(ROOT));
    assert_eq!(changed["origin"], "empty");
    let alternative = &changed["serverDraft"];
    assert_eq!(alternative["fileIds"], json!([FILE, OTHER_FILE, FILE]));
    assert_eq!(
        alternative["metadata"]["files"].as_array().unwrap().len(),
        1
    );
    assert_eq!(summary.unwrap()["serverAlternative"]["fileCount"], 3);

    for (root, exact) in [(ROOT, &pending), (SECOND_ROOT, &unknown)] {
        let queued = cold.pending_posts(ROOM, Some(root), 0, 10).unwrap();
        assert_eq!(&serde_json::to_value(&queued[0]).unwrap(), exact);
    }
    cold.read(|tx| {
        let mark: (String, Vec<u8>) = tx.query_row(
            "SELECT message,discarded_server FROM composer_draft WHERE channel_id=?1 AND root_id=?2",
            [ROOM, ROOT],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )?;
        assert_eq!((mark.0.as_str(), mark.1.len()), ("", 32));
        Ok(())
    }).unwrap();
    let previous = cold.read_draft(ROOM, Some(ROOT)).unwrap();
    let next = saved(
        cold.save_draft(
            ROOM,
            Some(ROOT),
            previous.revision.as_deref(),
            "New input while the first post is on the wire",
        )
        .unwrap(),
    );
    let pending_id = pending["pendingId"].as_str().unwrap();
    assert!(
        a.confirm_delivery(
            crate::history::DeliverySource::Response {
                request_pending_id: pending_id.to_owned()
            },
            Some(pending_id),
            &crate::history::DeliveryPost {
                id: FILE.into(),
                user_id: USER.into(),
                channel_id: ROOM.into(),
                root_id: Some(ROOT.into()),
            },
        )
        .unwrap()
    );
    assert_eq!(cold.read_draft(ROOM, Some(ROOT)).unwrap(), next);
}

#[test]
fn local_sources_and_send_content_are_compared_without_clocks_or_file_descriptions() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    seed(&mut a);
    let clean = |message| ServerDraft {
        r#type: None,
        props: None,
        metadata: None,
        priority: None,
        file_ids: vec![],
        ..draft(ROOM, None, 500, message)
    };
    let draft_save = saved(a.save_draft(ROOM, None, None, "Same").unwrap());
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![ServerDraft {
            r#type: Some(String::new()),
            props: Some(Map::new()),
            priority: Some(Map::new()),
            metadata: Some(
                json!({"arbitrary": "metadata"})
                    .as_object()
                    .unwrap()
                    .clone(),
            ),
            ..clean("Same")
        }],
    );
    for date in [100_i64, 500, 10000] {
        a.write(|tx| {
            tx.execute("UPDATE composer_draft SET edited_at=?1", [date])?;
            Ok(())
        })
        .unwrap();
        let (detail, row) = address(&mut a, ROOM, None);
        assert_eq!(detail["origin"], "local");
        assert_eq!(
            detail["local"]["revision"],
            draft_save.revision.as_ref().unwrap().as_str()
        );
        assert!(detail["serverDraft"].is_null());
        assert_eq!(row.unwrap()["editedAt"], date);
    }

    for remote in [
        ServerDraft {
            priority: Some(json!({"priority":"important"}).as_object().unwrap().clone()),
            ..clean("Same")
        },
        ServerDraft {
            props: Some(json!({"customExtension":null}).as_object().unwrap().clone()),
            ..clean("Same")
        },
        ServerDraft {
            r#type: Some("custom_draft".into()),
            ..clean("Same")
        },
        ServerDraft {
            file_ids: vec![FILE.into(), OTHER_FILE.into()],
            ..clean("Same")
        },
    ] {
        let load = begin(&mut a, TEAM);
        publish(&mut a, load, vec![remote]);
        let (detail, _) = address(&mut a, ROOM, None);
        assert_eq!(detail["origin"], "local");
        assert_eq!(detail["serverDraft"]["message"], "Same");
    }
    let (equals, _) = projected(
        &mut a,
        TEAM,
        ROOM,
        None,
        WorkingDraftFiles {
            edited_at: Some(10001),
            selected_ids: vec![Some(FILE.into()), Some(OTHER_FILE.into())],
        },
    );
    assert!(equals["serverDraft"].is_null());
    let (reordered, _) = projected(
        &mut a,
        TEAM,
        ROOM,
        None,
        WorkingDraftFiles {
            edited_at: Some(10001),
            selected_ids: vec![Some(OTHER_FILE.into()), Some(FILE.into())],
        },
    );
    assert_eq!(
        reordered["serverDraft"]["fileIds"],
        json!([FILE, OTHER_FILE])
    );
    let (file_only, row) = projected(
        &mut a,
        TEAM,
        GROUP,
        None,
        WorkingDraftFiles {
            edited_at: Some(1600),
            selected_ids: vec![None],
        },
    );
    assert_eq!(file_only["origin"], "local");
    assert_eq!(row.unwrap()["fileCount"], 1);
    assert!(address(&mut a, GROUP, None).1.is_none());
}

#[test]
fn v35_legacy_clear_is_distinct_from_a_fresh_and_synthetic_rejoin_address() {
    let dir = tempdir().unwrap();
    let mut old = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]).unwrap();
    let owner = old.new_login(&account()).unwrap();
    let mut old = AccountHistory {
        owner,
        database: old,
        originals: crate::history::originals::OriginalLocations::new(
            dir.path(),
            &dir.path().join("cache"),
            &account(),
        ),
    };
    seed(&mut old);
    old.write(|tx| {
        tx.execute(
            "INSERT INTO composer_draft(channel_id,root_id,message,revision,cleared_by_submission)
                VALUES (?1,?2,'','0123456789abcdef0123456789abcdef',1)",
            [ROOM, ROOT],
        )?;
        tx.execute(
            "INSERT INTO channel_membership_change (channel_id,team_id,departed,empty_revision)
                VALUES (?1,?2,0,'abcdef0123456789abcdef0123456789')",
            [PRIVATE, OTHER],
        )?;
        Ok(())
    })
    .unwrap();
    let load = begin(&mut old, TEAM);
    publish(
        &mut old,
        load,
        vec![
            draft(ROOM, Some(ROOT), 200, "Legacy candidate"),
            draft(ROOM, Some(SECOND_ROOT), 201, "First observation"),
            draft(DIRECT, None, 202, "A and B"),
        ],
    );
    let load = begin(&mut old, OTHER);
    publish(
        &mut old,
        load,
        vec![
            draft(PRIVATE, None, 203, "Rejoined channel"),
            draft(DIRECT, None, 202, "A and B"),
        ],
    );
    drop(old);
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[35].statements[0],
        "CREATE INDEX missing_migration_test ON missing_draft_table (value)",
    ];
    let mut invalid = MIGRATIONS[..35]
        .iter()
        .map(|entry| Migration {
            statements: entry.statements,
            objects: entry.objects,
        })
        .collect::<Vec<_>>();
    invalid.push(Migration {
        statements: INTERRUPTED,
        objects: MIGRATIONS[35].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &invalid),
        Err(HistoryError::Storage)
    ));
    let before = HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]).unwrap();
    drop(before);
    let mut current = open(dir.path());
    assert!(matches!(
        HistoryDatabase::open_with(dir.path(), URL, &MIGRATIONS[..35]),
        Err(HistoryError::UnsupportedSchema)
    ));
    let (legacy, _) = address(&mut current, ROOM, Some(ROOT));
    assert_eq!(legacy["origin"], "empty");
    assert_eq!(legacy["local"]["clearedBySubmission"], true);
    assert_eq!(legacy["serverDraft"]["message"], "Legacy candidate");
    let (fresh, _) = address(&mut current, ROOM, Some(SECOND_ROOT));
    assert_eq!(fresh["origin"], "server");
    assert!(fresh["local"]["revision"].is_null());
    let (synthetic, _) = projected(
        &mut current,
        OTHER,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert_eq!(synthetic["origin"], "server");
    assert_eq!(
        synthetic["local"]["revision"],
        "abcdef0123456789abcdef0123456789"
    );
    for team in [TEAM, OTHER] {
        let (direct, _) = projected(
            &mut current,
            team,
            DIRECT,
            None,
            WorkingDraftFiles::default(),
        );
        assert_eq!(direct["serverDraft"]["message"], "A and B");
    }

    let leaving = current
        .begin_channel_membership_update(OTHER, PRIVATE)
        .unwrap()
        .unwrap();
    assert!(
        current
            .finish_channel_membership_update(&leaving, false)
            .unwrap()
    );
    let (detail, row) = projected(
        &mut current,
        OTHER,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert!(detail.is_null());
    assert!(row.is_none());
    let (detail, row) = projected(
        &mut current,
        TEAM,
        PRIVATE,
        None,
        WorkingDraftFiles::default(),
    );
    assert!(detail.is_null());
    assert!(row.is_none());
    let other_user = crate::sessions::Account::new(URL, OTHER_FILE).unwrap();
    assert!(matches!(
        AccountHistory::open(dir.path(), &other_user),
        Err(HistoryError::OwnerConflict)
    ));
    HistoryDatabase::purge_account(dir.path(), &account()).unwrap();
    assert!(matches!(
        current.read(|tx| state(tx, TEAM)),
        Err(HistoryError::StaleOwner)
    ));
    let mut changed = AccountHistory::open(dir.path(), &other_user).unwrap();
    assert_eq!(
        changed.read(|tx| state(tx, TEAM)).unwrap(),
        ServerDraftState::Forbidden
    );
    assert!(
        changed
            .read(|tx| working_drafts(tx, TEAM, [], ServerDraftState::Forbidden))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn manual_and_command_clear_record_one_observation_and_pending_command_wins() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![
            plain(ROOM, None, 200, "Typed"),
            draft(ROOM, Some(ROOT), 200, "Remote"),
        ],
    );
    let manual = saved(a.save_draft(ROOM, None, None, "Typed").unwrap());
    saved(
        a.save_draft(ROOM, None, manual.revision.as_deref(), "")
            .unwrap(),
    );
    assert!(address(&mut b, ROOM, None).1.is_none());

    let command = saved(a.save_draft(ROOM, Some(ROOT), None, "/fixture").unwrap());
    let late = begin(&mut b, TEAM);
    let running = saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Start,
        )
        .unwrap(),
    );
    publish(
        &mut b,
        late,
        vec![
            plain(ROOM, None, 200, "Typed"),
            draft(ROOM, Some(ROOT), 201, "During command"),
        ],
    );
    let (active, _) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(active["origin"], "local");
    assert_eq!(active["local"]["commandPending"], true);
    assert_eq!(active["local"]["message"], "/fixture");
    assert_eq!(active["serverDraft"]["message"], "During command");
    let matching = begin(&mut b, TEAM);
    publish(
        &mut b,
        matching,
        vec![
            plain(ROOM, None, 200, "Typed"),
            plain(ROOM, Some(ROOT), 201, "/fixture"),
        ],
    );

    saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            running.revision.as_deref().unwrap(),
            DraftCommandAction::Complete,
        )
        .unwrap(),
    );
    let (empty, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(empty["origin"], "empty");
    assert!(empty["serverDraft"].is_null());
    assert!(row.is_none());

    let newer_creation = begin(&mut b, TEAM);
    let mut same_content = plain(ROOM, Some(ROOT), 201, "/fixture");
    same_content.create_at = 109;
    publish(&mut b, newer_creation, vec![same_content]);
    let (alternative, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(alternative["origin"], "empty");
    assert_eq!(alternative["serverDraft"]["createAt"], 109);
    assert!(row.is_some());
}

#[test]
fn five_thousand_working_rows_keep_metadata_out_of_the_list_and_use_scoped_indexes() {
    use crate::history::working_drafts::{LIST_SERVER_CONTENT, STORED_LOCAL};
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let details = "description from the server ".repeat(300);
    let load = begin(&mut view, TEAM);
    let snapshot = (0..2500)
        .flat_map(|i| {
            let root = format!("{i:026}");
            [ROOM, if i % 2 == 0 { DIRECT } else { GROUP }].map(|channel| {
                let mut row = if channel == ROOM && i < 100 {
                    plain(channel, Some(&root), 500 + i / 3, "Different local draft")
                } else {
                    draft(channel, Some(&root), 500 + i / 3, "A preview for the list")
                };
                row.metadata
                    .get_or_insert_with(Map::new)
                    .insert("filenameDescription".into(), Value::String(details.clone()));
                row
            })
        })
        .collect();
    publish(&mut view, load, snapshot);
    for i in 0..100 {
        let root = format!("{i:026}");
        let edit = saved(
            view.save_draft(ROOM, Some(&root), None, "Different local draft")
                .unwrap(),
        );
        if i % 2 == 0 {
            saved(
                view.save_draft(ROOM, Some(&root), edit.revision.as_deref(), "")
                    .unwrap(),
            );
        }
    }

    view.read(|tx| {
        for (sql, values, expected) in [
            (LIST_SERVER_CONTENT, vec![TEAM], "SEARCH draft USING INDEX server_draft_scope_order"),
            (STORED_LOCAL, vec![ROOM, "00000000000000000000000000"], "SEARCH composer_draft USING PRIMARY KEY"),
            (ADDRESSED, vec![TEAM, ROOM, "00000000000000000000000000"], "SEARCH draft USING PRIMARY KEY"),
        ] {
            let steps = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?
                .query_map(rusqlite::params_from_iter(values), |row| row.get::<_, String>(3))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            println!("{steps:?}");
            assert!(steps.iter().any(|step| step.starts_with(expected)));
            assert!(!steps.iter().any(|step| step.starts_with("USE TEMP B-TREE")));
        }
        let mut elapsed = [Vec::new(), Vec::new()];
        let mut transmitted = [0, 0];
        for run in 0..6 {
            for pass in [run % 2, 1 - run % 2] {
                let start = Instant::now();
                let count = if pass == 0 {
                    let snapshot = tx.prepare_cached(ORDERED)?
                        .query_map([TEAM], row_draft)?
                        .collect::<rusqlite::Result<Vec<_>>>()?;
                    assert_eq!(snapshot.len(), 5000);
                    serde_json::to_vec(&snapshot).unwrap().len()
                } else {
                    let work = working_drafts(tx, TEAM, [], ServerDraftState::Available)?;
                    assert_eq!(work.len(), 4950);
                    serde_json::to_vec(&work).unwrap().len()
                };
                if run != 0 {
                    elapsed[pass].push(start.elapsed().as_secs_f64() * 1e3);
                }
                if run == 0 {
                    transmitted[pass] = count;
                } else {
                    assert_eq!(transmitted[pass], count);
                }
            }
        }
        for samples in &mut elapsed {
            samples.sort_unstable_by(f64::total_cmp);
        }
        println!(
            "5000 scoped drafts, raw list {} bytes at {:.2} ms, working summaries {} bytes at {:.2} ms",
            transmitted[0], elapsed[0][2], transmitted[1], elapsed[1][2]
        );
        assert!(transmitted[1] * 30 < transmitted[0]);
        Ok(())
    }).unwrap();
}

#[test]
fn explicitly_clearing_a_server_draft_after_rejoin_stores_the_current_boundary() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    seed(&mut a);
    a.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change (channel_id,team_id,departed,empty_revision)
                VALUES (?1,?2,0,'abcdef0123456789abcdef0123456789')",
            [ROOM, TEAM],
        )?;
        Ok(())
    })
    .unwrap();
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![draft(ROOM, Some(ROOT), 300, "Stored on the server")],
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    assert_eq!(observed["origin"], "server");
    let version = observed["serverVersion"].as_str().unwrap();

    let revision = a.read_draft(ROOM, Some(ROOT)).unwrap().revision;
    assert!(matches!(
        a.save_draft(ROOM, Some(ROOT), None, "").unwrap(),
        DraftSave::Conflict(_)
    ));
    let no_remote = saved(
        a.save_draft(ROOM, Some(SECOND_ROOT), revision.as_deref(), "")
            .unwrap(),
    );
    assert_eq!(no_remote.revision, revision);
    assert!(
        a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), revision.as_deref(), version)
            .unwrap()
    );
    assert_ne!(a.read_draft(ROOM, Some(ROOT)).unwrap().revision, revision);
    let (detail, summary) = address(&mut a, ROOM, Some(ROOT));
    assert_eq!(detail["origin"], "empty");
    assert!(detail["serverDraft"].is_null());
    assert!(summary.is_none());
}

#[test]
fn clearing_or_staging_old_local_work_keeps_a_different_server_version() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let manual = saved(a.save_draft(ROOM, None, None, "Visible old text").unwrap());
    let command = saved(
        a.save_draft(ROOM, Some(ROOT), None, "/visible-old")
            .unwrap(),
    );
    let command = saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Start,
        )
        .unwrap(),
    );
    let newer = begin(&mut b, TEAM);
    publish(
        &mut b,
        newer,
        vec![
            draft(ROOM, None, 220, "New server text B"),
            draft(ROOM, Some(ROOT), 220, "/visible-old"),
            draft(ROOM, Some(SECOND_ROOT), 220, ""),
        ],
    );
    saved(
        a.save_draft(ROOM, None, manual.revision.as_deref(), "")
            .unwrap(),
    );
    saved(
        a.transition_draft_command(
            ROOM,
            Some(ROOT),
            command.revision.as_deref().unwrap(),
            DraftCommandAction::Complete,
        )
        .unwrap(),
    );
    let StagePost::Created { post, .. } = a
        .stage_post_with_files(
            ROOM,
            Some(SECOND_ROOT),
            None,
            &[crate::rest::file_upload::UploadedFile {
                image: Default::default(),
                id: OTHER_FILE.into(),
                name: "local-only.txt".into(),
                size: 17,
            }],
        )
        .unwrap()
    else {
        panic!("file-only draft must be staged");
    };
    assert_eq!(post.files[0].id, OTHER_FILE);

    for (root, message) in [
        (None, "New server text B"),
        (Some(ROOT), "/visible-old"),
        (Some(SECOND_ROOT), ""),
    ] {
        let (detail, row) = address(&mut b, ROOM, root);
        assert_eq!(detail["origin"], "empty");
        assert_eq!(detail["serverDraft"]["message"], message);
        assert_eq!(detail["serverDraft"]["fileIds"], json!([FILE]));
        assert!(row.is_some());
    }
}

#[test]
fn the_old_local_clear_api_cannot_discard_an_unseen_server_version() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![draft(ROOM, Some(ROOT), 230, "Shown A")]);
    let (visible, _) = address(&mut a, ROOM, Some(ROOT));
    assert_eq!(visible["origin"], "server");
    assert_eq!(visible["serverDraft"]["message"], "Shown A");

    let later = begin(&mut b, TEAM);
    publish(
        &mut b,
        later,
        vec![draft(ROOM, Some(ROOT), 230, "Unseen B")],
    );
    saved(a.save_draft(ROOM, Some(ROOT), None, "").unwrap());
    let (visible, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(visible["origin"], "empty");
    assert_eq!(visible["serverDraft"]["message"], "Unseen B");
    assert!(row.is_some());
}

#[test]
fn an_explicit_clear_compares_both_observations_and_preserves_an_edited_or_hidden_address() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let mut original = draft(ROOM, Some(ROOT), 230, "Equal text, different send content");
    original.props = Some(
        json!({"unordered":{"a":1,"b":2},"unknown":[1,2]})
            .as_object()
            .unwrap()
            .clone(),
    );
    let original_json = serde_json::to_value(&original).unwrap();
    let load = begin(&mut a, TEAM);
    publish(&mut a, load, vec![original]);
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let original_version = observed["serverVersion"].as_str().unwrap();
    let mut replica = original_json.clone();
    replica["props"] =
        serde_json::from_str(r#"{"unknown":[1,2],"unordered":{"b":2,"a":1}}"#).unwrap();
    replica["metadata"] = json!({"files":[]});
    replica["updateAt"] = json!(215);
    let reread = begin(&mut b, TEAM);
    publish(
        &mut b,
        reread,
        vec![serde_json::from_value(replica).unwrap()],
    );
    assert_eq!(
        address(&mut b, ROOM, Some(ROOT)).0["serverVersion"],
        original_version
    );

    let mut changed = original_json.clone();
    changed["priority"] = json!({"priority":"urgent"});
    let fresh = begin(&mut b, TEAM);
    publish(
        &mut b,
        fresh,
        vec![serde_json::from_value(changed.clone()).unwrap()],
    );
    assert!(
        !a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, original_version)
            .unwrap()
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let changed_version = observed["serverVersion"].as_str().unwrap();
    assert_ne!(changed_version, original_version);
    assert!(observed["local"]["revision"].is_null());

    let typed = saved(
        b.save_draft(ROOM, Some(ROOT), None, "Fresh local input")
            .unwrap(),
    );
    assert!(
        !a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, changed_version)
            .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), typed);
    assert_eq!(
        address(&mut a, ROOM, Some(ROOT)).0["serverDraft"]["priority"]["priority"],
        "urgent"
    );
    let empty = saved(
        b.save_draft(ROOM, Some(ROOT), typed.revision.as_deref(), "")
            .unwrap(),
    );

    assert!(
        !a.clear_working_server_draft(
            OTHER,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    let denied = begin(&mut b, TEAM);
    assert!(
        b.publish_server_drafts(denied, ServerDraftPublication::Forbidden, || false)
            .unwrap()
    );
    assert!(
        !a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), empty);

    let restored = begin(&mut b, TEAM);
    publish(
        &mut b,
        restored,
        vec![serde_json::from_value(changed.clone()).unwrap()],
    );
    assert!(
        a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    let after_clear = a.read_draft(ROOM, Some(ROOT)).unwrap();
    let next = saved(
        b.save_draft(
            ROOM,
            Some(ROOT),
            after_clear.revision.as_deref(),
            "Typed after clear",
        )
        .unwrap(),
    );
    assert!(
        !a.clear_working_server_draft(
            TEAM,
            ROOM,
            Some(ROOT),
            empty.revision.as_deref(),
            changed_version
        )
        .unwrap()
    );
    assert_eq!(a.read_draft(ROOM, Some(ROOT)).unwrap(), next);

    let repeated = begin(&mut b, TEAM);
    publish(
        &mut b,
        repeated,
        vec![serde_json::from_value(changed).unwrap()],
    );
    assert!(address(&mut a, ROOM, Some(ROOT)).0["serverDraft"].is_null());
    b.database.new_login(&account()).unwrap();
    assert_eq!(
        a.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, changed_version),
        Err(HistoryError::StaleOwner)
    );
}

#[test]
fn working_list_checks_the_full_server_alternative_before_shortening_it() {
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    for root in [None, Some(ROOT), Some(SECOND_ROOT)] {
        saved(view.save_draft(ROOM, root, None, "On device").unwrap());
    }
    let spaces = " ".repeat(256);
    let load = begin(&mut view, TEAM);
    let mut file = plain(ROOM, Some(SECOND_ROOT), 200, "");
    file.file_ids = vec![FILE.into()];
    publish(
        &mut view,
        load,
        vec![
            plain(ROOM, None, 200, &spaces),
            plain(ROOM, Some(ROOT), 200, &format!("{spaces}Text")),
            file,
        ],
    );

    let (detail, row) = address(&mut view, ROOM, None);
    assert_eq!(detail["serverDraft"]["message"], spaces);
    assert!(row.unwrap()["serverAlternative"].is_null());
    let (_, row) = address(&mut view, ROOM, Some(ROOT));
    assert_eq!(row.unwrap()["serverAlternative"]["message"], spaces);
    let (_, row) = address(&mut view, ROOM, Some(SECOND_ROOT));
    assert_eq!(row.unwrap()["serverAlternative"]["fileCount"], 1);
}

#[test]
fn working_list_requires_text_or_file_ids_without_erasing_the_exact_address() {
    let dir = tempdir().unwrap();
    let mut view = open(dir.path());
    seed(&mut view);
    let whitespace = " \t\n\u{00a0}\u{feff}";
    let load = begin(&mut view, TEAM);
    let mut priority_only = plain(ROOM, Some(ROOT), 200, "");
    priority_only.priority = Some(json!({"priority":"important"}).as_object().unwrap().clone());
    let mut file_only = plain(ROOM, Some(SECOND_ROOT), 200, "");
    file_only.file_ids = vec![FILE.into()];
    publish(
        &mut view,
        load,
        vec![
            plain(ROOM, None, 200, whitespace),
            priority_only,
            file_only,
            plain(DIRECT, None, 200, ""),
        ],
    );

    let (spaces, row) = address(&mut view, ROOM, None);
    assert_eq!(spaces["serverDraft"]["message"], whitespace);
    assert!(row.is_none());
    let (empty, row) = address(&mut view, DIRECT, None);
    assert_eq!(empty["serverDraft"]["message"], "");
    assert!(row.is_none());
    let (priority, row) = address(&mut view, ROOM, Some(ROOT));
    assert_eq!(priority["serverDraft"]["priority"]["priority"], "important");
    assert!(row.is_none());
    let (missing_description, row) = address(&mut view, ROOM, Some(SECOND_ROOT));
    assert_eq!(missing_description["serverDraft"]["fileIds"], json!([FILE]));
    assert!(missing_description["serverDraft"]["metadata"].is_null());
    assert_eq!(row.unwrap()["fileCount"], 1);
}

#[test]
fn a_confirmed_clear_boundary_survives_disabling_and_reenabling_synced_drafts() {
    let dir = tempdir().unwrap();
    let mut a = open(dir.path());
    let mut b = open(dir.path());
    seed(&mut a);
    let load = begin(&mut a, TEAM);
    publish(
        &mut a,
        load,
        vec![plain(ROOM, Some(ROOT), 200, "Already dismissed")],
    );
    let observed = address(&mut a, ROOM, Some(ROOT)).0;
    let version = observed["serverVersion"].as_str().unwrap();
    assert!(
        b.clear_working_server_draft(TEAM, ROOM, Some(ROOT), None, version)
            .unwrap()
    );

    for scope in [DisabledScope::Installation, DisabledScope::User] {
        let load = begin(&mut a, TEAM);
        assert!(
            a.publish_server_drafts(load, ServerDraftPublication::Disabled { scope }, || false)
                .unwrap()
        );
        assert_eq!(
            b.read(|tx| state(tx, TEAM)).unwrap(),
            ServerDraftState::Disabled { scope }
        );
        assert!(address(&mut b, ROOM, Some(ROOT)).1.is_none());
        let load = begin(&mut a, TEAM);
        publish(
            &mut a,
            load,
            vec![plain(ROOM, Some(ROOT), 400, "Already dismissed")],
        );
        let (detail, row) = address(&mut b, ROOM, Some(ROOT));
        assert_eq!(detail["origin"], "empty");
        assert!(detail["serverDraft"].is_null());
        assert!(row.is_none());
    }
    let load = begin(&mut a, TEAM);
    let mut recreated = plain(ROOM, Some(ROOT), 400, "Already dismissed");
    recreated.create_at = 500;
    publish(&mut a, load, vec![recreated]);
    let (detail, row) = address(&mut b, ROOM, Some(ROOT));
    assert_eq!(detail["origin"], "empty");
    assert_eq!(detail["serverDraft"]["createAt"], 500);
    assert!(row.is_some());
}

#[test]
fn taking_a_new_server_version_keeps_previous_local_attachments_in_order() {
    let dir = tempdir().unwrap();
    let mut first = open(dir.path());
    let mut second = open(dir.path());
    seed(&mut first);

    let third = "00000000000000000000000003";
    let device = "00000000000000000000000004";
    let mut original = plain(ROOM, Some(ROOT), 300, "Earlier version");
    original.file_ids = vec![FILE.into(), OTHER_FILE.into()];
    original.metadata = Some(
        json!({"files": [{ "id": FILE, "name": "same.txt", "size": 19 }]})
            .as_object()
            .unwrap()
            .clone(),
    );
    let ticket = begin(&mut first, TEAM);
    publish(&mut first, ticket, vec![original]);
    let (initial, _) = address(&mut first, ROOM, Some(ROOT));
    let WorkingDraftWrite::Adopted { draft: local } = write_working(
        &mut first,
        TEAM,
        Some(ROOT),
        initial["local"]["revision"].as_str(),
        WorkingDraftChange::AdoptServer(initial["serverVersion"].as_str().unwrap()),
    ) else {
        panic!("the first server copy must become the working draft");
    };

    let mut replacement = plain(ROOM, Some(ROOT), 400, "New text");
    replacement.file_ids = vec![third.into(), OTHER_FILE.into()];
    replacement.metadata = Some(
        json!({"files": [{ "id": third, "name": "same.txt", "size": 43 }]})
            .as_object()
            .unwrap()
            .clone(),
    );
    let ticket = begin(&mut second, TEAM);
    publish(&mut second, ticket, vec![replacement]);
    let files = || WorkingDraftFiles {
        edited_at: Some(250),
        selected_ids: vec![Some(third.into()), Some(device.into()), None],
    };
    let (shown, summary) = projected(&mut first, TEAM, ROOM, Some(ROOT), files());
    assert_eq!(shown["local"]["adopted"]["files"][0]["id"], FILE);
    assert_eq!(summary.unwrap()["serverAlternative"]["fileCount"], 2);
    assert_eq!(shown["serverAdoption"]["kind"], "ready");
    // Refreshing the snapshot has not changed the current local version.
    assert_eq!(second.read_draft(ROOM, Some(ROOT)).unwrap(), local);
    let WorkingDraftWrite::Adopted { draft: adopted } = first
        .change_working_draft(
            WorkingDraftRevision {
                team: TEAM,
                channel: ROOM,
                root: Some(ROOT),
                local_revision: local.revision.as_deref(),
            },
            &files(),
            WorkingDraftChange::AdoptServer(shown["serverVersion"].as_str().unwrap()),
            |_| Ok(Some(())),
        )
        .unwrap()
    else {
        panic!("the exact selection must commit");
    };
    let kept = json!([
        {"id": third, "name": "same.txt", "size": 43},
        {"id": OTHER_FILE, "name": null, "size": null},
        {"id": FILE, "name": "same.txt", "size": 19}
    ]);
    assert_eq!(
        serde_json::to_value(&adopted).unwrap()["adopted"]["files"],
        kept
    );
    assert_eq!(shown["serverAdoption"]["fileCount"], 5);
    assert_eq!(adopted.message, "New text");
    drop(first);
    drop(second);
    let mut cold = open(dir.path());
    assert_eq!(cold.read_draft(ROOM, Some(ROOT)).unwrap(), adopted);
    let (_, warm) = projected(&mut cold, TEAM, ROOM, Some(ROOT), files());
    assert_eq!(warm.unwrap()["fileCount"], 5);
    let (_, cold) = address(&mut cold, ROOM, Some(ROOT));
    assert_eq!(cold.unwrap()["fileCount"], 3);
}

#[test]
fn a_two_version_merge_over_limit_changes_neither_copy() {
    let dir = tempdir().unwrap();
    let mut first = open(dir.path());
    let mut second = open(dir.path());
    seed(&mut first);
    let file_ids: Vec<_> = (0..=crate::history::pending::MAX_FILES)
        .map(|index| format!("file{index:022}"))
        .collect();
    let mut original = plain(ROOM, None, 300, "Earlier local copy");
    original.file_ids = file_ids[..2].to_vec();
    let ticket = begin(&mut first, TEAM);
    publish(&mut first, ticket, vec![original]);
    let (initial, _) = address(&mut first, ROOM, None);
    let WorkingDraftWrite::Adopted { draft: local } = write_working(
        &mut first,
        TEAM,
        None,
        initial["local"]["revision"].as_str(),
        WorkingDraftChange::AdoptServer(initial["serverVersion"].as_str().unwrap()),
    ) else {
        panic!("the first copy must be adopted");
    };

    let mut replacement = plain(ROOM, None, 400, "More files on another device");
    replacement.file_ids = file_ids[1..].to_vec();
    let ticket = begin(&mut second, TEAM);
    publish(&mut second, ticket, vec![replacement]);
    let (shown, _) = address(&mut first, ROOM, None);
    assert_eq!(shown["serverAdoption"]["kind"], "fileLimit");
    assert_eq!(shown["serverAdoption"]["fileCount"], file_ids.len());
    assert_eq!(shown["serverAdoption"]["limit"], file_ids.len() - 1);
    assert!(matches!(
        write_working(
            &mut first,
            TEAM,
            None,
            local.revision.as_deref(),
            WorkingDraftChange::AdoptServer(shown["serverVersion"].as_str().unwrap()),
        ),
        WorkingDraftWrite::Conflict
    ));
    assert_eq!(second.read_draft(ROOM, None).unwrap(), local);
    assert_eq!(address(&mut second, ROOM, None).0, shown);

    let mut trimmed = plain(ROOM, None, 500, "Within the limit");
    trimmed.file_ids = file_ids[1..file_ids.len() - 1].to_vec();
    let ticket = begin(&mut second, TEAM);
    publish(&mut second, ticket, vec![trimmed]);
    let (ready, _) = address(&mut first, ROOM, None);
    assert_eq!(ready["serverAdoption"]["kind"], "ready");
    assert_eq!(ready["serverAdoption"]["fileCount"], file_ids.len() - 1);
    assert!(matches!(
        write_working(
            &mut first,
            TEAM,
            None,
            local.revision.as_deref(),
            WorkingDraftChange::AdoptServer(ready["serverVersion"].as_str().unwrap()),
        ),
        WorkingDraftWrite::Adopted { .. }
    ));
}

#[test]
fn the_exact_choice_distinguishes_matching_missing_and_unknown_server_content() {
    let dir = tempdir().unwrap();
    let mut window = open(dir.path());
    seed(&mut window);
    saved(window.save_draft(ROOM, None, None, "Local draft").unwrap());
    let comparison =
        |window: &mut AccountHistory| address(window, ROOM, None).0["serverComparison"].clone();
    assert_eq!(comparison(&mut window), Value::Null);

    let load = begin(&mut window, TEAM);
    publish(
        &mut window,
        load,
        vec![plain(ROOM, None, 200, "Local draft")],
    );
    assert_eq!(comparison(&mut window), "same");
    let matched = address(&mut window, ROOM, None).1.unwrap();
    assert_eq!(matched["origin"], "local");
    assert!(matched["serverAlternative"].is_null());
    assert!(matched["serverVersion"].is_string());

    let load = begin(&mut window, TEAM);
    publish(
        &mut window,
        load,
        vec![plain(ROOM, None, 201, " \t\u{feff}")],
    );
    assert_eq!(comparison(&mut window), "missing");
    assert!(address(&mut window, ROOM, None).1.unwrap()["serverVersion"].is_null());
    assert_eq!(
        address(&mut window, ROOM, None).0["serverDraft"]["message"],
        " \t\u{feff}"
    );

    let load = begin(&mut window, TEAM);
    publish(&mut window, load, vec![]);
    assert_eq!(comparison(&mut window), "missing");

    let load = begin(&mut window, TEAM);
    assert!(
        window
            .publish_server_drafts(load, ServerDraftPublication::Forbidden, || false)
            .unwrap()
    );
    assert_eq!(comparison(&mut window), Value::Null);
}

#[test]
fn a_working_draft_can_resolve_cross_team_d_and_g_but_not_other_team_o_or_p() {
    use crate::history::SidebarChannel;

    let dir = tempdir().unwrap();
    let mut account = open(dir.path());
    seed(&mut account);
    account
        .write(|tx| {
            tx.execute(
                "UPDATE sidebar_team SET selection_version = ?2 WHERE team_id = ?1",
                params![EMPTY, "f".repeat(32)],
            )?;
            tx.execute(
                "UPDATE sidebar_channel SET roles = 'channel_user'
             WHERE team_id = ?1 AND channel_id IN (?2, ?3)",
                params![OTHER, DIRECT, GROUP],
            )?;
            Ok(())
        })
        .unwrap();
    for channel in [DIRECT, GROUP, PRIVATE, ROOM] {
        saved(
            account
                .save_draft(channel, None, None, "Working text")
                .unwrap(),
        );
    }
    drop(account);
    let mut cold = open(dir.path());
    assert!(
        cold.read_sidebar(EMPTY)
            .unwrap()
            .unwrap()
            .data
            .channels
            .is_empty()
    );
    cold.read(|tx| {
        for (id, expected_kind) in [(DIRECT, "D"), (GROUP, "G")] {
            assert!(working_address_visible(tx, EMPTY, id)?);
            let (catalog_team, room) =
                SidebarChannel::read_working_personal(tx, EMPTY, id)?.unwrap();
            assert_eq!(catalog_team, if id == GROUP { OTHER } else { TEAM });
            assert_eq!(room.id, id);
            assert_eq!(room.kind, expected_kind);
            assert_eq!(
                room.roles.as_deref(),
                if id == GROUP {
                    Some("channel_user")
                } else {
                    None
                }
            );
        }
        for id in [PRIVATE, ROOM] {
            assert!(!working_address_visible(tx, EMPTY, id)?);
            assert!(SidebarChannel::read_working_personal(tx, EMPTY, id)?.is_none());
        }
        Ok(())
    })
    .unwrap();
}
