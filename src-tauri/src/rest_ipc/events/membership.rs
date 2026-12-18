use crate::realtime::{ChannelMembershipEvent, MembershipChange};
use serde::Serialize;
use std::collections::VecDeque;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "change",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum OwnChannelMembership {
    Joined {
        channel_id: String,
        team_id: Option<String>,
    },
    Left {
        channel_id: String,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum ChannelAudienceChange {
    Membership {
        channel_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        own: Option<&'static str>,
        #[serde(skip_serializing_if = "Option::is_none")]
        departed_user_id: Option<String>,
    },
    TeamDeparture {
        team_id: String,
        own: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        departed_user_id: Option<String>,
    },
    ReadingPaused,
    ActiveMembersChanged,
    PolicyChanged {
        fresh_queue: bool,
    },
}

impl ChannelAudienceChange {
    pub(super) fn affects(&self, channel_id: &str, team_id: Option<&str>) -> bool {
        match self {
            Self::Membership {
                channel_id: changed,
                ..
            } => changed == channel_id,
            Self::TeamDeparture {
                team_id: changed, ..
            } => team_id == Some(changed.as_str()),
            Self::ReadingPaused | Self::ActiveMembersChanged | Self::PolicyChanged { .. } => true,
        }
    }
}

impl From<&ChannelMembershipEvent<'_>> for ChannelAudienceChange {
    fn from(membership: &ChannelMembershipEvent<'_>) -> Self {
        let own = membership.own.then_some(match membership.change {
            MembershipChange::Joined { .. } => "joined",
            MembershipChange::Left { .. } => "left",
        });
        Self::Membership {
            channel_id: membership.channel_id.to_owned(),
            own,
            departed_user_id: (!membership.own
                && matches!(membership.change, MembershipChange::Left { .. }))
            .then(|| membership.user_id.to_owned()),
        }
    }
}

#[derive(Default)]
pub(super) struct ActiveMembers(VecDeque<(String, bool)>);

impl ActiveMembers {
    pub(super) fn record(&mut self, id: &str, active: bool) -> bool {
        // The event has a current value, even for an ordinary profile edit.
        // The first observation may itself be an activation. Keep a bounded
        // set for repeat updates without sending user details to the window.
        let previous = self.0.iter().position(|(known, _)| known == id);
        let changed = if let Some(position) = previous {
            let (_, before) = self.0.remove(position).expect("known member");
            before != active
        } else {
            if self.0.len() == 128 {
                self.0.pop_front();
            }
            true
        };
        self.0.push_back((id.to_owned(), active));
        changed
    }

    pub(super) fn clear(&mut self) {
        self.0.clear();
    }
}

pub(super) fn own_membership(
    membership: ChannelMembershipEvent<'_>,
) -> Option<OwnChannelMembership> {
    membership.own.then(|| {
        let channel_id = membership.channel_id.to_owned();
        match membership.change {
            MembershipChange::Joined { team_id } => OwnChannelMembership::Joined {
                channel_id,
                team_id: team_id.map(str::to_owned),
            },
            MembershipChange::Left { .. } => OwnChannelMembership::Left { channel_id },
        }
    })
}

#[cfg(test)]
mod tests {
    use super::super::Notice;
    use super::*;
    use crate::{realtime::ServerEvent, sessions::Account};
    use serde_json::{Value, json};

    #[test]
    fn membership_identifies_only_departing_peers_for_profile_revalidation() {
        let user = "u".repeat(26);
        let peer = "p".repeat(26);
        let channel = "c".repeat(26);
        let team = "t".repeat(26);
        let account = Account::new("https://example.test", &user).unwrap();
        for (name, data, broadcast, expected) in [
            (
                "user_added",
                json!({"user_id":peer,"team_id":team}),
                json!({"channel_id":channel}),
                Some(json!({"kind":"channelAudienceChanged","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"channel_id": channel,"remover_id": peer}),
                json!({"user_id":user}),
                Some(json!({"kind":"ownChannelMembership","change":"left","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"channel_id": channel,"remover_id": user}),
                json!({"user_id":user}),
                Some(json!({"kind":"ownChannelMembership","change":"left","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"user_id": peer,"remover_id": peer}),
                json!({"channel_id":channel}),
                Some(json!({"kind":"channelAudienceChanged","channelId":channel})),
            ),
            (
                "user_removed",
                json!({"channel_id":channel,"remover_id":user}),
                json!({"user_id":peer}),
                None,
            ),
            (
                "user_added",
                json!({"user_id": user,"team_id": team}),
                json!({"channel_id":channel}),
                Some(
                    json!({"kind":"ownChannelMembership","change":"joined","channelId":channel,"teamId":team}),
                ),
            ),
            (
                "user_added",
                json!({"user_id": user,"team_id": ""}),
                json!({"channel_id":channel}),
                Some(
                    json!({"kind":"ownChannelMembership","change":"joined","channelId":channel,"teamId":Value::Null}),
                ),
            ),
        ] {
            let frame = ServerEvent {
                name: name.into(),
                data: data.as_object().unwrap().clone(),
                broadcast: broadcast.as_object().unwrap().clone(),
            };
            let projected = frame
                .channel_membership(&account)
                .unwrap()
                .map(|membership| {
                    let change =
                        serde_json::to_value(ChannelAudienceChange::from(&membership)).unwrap();
                    assert_eq!(change["kind"], "membership");
                    assert_eq!(change["channelId"], channel);
                    assert!(change.get("userId").is_none());
                    assert!(change.get("removerId").is_none());
                    assert_eq!(
                        change.get("departedUserId").and_then(Value::as_str),
                        (!membership.own && name == "user_removed").then_some(peer.as_str())
                    );
                    if let Some(own) = own_membership(membership) {
                        let notice =
                            serde_json::to_value(Notice::OwnChannelMembership(own)).unwrap();
                        assert_eq!(change["own"], notice["change"]);
                        notice
                    } else {
                        assert!(change.get("own").is_none());
                        json!({"kind":"channelAudienceChanged","channelId":change["channelId"]})
                    }
                });
            assert_eq!(projected, expected);
        }
    }

    #[test]
    fn active_member_updates_keep_transitions_and_coalesce_unchanged_profiles() {
        let mut members = ActiveMembers::default();
        let user = "p".repeat(26);
        assert!(members.record(&user, true));
        assert!(!members.record(&user, true));
        assert!(members.record(&user, false));
        assert!(!members.record(&user, false));
        assert!(members.record(&user, true));
        for n in 0..128 {
            assert!(members.record(&format!("{n:026}"), true));
        }
        assert_eq!(members.0.len(), 128);
        assert!(members.record(&user, true));
        assert!(!members.record(&user, true));
        members.clear();
        assert!(members.record(&user, true));
        assert_eq!(
            serde_json::to_value(ChannelAudienceChange::ActiveMembersChanged).unwrap(),
            json!({"kind":"activeMembersChanged"})
        );
    }
}
