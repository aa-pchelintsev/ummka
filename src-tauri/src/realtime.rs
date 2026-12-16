//! Decode a Mattermost message against the last event applied by this account.

mod account;
#[cfg(test)]
pub(crate) use account::tests::check_blocked_typing;
pub(crate) use account::{
    EventConsumer, NotificationReceipt, NotificationStatus, ReceiptWriter, TypingSlot,
};
mod activity;
pub(crate) use activity::run_groups;
pub use activity::{EventActivity, EventAvailability};
#[cfg(all(feature = "native-http-check", any(test, target_os = "android")))]
pub(crate) mod checks;
pub use account::AccountEvents;
mod connection;
mod route;
pub(crate) use route::{ClientEventAddress, EventRoute};
mod delivery;
mod draft_change;
mod membership;
mod post_change;
mod post_reaction;
pub(crate) use post_reaction::PostReactionAddress;
mod profile_picture;
pub(crate) use profile_picture::{ProfilePictureChange, ProfileStatusChange};
mod read_state;
pub use read_state::{FollowedThreadChange, OwnReadChange};
mod personal_post;
pub use personal_post::PersonalPost;
mod reminder_receipt;
mod scheduled_post_change;
mod typing;
pub use connection::{EventConnectionError, EventReader, EventSettings};
pub use draft_change::OwnDraftChange;
pub use membership::{ChannelMembershipEvent, MembershipChange};
pub(crate) use post_change::VisitPost;
pub use post_change::{ChannelPostChange, PostChangeKind};
pub use reminder_receipt::OwnPostReminderReceipt;
pub use scheduled_post_change::OwnScheduledPostChange;
pub(crate) use typing::ChannelTyping;
pub use typing::TypingEvent;

use crate::rest::is_mattermost_id;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};
use std::sync::Arc;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EventCursor {
    connection_id: Arc<str>,
    next_sequence: i64,
}

impl EventCursor {
    pub fn connection_id(&self) -> &str {
        &self.connection_id
    }

    pub fn next_sequence(&self) -> i64 {
        self.next_sequence
    }

    /// Track a projection that commits before the WebView acknowledges the frame.
    pub(crate) fn apply_once<E>(
        self,
        committed: &mut Option<Self>,
        apply: impl FnOnce() -> Result<(), E>,
    ) -> Result<(), E> {
        if committed.as_ref().is_some_and(|last| {
            last.connection_id == self.connection_id && last.next_sequence >= self.next_sequence
        }) {
            return Ok(());
        }
        apply()?;
        *committed = Some(self);
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Continuity {
    FirstConnection,
    Continuing,
    /// The previous server queue is gone. Synchronize account data with REST.
    ReplacedConnection,
}

pub struct ServerEvent {
    pub name: String,
    pub data: Map<String, Value>,
    pub broadcast: Map<String, Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum OwnChangeKind {
    Upserted,
    Deleted,
}

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "UPPERCASE")]
pub enum ReplyStatus {
    Ok,
    Fail,
}

impl ServerEvent {
    pub(crate) fn collapse_preference(
        &self,
        user: &str,
    ) -> Result<Option<bool>, EventConnectionError> {
        if self.name != "preference_changed" || !self.addressed_to(user)? {
            return Ok(None);
        }
        let preference: Value = self.decode_object("preference")?;
        if preference["user_id"] != user
            || preference["category"] != "display_settings"
            || preference["name"] != "collapse_previews"
        {
            return Ok(None);
        }
        Ok(match preference["value"].as_str() {
            Some("true") => Some(true),
            Some("false") => Some(false),
            _ => None,
        })
    }

    pub(crate) fn thread_mode_changed(&self, user: &str) -> Result<bool, EventConnectionError> {
        if !matches!(
            self.name.as_str(),
            "preferences_changed" | "preferences_deleted"
        ) || !self.addressed_to(user)?
        {
            return Ok(false);
        }
        let malformed = || EventConnectionError::Protocol(StreamError::InvalidFrame);
        let raw = self
            .data
            .get("preferences")
            .and_then(Value::as_str)
            .ok_or_else(malformed)?;
        let preferences: Vec<Value> = serde_json::from_str(raw).map_err(|_| malformed())?;
        Ok(preferences.iter().any(|pref| {
            pref["user_id"] == user
                && pref["category"] == "display_settings"
                && pref["name"] == "collapsed_reply_threads"
        }))
    }

    pub(crate) fn workspace_policy_changed(&self) -> Result<bool, StreamError> {
        Ok(self.name == "config_changed"
            && self.data.get("config").is_some_and(Value::is_object)
            && self.installation_broadcast()?)
    }

    fn decode_object<T: DeserializeOwned>(&self, key: &str) -> Result<T, EventConnectionError> {
        let malformed = || EventConnectionError::Protocol(StreamError::InvalidFrame);
        let text = self
            .data
            .get(key)
            .and_then(Value::as_str)
            .ok_or_else(malformed)?;
        // Serde also accepts positional arrays for structs. The server sends objects.
        if !text.trim_start().starts_with('{') {
            return Err(malformed());
        }
        serde_json::from_str(text).map_err(|_| malformed())
    }

    fn broadcast_address(&self, key: &str) -> Result<&str, EventConnectionError> {
        self.broadcast.get(key).map_or(Ok(""), |value| {
            value
                .as_str()
                .ok_or(EventConnectionError::Protocol(StreamError::InvalidFrame))
        })
    }

    fn addressed_to(&self, account_user: &str) -> Result<bool, EventConnectionError> {
        let recipient = self.broadcast_address("user_id")?;
        if !is_mattermost_id(account_user) || !is_mattermost_id(recipient) {
            return Err(EventConnectionError::Protocol(StreamError::InvalidFrame));
        }
        Ok(recipient == account_user)
    }
}

pub enum IncomingFrame {
    Reply {
        request_sequence: i64,
        status: ReplyStatus,
        pong: bool,
    },
    Event {
        event: ServerEvent,
        continuity: Continuity,
        /// Keep this only after applying the event and any required synchronization.
        after: EventCursor,
    },
}

impl IncomingFrame {
    pub fn confirms_ping(&self, sequence: i64) -> bool {
        matches!(self, Self::Reply { request_sequence, status: ReplyStatus::Ok, pong: true } if *request_sequence == sequence)
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum StreamError {
    InvalidFrame,
    MissingHello,
    InvalidConnectionId,
    SequenceMismatch { expected: i64, received: i64 },
    SequenceExhausted,
}

#[derive(Deserialize)]
struct WireFrame {
    event: Option<String>,
    seq: Option<i64>,
    data: Option<Map<String, Value>>,
    broadcast: Option<Map<String, Value>>,
    seq_reply: Option<i64>,
    status: Option<ReplyStatus>,
}

/// A reply never moves the cursor. An error leaves the caller's checkpoint intact.
pub fn read_frame(
    bytes: &[u8],
    applied: Option<&EventCursor>,
) -> Result<IncomingFrame, StreamError> {
    // Serde also supports positional arrays for structs. Mattermost sends named JSON objects.
    if bytes.iter().copied().find(|b| !b.is_ascii_whitespace()) != Some(b'{') {
        return Err(StreamError::InvalidFrame);
    }
    let wire: WireFrame = serde_json::from_slice(bytes).map_err(|_| StreamError::InvalidFrame)?;
    match (wire.event, wire.seq, wire.seq_reply, wire.status) {
        (None, None, Some(request_sequence), Some(status)) if request_sequence > 0 => {
            Ok(IncomingFrame::Reply {
                request_sequence,
                status,
                pong: wire
                    .data
                    .as_ref()
                    .and_then(|data| data.get("text"))
                    .and_then(Value::as_str)
                    == Some("pong"),
            })
        }
        (Some(name), Some(sequence), None, None) if !name.is_empty() && sequence >= 0 => {
            let event = ServerEvent {
                name,
                data: wire.data.ok_or(StreamError::InvalidFrame)?,
                broadcast: wire.broadcast.ok_or(StreamError::InvalidFrame)?,
            };
            sequence_event(event, sequence, applied)
        }
        _ => Err(StreamError::InvalidFrame),
    }
}

fn sequence_event(
    event: ServerEvent,
    sequence: i64,
    applied: Option<&EventCursor>,
) -> Result<IncomingFrame, StreamError> {
    let hello_id = if event.name == "hello" {
        let id = event
            .data
            .get("connection_id")
            .and_then(Value::as_str)
            .filter(|id| is_mattermost_id(id))
            .ok_or(StreamError::InvalidConnectionId)?;
        Some(id)
    } else {
        None
    };
    let (connection_id, expected, continuity) = match (applied, hello_id) {
        (None, None) => return Err(StreamError::MissingHello),
        (None, Some(id)) => (Arc::from(id), 0, Continuity::FirstConnection),
        (Some(cursor), Some(id)) if id != cursor.connection_id() => {
            (Arc::from(id), 0, Continuity::ReplacedConnection)
        }
        (Some(cursor), _) => (
            Arc::clone(&cursor.connection_id),
            cursor.next_sequence,
            Continuity::Continuing,
        ),
    };
    if sequence != expected {
        return Err(StreamError::SequenceMismatch {
            expected,
            received: sequence,
        });
    }
    let next_sequence = sequence
        .checked_add(1)
        .ok_or(StreamError::SequenceExhausted)?;
    Ok(IncomingFrame::Event {
        event,
        continuity,
        after: EventCursor {
            connection_id,
            next_sequence,
        },
    })
}

#[cfg(test)]
mod tests;
