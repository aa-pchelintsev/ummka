use super::{ALICE, BOB, account};
use crate::history::{
    AccountHistory, HistoryDatabase, HistoryError, PageWrite, PostChange, StoredPost,
    posts::{READ, REMOVE, REPLIES_TO_REMOVE},
};
use rusqlite::params;
use std::path::Path;

pub(crate) const CHANNEL: &str = "cccccccccccccccccccccccccc";
pub(crate) const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";
const REPLY: &str = "pppppppppppppppppppppppppp";
const OTHER: &str = "oooooooooooooooooooooooooo";
const UNSEEN: &str = "uuuuuuuuuuuuuuuuuuuuuuuuuu";
const PEER: &str = "eeeeeeeeeeeeeeeeeeeeeeeeee";
const URL: &str = "https://history.example.test/posts";

pub(crate) fn fixture() -> Vec<PostChange> {
    serde_json::from_str(include_str!(
        "../../../../contracts/mattermost/fixtures/channel-post-changes.json"
    ))
    .unwrap()
}

fn save(id: &str, channel: &str, root: Option<&str>, version: i64, text: &str) -> PostChange {
    PostChange::Save(Box::new(StoredPost {
        pending_post_id: None,
        id: id.into(),
        channel_id: channel.into(),
        user_id: ALICE.into(),
        root_id: root.map(str::to_owned),
        create_at: 50,
        update_at: version,
        edit_at: version,
        post_type: String::new(),
        message: text.into(),
        message_source: None,
        hashtags: String::new(),
        is_pinned: false,
        channel_event: None,
        has_saved_event_reply: None,
        from_webhook: None,
        webhook_author: None,
        display_priority: None,
        ai_attribution: None,
        channel_mentions: None,
        channel_mentions_observation: None,
        thread_summary_observation: None,
        thread_summary: None,
        attachments: None,
        cards: None,
        card_revision: None,
        reactions: None,
        acknowledgements: None,
        reminder_target: None,
        reminder_observation: None,
        reminder_update_at: None,
        reaction_observation: None,
    }))
}

fn remove(id: &str) -> PostChange {
    PostChange::Remove {
        id: id.into(),
        channel_id: CHANNEL.into(),
    }
}

#[test]
fn channel_field_changes_survive_upgrade_and_reopening() -> Result<(), HistoryError> {
    use crate::history::{posts::ChannelEventDetails, schema::MIGRATIONS};
    for version in [76, 96] {
        let root = tempfile::tempdir().unwrap();
        let account = account(URL, ALICE);
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version])?;
        let owner = old.restore(&account)?;
        old.write(&owner, |tx| {
            tx.execute(
                "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,channel_event)
                 VALUES (?1,?2,?3,50,51,0,'system_displayname_change','Original event','',0,?4)",
                params![ROOT, CHANNEL, ALICE, r#"{"kind":"rename","before":"Old","after":"New","actorName":"alice"}"#],
            )?;
            Ok(())
        })?;
        let mut current = AccountHistory::open(root.path(), &account)?;
        let change = |before: &str, after: &str| ChannelEventDetails::Change {
            before: before.into(),
            after: after.into(),
            actor_name: "alice".into(),
        };
        assert_eq!(
            current.read_post(ROOT)?.unwrap().channel_event.as_deref(),
            Some(&change("Old", "New"))
        );
        let mut header = save(OTHER, CHANNEL, None, 52, "Server text");
        let PostChange::Save(row) = &mut header else {
            unreachable!()
        };
        row.post_type = "system_header_change".into();
        row.channel_event = Some(Box::new(change("", "Releases 🐻")));
        apply(&mut current, CHANNEL, &[header])?;
        drop(current);
        assert_eq!(
            old.write(&owner, |_| Ok(())),
            Err(HistoryError::UnsupportedSchema)
        );
        assert_eq!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        let mut reopened = AccountHistory::open(root.path(), &account)?;
        let stored = reopened.read_post(OTHER)?.unwrap();
        assert_eq!(stored.message, "Server text");
        assert_eq!(
            stored.channel_event.as_deref(),
            Some(&change("", "Releases 🐻"))
        );
    }
    Ok(())
}

#[test]
fn team_and_channel_action_profiles_survive_reopening() -> Result<(), HistoryError> {
    use crate::history::{posts::ChannelEventDetails, schema::MIGRATIONS};
    for version in [96, 103] {
        let root = tempfile::tempdir().unwrap();
        let account = account(URL, ALICE);
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version])?;
        let owner = old.restore(&account)?;
        let events = [
            (
                ROOT,
                "system_add_to_team",
                serde_json::json!({"kind":"member","memberId":BOB,"memberName":"bob","actorName":"alice"}),
            ),
            (
                OTHER,
                "system_channel_restored",
                serde_json::json!({"kind":"actor","actorName":"alice"}),
            ),
            (
                UNSEEN,
                "system_autotranslation",
                serde_json::json!({"kind":"translation","actorName":"alice","enabled":false}),
            ),
            (
                PEER,
                "system_gm_to_channel",
                serde_json::json!({"kind":"conversion","memberIds":[BOB]}),
            ),
        ];
        old.write(&owner, |tx| {
            for (id, kind, _) in &events {
                tx.execute(
                    "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
                     VALUES (?1,?2,?3,50,51,0,?4,'Original event','',0)",
                    params![id, CHANNEL, ALICE, kind],
                )?;
            }
            Ok(())
        })?;
        let mut current = AccountHistory::open(root.path(), &account)?;
        for (id, _, details) in &events {
            let mut row = current.read_post(id)?.unwrap();
            assert!(row.channel_event.is_none());
            row.channel_event = Some(Box::new(
                serde_json::from_value::<ChannelEventDetails>(details.clone()).unwrap(),
            ));
            apply(&mut current, CHANNEL, &[PostChange::Save(Box::new(row))])?;
        }
        drop(current);
        assert_eq!(
            old.write(&owner, |_| Ok(())),
            Err(HistoryError::UnsupportedSchema)
        );
        assert_eq!(
            HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version]).err(),
            Some(HistoryError::UnsupportedSchema)
        );
        let mut reopened = AccountHistory::open(root.path(), &account)?;
        for (id, kind, details) in events {
            let row = reopened.read_post(id)?.unwrap();
            assert_eq!(row.message, "Original event");
            assert_eq!(row.post_type, kind);
            assert_eq!(serde_json::to_value(row.channel_event).unwrap(), details);
        }
    }
    Ok(())
}

#[test]
fn upgrades_cached_channel_events_and_enriches_only_the_matching_revision()
-> Result<(), HistoryError> {
    use crate::history::{posts::ChannelEventDetails, schema::MIGRATIONS};
    for version in [65, 74, 75] {
        let root = tempfile::tempdir().unwrap();
        let account = account(URL, ALICE);
        let mut old = HistoryDatabase::open_with(root.path(), URL, &MIGRATIONS[..version])?;
        let owner = old.restore(&account)?;
        old.write(&owner, |tx| {
        tx.execute("INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned) VALUES (?1,?2,?3,50,51,0,'system_add_to_channel','Original event','',0)", [ROOT,CHANNEL,ALICE])?;
        Ok(())
    })?;
        let mut current = AccountHistory::open(root.path(), &account)?;
        let mut row = current.read_post(ROOT)?.unwrap();
        assert_eq!(row.message, "Original event");
        assert!(row.channel_event.is_none());
        row.channel_event = Some(Box::new(ChannelEventDetails::Member {
            member_id: BOB.into(),
            member_name: "bob".into(),
            actor_name: "alice".into(),
        }));
        row.update_at = 50;
        apply(&mut current, CHANNEL, &[PostChange::Save(Box::new(row))])?;
        let mut row = current.read_post(ROOT)?.unwrap();
        assert!(row.channel_event.is_none());
        let event = ChannelEventDetails::Member {
            member_id: BOB.into(),
            member_name: "bob".into(),
            actor_name: "alice".into(),
        };
        row.channel_event = Some(Box::new(event));
        apply(&mut current, CHANNEL, &[PostChange::Save(Box::new(row))])?;
        drop(current);
        assert_eq!(
            old.read(&owner, |_| Ok(())),
            Err(HistoryError::UnsupportedSchema)
        );
        let stored = AccountHistory::open(root.path(), &account)?
            .read_post(ROOT)?
            .unwrap();
        assert!(
            matches!(stored.channel_event.as_deref(), Some(ChannelEventDetails::Member{member_id,..}) if member_id==BOB)
        );
        assert_eq!(stored.user_id, ALICE);
    }
    Ok(())
}

fn apply(
    view: &mut AccountHistory,
    channel: &str,
    changes: &[PostChange],
) -> Result<(), HistoryError> {
    let load = view.begin_channel_load(channel)?;
    assert_eq!(view.apply_channel_page(load, changes)?, PageWrite::Applied);
    Ok(())
}

#[cfg(test)]
fn own_target(id: &str, root: Option<&str>) -> crate::history::PublishedPostTarget {
    crate::history::PublishedPostTarget {
        id: id.into(),
        user_id: ALICE.into(),
        channel_id: CHANNEL.into(),
        root_id: root.map(str::to_owned),
    }
}

#[test]
fn confirmed_own_changes_are_durable_and_do_not_claim_a_surrounding_page()
-> Result<(), HistoryError> {
    use crate::history::PublishedPostWrite;

    let root = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut writer = AccountHistory::open(root.path(), &alice)?;
    apply(
        &mut writer,
        CHANNEL,
        &[
            save(ROOT, CHANNEL, None, 50, "root"),
            save(REPLY, CHANNEL, Some(ROOT), 50, "reply"),
            save(OTHER, CHANNEL, Some(ROOT), 50, "neighbor"),
        ],
    )?;
    let edit = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    let PublishedPostWrite::Current { post } = writer
        .store_published_post_change(&edit, &save(REPLY, CHANNEL, Some(ROOT), 52, "edited"))?
    else {
        panic!("Expected the edited reply");
    };
    assert_eq!(post.message, "edited");
    let mut reader = AccountHistory::open(root.path(), &alice)?;
    assert_eq!(reader.read_post(REPLY)?, Some(*post));

    let edit = writer.begin_published_post_change(own_target(UNSEEN, None))?;
    assert!(matches!(
        writer.store_published_post_change(&edit, &save(UNSEEN, CHANNEL, None, 54, "link-only"))?,
        PublishedPostWrite::Current { .. }
    ));
    assert!(reader.read_post(UNSEEN)?.is_some());
    assert!(
        reader
            .read_window_around(CHANNEL, false, UNSEEN, 1, 1)?
            .is_none()
    );

    let remove_reply = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    assert_eq!(
        writer.store_published_post_change(&remove_reply, &remove(REPLY))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    assert!(reader.read_post(REPLY)?.is_none());
    assert!(reader.read_post(ROOT)?.is_some());
    assert!(reader.read_post(OTHER)?.is_some());
    let remove_thread = writer.begin_published_post_change(own_target(ROOT, None))?;
    assert_eq!(
        writer.store_published_post_change(&remove_thread, &remove(ROOT))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    drop(writer);
    let mut reopened = AccountHistory::open(root.path(), &alice)?;
    assert!(reopened.read_post(ROOT)?.is_none());
    assert!(reopened.read_post(OTHER)?.is_none());
    Ok(())
}

#[test]
fn confirmed_moderation_keeps_the_original_author_in_the_moderators_history()
-> Result<(), HistoryError> {
    use crate::history::PublishedPostWrite;

    let root = tempfile::tempdir().unwrap();
    let bob = account(URL, BOB);
    let mut history = AccountHistory::open(root.path(), &bob)?;
    apply(
        &mut history,
        CHANNEL,
        &[save(ROOT, CHANNEL, None, 50, "original")],
    )?;

    let ticket = history.begin_published_post_change(own_target(ROOT, None))?;
    let edited = save(ROOT, CHANNEL, None, 51, "moderated");
    let PostChange::Save(mut wrong_author) = save(ROOT, CHANNEL, None, 51, "moderated") else {
        unreachable!();
    };
    wrong_author.user_id = BOB.into();
    assert_eq!(
        history.store_published_post_change(&ticket, &PostChange::Save(wrong_author)),
        Err(HistoryError::InvalidPost),
    );
    let PublishedPostWrite::Current { post } =
        history.store_published_post_change(&ticket, &edited)?
    else {
        panic!("Expected the confirmed change");
    };
    assert_eq!(
        (post.user_id.as_str(), post.message.as_str()),
        (ALICE, "moderated")
    );
    let ticket = history.begin_published_post_change(own_target(ROOT, None))?;
    assert!(matches!(
        history.store_published_post_change(&ticket, &remove(ROOT))?,
        PublishedPostWrite::Removed { .. }
    ));
    assert!(history.read_post(ROOT)?.is_none());
    Ok(())
}

#[test]
fn own_root_deletion_clears_only_its_draft_even_after_an_event() -> Result<(), HistoryError> {
    use crate::history::{DraftSave, PostEventWrite, PublishedPostWrite, StagePost};

    let directory = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut writer = AccountHistory::open(directory.path(), &alice)?;
    let mut observer = AccountHistory::open(directory.path(), &alice)?;
    apply(
        &mut writer,
        CHANNEL,
        &[
            save(ROOT, CHANNEL, None, 50, "root"),
            save(REPLY, CHANNEL, Some(ROOT), 50, "reply"),
            save(OTHER, CHANNEL, Some(ROOT), 50, "sibling reply"),
            save(PEER, CHANNEL, None, 50, "other root"),
        ],
    )?;
    let DraftSave::Saved(staged_draft) =
        writer.save_draft(CHANNEL, Some(ROOT), None, "independent queued reply")?
    else {
        panic!("Expected a draft for the queue");
    };
    let StagePost::Created {
        post: pending,
        draft,
    } = writer.stage_post(
        CHANNEL,
        Some(ROOT),
        staged_draft.revision.as_deref().unwrap(),
    )?
    else {
        panic!("Expected a queued reply");
    };
    let DraftSave::Saved(unsent) = writer.save_draft(
        CHANNEL,
        Some(ROOT),
        draft.revision.as_deref(),
        "keep for now",
    )?
    else {
        panic!("Expected a current draft");
    };
    writer.save_draft(CHANNEL, None, None, "channel draft")?;
    writer.save_draft(CHANNEL, Some(PEER), None, "other thread draft")?;

    let reply = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    assert_eq!(
        writer.store_published_post_change(&reply, &remove(REPLY))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    assert_eq!(observer.read_draft(CHANNEL, Some(ROOT))?, unsent);
    let own = writer.begin_published_post_change(own_target(ROOT, None))?;
    let event = observer.begin_channel_load(CHANNEL)?;
    assert!(matches!(
        observer.apply_channel_events(event, vec![remove(ROOT)], vec![], &[])?,
        PostEventWrite::Applied { .. }
    ));
    assert!(observer.read_post(ROOT)?.is_none());
    assert_eq!(observer.read_draft(CHANNEL, Some(ROOT))?, unsent);

    assert_eq!(
        writer.store_published_post_change(&own, &remove(ROOT))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    let DraftSave::Conflict(cleared) =
        observer.save_draft(CHANNEL, Some(ROOT), unsent.revision.as_deref(), "late edit")?
    else {
        panic!("The open editor accepted its stale revision");
    };
    assert!(cleared.message.is_empty());
    assert_ne!(cleared.revision, unsent.revision);
    drop(observer);
    drop(writer);
    let mut reopened = AccountHistory::open(directory.path(), &alice)?;
    assert!(reopened.read_post(ROOT)?.is_none());
    assert!(reopened.read_post(OTHER)?.is_none());
    assert!(reopened.read_post(PEER)?.is_some());
    assert_eq!(reopened.read_draft(CHANNEL, Some(ROOT))?, cleared);
    assert_eq!(reopened.read_draft(CHANNEL, None)?.message, "channel draft");
    assert_eq!(
        reopened.read_draft(CHANNEL, Some(PEER))?.message,
        "other thread draft"
    );
    assert_eq!(
        reopened.pending_posts(CHANNEL, Some(ROOT), 0, 10)?,
        vec![*pending]
    );
    Ok(())
}

#[test]
fn own_root_deletion_invalidates_an_editor_opened_before_its_first_save() -> Result<(), HistoryError>
{
    use crate::history::{DraftSave, PublishedPostWrite};

    let directory = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut writer = AccountHistory::open(directory.path(), &alice)?;
    apply(
        &mut writer,
        CHANNEL,
        &[save(ROOT, CHANNEL, None, 50, "root")],
    )?;
    let mut editor = AccountHistory::open(directory.path(), &alice)?;
    let empty = editor.read_draft(CHANNEL, Some(ROOT))?;
    assert!(empty.revision.is_none());
    let owned = writer.begin_published_post_change(own_target(ROOT, None))?;
    assert_eq!(
        writer.store_published_post_change(&owned, &remove(ROOT))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    let DraftSave::Conflict(cleared) = editor.save_draft(
        CHANNEL,
        Some(ROOT),
        empty.revision.as_deref(),
        "first keystroke",
    )?
    else {
        panic!("The open editor restored a deleted thread's empty draft");
    };
    assert!(cleared.message.is_empty());
    assert!(cleared.revision.is_some());
    Ok(())
}

#[test]
fn own_root_deletion_rolls_back_posts_if_clearing_the_draft_fails() -> Result<(), HistoryError> {
    use crate::history::{DraftSave, PublishedPostWrite};

    let directory = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut writer = AccountHistory::open(directory.path(), &alice)?;
    apply(
        &mut writer,
        CHANNEL,
        &[
            save(ROOT, CHANNEL, None, 50, "root"),
            save(REPLY, CHANNEL, Some(ROOT), 50, "reply"),
        ],
    )?;
    let DraftSave::Saved(unsent) =
        writer.save_draft(CHANNEL, Some(ROOT), None, "preserve on rollback")?
    else {
        panic!("Expected a draft");
    };
    let mut observer = AccountHistory::open(directory.path(), &alice)?;
    writer.write(|tx| {
        tx.execute_batch(
            "CREATE TRIGGER refuse_draft_clear BEFORE UPDATE ON composer_draft
             WHEN NEW.message = '' BEGIN SELECT RAISE(ABORT, 'fixture'); END",
        )
    })?;
    let removal = writer.begin_published_post_change(own_target(ROOT, None))?;
    assert_eq!(
        writer.store_published_post_change(&removal, &remove(ROOT)),
        Err(HistoryError::Storage)
    );
    assert!(observer.read_post(ROOT)?.is_some());
    assert!(observer.read_post(REPLY)?.is_some());
    assert_eq!(observer.read_draft(CHANNEL, Some(ROOT))?, unsent);
    writer.write(|tx| tx.execute_batch("DROP TRIGGER refuse_draft_clear"))?;
    drop(observer);
    drop(writer);
    let mut reopened = AccountHistory::open(directory.path(), &alice)?;
    assert_eq!(
        reopened.store_published_post_change(&removal, &remove(ROOT))?,
        PublishedPostWrite::Removed { event_root: None }
    );
    assert!(reopened.read_post(ROOT)?.is_none());
    assert!(reopened.read_post(REPLY)?.is_none());
    assert!(reopened.read_draft(CHANNEL, Some(ROOT))?.message.is_empty());
    Ok(())
}

#[test]
fn confirmed_own_file_edits_reopen_and_do_not_replace_later_observations()
-> Result<(), HistoryError> {
    use crate::history::{DraftSave, PublishedPostWrite};
    use serde_json::json;

    let path = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut view = AccountHistory::open(path.path(), &alice)?;
    let first = "f".repeat(26);
    let second = "g".repeat(26);
    let third = "h".repeat(26);
    let file_edit = |version, message, files: &[&str]| {
        let mut change = save(REPLY, CHANNEL, Some(ROOT), version, message);
        let PostChange::Save(row) = &mut change else {
            unreachable!()
        };
        row.attachments = serde_json::from_value(json!({ "fileIds": files })).unwrap();
        change
    };
    let attachment_ids = |row: &StoredPost| serde_json::to_value(&row.attachments).unwrap();
    let draft = view.read_draft(CHANNEL, Some(ROOT))?;
    let DraftSave::Saved(draft) = view.save_draft(
        CHANNEL,
        Some(ROOT),
        draft.revision.as_deref(),
        "unsent reply",
    )?
    else {
        panic!("Expected a saved draft");
    };
    apply(
        &mut view,
        CHANNEL,
        &[
            save(ROOT, CHANNEL, None, 50, "root"),
            file_edit(50, "original reply", &[&first, &second]),
        ],
    )?;
    for (version, files) in [(51, vec![third.as_str()]), (52, vec![])] {
        let edit = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
        let PublishedPostWrite::Current { post } =
            view.store_published_post_change(&edit, &file_edit(version, "confirmed", &files))?
        else {
            panic!("Expected the confirmed edit");
        };
        let expected = json!({ "fileIds": files });
        assert_eq!(attachment_ids(&post), expected);
        drop(view);
        view = AccountHistory::open(path.path(), &alice)?;
        assert_eq!(attachment_ids(&view.read_post(REPLY)?.unwrap()), expected);
        assert_eq!(view.read_draft(CHANNEL, Some(ROOT))?, draft);
    }

    let held = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    let mut observer = AccountHistory::open(path.path(), &alice)?;
    apply(
        &mut observer,
        CHANNEL,
        &[file_edit(54, "newer", &[&second])],
    )?;
    let PublishedPostWrite::Current { post } =
        view.store_published_post_change(&held, &file_edit(53, "older", &[&first]))?
    else {
        panic!("Expected the stored winner");
    };
    assert_eq!(post.message, "newer");
    assert_eq!(attachment_ids(&post), json!({ "fileIds": [&second] }));

    let held = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    apply(
        &mut observer,
        CHANNEL,
        &[file_edit(55, "observed", &[&first])],
    )?;
    let PublishedPostWrite::Current { post } =
        view.store_published_post_change(&held, &file_edit(55, "confirmation", &[&third]))?
    else {
        panic!("Expected the overlapping edit");
    };
    assert_eq!(post.message, "observed");
    assert!(post.attachments.is_none());

    apply(
        &mut observer,
        CHANNEL,
        &[file_edit(56, "known files", &[&second])],
    )?;
    let held = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    let PublishedPostWrite::Current { post } = view.store_published_post_change(
        &held,
        &save(REPLY, CHANNEL, Some(ROOT), 57, "omitted attachment data"),
    )?
    else {
        panic!("Expected a confirmed edit without attachment data");
    };
    assert_eq!(post.message, "omitted attachment data");
    assert!(post.attachments.is_none());
    drop(view);
    view = AccountHistory::open(path.path(), &alice)?;
    assert!(view.read_post(REPLY)?.unwrap().attachments.is_none());

    let held = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    apply(&mut observer, CHANNEL, &[remove(REPLY)])?;
    assert_eq!(
        view.store_published_post_change(&held, &file_edit(58, "late", &[&third]))?,
        PublishedPostWrite::Unavailable
    );
    assert!(view.read_post(REPLY)?.is_none());
    assert_eq!(view.read_draft(CHANNEL, Some(ROOT))?, draft);
    Ok(())
}

#[test]
fn confirmed_own_edit_returns_the_stored_winner_or_respects_deletion() -> Result<(), HistoryError> {
    use crate::history::{PostEventWrite, PublishedPostWrite};

    let root = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let mut writer = AccountHistory::open(root.path(), &alice)?;
    let mut events = AccountHistory::open(root.path(), &alice)?;
    apply(
        &mut events,
        CHANNEL,
        &[
            save(ROOT, CHANNEL, None, 50, "root"),
            save(REPLY, CHANNEL, Some(ROOT), 50, "cached"),
            save(OTHER, CHANNEL, None, 50, "unrelated"),
        ],
    )?;
    let mut version = 51;
    for equal in [false, true] {
        let edit = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
        for _ in 0..2 {
            apply(
                &mut events,
                CHANNEL,
                &[save(REPLY, CHANNEL, Some(ROOT), version, "other client")],
            )?;
        }
        let PublishedPostWrite::Current { post } = writer.store_published_post_change(
            &edit,
            &save(
                REPLY,
                CHANNEL,
                Some(ROOT),
                if equal { version } else { version - 1 },
                "late acknowledgement",
            ),
        )?
        else {
            panic!("Expected the already stored version");
        };
        assert_eq!(post.update_at, version);
        assert_eq!(post.message, "other client");
        version += 1;
    }

    let edit = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    apply(&mut events, CHANNEL, &[remove(OTHER)])?;
    assert!(
        matches!(writer.store_published_post_change(&edit, &save(REPLY, CHANNEL, Some(ROOT), version, "valid after unrelated removal"))?, PublishedPostWrite::Current { post } if post.message == "valid after unrelated removal")
    );
    for update_at in [version - 1, version] {
        let event = events.begin_channel_load(CHANNEL)?;
        let result = events.apply_channel_events(
            event,
            vec![save(
                REPLY,
                CHANNEL,
                Some(ROOT),
                update_at,
                "stale event body",
            )],
            vec![],
            &[],
        )?;
        assert!(matches!(result, PostEventWrite::Applied { changes, .. }
            if matches!(changes.as_slice(), [PostChange::Save(post)]
                if post.message == "valid after unrelated removal" && post.update_at == version)));
    }
    assert_eq!(
        events.read_post(REPLY)?.unwrap().message,
        "valid after unrelated removal"
    );
    let edit = writer.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    apply(&mut events, CHANNEL, &[remove(ROOT)])?;
    assert_eq!(
        writer.store_published_post_change(
            &edit,
            &save(REPLY, CHANNEL, Some(ROOT), version + 1, "must not return")
        )?,
        PublishedPostWrite::Unavailable
    );
    assert!(events.read_post(REPLY)?.is_none());
    Ok(())
}

#[test]
fn known_cutoff_requires_a_visible_root_or_a_confirmed_flat_reply() -> Result<(), HistoryError> {
    use crate::history::{ChannelHistoryPage, PublishedPostWrite, WindowSource};

    let root = tempfile::tempdir().unwrap();
    let mut view = AccountHistory::open(root.path(), &account(URL, ALICE))?;
    let mut page = ChannelHistoryPage {
        channel_id: CHANNEL.into(),
        collapsed_threads: false,
        source: WindowSource::Latest,
        order: vec![],
        changes: vec![],
        prev_post_id: None,
        older_end_unverified: false,
        next_post_id: None,
        first_inaccessible_post_time: Some(50),
    };
    let baseline = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_window(baseline, &page)?;
    let reply_at = |version, message| {
        let PostChange::Save(mut reply) = save(REPLY, CHANNEL, Some(ROOT), version, message) else {
            unreachable!()
        };
        reply.create_at = 80;
        PostChange::Save(reply)
    };
    let edit = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    assert_eq!(
        view.store_published_post_change(&edit, &reply_at(81, "unverified reply"))?,
        PublishedPostWrite::Unavailable
    );
    assert!(view.read_post(REPLY)?.is_none());
    page.order.push(REPLY.into());
    page.changes.push(reply_at(81, "flat reply"));
    let flat = view.begin_channel_load(CHANNEL)?;
    view.apply_channel_window(flat, &page)?;
    let edit = view.begin_published_post_change(own_target(REPLY, Some(ROOT)))?;
    assert!(
        matches!(view.store_published_post_change(&edit, &reply_at(82, "confirmed flat edit"))?, PublishedPostWrite::Current { post } if post.message == "confirmed flat edit")
    );
    assert!(view.read_post(ROOT)?.is_none());
    Ok(())
}

#[test]
fn own_post_ticket_preserves_cutoff_membership_and_login_scope() -> Result<(), HistoryError> {
    use crate::history::{ChannelHistoryPage, PublishedPostWrite, WindowSource};

    let root = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let team = "t".repeat(26);
    let mut writer = AccountHistory::open(root.path(), &alice)?;
    let mut observer = AccountHistory::open(root.path(), &alice)?;
    apply(
        &mut observer,
        CHANNEL,
        &[save(ROOT, CHANNEL, None, 50, "cached")],
    )?;
    observer.write(|tx| {
        tx.execute_batch(
            "WITH RECURSIVE channels(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM channels WHERE n<256)
             INSERT INTO history_access(channel_id,thread_id,cutoff,observation)
             SELECT printf('%026d',n),'',99,1 FROM channels;
             ANALYZE;",
        )?;
        let plan: String = tx.query_row(
            &format!("EXPLAIN QUERY PLAN {}", crate::history::posts::KNOWN_CUTOFF),
            [CHANNEL],
            |row| row.get(3),
        )?;
        assert!(plan.contains("history_access USING PRIMARY KEY"), "{plan}");
        println!("SQLite own-edit cutoff lookup: {plan}");
        Ok(())
    })?;

    let edit = writer.begin_published_post_change(own_target(ROOT, None))?;
    let cutoff = observer.begin_channel_load(CHANNEL)?;
    observer.apply_channel_window(
        cutoff,
        &ChannelHistoryPage {
            channel_id: CHANNEL.into(),
            collapsed_threads: false,
            source: WindowSource::Latest,
            order: vec![],
            changes: vec![],
            prev_post_id: None,
            older_end_unverified: false,
            next_post_id: None,
            first_inaccessible_post_time: Some(50),
        },
    )?;
    assert_eq!(
        writer
            .store_published_post_change(&edit, &save(ROOT, CHANNEL, None, 51, "outside cutoff"))?,
        PublishedPostWrite::Unavailable
    );
    assert!(observer.read_post(ROOT)?.is_none());
    observer.read(|tx| {
        let raw: String = tx.query_row(
            "SELECT message FROM history_post WHERE id=?1",
            [ROOT],
            |r| r.get(0),
        )?;
        assert_eq!(raw, "cached");
        Ok(())
    })?;

    observer.write(|tx| {
        tx.execute(
            "INSERT INTO channel_membership_change(channel_id,team_id) VALUES(?1,?2)",
            params![CHANNEL, team],
        )
    })?;
    let edit = writer.begin_published_post_change(own_target(ROOT, None))?;
    let departure = observer
        .begin_channel_membership_update(&team, CHANNEL)?
        .unwrap();
    assert!(observer.finish_channel_membership_update(&departure, false)?);
    let return_to_channel = observer
        .begin_channel_membership_update(&team, CHANNEL)?
        .unwrap();
    assert!(observer.finish_channel_membership_update(&return_to_channel, true)?);
    assert_eq!(
        writer
            .store_published_post_change(&edit, &save(ROOT, CHANNEL, None, 52, "retired access"))?,
        PublishedPostWrite::Unavailable
    );
    assert!(observer.read_post(ROOT)?.is_none());

    let empty = writer.begin_published_post_change(own_target(UNSEEN, None))?;
    let departure = observer
        .begin_channel_membership_update(&team, CHANNEL)?
        .unwrap();
    assert!(observer.finish_channel_membership_update(&departure, false)?);
    let rejoin = observer
        .begin_channel_membership_update(&team, CHANNEL)?
        .unwrap();
    assert!(observer.finish_channel_membership_update(&rejoin, true)?);
    assert_eq!(
        writer.store_published_post_change(
            &empty,
            &save(UNSEEN, CHANNEL, None, 53, "during empty history")
        )?,
        PublishedPostWrite::Unavailable
    );
    assert!(observer.read_post(UNSEEN)?.is_none());

    let edit = writer.begin_published_post_change(own_target(ROOT, None))?;
    let mut database = HistoryDatabase::open(root.path(), URL)?;
    database.new_login(&alice)?;
    let mut current = AccountHistory::open(root.path(), &alice)?;
    let replacement = save(ROOT, CHANNEL, None, 53, "other entrance");
    assert_eq!(
        writer.store_published_post_change(&edit, &replacement),
        Err(HistoryError::StaleOwner)
    );
    assert!(current.read_post(ROOT)?.is_none());
    let mut foreign = own_target(ROOT, None);
    foreign.user_id = BOB.into();
    assert!(matches!(
        current.begin_published_post_change(foreign),
        Err(HistoryError::InvalidPost)
    ));
    Ok(())
}

#[test]
fn moderator_uses_the_exact_signed_link_target_without_a_cached_page() -> Result<(), HistoryError> {
    use crate::history::{CachedPostRead, PublishedPostTarget, PublishedPostWrite};

    let root = tempfile::tempdir().unwrap();
    let bob = account(URL, BOB);
    // Exercise the additive migration with real cached history.
    let mut previous =
        HistoryDatabase::open_with(root.path(), URL, &crate::history::schema::MIGRATIONS[..85])?;
    let owner = previous.restore(&bob)?;
    previous.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             VALUES(?1,?2,?3,50,51,0,'','Kept during upgrade','',0)",
            [OTHER, CHANNEL, ALICE],
        )?;
        Ok(())
    })?;
    let mut moderator = AccountHistory::open(root.path(), &bob)?;
    assert_eq!(
        moderator.read_post(OTHER)?.unwrap().message,
        "Kept during upgrade"
    );
    assert_eq!(
        previous.read(&owner, |_| Ok(())),
        Err(HistoryError::UnsupportedSchema)
    );

    for (id, parent) in [
        (ROOT, None),
        (REPLY, Some(ROOT)),
        (UNSEEN, None),
        (PEER, Some(ROOT)),
    ] {
        let target = || PublishedPostTarget {
            id: id.into(),
            channel_id: CHANNEL.into(),
            user_id: ALICE.into(),
            root_id: parent.map(str::to_owned),
        };
        assert!(matches!(
            moderator.begin_published_post_change(target()),
            Err(HistoryError::InvalidPost)
        ));
        let ticket = moderator.begin_cached_post_observation(id.into())?;
        let point = serde_json::from_value(serde_json::json!({
            "channelId": CHANNEL, "userId": ALICE, "rootId": parent,
            "createAt": 50, "updateAt": 51
        }))
        .unwrap();
        assert_eq!(
            moderator.observe_cached_post(ticket, point)?,
            CachedPostRead::Uncached
        );
        assert!(moderator.read_post(id)?.is_none());
        for wrong in [
            PublishedPostTarget {
                user_id: PEER.into(),
                ..target()
            },
            PublishedPostTarget {
                root_id: Some(OTHER.into()),
                ..target()
            },
            PublishedPostTarget {
                channel_id: PEER.into(),
                ..target()
            },
        ] {
            assert!(matches!(
                moderator.begin_published_post_change(wrong),
                Err(HistoryError::InvalidPost)
            ));
        }
        match id {
            ROOT => {
                apply(&mut moderator, CHANNEL, &[remove(OTHER)])?;
                let edit = moderator.begin_published_post_change(target())?;
                apply(
                    &mut moderator,
                    CHANNEL,
                    &[remove("tttttttttttttttttttttttttt")],
                )?;
                assert!(matches!(
                    moderator.store_published_post_change(&edit, &save(id, CHANNEL, parent, 52, "link edit"))?,
                    PublishedPostWrite::Current { post } if post.user_id == ALICE && post.message == "link edit"
                ));
            }
            REPLY => {
                let deletion = moderator.begin_published_post_change(target())?;
                assert!(matches!(
                    moderator.store_published_post_change(&deletion, &remove(id))?,
                    PublishedPostWrite::Removed { .. }
                ));
                assert!(matches!(
                    moderator.begin_published_post_change(target()),
                    Err(HistoryError::InvalidPost)
                ));
            }
            PEER => {
                let edit = moderator.begin_published_post_change(target())?;
                apply(&mut moderator, CHANNEL, &[remove(ROOT)])?;
                assert_eq!(
                    moderator.store_published_post_change(
                        &edit,
                        &save(id, CHANNEL, parent, 55, "late reply edit")
                    )?,
                    PublishedPostWrite::Unavailable
                );
                assert!(moderator.read_post(id)?.is_none());

                assert!(matches!(
                    moderator.begin_published_post_change(target()),
                    Err(HistoryError::InvalidPost)
                ));
            }
            _ => {
                let denial = moderator.begin_cached_post_observation(id.into())?;
                assert!(matches!(
                    moderator.archive_cached_post(denial)?,
                    CachedPostRead::Archived { .. }
                ));
                assert!(matches!(
                    moderator.begin_published_post_change(target()),
                    Err(HistoryError::InvalidPost)
                ));
            }
        }
    }
    Ok(())
}

#[test]
fn signed_root_allows_a_point_only_reply_edit_inside_the_history_limit() -> Result<(), HistoryError>
{
    use crate::history::{CachedPostRead, PublishedPostTarget, PublishedPostWrite};

    let root = tempfile::tempdir().unwrap();
    let bob = account(URL, BOB);
    let mut moderator = AccountHistory::open(root.path(), &bob)?;
    moderator.write(|tx| {
        let observation = crate::history::posts::reserve_observation(tx)?;
        tx.execute(
            "INSERT INTO history_access(channel_id,thread_id,cutoff,observation) VALUES(?1,'',100,?2)",
            params![CHANNEL, observation],
        )?;
        Ok(())
    })?;
    let observe = |history: &mut AccountHistory,
                   id: &str,
                   parent: Option<&str>,
                   created: i64,
                   version: i64| {
        let ticket = history.begin_cached_post_observation(id.into())?;
        let point = serde_json::from_value(serde_json::json!({
            "channelId": CHANNEL, "userId": ALICE, "rootId": parent,
            "createAt": created, "updateAt": version
        }))
        .unwrap();
        assert_eq!(
            history.observe_cached_post(ticket, point)?,
            CachedPostRead::Uncached
        );
        Ok::<(), HistoryError>(())
    };
    observe(&mut moderator, ROOT, None, 150, 150)?;
    observe(&mut moderator, REPLY, Some(ROOT), 200, 200)?;
    observe(&mut moderator, PEER, Some(ROOT), 201, 201)?;

    let target = |id: &str| PublishedPostTarget {
        id: id.into(),
        channel_id: CHANNEL.into(),
        user_id: ALICE.into(),
        root_id: Some(ROOT.into()),
    };
    let confirmed = |id: &str, created, version| {
        let PostChange::Save(mut post) =
            save(id, CHANNEL, Some(ROOT), version, "Edited by moderator")
        else {
            unreachable!()
        };
        post.create_at = created;
        PostChange::Save(post)
    };
    assert!(moderator.read_post(ROOT)?.is_none());
    let edit = moderator.begin_published_post_change(target(REPLY))?;
    assert!(matches!(
        moderator.store_published_post_change(&edit, &confirmed(REPLY, 200, 202))?,
        PublishedPostWrite::Current { post } if post.update_at == 202
    ));
    assert!(moderator.read_post(ROOT)?.is_none());

    let delayed = moderator.begin_published_post_change(target(PEER))?;
    observe(&mut moderator, PEER, Some(ROOT), 201, 204)?;
    assert_eq!(
        moderator.store_published_post_change(&delayed, &confirmed(PEER, 201, 203))?,
        PublishedPostWrite::Unavailable
    );
    assert!(moderator.read_post(PEER)?.is_none());
    Ok(())
}

#[test]
fn a_delayed_moderation_receipt_preserves_newer_versions_of_a_cached_post()
-> Result<(), HistoryError> {
    use crate::history::{CachedPostRead, PublishedPostTarget, PublishedPostWrite};

    let root = tempfile::tempdir().unwrap();
    let mut moderator = AccountHistory::open(root.path(), &account(URL, BOB))?;
    let change = |version, message| {
        let PostChange::Save(mut post) = save(ROOT, CHANNEL, None, version, message) else {
            unreachable!()
        };
        post.create_at = 200;
        PostChange::Save(post)
    };
    apply(&mut moderator, CHANNEL, &[change(201, "before editing")])?;
    let target = || PublishedPostTarget {
        id: ROOT.into(),
        channel_id: CHANNEL.into(),
        user_id: ALICE.into(),
        root_id: None,
    };
    let delayed = moderator.begin_published_post_change(target())?;
    let also_delayed = moderator.begin_published_post_change(target())?;
    let point = moderator.begin_cached_post_observation(ROOT.into())?;
    let current = serde_json::from_value(serde_json::json!({
        "channelId": CHANNEL, "userId": ALICE, "createAt": 200, "updateAt": 203
    }))
    .unwrap();
    assert!(matches!(
        moderator.observe_cached_post(point, current)?,
        CachedPostRead::Cached { .. }
    ));
    let receipt = change(202, "outdated receipt");
    assert_eq!(
        moderator.store_published_post_change(&delayed, &receipt)?,
        PublishedPostWrite::Unavailable
    );
    apply(&mut moderator, CHANNEL, &[change(203, "newest edit")])?;
    assert!(matches!(
        moderator.store_published_post_change(&also_delayed, &receipt)?,
        PublishedPostWrite::Current { post } if post.update_at == 203 && post.message == "newest edit"
    ));
    assert_eq!(moderator.read_post(ROOT)?.unwrap().message, "newest edit");
    Ok(())
}

fn check_plans(view: &mut AccountHistory) -> Result<(), HistoryError> {
    view.write(|tx| {
        tx.execute("WITH RECURSIVE seq(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM seq WHERE n<2047)
            INSERT INTO history_post(id, channel_id, user_id, root_id, create_at, update_at, edit_at, type, message, hashtags, is_pinned)
            SELECT printf('%026d',n), ?1, ?2, CASE WHEN n%8>0 THEN printf('%026d', n-n%8) END,
            10, 10, 0, '', 'sample', '', 0 FROM seq", params![CHANNEL, ALICE])?;
        // A live installation can have no planner statistics when background pages arrive.
        // Check the lookup of the target table itself: DELETE also lists foreign-key checks.
        for analyzed in [false, true] {
            if analyzed {
                tx.execute_batch("ANALYZE")?;
            }
            for (sql, required) in [(REMOVE, "PRIMARY KEY (id=?)"), (REPLIES_TO_REMOVE, "root_id=?")] {
                let mut statement = tx.prepare(&format!("EXPLAIN QUERY PLAN {sql}"))?;
                let lookup: String = statement.query_row([CHANNEL, ROOT], |row| row.get(3))?;
                assert!(lookup.starts_with("SEARCH history_post USING ") && lookup.contains(required), "analyzed={analyzed}: {lookup}");
            }
        }
        let mut read = tx.prepare(&format!("EXPLAIN QUERY PLAN {READ}"))?;
        let lookup: String = read.query_row([ROOT], |r| r.get(3))?;
        assert!(lookup.contains("USING PRIMARY KEY"), "{lookup}");
        #[cfg(test)]
        println!("SQLite history post lookup: {lookup}");
        Ok(())
    })
}

pub(crate) fn round_trip(root: &Path) -> Result<(), HistoryError> {
    let root = root.join("channel-post-records");
    let alice = account(URL, ALICE);
    let mut first = AccountHistory::open(&root, &alice)?;
    let changes = fixture();
    apply(&mut first, CHANNEL, &changes)?;
    drop(first);
    let mut first = AccountHistory::open(&root, &alice)?;
    for change in &changes {
        if let PostChange::Save(expected) = change {
            let mut stored = first.read_post(&expected.id)?.unwrap();
            assert_eq!(
                stored.thread_summary_observation.take().is_some(),
                expected.root_id.is_none()
            );
            assert_eq!(
                stored.card_revision.take().is_some(),
                expected.cards.is_some()
            );
            assert_eq!(&stored, expected.as_ref());
        }
    }
    apply(&mut first, CHANNEL, &[])?;
    for version in [109, 110] {
        apply(
            &mut first,
            CHANNEL,
            &[save(ROOT, CHANNEL, None, version, "older or equal")],
        )?;
    }
    assert_eq!(first.read_post(ROOT)?.unwrap().update_at, 110);
    assert!(first.read_post(ROOT)?.unwrap().message_source.is_some());
    apply(
        &mut first,
        CHANNEL,
        &[save(ROOT, CHANNEL, None, 111, "edited")],
    )?;
    let edited = first.read_post(ROOT)?.unwrap();
    assert_eq!(edited.message, "edited");
    assert_eq!(edited.message_source, None);
    assert_eq!(edited.from_webhook, Some(true));

    let mut second = AccountHistory::open(&root, &alice)?;
    let earlier = first.begin_channel_load(CHANNEL)?;
    let peer = first.begin_channel_load(PEER)?;
    apply(&mut second, CHANNEL, &[remove(UNSEEN)])?;
    assert_eq!(
        first.apply_channel_page(earlier, &[save(UNSEEN, CHANNEL, None, 50, "obsolete")])?,
        PageWrite::Superseded
    );
    assert_eq!(first.read_post(UNSEEN)?, None);
    assert_eq!(
        first.apply_channel_page(peer, &[save(OTHER, PEER, None, 50, "other channel")])?,
        PageWrite::Applied
    );

    let earlier = first.begin_channel_load(CHANNEL)?;
    apply(&mut second, CHANNEL, &[remove(REPLY)])?;
    assert_eq!(
        first.apply_channel_page(earlier, &changes)?,
        PageWrite::Superseded
    );
    assert_eq!(first.read_post(REPLY)?, None);
    assert_eq!(first.read_post(ROOT)?.unwrap().message, "edited");
    apply(
        &mut second,
        CHANNEL,
        &[
            remove(ROOT),
            save(REPLY, CHANNEL, Some(ROOT), 120, "same page"),
        ],
    )?;
    assert_eq!(first.read_post(ROOT)?, None);
    assert_eq!(first.read_post(REPLY)?, None);
    assert!(first.read_post(OTHER)?.is_some());

    let still_current = first.begin_channel_load(CHANNEL)?;
    let invalid = second.begin_channel_load(CHANNEL)?;
    assert_eq!(
        second.apply_channel_page(
            invalid,
            &[
                save(ROOT, CHANNEL, None, 123, "must roll back"),
                save(OTHER, CHANNEL, None, 124, "wrong channel for existing ID"),
            ]
        ),
        Err(HistoryError::InvalidPost)
    );
    assert_eq!(first.read_post(ROOT)?, None);
    second.write(|tx| {
        tx.execute_batch(
            "CREATE TEMP TRIGGER reject_fixture BEFORE INSERT ON history_post
         WHEN NEW.message = 'reject' BEGIN SELECT RAISE(ABORT, 'fixture'); END",
        )
    })?;
    let failing = second.begin_channel_load(CHANNEL)?;
    assert_eq!(
        second.apply_channel_page(
            failing,
            &[
                remove(UNSEEN),
                save(ROOT, CHANNEL, None, 125, "must roll back"),
                save(REPLY, CHANNEL, Some(ROOT), 126, "reject"),
            ]
        ),
        Err(HistoryError::Storage)
    );
    assert_eq!(first.read_post(ROOT)?, None);
    assert_eq!(
        first.apply_channel_page(still_current, &[])?,
        PageWrite::Applied
    );
    check_plans(&mut first)?;

    let old = first.begin_channel_load(CHANNEL)?;
    second.database.new_login(&alice)?;
    let mut current = AccountHistory::open(&root, &alice)?;
    assert_eq!(
        current.apply_channel_page(old, &[]),
        Err(HistoryError::StaleOwner)
    );
    assert_eq!(first.read_post(OTHER), Err(HistoryError::StaleOwner));
    HistoryDatabase::purge_account(&root, &alice)?;
    let mut next = AccountHistory::open(&root, &account(URL, BOB))?;
    assert_eq!(next.read_post(OTHER)?, None);
    next.read(|tx| {
        let rows: (i64, i64) = tx.query_row("SELECT (SELECT count(*) FROM history_post), (SELECT count(*) FROM history_channel_deletion)", [], |r| Ok((r.get(0)?, r.get(1)?)))?;
        assert_eq!(rows, (0, 0));
        Ok(())
    })
}

#[cfg(test)]
#[test]
fn keeps_offline_posts_and_rejects_late_pages() {
    round_trip(tempfile::tempdir().unwrap().path()).unwrap();
}

#[cfg(test)]
#[test]
fn upgrades_populated_history_and_refreshes_only_confirmed_origin() -> Result<(), HistoryError> {
    use super::windows::{apply as apply_window, page};
    use crate::history::{
        WindowSource,
        schema::{MIGRATIONS, Migration},
    };

    let directory = tempfile::tempdir().unwrap();
    let root = directory.path();
    let alice = account(URL, ALICE);
    let prior = &MIGRATIONS[..28];
    let mut old = HistoryDatabase::open_with(root, URL, prior)?;
    let owner = old.restore(&alice)?;
    old.write(&owner, |tx| {
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned)
             VALUES (?1,?3,?4,150,150,0,'','legacy webhook','',0),
                    (?2,?3,?4,100,100,0,'','legacy regular','',0)",
            params![ROOT, OTHER, CHANNEL, ALICE],
        )?;
        tx.execute("INSERT INTO history_window(id,channel_id,collapsed,recent) VALUES(1,?1,0,1)", [CHANNEL])?;
        tx.execute("INSERT INTO history_window_post SELECT id,0,1,create_at,0 FROM history_post", [])?;
        tx.execute("INSERT INTO history_post_attachment(post_id,payload) VALUES(?1,'{\"fileIds\":[]}')", [OTHER])?;
        Ok(())
    })?;
    drop(old);

    let mut migrations: Vec<_> = prior
        .iter()
        .map(|m| Migration {
            statements: m.statements,
            objects: m.objects,
        })
        .collect();
    const INTERRUPTED: &[&str] = &[
        MIGRATIONS[28].statements[0],
        "CREATE INDEX interrupted ON missing(id)",
    ];
    migrations.push(Migration {
        statements: INTERRUPTED,
        objects: MIGRATIONS[28].objects,
    });
    assert!(matches!(
        HistoryDatabase::open_with(root, URL, &migrations),
        Err(HistoryError::Storage)
    ));
    let mut reopened = HistoryDatabase::open_with(root, URL, prior)?;
    reopened.read(&owner, |tx| {
        let count: u32 = tx.query_row("SELECT count(*) FROM history_post", [], |row| row.get(0))?;
        assert_eq!(count, 2);
        Ok(())
    })?;
    drop(reopened);

    let mut view = AccountHistory::open(root, &alice)?;
    let latest = view.read_latest_window(CHANNEL, false, 8)?.unwrap();
    let [webhook, regular] = &latest.posts[..] else {
        panic!("migrated two posts")
    };
    assert_eq!(webhook.id, ROOT);
    assert_eq!(regular.id, OTHER);
    for post in [webhook, regular] {
        assert_eq!(post.from_webhook, None);
        assert!(
            serde_json::to_value(post)
                .unwrap()
                .get("fromWebhook")
                .is_none()
        );
    }
    assert_eq!(
        serde_json::to_value(regular.attachments.as_ref().unwrap()).unwrap(),
        serde_json::json!({"fileIds": []})
    );
    view.read(|tx| {
        assert!(!tx.prepare("PRAGMA foreign_key_check")?.exists([])?);
        Ok(())
    })?;

    let observed = |id: &str, version: i64, from_webhook| {
        let PostChange::Save(mut post) = save(id, CHANNEL, None, version, "fresh text") else {
            unreachable!();
        };
        post.create_at = if id == ROOT { 150 } else { 100 };
        post.from_webhook = from_webhook;
        PostChange::Save(post)
    };
    let mut refreshed = page(WindowSource::Latest, &[(ROOT, 150), (OTHER, 100)]);
    refreshed.changes = vec![
        observed(ROOT, 150, Some(true)),
        observed(OTHER, 100, Some(false)),
    ];
    assert_eq!(apply_window(&mut view, &refreshed)?, PageWrite::Applied);
    drop(view);
    let mut view = AccountHistory::open(root, &alice)?;
    let around = view
        .read_window_around(CHANNEL, false, ROOT, 0, 1)?
        .unwrap();
    let [webhook, regular] = &around.posts[..] else {
        panic!("refreshed two posts")
    };
    assert_eq!(webhook.message, "legacy webhook");
    assert_eq!(webhook.from_webhook, Some(true));
    assert_eq!(regular.from_webhook, Some(false));

    let mut peer = AccountHistory::open(root, &alice)?;
    let late = peer.begin_channel_load(CHANNEL)?;
    apply(&mut view, CHANNEL, &[observed(ROOT, 152, None)])?;
    assert_eq!(view.read_post(ROOT)?.unwrap().from_webhook, Some(true));
    assert_eq!(
        peer.apply_channel_page(late, &[observed(ROOT, 151, Some(false))])?,
        PageWrite::Applied
    );
    apply(&mut view, CHANNEL, &[observed(ROOT, 152, Some(false))])?;
    assert_eq!(peer.read_post(ROOT)?.unwrap().from_webhook, Some(true));
    apply(&mut view, CHANNEL, &[observed(ROOT, 153, Some(false))])?;
    assert_eq!(peer.read_post(ROOT)?.unwrap().from_webhook, Some(false));

    let late = peer.begin_channel_load(CHANNEL)?;
    apply(&mut view, CHANNEL, &[remove(ROOT)])?;
    assert_eq!(
        peer.apply_channel_page(late, &refreshed.changes)?,
        PageWrite::Superseded
    );
    assert_eq!(view.read_post(ROOT)?, None);
    HistoryDatabase::purge_account(root, &alice)?;
    let mut bob = AccountHistory::open(root, &account(URL, BOB))?;
    assert!(bob.read_latest_window(CHANNEL, false, 8)?.is_none());
    assert_eq!(bob.read_post(OTHER)?, None);
    println!(
        "SQLite rejected the interrupted v29 migration, then kept v28 history and attachment positions, refreshed both origins, and rejected a late observation after deletion."
    );
    Ok(())
}

#[test]
fn webhook_author_backfills_on_equal_revision_and_clears_on_edit() -> Result<(), HistoryError> {
    use crate::history::{
        posts::{UserIcon, WebhookAuthor},
        schema::MIGRATIONS,
    };
    let root = tempfile::tempdir().unwrap();
    let alice = account(URL, ALICE);
    let prior = &MIGRATIONS[..105];
    let mut old = HistoryDatabase::open_with(root.path(), URL, prior)?;
    let owner = old.restore(&alice)?;
    old.write(&owner, |tx| {
        tx.execute("INSERT INTO deleted_emoji(emoji_id) VALUES (?1)", [OTHER])?;
        tx.execute(
            "INSERT INTO history_post(id,channel_id,user_id,create_at,update_at,edit_at,type,message,hashtags,is_pinned,from_webhook)
             VALUES (?1,?2,?3,50,51,51,'slack_attachment','cached','',0,1)",
            params![ROOT, CHANNEL, ALICE],
        )?;
        Ok(())
    })?;
    drop(old);
    let mut view = AccountHistory::open(root.path(), &alice)?;
    assert_eq!(view.read_post(ROOT)?.unwrap().webhook_author, None);
    let observed = |version, name: Option<&str>| {
        let PostChange::Save(mut post) = save(ROOT, CHANNEL, None, version, "remote") else {
            unreachable!()
        };
        post.from_webhook = Some(true);
        post.webhook_author = Some(WebhookAuthor {
            username: name.map(str::to_owned),
            user_icon: Some(UserIcon::Desktop),
        });
        PostChange::Save(post)
    };
    apply(&mut view, CHANNEL, &[observed(51, Some("controller"))])?;
    drop(view);
    assert_eq!(
        HistoryDatabase::open_with(root.path(), URL, prior).err(),
        Some(HistoryError::UnsupportedSchema)
    );
    let mut view = AccountHistory::open(root.path(), &alice)?;
    assert!(view.read(|tx| {
        tx.prepare("SELECT 1 FROM deleted_emoji WHERE emoji_id=?1")?
            .exists([OTHER])
    })?);
    let post = view.read_post(ROOT)?.unwrap();
    assert_eq!(post.user_id, ALICE);
    assert_eq!(post.message, "cached");
    let author = post.webhook_author.unwrap();
    assert_eq!(author.username.as_deref(), Some("controller"));
    assert_eq!(author.user_icon, Some(UserIcon::Desktop));
    apply(&mut view, CHANNEL, &[observed(52, None)])?;
    apply(&mut view, CHANNEL, &[observed(51, Some("late"))])?;
    assert_eq!(
        view.read_post(ROOT)?
            .unwrap()
            .webhook_author
            .unwrap()
            .username,
        None
    );
    let PostChange::Save(mut personal) = save(ROOT, CHANNEL, None, 53, "personal") else {
        unreachable!()
    };
    personal.from_webhook = Some(false);
    apply(&mut view, CHANNEL, &[PostChange::Save(personal)])?;
    assert_eq!(view.read_post(ROOT)?.unwrap().webhook_author, None);
    Ok(())
}
