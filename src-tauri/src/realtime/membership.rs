use super::{ServerEvent, StreamError};
use crate::{rest::is_mattermost_id, sessions::Account};
use serde_json::{Map, Value};

/// Identities from the received event. A removal has no authoritative team or channel type.
#[derive(Debug, PartialEq, Eq)]
pub enum MembershipChange<'a> {
    Joined { team_id: Option<&'a str> },
    Left { remover_id: Option<&'a str> },
}

#[derive(Debug, PartialEq, Eq)]
pub struct ChannelMembershipEvent<'a> {
    pub channel_id: &'a str,
    pub user_id: &'a str,
    pub own: bool,
    pub change: MembershipChange<'a>,
}

fn optional_id<'a>(
    fields: &'a Map<String, Value>,
    key: &str,
) -> Result<Option<&'a str>, StreamError> {
    match fields.get(key) {
        None => Ok(None),
        Some(Value::String(s)) if s.is_empty() => Ok(None),
        Some(Value::String(s)) if is_mattermost_id(s) => Ok(Some(s)),
        _ => Err(StreamError::InvalidFrame),
    }
}

impl ServerEvent {
    pub(crate) fn converted_channel(&self) -> Result<Option<(&str, &str)>, StreamError> {
        if self.name != "channel_converted" {
            return Ok(None);
        }
        let team = optional_id(&self.broadcast, "team_id")?.ok_or(StreamError::InvalidFrame)?;
        let channel = optional_id(&self.data, "channel_id")?.ok_or(StreamError::InvalidFrame)?;
        if optional_id(&self.broadcast, "channel_id")?.is_some()
            || optional_id(&self.broadcast, "user_id")?.is_some()
        {
            return Err(StreamError::InvalidFrame);
        }
        Ok(Some((team, channel)))
    }

    pub(crate) fn archived_channel(&self, user: &str) -> Result<Option<String>, StreamError> {
        if self.name != "channel_deleted"
            || optional_id(&self.broadcast, "user_id")?.is_some_and(|id| id != user)
        {
            return Ok(None);
        }
        let id = optional_id(&self.data, "channel_id")?.ok_or(StreamError::InvalidFrame)?;
        let channel = optional_id(&self.broadcast, "channel_id")?;
        let team = optional_id(&self.broadcast, "team_id")?;
        if channel.is_some_and(|broadcast| broadcast != id) || (channel.is_none() && team.is_none())
        {
            return Err(StreamError::InvalidFrame);
        }
        Ok(Some(id.to_owned()))
    }

    pub(crate) fn updated_member_channel(&self, user: &str) -> Result<Option<String>, StreamError> {
        if self.name != "channel_member_updated"
            || optional_id(&self.broadcast, "user_id")? != Some(user)
        {
            return Ok(None);
        }
        let raw = self
            .data
            .get("channelMember")
            .and_then(Value::as_str)
            .ok_or(StreamError::InvalidFrame)?;
        let member: Map<String, Value> =
            serde_json::from_str(raw).map_err(|_| StreamError::InvalidFrame)?;
        if optional_id(&member, "user_id")? != Some(user) {
            return Ok(None);
        }
        optional_id(&member, "channel_id")?
            .map(|id| Some(id.to_owned()))
            .ok_or(StreamError::InvalidFrame)
    }

    pub(super) fn installation_broadcast(&self) -> Result<bool, StreamError> {
        Ok(optional_id(&self.broadcast, "user_id")?.is_none()
            && optional_id(&self.broadcast, "team_id")?.is_none()
            && optional_id(&self.broadcast, "channel_id")?.is_none())
    }

    pub(crate) fn guests_deactivated(&self) -> Result<bool, StreamError> {
        // Both supported servers publish one installation-wide notice.
        Ok(self.name == "guests_deactivated" && self.installation_broadcast()?)
    }

    pub(crate) fn departed_team(
        &self,
        account: &Account,
    ) -> Result<Option<(&str, &str, bool)>, StreamError> {
        if self.name != "leave_team" {
            return Ok(None);
        }
        let recipient = optional_id(&self.broadcast, "user_id")?;
        if recipient.is_some_and(|id| id != account.user_id()) {
            return Ok(None);
        }
        let team = optional_id(&self.data, "team_id")?.ok_or(StreamError::InvalidFrame)?;
        let subject = optional_id(&self.data, "user_id")?.ok_or(StreamError::InvalidFrame)?;
        let correctly_routed = match (recipient, optional_id(&self.broadcast, "team_id")?) {
            (Some(user), None) => user == subject,
            (None, Some(address)) => address == team,
            _ => false,
        };
        if !correctly_routed || optional_id(&self.broadcast, "channel_id")?.is_some() {
            return Err(StreamError::InvalidFrame);
        }
        Ok(Some((team, subject, recipient.is_some())))
    }

    /// Interpret only membership changes visible to this account. Reading never acknowledges them.
    pub fn channel_membership(
        &self,
        account: &Account,
    ) -> Result<Option<ChannelMembershipEvent<'_>>, StreamError> {
        if !matches!(self.name.as_str(), "user_added" | "user_removed") {
            return Ok(None);
        }
        let recipient = optional_id(&self.broadcast, "user_id")?;
        if recipient.is_some_and(|id| id != account.user_id()) {
            return Ok(None);
        }
        let addressed_channel = optional_id(&self.broadcast, "channel_id")?;
        let subject = optional_id(&self.data, "user_id")?;
        let data_channel = optional_id(&self.data, "channel_id")?;
        if recipient.zip(subject).is_some_and(|(a, b)| a != b)
            || addressed_channel
                .zip(data_channel)
                .is_some_and(|(a, b)| a != b)
        {
            return Err(StreamError::InvalidFrame);
        }

        let (channel_id, user_id, change) = if self.name == "user_added" {
            if !self.data.contains_key("team_id") {
                return Err(StreamError::InvalidFrame);
            }
            (
                addressed_channel.ok_or(StreamError::InvalidFrame)?,
                subject.ok_or(StreamError::InvalidFrame)?,
                MembershipChange::Joined {
                    team_id: optional_id(&self.data, "team_id")?,
                },
            )
        } else {
            // The departed member receives a personal copy. Other members receive a channel copy.
            let (channel, user) = match recipient {
                Some(target) => (data_channel.ok_or(StreamError::InvalidFrame)?, target),
                None => (
                    addressed_channel.ok_or(StreamError::InvalidFrame)?,
                    subject.ok_or(StreamError::InvalidFrame)?,
                ),
            };
            (
                channel,
                user,
                MembershipChange::Left {
                    remover_id: optional_id(&self.data, "remover_id")?,
                },
            )
        };
        Ok(Some(ChannelMembershipEvent {
            channel_id,
            user_id,
            own: user_id == account.user_id(),
            change,
        }))
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod notify_props_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn member_preferences_only_refresh_the_signed_recipient() {
        let user = "u".repeat(26);
        let channel = "c".repeat(26);
        let mut event = ServerEvent {
            name: "channel_member_updated".into(),
            data: Map::from_iter([(
                "channelMember".into(),
                Value::String(json!({"channel_id":channel,"user_id":user}).to_string()),
            )]),
            broadcast: Map::from_iter([("user_id".into(), Value::String(user.clone()))]),
        };
        assert_eq!(event.updated_member_channel(&user).unwrap(), Some(channel));
        assert_eq!(event.updated_member_channel(&"x".repeat(26)).unwrap(), None);
        event.data.clear();
        assert!(event.updated_member_channel(&user).is_err());
    }
}

#[cfg(test)]
mod archive_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn public_and_private_archives_refresh_the_committed_channel() {
        let c = "c".repeat(26);
        let t = "t".repeat(26);
        let u = "u".repeat(26);
        for broadcast in [json!({"team_id": t}), json!({"channel_id": c})] {
            let frame = ServerEvent {
                name: "channel_deleted".into(),
                data: json!({"channel_id":c,"delete_at":200})
                    .as_object()
                    .unwrap()
                    .clone(),
                broadcast: broadcast.as_object().unwrap().clone(),
            };
            assert_eq!(frame.archived_channel(&u).unwrap(), Some(c.clone()));
        }
    }
}
