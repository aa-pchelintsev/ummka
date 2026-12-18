use super::{EventConnectionError, ServerEvent, StreamError};
use crate::rest::is_mattermost_id;
use serde::Serialize;
use serde_json::{Map, Value};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileChange {
    user_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    last_picture_update: Option<i64>,
    #[serde(flatten)]
    status: Option<ProfileStatusChange>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileStatusChange {
    update_at: u64,
    custom_status: String,
}

pub(crate) struct UpdatedUser<'a> {
    pub(crate) id: &'a str,
    fields: &'a Map<String, Value>,
}

fn malformed() -> EventConnectionError {
    EventConnectionError::Protocol(StreamError::InvalidFrame)
}

impl ServerEvent {
    pub(crate) fn updated_user(
        &self,
        account_user: &str,
    ) -> Result<Option<UpdatedUser<'_>>, EventConnectionError> {
        if self.name != "user_updated" || !self.profile_recipient(account_user)? {
            return Ok(None);
        }

        let user = self
            .data
            .get("user")
            .and_then(Value::as_object)
            .ok_or_else(malformed)?;
        let id = user
            .get("id")
            .and_then(Value::as_str)
            .filter(|id| is_mattermost_id(id))
            .ok_or_else(malformed)?;
        Ok(Some(UpdatedUser { id, fields: user }))
    }

    pub(crate) fn directory_expanded(&self, user: &str) -> Result<bool, EventConnectionError> {
        let field = |key| self.data.get(key).and_then(Value::as_str);
        let matches = match self.name.as_str() {
            "new_user" => field("user_id").is_some_and(is_mattermost_id),
            "group_added" => {
                self.broadcast_address("user_id")? == user
                    && is_mattermost_id(self.broadcast_address("channel_id")?)
                    && field("teammate_ids")
                        .and_then(|ids| serde_json::from_str::<Vec<String>>(ids).ok())
                        .is_some_and(|ids| {
                            ids.iter().any(|id| id == user)
                                && ids.iter().all(|id| is_mattermost_id(id))
                        })
            }
            "direct_added" => {
                is_mattermost_id(self.broadcast_address("channel_id")?)
                    && [field("creator_id"), field("teammate_id")].contains(&Some(user))
            }
            _ => false,
        };
        Ok(matches && self.profile_recipient(user)?)
    }

    pub(crate) fn directory_access_changed(
        &self,
        user: &str,
    ) -> Result<bool, EventConnectionError> {
        let payload = |name| {
            self.data
                .get(name)
                .and_then(Value::as_str)
                .and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok())
        };
        let matches = match self.name.as_str() {
            "added_to_team" => {
                self.broadcast_address("user_id")? == user
                    && self.data.get("user_id").and_then(Value::as_str) == Some(user)
                    && self
                        .data
                        .get("team_id")
                        .and_then(Value::as_str)
                        .is_some_and(is_mattermost_id)
            }
            "user_role_updated" => {
                self.broadcast_address("user_id")? == user
                    && self.data.get("user_id").and_then(Value::as_str) == Some(user)
            }
            "memberrole_updated" => {
                self.broadcast_address("user_id")? == user
                    && payload("member").is_some_and(|member| {
                        member.get("user_id").and_then(Value::as_str) == Some(user)
                            && member
                                .get("team_id")
                                .and_then(Value::as_str)
                                .is_some_and(is_mattermost_id)
                    })
            }
            // A role definition can be broadcast globally or to its team or channel.
            "role_updated" => {
                self.broadcast_address("user_id")?.is_empty()
                    && payload("role").is_some_and(|role| {
                        role.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(is_mattermost_id)
                    })
            }
            _ => false,
        };
        Ok(matches && self.profile_recipient(user)?)
    }

    fn profile_recipient(&self, account_user: &str) -> Result<bool, EventConnectionError> {
        let recipient = self.broadcast_address("user_id")?;
        if !is_mattermost_id(account_user)
            || (!recipient.is_empty() && !is_mattermost_id(recipient))
        {
            return Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
        }
        Ok((recipient.is_empty() || recipient == account_user)
            && self
                .broadcast
                .get("omit_users")
                .and_then(|omitted| omitted.get(account_user))
                .and_then(Value::as_bool)
                != Some(true))
    }
}

impl UpdatedUser<'_> {
    pub(crate) fn active(&self) -> Result<Option<bool>, EventConnectionError> {
        let Some(value) = self.fields.get("delete_at") else {
            return Ok(None);
        };
        let deleted_at = value
            .as_i64()
            .filter(|value| (0..(1_i64 << 53)).contains(value))
            .ok_or_else(malformed)?;
        Ok(Some(deleted_at == 0))
    }

    pub(crate) fn change(&self) -> Result<ProfileChange, EventConnectionError> {
        Ok(ProfileChange {
            user_id: self.id.to_owned(),
            username: self
                .fields
                .get("username")
                .and_then(Value::as_str)
                .filter(|name| !name.is_empty() && name.len() <= 64)
                .map(str::to_owned),
            last_picture_update: self.picture_change()?,
            status: self.status_change(),
        })
    }

    fn status_change(&self) -> Option<ProfileStatusChange> {
        let custom_status = self.fields.get("props")?.get("customStatus")?.as_str()?;
        let update_at = self.fields.get("update_at")?.as_u64()?;
        if update_at >= (1_u64 << 53) {
            return None;
        }
        Some(ProfileStatusChange {
            update_at,
            custom_status: custom_status.to_owned(),
        })
    }

    fn picture_change(&self) -> Result<Option<i64>, EventConnectionError> {
        let Some(value) = self.fields.get("last_picture_update") else {
            return Ok(None);
        };
        let version = value
            .as_i64()
            .filter(|value| value.unsigned_abs() < (1_u64 << 53))
            .ok_or_else(malformed)?;
        Ok((version != 0).then_some(version))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ACCOUNT: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const PEER: &str = "pppppppppppppppppppppppppp";

    fn event(user: Value, broadcast: Value) -> ServerEvent {
        ServerEvent {
            name: "user_updated".into(),
            data: json!({ "user": user }).as_object().unwrap().clone(),
            broadcast: broadcast.as_object().unwrap().clone(),
        }
    }

    fn picture(event: &ServerEvent) -> Result<Option<i64>, EventConnectionError> {
        match event.updated_user(ACCOUNT)? {
            Some(user) => user.picture_change(),
            None => Ok(None),
        }
    }

    #[test]
    fn signed_user_updated_projects_only_the_picture_for_self_and_visible_peers() {
        for (id, recipient, version) in [(PEER, "", 13), (ACCOUNT, ACCOUNT, -14)] {
            let event = event(
                json!({ "id": id, "last_picture_update": version, "position": "private", "props": {} }),
                json!({ "user_id": recipient, "channel_id": "", "team_id": "", "omit_users": null }),
            );
            let changed = event
                .updated_user(ACCOUNT)
                .unwrap()
                .unwrap()
                .change()
                .unwrap();
            assert_eq!(
                serde_json::to_value(changed).unwrap(),
                json!({"userId":id,"lastPictureUpdate":version})
            );
        }
    }

    #[test]
    fn profile_changes_include_identity_picture_and_explicit_status_without_private_fields() {
        for status in [r#"{"emoji":"eye","text":"On duty"}"#, ""] {
            let event = event(
                json!({"id": PEER, "username":"vera","last_picture_update":12,"position":"private","update_at": 18, "props": {"customStatus": status, "private": "ignored"}}),
                json!({"user_id": ""}),
            );
            let update = event.updated_user(ACCOUNT).unwrap().unwrap();
            assert_eq!(
                serde_json::to_value(update.change().unwrap()).unwrap(),
                json!({"userId": PEER, "username":"vera","lastPictureUpdate":12,"updateAt": 18, "customStatus": status}),
            );
        }
        let unrelated = event(
            json!({"id": PEER, "update_at": 18, "props": {}}),
            json!({"user_id": ""}),
        );
        assert!(
            unrelated
                .updated_user(ACCOUNT)
                .unwrap()
                .unwrap()
                .status_change()
                .is_none()
        );
    }

    #[test]
    fn skips_another_recipient_and_omitted_viewers_before_parsing_the_user() {
        for broadcast in [
            json!({ "user_id": PEER }),
            json!({ "omit_users": { ACCOUNT: true } }),
        ] {
            assert_eq!(picture(&event(Value::Null, broadcast)).unwrap(), None);
        }
    }

    #[test]
    fn absent_or_zero_picture_is_ignored_while_invalid_data_remains_a_protocol_error() {
        for user in [
            json!({ "id": PEER }),
            json!({ "id": PEER, "last_picture_update": 0 }),
        ] {
            assert_eq!(picture(&event(user, json!({}))).unwrap(), None);
        }
        for user in [
            json!("user must be an object"),
            json!({ "id": "bad", "last_picture_update": 13 }),
            json!({ "id": PEER, "last_picture_update": "13" }),
            json!({ "id": PEER, "last_picture_update": 1_u64 << 53 }),
        ] {
            assert!(matches!(
                picture(&event(user, json!({}))),
                Err(EventConnectionError::Protocol(StreamError::InvalidFrame))
            ));
        }
    }

    #[test]
    fn signed_user_updated_reports_current_membership_activity_without_a_picture() {
        for (fields, status) in [
            (json!({ "id": PEER, "delete_at": 0 }), Some(true)),
            (json!({ "id": PEER, "delete_at": 1 }), Some(false)),
            (json!({ "id": PEER }), None),
        ] {
            let event = event(fields, json!({"channel_id":"","user_id":""}));
            let user = event.updated_user(ACCOUNT).unwrap().unwrap();
            assert_eq!(user.id, PEER);
            assert_eq!(user.active().unwrap(), status);
            assert!(user.picture_change().unwrap().is_none());
        }
        for value in [json!(-1), json!("0"), json!(null)] {
            let event = event(json!({ "id": PEER, "delete_at": value }), json!({}));
            assert!(matches!(
                event.updated_user(ACCOUNT).unwrap().unwrap().active(),
                Err(EventConnectionError::Protocol(StreamError::InvalidFrame))
            ));
        }
    }
}
