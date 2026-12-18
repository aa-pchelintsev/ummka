use super::*;
use crate::{
    realtime::{EventConsumer, ServerEvent, check_blocked_typing},
    rest::RestConnection,
    sessions::fixture,
};
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

fn test_cursor() -> crate::realtime::EventCursor {
    let crate::realtime::IncomingFrame::Event { after, .. } = crate::realtime::read_frame(
        br#"{"event":"hello","seq":0,"broadcast":{},"data":{"connection_id":"cccccccccccccccccccccccccc"}}"#, None,
    ).unwrap() else { panic!("expected hello"); };
    after
}

#[tokio::test]
async fn recurring_server_notification_has_a_queue_identity_and_no_history_change() {
    let (sink, _, _) = fixture().await;
    let user = "u".repeat(26);
    let channel = "c".repeat(26);
    let post = "p".repeat(26);
    let frame = |recipient: &str, seq| {
        serde_json::to_vec(&json!({
        "event":"persistent_notification_triggered", "seq":seq,
        "broadcast":{"user_id":recipient,"channel_id":channel},
        "data":{"post":json!({"id":post,"channel_id":channel}).to_string(), "mentions":json!([user]).to_string()}
    })).unwrap()
    };
    let mut cursor = test_cursor();
    let project = |bytes: &[u8], cursor: &crate::realtime::EventCursor| {
        let crate::realtime::IncomingFrame::Event {
            event,
            continuity,
            after,
        } = crate::realtime::read_frame(bytes, Some(cursor)).unwrap()
        else {
            panic!("expected event")
        };
        (sink.project(event, continuity, &after).unwrap(), after)
    };
    for other in ["", &"x".repeat(26)] {
        assert!(project(&frame(other, 1), &cursor).0.is_none());
    }
    for seq in [1, 2] {
        let bytes = frame(&user, seq);
        let (Some(Address::PersistentNotification(change, id)), after) = project(&bytes, &cursor)
        else {
            panic!("expected a notification without a history mutation")
        };
        assert_eq!(change.post_id, post);
        assert_eq!(change.audience.unwrap().mentioned, Some(true));
        assert_eq!(id, format!("{}:{}", cursor.connection_id(), seq + 1));
        assert!(
            matches!(project(&bytes, &cursor).0, Some(Address::PersistentNotification(_, replay)) if replay == id)
        );
        cursor = after;
    }
}

async fn fixture() -> (WindowSink, TypingSlot, Arc<Mutex<Vec<Value>>>) {
    let user = "u".repeat(26);
    let url = "https://example.test";
    let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
    sessions
        .activate(url, &user, "fixture-token")
        .await
        .unwrap();
    let http = RestConnection::new(url)
        .unwrap()
        .for_account(&sessions, &user)
        .await
        .unwrap();
    let account = http.account().unwrap().clone();
    let owner = Arc::new(Session::new(http));
    let (switch, receiver) = EventActivity::new(true);
    let observer = String::from("fixture-observer");
    *owner.events.lock().unwrap() = WindowEvents {
        allowed: true,
        listener: Some(Listener {
            activity_position: None,
            receipts: None,
            id: observer.clone(),
            available: true,
            generation: 1,
            switch,
            receiver: Some(receiver),
            pending: None,
            connection_id: None,
            output: None,
        }),
        ..WindowEvents::default()
    };
    let packets = Arc::new(Mutex::new(Vec::new()));
    let records = packets.clone();
    let events = Channel::new(move |response| {
        records
            .lock()
            .unwrap()
            .push(response.deserialize().unwrap());
        Ok(())
    });
    let sink = WindowSink {
        live_activity: None,
        started: Instant::now(),
        account,
        sessions,
        owner,
        observer,
        events,
        active_members: Mutex::default(),
    };
    let typing = TypingSlot::default();
    sink.socket(Some(&typing));
    (sink, typing, packets)
}

fn frame(event: &str, data: Value, broadcast: Value) -> ServerEvent {
    ServerEvent {
        name: event.into(),
        data: data.as_object().unwrap().clone(),
        broadcast: broadcast.as_object().unwrap().clone(),
    }
}

#[tokio::test]
async fn projection_revokes_only_the_pending_write_for_its_audience() {
    for (event, affected) in [
        ("user_added", true),
        ("user_added", false),
        ("leave_team", true),
        ("leave_team", false),
    ] {
        let (sink, typing, packets) = fixture().await;
        let team = "t".repeat(26);
        let change = match event {
            "user_added" => frame(
                event,
                json!({"user_id":"p".repeat(26), "team_id":team}),
                json!({"channel_id":if affected { "c" } else { "d" }.repeat(26)}),
            ),
            _ => {
                let departing = if affected {
                    team.clone()
                } else {
                    "x".repeat(26)
                };
                frame(
                    event,
                    json!({"user_id":"p".repeat(26), "team_id":departing}),
                    json!({"team_id":departing}),
                )
            }
        };
        let socket = packets.lock().unwrap()[0]["socket"]
            .as_str()
            .unwrap()
            .to_owned();
        check_blocked_typing(
            &typing,
            || {
                sink.owner
                    .events
                    .lock()
                    .unwrap()
                    .typing_output(&socket)
                    .unwrap()
                    .offer(0, "c".repeat(26), Some(team), None)
                    .unwrap()
            },
            || {
                assert!(
                    sink.project(change, Continuity::FirstConnection, &test_cursor())
                        .unwrap()
                        .is_none()
                );
                let packets = packets.lock().unwrap();
                assert_eq!(packets[1]["kind"], "audience");
                assert_eq!(packets[1]["socket"], socket);
                assert_eq!(packets[1]["revision"], 1);
            },
            !affected,
        )
        .await;
    }
}

#[tokio::test]
async fn configuration_invalidates_a_blocked_typing_write_before_history_advances() {
    let (sink, typing, packets) = fixture().await;
    let socket = packets.lock().unwrap()[0]["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    let before_change = sink.owner.events.lock().unwrap().policy_generation();
    for (data, address) in [
        (json!({"config":"false"}), json!({})),
        (
            json!({"config":{"EnableUserTypingMessages":"false"}}),
            json!({"team_id":"t".repeat(26)}),
        ),
    ] {
        assert!(
            sink.project(
                frame("config_changed", data, address),
                Continuity::Continuing,
                &test_cursor()
            )
            .unwrap()
            .is_none()
        );
    }
    assert_eq!(
        sink.owner.events.lock().unwrap().policy_generation(),
        before_change
    );
    check_blocked_typing(
        &typing,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, None)
                .unwrap()
        },
        || {
            assert!(
                sink.project(
                    frame(
                        "config_changed",
                        json!({"config":{"EnableUserTypingMessages":"false"}}),
                        json!({"team_id":"","channel_id":"","user_id":""}),
                    ),
                    Continuity::Continuing,
                    &test_cursor(),
                )
                .unwrap()
                .is_none()
            );
        },
        false,
    )
    .await;
    {
        let observed = packets.lock().unwrap();
        assert_eq!(observed.len(), 2);
        assert_eq!(
            observed[1]["change"],
            json!({"kind":"policyChanged","freshQueue":false})
        );
        assert_eq!(observed[1]["policyGeneration"], before_change + 1);
    }
    sink.socket(None);
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let new_socket = {
        let packets = packets.lock().unwrap();
        let latest = packets.last().unwrap();
        assert_eq!(latest["policyGeneration"], before_change + 1);
        latest["socket"].as_str().unwrap().to_owned()
    };
    {
        let mut state = sink.owner.events.lock().unwrap();
        assert!(!state.confirm_policy(before_change, &EventRoute::SameInstallation));
        assert!(state.typing_output(&new_socket).is_none());
        let fresh = state.policy_generation();
        assert!(state.confirm_policy(fresh, &EventRoute::SameInstallation));
        assert!(state.typing_output(&socket).is_none());
    }
    check_blocked_typing(
        &replacement,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&new_socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, Some("r".repeat(26)))
                .unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn a_lost_queue_revokes_policy_before_the_replacement_socket_can_type() {
    let (sink, _, packets) = fixture().await;
    let generation = sink.owner.events.lock().unwrap().policy_generation();
    sink.socket(None);
    sink.fresh_queue().unwrap();
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let socket = {
        let packets = packets.lock().unwrap();
        assert_eq!(packets[packets.len() - 2]["change"]["freshQueue"], true);
        let packet = packets.last().unwrap();
        assert_eq!(packet["policyGeneration"], generation + 1);
        packet["socket"].as_str().unwrap().to_owned()
    };
    {
        let mut state = sink.owner.events.lock().unwrap();
        assert!(state.typing_output(&socket).is_none());
        assert!(!state.confirm_policy(generation, &EventRoute::SameInstallation));
        assert!(state.typing_output(&socket).is_none());
        assert!(state.confirm_policy(generation + 1, &EventRoute::SameInstallation));
    }
    check_blocked_typing(
        &replacement,
        || {
            sink.owner
                .events
                .lock()
                .unwrap()
                .typing_output(&socket)
                .unwrap()
                .offer(0, "c".repeat(26), None, Some("r".repeat(26)))
                .unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn typing_requires_the_projected_revision_on_the_current_socket() {
    let (sink, typing, packets) = fixture().await;
    let old_socket = packets.lock().unwrap()[0]["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    let change = frame(
        "user_added",
        json!({"user_id":"p".repeat(26),"team_id":"t".repeat(26)}),
        json!({"channel_id":"c".repeat(26)}),
    );
    sink.project(change, Continuity::FirstConnection, &test_cursor())
        .unwrap();
    check_blocked_typing(
        &typing,
        || {
            let mut state = sink.owner.events.lock().unwrap();
            let output = state.typing_output(&old_socket).unwrap();
            assert!(output.offer(0, "c".repeat(26), None, None).is_none());
            output.offer(1, "c".repeat(26), None, None).unwrap()
        },
        || {},
        true,
    )
    .await;
    let replacement = TypingSlot::default();
    sink.socket(Some(&replacement));
    let new_socket = packets.lock().unwrap().last().unwrap()["socket"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(old_socket, new_socket);
    check_blocked_typing(
        &replacement,
        || {
            let mut state = sink.owner.events.lock().unwrap();
            assert!(state.typing_output(&old_socket).is_none());
            let output = state.typing_output(&new_socket).unwrap();
            assert!(output.offer(1, "c".repeat(26), None, None).is_none());
            output.offer(0, "c".repeat(26), None, None).unwrap()
        },
        || {},
        true,
    )
    .await;
}

#[tokio::test]
async fn ordinary_team_departure_invalidates_audience_without_reconnecting() {
    let (sink, _, packets) = fixture().await;
    let team = "t".repeat(26);
    let leave = frame(
        "leave_team",
        json!({"user_id":"p".repeat(26), "team_id":team}),
        json!({"team_id":team}),
    );
    assert!(
        sink.project(leave, Continuity::FirstConnection, &test_cursor())
            .unwrap()
            .is_none()
    );
    let packets = packets.lock().unwrap();
    assert_eq!(packets.len(), 2, "no audience packet after leave_team");
    assert_eq!(packets[0]["socket"], packets[1]["socket"]);
    assert_eq!(packets[1]["change"]["teamId"], team);
}

#[tokio::test]
async fn conversion_projects_only_the_exact_channel_and_team() {
    let (sink, _, packets) = fixture().await;
    let channel = "c".repeat(26);
    let team = "t".repeat(26);
    let cursor = test_cursor();
    let progress_packets = packets.lock().unwrap().len();
    let mut addresses = Vec::new();
    for data in [
        json!({"channel_id": channel}),
        json!({"channel_id": channel,"channel_type":"P"}),
    ] {
        let event = frame(
            "channel_converted",
            data,
            json!({"team_id":team,"channel_id":"","user_id":""}),
        );
        addresses.push(
            sink.project(event, Continuity::Continuing, &cursor)
                .unwrap()
                .unwrap(),
        );
    }
    for (data, broadcast) in [
        (json!({}), json!({"team_id": team})),
        (json!({"channel_id": "invalid"}), json!({"team_id": team})),
        (json!({"channel_id": channel}), json!({"team_id":"invalid"})),
        (json!({"channel_id": channel}), json!({})),
        (
            json!({"channel_id": channel}),
            json!({"team_id": team, "channel_id": channel}),
        ),
        (
            json!({"channel_id": channel}),
            json!({"team_id": team, "user_id":"u".repeat(26)}),
        ),
    ] {
        let event = frame("channel_converted", data, broadcast);
        assert!(matches!(
            sink.project(event, Continuity::Continuing, &cursor),
            Err(EventConnectionError::Protocol(
                crate::realtime::StreamError::InvalidFrame
            ))
        ));
    }
    assert_eq!(packets.lock().unwrap().len(), progress_packets);
    let mut applying = std::pin::pin!(sink.apply(addresses));
    for index in 1..=2 {
        assert!(futures_util::poll!(&mut applying).is_pending());
        let packet = {
            let events = packets.lock().unwrap();
            assert_eq!(events.len(), progress_packets + index);
            events.last().unwrap().clone()
        };
        assert_eq!(packet["kind"], "notice");
        assert_eq!(
            packet["notice"],
            json!({
                "kind": "channelPrivacyChanged", "teamId": team, "channelId": channel,
            })
        );
        let mut events = sink.owner.events.lock().unwrap();
        let receipt = events
            .current(&sink.observer)
            .unwrap()
            .pending
            .take()
            .unwrap();
        assert_eq!(packet["receipt"], receipt.id);
        receipt.ack.send(()).unwrap();
    }
    assert_eq!(applying.await, Ok(()));
}

#[tokio::test]
async fn new_user_only_invalidates_missing_names_for_the_recipient() {
    let (sink, _, _) = fixture().await;
    let account = sink.account.user_id();
    let peer = "n".repeat(26);
    for (broadcast, expected) in [
        (json!({"user_id":""}), true),
        (json!({"user_id":account}), true),
        (json!({"user_id":peer}), false),
        (json!({"omit_users":{(account):true}}), false),
    ] {
        let event = frame("new_user", json!({"user_id":peer}), broadcast);
        let address = sink
            .project(event, Continuity::Continuing, &test_cursor())
            .unwrap();
        assert_eq!(
            matches!(address, Some(Address::DirectoryExpanded)),
            expected
        );
    }
    assert_eq!(
        serde_json::to_value(Notice::DirectoryExpanded).unwrap(),
        json!({"kind":"directoryExpanded"})
    );
}

#[tokio::test]
async fn directory_changes_only_reach_the_addressed_account_without_member_or_role_data() {
    let (sink, _, _) = fixture().await;
    let user = sink.account.user_id();
    let peer = "n".repeat(26);
    let channel = "c".repeat(26);
    let project = |name, data, broadcast| {
        sink.project(
            frame(name, data, broadcast),
            Continuity::Continuing,
            &test_cursor(),
        )
        .unwrap()
    };
    let role = json!({"user_id":user, "roles":"system_user"});
    assert!(matches!(
        project("user_role_updated", role.clone(), json!({"user_id":user})),
        Some(Address::DirectoryAccessChanged)
    ));
    assert!(project("user_role_updated", role, json!({"user_id":peer})).is_none());
    assert!(
        project(
            "user_role_updated",
            json!({"user_id":peer}),
            json!({"user_id":user})
        )
        .is_none()
    );
    let group = json!({"teammate_ids":json!([user,peer]).to_string()});
    let target = json!({"user_id":user,"channel_id":channel});
    assert!(matches!(
        project("group_added", group.clone(), target.clone()),
        Some(Address::DirectoryExpanded)
    ));
    assert!(
        project(
            "group_added",
            group,
            json!({"user_id":peer,"channel_id":channel})
        )
        .is_none()
    );
    assert!(project("group_added", json!({"teammate_ids":"[]"}), target).is_none());
    assert!(matches!(
        project(
            "direct_added",
            json!({"creator_id":peer,"teammate_id":user}),
            json!({"channel_id":channel})
        ),
        Some(Address::DirectoryExpanded)
    ));
    assert_eq!(
        serde_json::to_value(Notice::DirectoryAccessChanged).unwrap(),
        json!({"kind":"directoryAccessChanged"})
    );
}

#[tokio::test]
async fn team_grants_and_role_definitions_refresh_directory_permissions() {
    let (sink, _, _) = fixture().await;
    let user = sink.account.user_id();
    let peer = "n".repeat(26);
    let team = "t".repeat(26);
    let project = |name, data, broadcast| {
        sink.project(
            frame(name, data, broadcast),
            Continuity::Continuing,
            &test_cursor(),
        )
        .unwrap()
    };
    let member = |id: &str| json!({"member":json!({"team_id":team,"user_id":id,"roles":"team_user"}).to_string()});
    assert!(matches!(
        project("memberrole_updated", member(user), json!({"user_id":user})),
        Some(Address::DirectoryAccessChanged)
    ));
    assert!(project("memberrole_updated", member(user), json!({"user_id":peer})).is_none());
    assert!(project("memberrole_updated", member(&peer), json!({"user_id":user})).is_none());
    assert!(
        project(
            "memberrole_updated",
            json!({"member":"bad"}),
            json!({"user_id":user})
        )
        .is_none()
    );
    let role = json!({"role":json!({"id":"r".repeat(26),"permissions":[]}).to_string()});
    for target in [json!({}), json!({"team_id":team})] {
        assert!(matches!(
            project("role_updated", role.clone(), target),
            Some(Address::DirectoryAccessChanged)
        ));
    }
    assert!(project("role_updated", role, json!({"user_id":peer})).is_none());
    assert!(matches!(
        project(
            "added_to_team",
            json!({"team_id":team,"user_id":user}),
            json!({"user_id":user})
        ),
        Some(Address::DirectoryAccessChanged)
    ));
    assert!(
        project(
            "added_to_team",
            json!({"team_id":team,"user_id":peer}),
            json!({"user_id":user})
        )
        .is_none()
    );
}

#[tokio::test]
async fn bulk_guest_deactivation_invalidates_and_resets_remembered_activity() {
    let (sink, _, packets) = fixture().await;
    let observed_active = || {
        frame(
            "user_updated",
            json!({"user":{"id":"p".repeat(26),"delete_at":0}}),
            json!({"user_id":"","channel_id":"","team_id":""}),
        )
    };
    for event in [
        observed_active(),
        observed_active(),
        frame(
            "guests_deactivated",
            json!({}),
            json!({"user_id":"","channel_id":"","team_id":"","omit_users":null}),
        ),
        observed_active(),
    ] {
        let profile = event.name == "user_updated";
        let address = sink
            .project(event, Continuity::Continuing, &test_cursor())
            .unwrap();
        assert_eq!(matches!(address, Some(Address::ProfileChanged(_))), profile);
        assert_eq!(
            matches!(address, Some(Address::DirectoryAccessChanged)),
            !profile
        );
    }
    let packets = packets.lock().unwrap();
    assert_eq!(
        packets.len(),
        4,
        "activity update, bulk event and reactivation"
    );
    for (revision, packet) in packets[1..].iter().enumerate() {
        assert_eq!(packet["socket"], packets[0]["socket"]);
        assert_eq!(packet["revision"], revision + 1);
        assert_eq!(packet["change"], json!({"kind":"activeMembersChanged"}));
    }
}

#[tokio::test]
async fn signed_typing_and_created_posts_keep_the_acknowledged_order() {
    let (sink, _, packets) = fixture().await;
    let channel = "c".repeat(26);
    let user = "a".repeat(26);
    let first_root = "r".repeat(26);
    let other_root = "b".repeat(26);
    let post = "p".repeat(26);
    let account = sink.account.user_id();
    let typing = |author: &str, root: &str, recipient: &str| {
        frame(
            "typing",
            json!({"user_id":author,"parent_id":root}),
            json!({"channel_id":channel,"user_id":recipient,"omit_users":{(author):true}}),
        )
    };
    let posted = frame(
        "posted",
        json!({"post":json!({"id":post,"root_id":first_root,"channel_id":channel,"user_id":user}).to_string()}),
        json!({"channel_id":channel}),
    );
    let addresses: Vec<_> = [
        typing(&user, "", ""),
        typing(account, "invalid own root", ""),
        typing(&user, "invalid foreign root", "x".repeat(26).as_str()),
        typing(&user, &first_root, account),
        typing(&user, "invalid parent", ""),
        posted,
        typing(&user, &other_root, ""),
    ]
    .into_iter()
    .filter_map(|event| {
        sink.project(event, Continuity::Continuing, &test_cursor())
            .unwrap()
    })
    .collect();
    assert_eq!(
        packets.lock().unwrap().len(),
        1,
        "plain history readers only receive ordered posts"
    );
    let mut applying = std::pin::pin!(sink.apply(addresses));
    for (index, mut notice) in [
        json!({"kind":"typing","channelId":channel,"userId":user,"rootId":null}),
        json!({"kind":"typing","channelId":channel,"userId":user,"rootId":first_root}),
        json!({"kind":"posts", "changes":[{"kind":"created","channelId":channel,"postId":post,"rootId":first_root,"authorId":user,"notification":{"image":false,"otherFile":false},"audience":{"mentioned":false,"following":false}}]}),
        json!({"kind":"typing","channelId":channel,"userId":user,"rootId":other_root}),
    ]
    .into_iter()
    .enumerate()
    {
        assert!(futures_util::poll!(&mut applying).is_pending());
        let packet = {
            let events = packets.lock().unwrap();
            assert_eq!(events.len(), index + 2, "one pending receipt at a time");
            events.last().unwrap().clone()
        };
        assert_eq!(packet["kind"], "notice");
        assert_eq!(packet["generation"], 1);
        if notice["kind"] == "typing" {
            let age = packet["notice"]["ageMs"].as_u64().expect("monotonic age");
            if index != 0 {
                assert!(age >= 50, "decoded during the previous receipt: {age} ms");
            }
            let decoded = packet["notice"]["decodedOffsetMs"].as_u64().unwrap();
            assert!(u128::from(decoded) <= sink.started.elapsed().as_millis());
            notice["decodedOffsetMs"] = json!(decoded);
            notice["ageMs"] = json!(age);
        }
        assert_eq!(packet["notice"], notice);
        if index == 0 {
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
            assert!(futures_util::poll!(&mut applying).is_pending());
            assert_eq!(packets.lock().unwrap().len(), 2);
        }
        let receipt = sink.owner.events.lock().unwrap().current(&sink.observer).unwrap().pending.take().unwrap();
        assert_eq!(packet["receipt"], receipt.id);
        assert!(receipt.valid);
        receipt.ack.send(()).unwrap();
    }
    assert_eq!(applying.await, Ok(()));

    for malformed in [
        typing("bad author", "", ""),
        typing(&user, "bad root", ""),
        typing(&user, "", "bad recipient"),
        frame(
            "typing",
            json!({"user_id":user,"parent_id":""}),
            json!({"channel_id":"bad channel"}),
        ),
    ] {
        assert!(
            sink.project(malformed, Continuity::Continuing, &test_cursor())
                .unwrap()
                .is_none()
        );
    }
    assert_eq!(packets.lock().unwrap().len(), 5);
}

#[tokio::test]
async fn disabling_a_replay_before_pong_retires_the_published_reader() {
    let (sink, _, packets) = fixture().await;
    sink.socket(None);
    packets.lock().unwrap().clear();
    sink.connection_id(Some("resumed-queue"));
    {
        let mut state = sink.owner.events.lock().unwrap();
        assert!(state.confirm_policy(0, &EventRoute::Unsupported));
        assert!(state.listener.as_ref().unwrap().connection_id.is_none());
    }
    // Dropping ActiveConsumer retires the reader; replay had no typing slot.
    sink.connection_id(None);
    let status: Vec<_> = packets
        .lock()
        .unwrap()
        .iter()
        .map(|p| p["active"].as_bool())
        .collect();
    assert_eq!(status, vec![Some(true), Some(false)]);
}

fn next_cursor(cursor: &crate::realtime::EventCursor) -> crate::realtime::EventCursor {
    let frame = serde_json::to_vec(&json!({
        "event": "ignored", "seq": cursor.next_sequence(), "broadcast": {}, "data": {}
    }))
    .unwrap();
    let crate::realtime::IncomingFrame::Event { after, .. } =
        crate::realtime::read_frame(&frame, Some(cursor)).unwrap()
    else {
        panic!("expected event");
    };
    after
}

#[tokio::test]
async fn live_projection_keeps_history_and_follow_addresses_for_ordered_application() {
    let (mut sink, _, packets) = fixture().await;
    sink.live_activity = Some(ActivityMode::Workspace);
    packets.lock().unwrap().clear();
    let channel = "c".repeat(26);
    let root = "r".repeat(26);
    let post = "p".repeat(26);
    let user = "u".repeat(26);
    let mut cursor = test_cursor();
    let mut project = |event| {
        cursor = next_cursor(&cursor);
        sink.project(event, Continuity::Continuing, &cursor)
            .unwrap()
    };
    let changed = |name: &str| {
        frame(
            name,
            json!({"post":json!({"id":post,"channel_id":channel,"root_id":root}).to_string()}),
            json!({"channel_id":channel}),
        )
    };
    for name in ["posted", "post_edited", "post_deleted"] {
        assert!(matches!(project(changed(name)), Some(Address::Post(_))));
    }
    let follow = |user: &str| {
        frame(
            "thread_follow_changed",
            json!({"thread_id":root,"state":false}),
            json!({"user_id":user}),
        )
    };
    assert!(matches!(
        project(follow(&user)),
        Some(Address::FollowedThreadsChanged(_))
    ));
    assert!(project(follow(&"x".repeat(26))).is_none());
    assert_eq!(
        *packets.lock().unwrap(),
        vec![
            json!({"kind":"activity","generation":1,"notice":{"kind":"postActivity","channelIds":[channel],"deletedReply":false,"post":{"kind":"created","channelId":channel,"postId":post,"rootId":root}}}),
            json!({"kind":"activity","generation":1,"notice":{"kind":"postActivity","channelIds":[],"deletedReply":true,"post":{"kind":"deleted","channelId":channel,"postId":post,"rootId":root}}}),
            json!({"kind":"activity","generation":1,"notice":{"kind":"followedThreadsChanged","change":"following","threadId":root,"following":false}}),
        ]
    );
}

#[tokio::test]
async fn immediate_post_addresses_identify_own_posts_webhooks_and_the_subject_of_a_join() {
    let (mut sink, _, packets) = fixture().await;
    sink.live_activity = Some(ActivityMode::Workspace);
    let account = "u".repeat(26);
    let peer = "x".repeat(26);
    let channel = "c".repeat(26);
    let mut cursor = test_cursor();
    for (author, post_type, props, expected) in [
        (&peer, "", json!({}), None),
        (
            &account,
            "",
            json!({"addedUserId":42}),
            Some((true, false, false)),
        ),
        (
            &account,
            "",
            json!({"from_webhook":"true"}),
            Some((true, true, false)),
        ),
        (
            &peer,
            "system_add_to_channel",
            json!({"addedUserId":peer}),
            Some((false, false, false)),
        ),
        (
            &peer,
            "system_add_to_channel",
            json!({"addedUserId":account,"from_webhook":true}),
            Some((false, false, true)),
        ),
    ] {
        let post = json!({"id":"p".repeat(26),"channel_id":channel,"user_id":author,"type":post_type,"props":props});
        let change = frame(
            "posted",
            json!({"post":post.to_string()}),
            json!({"channel_id":channel}),
        );
        cursor = next_cursor(&cursor);
        assert!(matches!(
            sink.project(change, Continuity::Continuing, &cursor)
                .unwrap(),
            Some(Address::Post(_))
        ));
        let packets = packets.lock().unwrap();
        let notice = &packets.last().unwrap()["notice"]["post"];
        assert_eq!(
            notice.get("visit").cloned(),
            expected.map(|(own, from_webhook, added_self)| json!({
                "own":own, "type":post_type, "fromWebhook":from_webhook, "addedSelf":added_self
            }))
        );
    }
}

#[tokio::test]
async fn personal_channel_marks_reach_both_readers_before_ordered_reconciliation() {
    let user = "u".repeat(26);
    let channel = "c".repeat(26);
    let post = "p".repeat(26);
    for mode in [ActivityMode::ChannelVisits, ActivityMode::Workspace] {
        let (mut sink, _, packets) = fixture().await;
        sink.live_activity = Some(mode);
        packets.lock().unwrap().clear();
        let unread = |recipient: &str| {
            frame(
                "post_unread",
                json!({"post_id":post,"last_viewed_at":100,"msg_count":5,"msg_count_root":5,"mention_count":1,"mention_count_root":1,"urgent_mention_count":0}),
                json!({"user_id":recipient,"channel_id":channel}),
            )
        };
        let views = frame(
            "multiple_channels_viewed",
            json!({"channel_times":{(channel.clone()):101}}),
            json!({"user_id":user}),
        );
        let threads = frame(
            "thread_read_changed",
            json!({"timestamp":102}),
            json!({"user_id":user,"channel_id":channel}),
        );
        let mut cursor = test_cursor();
        let mut project = |event| {
            cursor = next_cursor(&cursor);
            sink.project(event, Continuity::Continuing, &cursor)
                .unwrap()
        };
        assert!(project(unread(&"x".repeat(26))).is_none());
        for event in [unread(&user), views] {
            let Some(Address::Read(change)) = project(event) else {
                panic!("missing ordered read")
            };
            let mut expected = serde_json::to_value(change).unwrap();
            expected["kind"] = json!("channelReadIntent");
            assert_eq!(
                packets.lock().unwrap().last().unwrap(),
                &json!({"kind":"activity","generation":1,"notice":expected})
            );
        }
        assert!(matches!(
            project(threads),
            Some(Address::Read(OwnReadChange::ChannelThreads { .. }))
        ));
        assert_eq!(packets.lock().unwrap().len(), 2);
        let deletion = frame(
            "post_deleted",
            json!({"post":json!({"id":post,"channel_id":channel,"root_id":""}).to_string()}),
            json!({"channel_id":channel}),
        );
        assert!(matches!(project(deletion), Some(Address::Post(_))));
        let events = packets.lock().unwrap();
        assert_eq!(
            events[2]["notice"],
            json!({"kind":"postActivity","channelIds":[],"deletedReply":false,"post":{"kind":"deleted","channelId":channel,"postId":post,"rootId":null}})
        );
    }
}

#[tokio::test]
async fn replay_keeps_ordered_channel_history_without_rearming_its_early_visit() {
    for mode in [ActivityMode::ChannelVisits, ActivityMode::Workspace] {
        let (mut sink, _, packets) = fixture().await;
        sink.live_activity = Some(mode);
        packets.lock().unwrap().clear();
        let channel = "c".repeat(26);
        let frame = |id: &str| {
            frame(
                "posted",
                json!({"post":json!({"id":id,"channel_id":channel,"root_id":""}).to_string()}),
                json!({"channel_id":channel}),
            )
        };
        let first = test_cursor();
        let second = next_cursor(&first);
        let third = next_cursor(&second);
        for (post, cursor) in [
            ('a', &first),
            ('b', &second),
            ('a', &first),
            ('b', &second),
            ('c', &third),
        ] {
            let id = post.to_string().repeat(26);
            assert!(
                matches!(sink.project(frame(&id), Continuity::Continuing, cursor).unwrap(), Some(Address::Post(row)) if row.post_id == id)
            );
        }
        let posts: Vec<_> = packets
            .lock()
            .unwrap()
            .iter()
            .map(|p| p["notice"]["post"]["postId"].clone())
            .collect();
        assert_eq!(posts, ["a", "b", "c"].map(|id| json!(id.repeat(26))));
    }
}
