use super::*;
use serde_json::json;

const ME: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const PEER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
const CHANNEL: &str = "cccccccccccccccccccccccccc";
const TEAM: &str = "tttttttttttttttttttttttttt";

fn frame(name: &str, data: Value, broadcast: Value) -> ServerEvent {
    ServerEvent {
        name: name.to_owned(),
        data: serde_json::from_value(data).unwrap(),
        broadcast: serde_json::from_value(broadcast).unwrap(),
    }
}
fn account() -> Account {
    Account::new("https://fixture.test/subpath", ME).unwrap()
}

#[test]
fn targeted_and_channel_wide_joins_identify_the_affected_member() {
    for (subject, recipient, team) in [
        (ME, ME, TEAM),
        (ME, "", TEAM),
        (PEER, "", TEAM),
        (ME, ME, ""),
    ] {
        let ev = frame(
            "user_added",
            json!({"user_id":subject,"team_id":team}),
            json!({"channel_id":CHANNEL,"user_id":recipient}),
        );
        assert_eq!(
            ev.channel_membership(&account()),
            Ok(Some(ChannelMembershipEvent {
                channel_id: CHANNEL,
                user_id: subject,
                own: subject == ME,
                change: MembershipChange::Joined {
                    team_id: (!team.is_empty()).then_some(team)
                }
            }))
        );
    }
}

#[test]
fn personal_removal_omits_the_subject_and_channel_removal_names_it() {
    for (data, address, subject, actor) in [
        (
            json!({"channel_id":CHANNEL,"remover_id":ME}),
            json!({"channel_id":"","user_id":ME}),
            ME,
            Some(ME),
        ),
        (
            json!({"channel_id":CHANNEL,"remover_id":PEER}),
            json!({"user_id":ME}),
            ME,
            Some(PEER),
        ),
        (
            json!({"user_id":PEER, "remover_id":""}),
            json!({"channel_id":CHANNEL}),
            PEER,
            None,
        ),
        (
            json!({"user_id":ME, "remover_id":PEER}),
            json!({"channel_id":CHANNEL}),
            ME,
            Some(PEER),
        ),
        (
            json!({"channel_id":CHANNEL, "user_id":ME}),
            json!({"channel_id":CHANNEL, "user_id":ME}),
            ME,
            None,
        ),
    ] {
        let ev = frame("user_removed", data, address);
        let expected = Some(ChannelMembershipEvent {
            channel_id: CHANNEL,
            user_id: subject,
            own: subject == ME,
            change: MembershipChange::Left { remover_id: actor },
        });
        assert_eq!(ev.channel_membership(&account()), Ok(expected));
        assert!(ev.channel_membership(&account()).unwrap().is_some());
    }
}

#[test]
fn unrelated_events_and_other_personal_recipients_have_no_effect() {
    for ev in [
        frame("posted", json!({}), json!({})),
        frame(
            "user_removed_from_team",
            json!({"channel_id":CHANNEL, "user_id":ME, "remover_id":PEER}),
            json!({"user_id":ME}),
        ),
        frame(
            "user_added",
            json!({"user_id":ME, "team_id":null}),
            json!({"user_id":PEER, "channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL}),
            json!({"user_id":PEER}),
        ),
        frame(
            "user_added",
            json!({"user_id":PEER,"team_id":TEAM}),
            json!({"user_id":PEER,"channel_id":CHANNEL}),
        ),
    ] {
        assert_eq!(ev.channel_membership(&account()), Ok(None));
    }
}

#[test]
fn malformed_or_contradictory_addresses_do_not_become_a_membership_change() {
    for ev in [
        frame(
            "user_added",
            json!({"user_id":PEER,"team_id":TEAM}),
            json!({"user_id":ME,"channel_id":CHANNEL}),
        ),
        frame(
            "user_added",
            json!({"user_id":ME}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_added",
            json!({"team_id":TEAM}),
            json!({"user_id":ME,"channel_id":CHANNEL}),
        ),
        frame(
            "user_added",
            json!({"user_id":ME,"team_id":0}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_added",
            json!({"user_id":ME,"team_id":TEAM,"channel_id":PEER}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL,"user_id":PEER}),
            json!({"user_id":ME}),
        ),
        frame("user_removed", json!({"channel_id":CHANNEL}), json!({})),
        frame(
            "user_removed",
            json!({"user_id":PEER}),
            json!({"channel_id":"bad"}),
        ),
        frame(
            "user_removed",
            json!({"user_id":PEER,"remover_id":[]}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL}),
            json!({"user_id":null}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL}),
            json!({"user_id":"short"}),
        ),
        frame(
            "user_removed",
            json!({"user_id":"short", "remover_id":ME}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"user_id":ME, "remover_id":null}),
            json!({"channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL}),
            json!({"channel_id":PEER, "user_id":ME}),
        ),
        frame(
            "user_removed",
            json!({"user_id":ME}),
            json!({"user_id":ME, "channel_id":CHANNEL}),
        ),
        frame(
            "user_removed",
            json!({"channel_id":CHANNEL, "user_id":ME}),
            json!({"user_id":""}),
        ),
        frame(
            "user_added",
            json!({"channel_id":CHANNEL, "user_id":ME, "team_id":TEAM}),
            json!({"user_id":ME}),
        ),
    ] {
        assert_eq!(
            ev.channel_membership(&account()),
            Err(StreamError::InvalidFrame)
        );
    }
}

#[test]
fn a_team_departure_must_match_its_team_or_personal_route() {
    for (subject, route_team, recipient, expected) in [
        (PEER, TEAM, "", Ok(Some((TEAM, PEER, false)))),
        (ME, "", ME, Ok(Some((TEAM, ME, true)))),
        (PEER, "", PEER, Ok(None)),
        (PEER, "", ME, Err(StreamError::InvalidFrame)),
        (PEER, CHANNEL, "", Err(StreamError::InvalidFrame)),
        (PEER, "", "", Err(StreamError::InvalidFrame)),
    ] {
        let event = frame(
            "leave_team",
            json!({"user_id":subject,"team_id":TEAM}),
            json!({"team_id":route_team,"user_id":recipient,"channel_id":""}),
        );
        assert_eq!(event.departed_team(&account()), expected);
    }
}
