use super::{ServerEvent, is_mattermost_id};
use crate::post_reminder_target::valid_username;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;

#[derive(Serialize)]
#[serde(
    tag = "change",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PersonalPost {
    Deleted { post_id: String },
    Created(PersonalBody),
    Edited(PersonalBody),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonalBody {
    post_id: String,
    channel_id: String,
    root_id: Option<String>,
    user_id: Option<String>,
    username: Option<String>,
    at: u64,
    message: String,
    attachments: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    outside_mentions: Option<Box<OutsideMentions>>,
}

// UserSlice.Usernames sorts independently of UserSlice.IDs. The client must
// resolve names through profiles, never zip these two lists. The legacy
// user_ids field also contains people excluded by a channel's group policy.
#[derive(Deserialize, Serialize)]
#[serde(rename_all(serialize = "camelCase"))]
struct OutsideMentions {
    #[serde(rename(deserialize = "not_in_channel_user_ids"))]
    user_ids: Vec<String>,
    #[serde(rename(deserialize = "not_in_channel_usernames"))]
    usernames: Vec<String>,
    #[serde(rename(deserialize = "not_in_groups_usernames"))]
    restricted_usernames: Vec<String>,
    #[serde(rename(deserialize = "not_in_groups_user_ids"), skip_serializing)]
    restricted_ids: Vec<String>,
}

fn outside_mentions(post: &Value, account_user: &str) -> Option<Box<OutsideMentions>> {
    let props = &post["props"];
    let data = props.get("add_channel_member")?;
    if data["post_id"] != post["id"] || post["user_id"] != "" || props.get("from_webhook").is_some()
    {
        return None;
    }
    let members = OutsideMentions::deserialize(data).ok()?;
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    if members.user_ids.len() != members.usernames.len()
        || members.restricted_ids.len() != members.restricted_usernames.len()
        || (members.user_ids.is_empty() && members.restricted_ids.is_empty())
        || members
            .user_ids
            .iter()
            .chain(&members.restricted_ids)
            .any(|id| !is_mattermost_id(id) || id == account_user || !ids.insert(id))
        || members
            .usernames
            .iter()
            .chain(&members.restricted_usernames)
            .any(|name| !valid_username(name) || !names.insert(name))
    {
        return None;
    }
    Some(Box::new(members))
}

// Never forward arbitrary properties, integration URLs or plugin context.
// The account reader takes action cookies out of the wire payload before delivery.
fn strings(object: &Map<String, Value>, keys: &[&str]) -> Map<String, Value> {
    keys.iter()
        .filter_map(|&name| {
            let value = object.get(name)?.as_str()?;
            Some((name.to_owned(), Value::from(value)))
        })
        .collect()
}

fn personal_action(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let id = obj.get("id")?.as_str()?;
    if id.is_empty() {
        return None;
    }
    let mut action = strings(
        obj,
        &[
            "id",
            "name",
            "type",
            "style",
            "tooltip",
            "default_option",
            "data_source",
            "cookie",
        ],
    );
    if let Some(disabled) = obj.get("disabled").and_then(Value::as_bool) {
        action.insert("disabled".into(), disabled.into());
    }
    if let Some(options) = obj.get("options").and_then(Value::as_array) {
        let options = options
            .iter()
            .filter_map(|item| {
                Some(Value::Object(strings(
                    item.as_object()?,
                    &["text", "value"],
                )))
            })
            .collect();
        action.insert("options".into(), Value::Array(options));
    }
    Some(Value::Object(action))
}

fn visible_card(raw: &Value) -> Option<Value> {
    let obj = raw.as_object()?;
    let mut card = strings(
        obj,
        &[
            "fallback",
            "color",
            "pretext",
            "author_name",
            "author_link",
            "author_icon",
            "title",
            "title_link",
            "text",
            "image_url",
            "thumb_url",
            "footer",
            "footer_icon",
        ],
    );
    if let Some(fields) = obj.get("fields").and_then(Value::as_array) {
        let rows: Vec<_> = fields
            .iter()
            .filter_map(|row| {
                let row = row.as_object()?;
                let mut field = strings(row, &["title", "value"]);
                // cardFields stringifies numeric values just like public posts.
                if let Some(number) = row.get("value").filter(|value| value.is_number()) {
                    field.insert("value".to_owned(), number.clone());
                }
                if let Some(short) = row.get("short").and_then(Value::as_bool) {
                    field.insert("short".to_owned(), Value::from(short));
                }
                Some(Value::Object(field))
            })
            .collect();
        card.insert("fields".into(), Value::Array(rows));
    }
    if let Some(raw) = obj.get("actions").and_then(Value::as_array) {
        let actions: Vec<_> = raw.iter().filter_map(personal_action).collect();
        if !actions.is_empty() {
            card.insert("actions".into(), Value::Array(actions));
        }
    }
    Some(Value::Object(card))
}

impl ServerEvent {
    pub fn personal_post(&self, account_user: &str) -> Option<PersonalPost> {
        if !matches!(
            self.name.as_str(),
            "ephemeral_message" | "post_edited" | "post_deleted"
        ) || !self.addressed_to(account_user).ok()?
        {
            return None;
        }
        let post: Value = self.decode_object("post").ok()?;
        let id = post.get("id")?.as_str()?;
        let props = &post["props"];
        if post["type"] != "system_ephemeral"
            || !is_mattermost_id(id)
            || props["type"] == "reminder"
        {
            return None;
        }
        let channel = self.broadcast_address("channel_id").ok()?;
        if self.name == "post_deleted" {
            // DeleteEphemeralPost omits the original channel and thread.
            if !channel.is_empty()
                || post["user_id"] != account_user
                || !post.get("channel_id").is_none_or(|v| v == "")
                || post["delete_at"].as_u64()? == 0
            {
                return None;
            }
            return Some(PersonalPost::Deleted {
                post_id: id.to_owned(),
            });
        }
        if !is_mattermost_id(channel) || post["channel_id"] != channel {
            return None;
        }
        let root = match post.get("root_id") {
            None => "",
            Some(value) => value.as_str()?,
        };
        if !root.is_empty() && (!is_mattermost_id(root) || root == id) {
            return None;
        }
        let edited = self.name == "post_edited";
        let at = post[if edited { "update_at" } else { "create_at" }].as_u64()?;
        if !(1..=(1 << 53) - 1).contains(&at) {
            return None;
        }
        let username = (props["from_webhook"] == "true")
            .then(|| props["override_username"].as_str())
            .flatten()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned);
        let body = PersonalBody {
            post_id: id.to_owned(),
            channel_id: channel.to_owned(),
            root_id: (!root.is_empty()).then(|| root.to_owned()),
            user_id: post["user_id"]
                .as_str()
                .filter(|v| is_mattermost_id(v) && *v != account_user)
                .map(str::to_owned),
            username,
            outside_mentions: outside_mentions(&post, account_user),
            at,
            message: post["message"].as_str().unwrap_or_default().to_owned(),
            attachments: props["attachments"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(visible_card)
                .collect(),
        };
        Some(if edited {
            PersonalPost::Edited(body)
        } else {
            PersonalPost::Created(body)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rest_ipc::events::Notice;
    use serde_json::json;
    const USER: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
    const CHANNEL: &str = "cccccccccccccccccccccccccc";
    const POST: &str = "pppppppppppppppppppppppppp";
    const ROOT: &str = "rrrrrrrrrrrrrrrrrrrrrrrrrr";

    fn post() -> Value {
        json!({"channel_id":CHANNEL,"user_id":USER,"type":"system_ephemeral","id":POST,"create_at":10,"update_at":11,"root_id":ROOT,"message":"Only you", "props":{"attachments":[{"title":"Build","actions":[{"cookie":"private"}],"fields":[{"value":"Ready","short":true,"other":"private"},{"title":"Build number","value":42}],"integration":"private"}],"secret":"private"}})
    }

    fn frame(name: &str, body: &Value, channel: &str) -> ServerEvent {
        ServerEvent {
            name: name.to_owned(),
            data: Map::from_iter([("post".into(), Value::String(body.to_string()))]),
            broadcast: Map::from_iter([
                ("user_id".into(), Value::from(USER)),
                ("channel_id".into(), Value::from(channel)),
            ]),
        }
    }
    fn wire(event: &ServerEvent) -> Value {
        serde_json::to_value(Notice::PersonalPost(event.personal_post(USER).unwrap())).unwrap()
    }
    #[test]
    fn personal_actions_keep_only_control_data_and_the_opaque_command_cookie() {
        let mut p = post();
        p["props"]["attachments"][0]["actions"] = json!([{
            "id":"stage", "type":"select","name":"Stage","cookie":"opaque","disabled":false,
            "options":[{"text":"QA","value":"qa","extra":"private"}],
            "integration":{"url":"private","context":{"test":"private"}},"secret":"private"
        }]);
        let notice = wire(&frame("ephemeral_message", &p, CHANNEL));
        assert_eq!(
            notice["attachments"][0]["actions"],
            json!([{
                "id":"stage","type":"select","name":"Stage","cookie":"opaque","disabled":false,
                "options":[{"text":"QA","value":"qa"}]
            }])
        );
        assert!(!notice.to_string().contains("private"));
    }

    #[test]
    fn deliveries_are_account_local_and_not_history_changes() {
        for (name, change, at) in [
            ("ephemeral_message", "created", 10),
            ("post_edited", "edited", 11),
        ] {
            let event = frame(name, &post(), CHANNEL);
            assert!(event.personal_post(OTHER).is_none());
            assert!(event.channel_post_change(USER).unwrap().is_none());
            assert!(event.own_post_reminder_receipt(USER).is_none());
            assert_eq!(
                wire(&event),
                json!({"kind":"personalPost","change":change,"at":at,"postId":POST,"channelId":CHANNEL,"rootId":ROOT,"userId":null,"username":null,"message":"Only you","attachments":[{"title":"Build","fields":[{"value":"Ready","short":true},{"title":"Build number","value":42}]}]})
            );
            assert_eq!(wire(&event), wire(&frame(name, &post(), CHANNEL)));
        }
    }
    #[test]
    fn deletion_uses_the_recipient_and_id_without_a_channel() {
        let mut value = json!({"id":POST,"type":"system_ephemeral","user_id":USER,"delete_at":43});
        let event = frame("post_deleted", &value, "");
        assert_eq!(
            wire(&event),
            json!({"kind":"personalPost","change":"deleted","postId":POST})
        );
        assert!(event.channel_post_change(USER).unwrap().is_none());
        assert!(event.personal_post(OTHER).is_none());
        assert!(
            frame("post_deleted", &value, CHANNEL)
                .personal_post(USER)
                .is_none()
        );
        value["user_id"] = json!(OTHER);
        assert!(
            frame("post_deleted", &value, "")
                .personal_post(USER)
                .is_none()
        );
    }
    #[test]
    fn standalone_message_can_name_a_webhook_without_claiming_the_recipient_as_author() {
        let mut p = post();
        p["root_id"] = json!("");
        p["props"] = json!({"override_username":"Builder","from_webhook":"true"});
        let data = wire(&frame("ephemeral_message", &p, CHANNEL));
        assert_eq!(data["username"], "Builder");
        assert!(data["rootId"].is_null());
        assert!(data["userId"].is_null());
        p["props"]["from_webhook"] = json!("false");
        assert!(wire(&frame("ephemeral_message", &p, CHANNEL))["username"].is_null());
    }
    fn mention() -> Value {
        let mut p = post();
        p["user_id"] = json!("");
        p["props"] = json!({"add_channel_member": {
            "post_id": POST,
            "user_ids": [OTHER, CHANNEL, ROOT],
            "usernames": ["anna", "bob", "restricted"],
            "not_in_channel_user_ids": [OTHER, CHANNEL],
            "not_in_channel_usernames": ["anna", "bob"],
            "not_in_groups_user_ids": [ROOT],
            "not_in_groups_usernames": ["restricted"]
        }});
        p
    }

    #[test]
    fn only_eligible_ids_cross_the_bridge_without_assuming_username_order() {
        let mut p = mention();
        let event = frame("ephemeral_message", &p, CHANNEL);
        assert!(event.personal_post(OTHER).is_none());
        let data = wire(&event);
        assert_eq!(data["rootId"], ROOT);
        assert_eq!(
            data["outsideMentions"],
            json!({
                "userIds":[OTHER, CHANNEL], "usernames":["anna","bob"], "restrictedUsernames":["restricted"]
            })
        );
        p["root_id"] = json!("");
        let props = &mut p["props"]["add_channel_member"];
        props["not_in_channel_user_ids"] = json!([]);
        props["not_in_channel_usernames"] = json!([]);
        let data = wire(&frame("ephemeral_message", &p, CHANNEL));
        assert_eq!(data["outsideMentions"]["userIds"], json!([]));
        assert!(data["rootId"].is_null());
    }

    #[test]
    fn invalid_or_misattributed_invitations_leave_only_the_original_reply() {
        for (field, invalid) in [
            ("post_id", json!(ROOT)),
            ("not_in_channel_user_ids", json!([OTHER])),
            ("not_in_channel_user_ids", json!([OTHER, "invalid"])),
            ("not_in_channel_user_ids", json!([OTHER, USER])),
            ("not_in_channel_user_ids", json!([OTHER, OTHER])),
            ("not_in_channel_usernames", json!(["bob", "bob"])),
            ("not_in_channel_usernames", json!(["bob", "@anna"])),
            ("not_in_groups_usernames", json!(["bob"])),
            ("not_in_groups_user_ids", json!([OTHER])),
            ("not_in_groups_user_ids", Value::Null),
        ] {
            let mut p = mention();
            p["props"]["add_channel_member"][field] = invalid;
            let data = wire(&frame("ephemeral_message", &p, CHANNEL));
            assert!(data.get("outsideMentions").is_none(), "{field}");
            assert_eq!(data["message"], "Only you");
        }
        let mut p = mention();
        p["user_id"] = json!(OTHER);
        assert!(
            wire(&frame("ephemeral_message", &p, CHANNEL))
                .get("outsideMentions")
                .is_none()
        );
        p["user_id"] = json!("");
        p["props"]["from_webhook"] = json!("true");
        assert!(
            wire(&frame("ephemeral_message", &p, CHANNEL))
                .get("outsideMentions")
                .is_none()
        );
    }

    #[test]
    fn no_fallback_for_reminders_and_wrong_routes() {
        for (key, value) in [
            ("type", json!("")),
            ("channel_id", json!(OTHER)),
            ("props", json!({"type":"reminder"})),
            ("root_id", json!(POST)),
            ("root_id", json!("invalid")),
            ("create_at", json!(0)),
            ("id", json!("bad")),
        ] {
            let mut value_post = post();
            value_post[key] = value;
            assert!(
                frame("ephemeral_message", &value_post, CHANNEL)
                    .personal_post(USER)
                    .is_none(),
                "{key}"
            );
        }
        let mut value = post();
        value["type"] = json!("");
        let ordinary = frame("post_edited", &value, CHANNEL);
        assert!(ordinary.personal_post(USER).is_none());
        assert!(ordinary.channel_post_change(USER).unwrap().is_some());
    }
}
