use super::attachments::{self, PostAttachments};
use super::cards::{self, CardSnapshot, IntegrationCard};
use super::post_acknowledgements::{self, PostAcknowledgements};
use super::post_reminders::{self, PostReminderTarget, StoredPostReminder};
pub(crate) mod reaction_search;
use super::reactions::{self, PostReaction, ReactionSnapshot};
use super::thread_summary::ThreadSummary;
use super::{
    AccountHistory, ChannelHistoryPage, HistoryError, HistoryOwner, WindowSource, windows,
};
use crate::rest::is_mattermost_id;
use rusqlite::{
    OptionalExtension, Row, Transaction, TransactionBehavior, params,
    types::{FromSql, FromSqlError, FromSqlResult, ToSql, ToSqlOutput, ValueRef},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ThreadPreview {
    pub id: String,
    pub channel_id: String,
    pub create_at: i64,
    pub update_at: i64,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct CardRevision {
    update_at: i64,
    dispatch: i64,
}

/// The text and identifying fields stored for a channel post, independent of its timeline position.
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredPost {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_post_id: Option<String>,
    pub id: String,
    pub channel_id: String,
    pub user_id: String,
    pub root_id: Option<String>,
    pub create_at: i64,
    pub update_at: i64,
    pub edit_at: i64,
    #[serde(rename = "type")]
    pub post_type: String,
    pub message: String,
    pub message_source: Option<String>,
    pub hashtags: String,
    pub is_pinned: bool,
    /// None is a legacy row or a read that did not confirm either origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel_event: Option<Box<ChannelEventDetails>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) channel_mentions: Option<ChannelMentions>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) channel_mentions_observation: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub thread_summary_observation: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub has_saved_event_reply: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_webhook: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) webhook_author: Option<WebhookAuthor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_priority: Option<DisplayPriority>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ai_attribution: Option<AiAttribution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_summary: Option<Box<ThreadSummary>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) attachments: Option<Box<PostAttachments>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) cards: Option<Vec<IntegrationCard>>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) card_revision: Option<CardRevision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) reactions: Option<Vec<PostReaction>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) acknowledgements: Option<PostAcknowledgements>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) reminder_target: Option<PostReminderTarget>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) reminder_observation: Option<String>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) reminder_update_at: Option<i64>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub(super) reaction_observation: Option<String>,
}

type ChannelMentions = HashMap<String, PostChannelMention>;

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct WebhookAuthor {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) user_icon: Option<UserIcon>,
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum UserIcon {
    Always,
    Desktop,
}

fn encode_json<T: Serialize>(value: &Option<T>) -> Result<Option<String>, HistoryError> {
    value
        .as_ref()
        .map(serde_json::to_string)
        .transpose()
        .map_err(|_| HistoryError::InvalidPost)
}

fn read_json<T: serde::de::DeserializeOwned>(
    row: &Row<'_>,
    column: usize,
) -> rusqlite::Result<Option<T>> {
    row.get::<_, Option<String>>(column)?
        .map(|raw| {
            serde_json::from_str(&raw).map_err(|error| {
                rusqlite::Error::FromSqlConversionFailure(
                    column,
                    rusqlite::types::Type::Text,
                    Box::new(error),
                )
            })
        })
        .transpose()
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PostChannelMention {
    display_name: String,
    team_name: String,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChannelMentions {
    channel_mentions: ChannelMentions,
    channel_mentions_observation: String,
}

impl StoredChannelMentions {
    fn from_row(row: &Row<'_>, column: usize) -> rusqlite::Result<Option<Self>> {
        read_json(row, column)?
            .map(|channel_mentions| {
                Ok(Self {
                    channel_mentions,
                    channel_mentions_observation: row.get(column + 1)?,
                })
            })
            .transpose()
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ChannelEventDetails {
    Actor {
        actor_name: String,
    },
    Translation {
        actor_name: String,
        enabled: bool,
    },
    Conversion {
        member_ids: Vec<String>,
    },
    Member {
        member_id: String,
        member_name: String,
        actor_name: String,
    },
    Change {
        before: String,
        after: String,
        actor_name: String,
    },
}

#[derive(Clone, PartialEq, Eq)]
pub(crate) enum DocumentAccess {
    Denied,
    NeedsDescriptor,
    RefreshPost(String),
    Granted {
        channel: String,
        membership: Option<i64>,
        deletion: i64,
    },
}

#[derive(Clone)]
pub(crate) struct AttachmentRequest {
    pub(crate) post: Option<String>,
    pub(crate) file: String,
    pub(crate) descriptor_channel: Option<String>,
    pub(crate) opened: i64,
    pub(crate) format: super::AttachmentFormat,
}

impl AttachmentRequest {
    /// Evaluate the message, its file and all revocations in the same history snapshot.
    pub(super) fn access(
        &self,
        tx: &rusqlite::Transaction<'_>,
    ) -> rusqlite::Result<DocumentAccess> {
        self.evaluate(tx, true)
    }

    fn evaluate(
        &self,
        tx: &rusqlite::Transaction<'_>,
        check_channel_deletions: bool,
    ) -> rusqlite::Result<DocumentAccess> {
        let post = self.post.as_deref();
        let file = &self.file;
        let descriptor_channel = self.descriptor_channel.as_deref();
        let opened = self.opened;
        if post.is_some_and(|id| !is_mattermost_id(id)) || !is_mattermost_id(file) {
            return Ok(DocumentAccess::Denied);
        }
        let id = post.unwrap_or_default();
        let local = tx
            .prepare_cached(READ)?
            .query_row([id], StoredPost::from_row)
            .optional()?;
        let (body_channel, denied, confirmed) = tx.prepare_cached(
            "SELECT channel_id,denied_at,confirmed_at FROM history_body_access WHERE post_id=?1",
        )?.query_row([id], |r| Ok((
            r.get::<_, Option<String>>(0)?,
            r.get::<_, Option<i64>>(1)?,
            r.get::<_, Option<i64>>(2)?,
        ))).optional()?.unwrap_or_default();
        let channel = local
            .as_ref()
            .map(|p| p.channel_id.as_str())
            .or(body_channel.as_deref())
            .or(descriptor_channel);
        let Some(channel) = channel else {
            return Ok(DocumentAccess::NeedsDescriptor);
        };
        let root = local.as_ref().and_then(|p| p.root_id.as_deref());
        if descriptor_channel.is_some_and(|c| c != channel)
            || denied.is_some_and(|order| order > opened)
            || (check_channel_deletions
                && last_channel_invalidation(tx, channel)?.is_some_and(|order| order > opened))
            || channel_post_revoked(tx, channel, id, root)?
        {
            return Ok(DocumentAccess::Denied);
        }
        use super::directory::DocumentTeamAccess;
        match super::directory::document_team_access(tx, channel)? {
            DocumentTeamAccess::Departed => return Ok(DocumentAccess::Denied),
            DocumentTeamAccess::ConfirmAfter(order) if order > opened => {
                return Ok(DocumentAccess::Denied);
            }
            DocumentTeamAccess::ConfirmAfter(order)
                if post.is_some() && confirmed.is_none_or(|stamp| stamp <= order) =>
            {
                return Ok(DocumentAccess::RefreshPost(channel.to_owned()));
            }
            _ => {}
        }
        if post.is_some() {
            let Some(row) = local.as_ref() else {
                return Ok(DocumentAccess::RefreshPost(channel.to_owned()));
            };
            if super::read_access::document_cutoff(tx, channel, id, root, row.create_at, opened)? {
                return Ok(DocumentAccess::Denied);
            }
            if super::read_access::known_hidden(tx, id)? {
                return Ok(DocumentAccess::RefreshPost(channel.to_owned()));
            }
            match row.permits_attachment(file, self.format) {
                Some(false) => return Ok(DocumentAccess::Denied),
                None => return Ok(DocumentAccess::RefreshPost(channel.to_owned())),
                Some(true) => {}
            }
        }
        Ok(DocumentAccess::Granted {
            channel: channel.to_owned(),
            membership: membership_revision(tx, channel)?,
            deletion: deletion_revision(tx, channel)?,
        })
    }
}

/// Only invalidation markers are read by the native card source selector.
pub(crate) struct CardImageVisibility {
    pub(crate) membership_revision: Option<i64>,
    pub(crate) departed: bool,
    pub(crate) deletion_revision: i64,
    pub(crate) post_version: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DisplayPriority {
    Standard,
    Important,
    Urgent,
    Other,
}

impl FromSql for DisplayPriority {
    fn column_result(value: ValueRef<'_>) -> FromSqlResult<Self> {
        match value.as_str()? {
            "standard" => Ok(Self::Standard),
            "important" => Ok(Self::Important),
            "urgent" => Ok(Self::Urgent),
            "other" => Ok(Self::Other),
            _ => Err(FromSqlError::InvalidType),
        }
    }
}

impl ToSql for DisplayPriority {
    fn to_sql(&self) -> rusqlite::Result<ToSqlOutput<'_>> {
        Ok(match self {
            Self::Standard => "standard",
            Self::Important => "important",
            Self::Urgent => "urgent",
            Self::Other => "other",
        }
        .into())
    }
}

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AiAttribution {
    None,
    Source { user_id: String, has_username: bool },
}

impl AiAttribution {
    fn columns(&self) -> (&str, bool) {
        match self {
            Self::None => ("", false),
            Self::Source {
                user_id,
                has_username,
            } => (user_id, *has_username),
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PostChange {
    Save(Box<StoredPost>),
    Remove { id: String, channel_id: String },
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum PostEventWrite {
    Applied {
        changes: Vec<PostChange>,
        confirmed: Vec<String>,
        #[serde(rename = "confirmedReactions", skip_serializing_if = "Vec::is_empty")]
        confirmed_reactions: Vec<String>,
        #[serde(skip_serializing_if = "Vec::is_empty")]
        archived: Vec<String>,
    },
    Superseded,
}

/// Obtained before dispatching a read. Carries no open SQLite transaction.
pub struct ChannelPostLoad {
    owner: HistoryOwner,
    channel_id: String,
    revision: i64,
    observed_attachments: i64,
    registration: Option<u64>,
    observation_order: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PublishedPostTarget {
    pub(crate) id: String,
    pub(crate) user_id: String,
    pub(crate) channel_id: String,
    pub(crate) root_id: Option<String>,
}

pub(crate) struct PublishedPostLoad {
    history: ChannelPostLoad,
    target: PublishedPostTarget,
    membership_revision: Option<i64>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum PublishedPostWrite {
    Current {
        post: Box<StoredPost>,
    },
    Removed {
        #[serde(rename = "eventRoot", skip_serializing_if = "Option::is_none")]
        event_root: Option<Box<StoredPost>>,
    },
    Unavailable,
}

pub(crate) struct CachedPostObservation {
    owner: HistoryOwner,
    post_id: String,
    channel_revision: Option<(KnownPostChannel, i64)>,
    focused_load: Option<ChannelPostLoad>,
    observation_order: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PostObservation {
    pub(super) focused_reply: Option<Box<StoredPost>>,
    pub(super) webhook_author: Option<WebhookAuthor>,
    pub event_reply_count: Option<i64>,
    pub channel_event: Option<Box<ChannelEventDetails>>,
    pub(super) channel_mentions: Option<ChannelMentions>,
    pub create_at: i64,
    pub user_id: Option<String>,
    pub root_id: Option<String>,
    pub channel_id: String,
    pub update_at: i64,
    pub display_priority: Option<DisplayPriority>,
    pub ai_attribution: Option<AiAttribution>,
    pub(super) cards: Option<Vec<IntegrationCard>>,
    pub(super) acknowledgements: Option<PostAcknowledgements>,
    pub(super) reminder_target: Option<PostReminderTarget>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum CachedPostRead {
    Archived {
        #[serde(rename = "channelId")]
        channel_id: Option<String>,
    },
    Uncached,
    Unavailable,
    Superseded,
    Cached {
        changed: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        discussion: Option<Box<StoredThreadSummary>>,
        #[serde(flatten)]
        channel_mentions: Option<Box<StoredChannelMentions>>,
        cards: Option<CardSnapshot>,
        acknowledgements: Option<PostAcknowledgements>,
        #[serde(flatten)]
        reminder: Option<StoredPostReminder>,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PageWrite {
    Applied,
    Thread {
        #[serde(skip_serializing_if = "HashMap::is_empty")]
        newer_bodies: HashMap<String, StoredPost>,
        #[serde(skip_serializing_if = "HashMap::is_empty")]
        pending_post_ids: HashMap<String, String>,
        cards: Vec<Option<CardSnapshot>>,
        reactions: Vec<Option<ReactionSnapshot>>,
        acknowledgements: Vec<Option<PostAcknowledgements>>,
        #[serde(skip_serializing_if = "Option::is_none")]
        reminders: Option<Vec<Option<StoredPostReminder>>>,
    },
    /// A removal was accepted in this channel since the load began. Retain the caller's cursor.
    Superseded,
    Inaccessible {
        first_inaccessible_post_time: i64,
    },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredThreadSummary {
    pub thread_summary: Option<ThreadSummary>,
    pub thread_summary_observation: String,
}

/// The cursor and individual body confirmations are independent outcomes of one transaction.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PageCommit {
    #[serde(flatten)]
    pub window: PageWrite,
    pub confirmed: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reaction_updates: Option<CommittedReactions>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub channel_mention_snapshots: HashMap<String, StoredChannelMentions>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub card_snapshots: HashMap<String, CardSnapshot>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub thread_summary_snapshots: HashMap<String, StoredThreadSummary>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub withheld: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_access: Option<PreviewAccess>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub retained_order: Vec<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommittedReactions {
    pub post_ids: Vec<String>,
    pub observation: String,
}

/// Checked against the final visibility of the same transaction as the cutoff.
#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewAccess {
    pub channel_id: String,
    /// None covers the channel. A root restricts the check to that thread.
    pub thread_id: Option<String>,
    pub bodies: HashMap<String, Option<StoredPost>>,
}

pub(super) const WITHHELD_BODIES: &str =
    "SELECT b.post_id FROM history_post cached INDEXED BY history_post_by_channel
     JOIN history_body_access b ON b.post_id=cached.id
     WHERE cached.channel_id=?1 AND b.denied_at=?2 AND NOT EXISTS
       (SELECT 1 FROM history_visible_post p WHERE p.id=b.post_id)
     UNION ALL SELECT s.post_id FROM signed_post_access s
     JOIN history_body_access b ON b.post_id=s.post_id
     WHERE s.channel_id=?1 AND b.denied_at=?2 AND NOT EXISTS
       (SELECT 1 FROM history_post p WHERE p.id=s.post_id)
     ORDER BY 1";

// A signed neighbor can move to another root during write_page. Capture the
// original scope (including a point-only root), then check final visibility.
pub(super) const THREAD_CANDIDATES: &str = "SELECT json_group_array(id) FROM (
    SELECT ?2 AS id WHERE EXISTS(SELECT 1 FROM history_post WHERE id=?2 AND channel_id=?1)
      OR EXISTS(SELECT 1 FROM signed_post_access WHERE channel_id=?1 AND post_id=?2)
    UNION ALL SELECT id FROM history_post INDEXED BY history_post_replies
    WHERE root_id=?2 AND channel_id=?1 AND id<>?2)";

pub(super) const WITHHELD_THREAD: &str = "SELECT b.post_id FROM json_each(?1) candidate
     CROSS JOIN history_body_access b ON b.post_id=candidate.value
     WHERE b.denied_at=?2
       AND NOT EXISTS (SELECT 1 FROM history_visible_post v WHERE v.id=b.post_id)
     ORDER BY b.post_id";

pub(super) const THREAD_PREVIEW_LIMIT: &str =
    "SELECT EXISTS(SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at IS NOT NULL)
     OR EXISTS(SELECT 1 FROM history_signed_cutoff WHERE channel_id=?2 AND thread_id IN ('',?1) AND cutoff>=?3)";

macro_rules! post_projection {
    ($predicate:literal) => { post_projection!($predicate, "") };
    ($predicate:literal, $extra:literal) => { concat!("SELECT p.id, p.channel_id, p.user_id, p.root_id, p.create_at, p.update_at, p.edit_at,
              p.type, p.message, p.message_source, p.hashtags, p.is_pinned,
              s.reply_count, s.last_reply_at, s.participant_ids, a.payload, p.from_webhook,
              p.display_priority, p.ai_source, p.ai_has_username, p.cards, p.reactions,
              CAST((SELECT priority FROM history_post_observation WHERE owner=1) AS TEXT),
              p.acknowledgement_observation, p.acknowledgements,
              p.reminder_observation, p.reminder_target, p.reminder_update_at, c.pending_id, p.channel_event,
              CASE WHEN s.post_id IS NULL AND p.root_id IS NULL AND p.type GLOB 'system_*'
                        AND p.type<>'system_auto_responder' THEN EXISTS (
                  SELECT 1 FROM history_post reply WHERE reply.root_id=p.id
                     AND EXISTS (SELECT 1 FROM history_visible_post visible
                                 WHERE visible.id=reply.id AND visible.channel_id=p.channel_id)) END,
              p.channel_mentions, CAST(p.channel_mentions_observation AS TEXT), s.point_reply_count,
              p.card_update_at, p.card_observation, p.webhook_author", $extra, "
       FROM history_post p LEFT JOIN history_thread_summary s ON s.post_id=p.id AND p.root_id IS NULL
       LEFT JOIN history_post_attachment a ON a.post_id=p.id
       LEFT JOIN post_confirmation c ON c.post_id=p.id
 WHERE ", $predicate) };
}
pub(super) const VISIBLE_VERSION_AT_LEAST: &str =
    "SELECT 1 FROM history_visible_post WHERE id=?1 AND update_at>=?2";
pub(super) const READ: &str = post_projection!("p.id=?1");
pub(super) const THREAD_BODIES: &str = post_projection!(
    "p.channel_id=?2 AND (p.root_id=?3 OR (p.id=?3 AND p.root_id IS NULL))
     AND p.id IN (SELECT value FROM json_each(?1))
     AND EXISTS(SELECT 1 FROM history_visible_post v WHERE v.id=p.id)
     AND NOT EXISTS(SELECT 1 FROM permalink_restriction r WHERE r.channel_id=p.channel_id AND r.post_id=p.id)"
);
pub(super) const REPLIES_TO_REMOVE: &str =
    "SELECT id FROM history_post WHERE channel_id = ?1 AND root_id = ?2";
pub(super) const REMOVE: &str = "DELETE FROM history_post WHERE channel_id = ?1 AND id = ?2";
const SAVE: &str = "INSERT INTO history_post
    (id, channel_id, user_id, root_id, create_at, update_at, edit_at, type, message, message_source, hashtags, is_pinned,
     from_webhook, display_priority, priority_observation, ai_source, ai_has_username, channel_event,
     channel_mentions, channel_mentions_observation, webhook_author)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)
    ON CONFLICT(id) DO UPDATE SET user_id=excluded.user_id, root_id=excluded.root_id,
    create_at=excluded.create_at, update_at=excluded.update_at, edit_at=excluded.edit_at,
    type=excluded.type, message=excluded.message, message_source=excluded.message_source,
    hashtags=excluded.hashtags, is_pinned=excluded.is_pinned,
    channel_event=CASE WHEN history_post.type=excluded.type THEN COALESCE(excluded.channel_event,history_post.channel_event) ELSE excluded.channel_event END,
    channel_mentions=CASE WHEN excluded.channel_mentions IS NULL AND history_post.message=excluded.message THEN history_post.channel_mentions ELSE excluded.channel_mentions END,
    channel_mentions_observation=CASE WHEN excluded.channel_mentions IS NULL AND history_post.message=excluded.message THEN history_post.channel_mentions_observation ELSE excluded.channel_mentions_observation END,
    from_webhook=COALESCE(excluded.from_webhook,history_post.from_webhook),
    webhook_author=CASE WHEN excluded.from_webhook=0 THEN NULL
                        ELSE COALESCE(excluded.webhook_author,history_post.webhook_author) END,
    display_priority=COALESCE(excluded.display_priority,history_post.display_priority),
    priority_observation=COALESCE(excluded.priority_observation,history_post.priority_observation),
    ai_source=COALESCE(excluded.ai_source,history_post.ai_source),
    ai_has_username=COALESCE(excluded.ai_has_username,history_post.ai_has_username),
    reminder_target=CASE WHEN excluded.type='reminder' THEN history_post.reminder_target END,
    reminder_observation=CASE WHEN excluded.type='reminder' THEN history_post.reminder_observation END,
    reminder_update_at=CASE WHEN excluded.type='reminder' THEN history_post.reminder_update_at END";
const CONFIRM_OBSERVATIONS: &str = "UPDATE history_post SET
    channel_event=COALESCE(channel_event,?9),
    from_webhook=COALESCE(from_webhook,?2),
    webhook_author=CASE WHEN COALESCE(from_webhook,?2)=1 THEN COALESCE(webhook_author,?12) END,
    display_priority=CASE WHEN COALESCE(priority_observation,0) < ?4
                              THEN ?3 ELSE display_priority END,
    priority_observation=CASE WHEN COALESCE(priority_observation,0) < ?4
                              THEN ?4 ELSE priority_observation END,
    ai_source=COALESCE(ai_source,?5),
    ai_has_username=COALESCE(ai_has_username,?6),
    channel_mentions=CASE WHEN COALESCE(channel_mentions_observation,0) < ?11 THEN ?10 ELSE channel_mentions END,
    channel_mentions_observation=CASE WHEN COALESCE(channel_mentions_observation,0) < ?11 THEN ?11 ELSE channel_mentions_observation END
    WHERE id=?1 AND channel_id=?7 AND update_at=?8 AND
      (COALESCE(priority_observation,0) < ?4 OR
       (from_webhook IS NULL AND ?2 IS NOT NULL) OR
       (webhook_author IS NULL AND ?12 IS NOT NULL AND from_webhook=1) OR
       (ai_source IS NULL AND ?5 IS NOT NULL) OR (channel_event IS NULL AND ?9 IS NOT NULL) OR
       COALESCE(channel_mentions_observation,0) < ?11)";
const ADVANCE_POST_OBSERVATION: &str =
    "INSERT INTO history_post_observation(owner,priority) VALUES(1,1)
     ON CONFLICT(owner) DO UPDATE SET priority=history_post_observation.priority+1
     RETURNING priority";
pub(super) use super::read_access::CHANNEL_CUTOFF as KNOWN_CUTOFF;

struct PreviousPost {
    channel_id: String,
    root_id: Option<String>,
    update_at: i64,
    create_at: i64,
}

impl StoredPost {
    pub(super) fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        let ai_attribution = match row.get::<_, Option<String>>(18)? {
            None => None,
            Some(id) if id.is_empty() => Some(AiAttribution::None),
            Some(user_id) => Some(AiAttribution::Source {
                user_id,
                has_username: row.get(19)?,
            }),
        };
        let id: String = row.get(0)?;
        let channel_id: String = row.get(1)?;
        let post_type: String = row.get(7)?;
        let reactions = reactions::from_row(row, 21, &id, &channel_id)?;
        let reaction_observation = if reactions.is_some() {
            row.get(22)?
        } else {
            None
        };
        let (reminder_target, reminder_observation, reminder_update_at) = if post_type == "reminder"
        {
            post_reminders::from_row(row, 25, 26, &id)?.map_or((None, None, None), |reminder| {
                (
                    Some(reminder.reminder_target),
                    Some(reminder.reminder_observation),
                    Some(reminder.reminder_update_at),
                )
            })
        } else {
            (None, None, None)
        };
        Ok(Self {
            pending_post_id: row.get(28)?,
            has_saved_event_reply: row.get::<_, Option<bool>>(30)?.filter(|known| *known),
            channel_event: read_json(row, 29)?,
            channel_mentions: read_json(row, 31)?,
            channel_mentions_observation: row.get(32)?,
            thread_summary_observation: if row.get::<_, Option<String>>(3)?.is_none() {
                row.get(22)?
            } else {
                None
            },
            id,
            channel_id,
            user_id: row.get(2)?,
            root_id: row.get(3)?,
            create_at: row.get(4)?,
            update_at: row.get(5)?,
            edit_at: row.get(6)?,
            post_type,
            message: row.get(8)?,
            message_source: row.get(9)?,
            hashtags: row.get(10)?,
            is_pinned: row.get(11)?,
            from_webhook: row.get(16)?,
            webhook_author: read_json(row, 36)?,
            display_priority: row.get(17)?,
            ai_attribution,
            thread_summary: ThreadSummary::from_row(row, 12)?.map(Box::new),
            attachments: PostAttachments::from_row(row)?,
            cards: cards::from_row(row, 20)?,
            card_revision: match row.get(34)? {
                Some(update_at) => Some(CardRevision {
                    update_at,
                    dispatch: row.get(35)?,
                }),
                None => None,
            },
            reactions,
            acknowledgements: post_acknowledgements::from_row(row, 23, 24)?,
            reminder_target,
            reminder_observation,
            reminder_update_at,
            reaction_observation,
        })
    }
}

impl PostChange {
    fn checked_id<'a>(
        &'a self,
        channel: &str,
        ids: &mut HashSet<&'a str>,
    ) -> Result<&'a str, HistoryError> {
        let (id, incoming_channel) = self.identity()?;
        if incoming_channel != channel || !is_mattermost_id(id) || !ids.insert(id) {
            return Err(HistoryError::InvalidPost);
        }
        Ok(id)
    }

    fn identity(&self) -> Result<(&str, &str), HistoryError> {
        match self {
            Self::Save(post) => {
                if !is_mattermost_id(&post.user_id)
                    || post
                        .root_id
                        .as_deref()
                        .is_some_and(|id| !is_mattermost_id(id) || id == post.id)
                    || post.create_at <= 0
                    || post.update_at <= 0
                    || post.edit_at < 0
                    || (post.post_type != "reminder" && post.reminder_target.is_some())
                    || matches!(&post.ai_attribution, Some(AiAttribution::Source {user_id, ..}) if !is_mattermost_id(user_id))
                {
                    return Err(HistoryError::InvalidPost);
                }
                Ok((&post.id, &post.channel_id))
            }
            Self::Remove { id, channel_id } => Ok((id, channel_id)),
        }
    }
}

pub(super) fn advance_deletion_revision(
    tx: &Transaction<'_>,
    channel: &str,
) -> rusqlite::Result<i64> {
    record_deletion_revision(tx, channel, reserve_observation(tx)?)
}

fn record_deletion_revision(
    tx: &Transaction<'_>,
    channel: &str,
    observation: i64,
) -> rusqlite::Result<i64> {
    tx.execute(
        "INSERT INTO history_channel_deletion (channel_id, revision, observation) VALUES (?1, 1, ?2)
         ON CONFLICT(channel_id) DO UPDATE SET revision = revision + 1, observation=max(coalesce(history_channel_deletion.observation,0),excluded.observation)",
        params![channel, observation],
    )?;
    Ok(observation)
}

#[derive(Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct QuoteReference {
    pub(super) post_id: String,
    pub(super) channel_id: String,
    pub(super) source_team: Option<String>,
}

pub(super) fn post_permitted(
    tx: &Transaction<'_>,
    id: &str,
    member_channel: Option<&str>,
    source_team: Option<&str>,
) -> rusqlite::Result<bool> {
    Ok(post_address_permitted(tx, id, member_channel, source_team)?
        && super::read_access::visible(tx, id)?)
}

fn post_address_permitted(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    member_channel: Option<&str>,
    source_team: Option<&str>,
) -> rusqlite::Result<bool> {
    if let Some(name) = source_team {
        let Some(team) = super::departure::joined_permalink_team(tx, member_channel, name)? else {
            return Ok(false);
        };
        if tx
            .prepare_cached(
                "SELECT 1 FROM permalink_team_departure WHERE team_id=?1 AND observation >=
                     coalesce((SELECT confirmed_at FROM history_body_access WHERE post_id=?2),0)",
            )?
            .exists(params![team, id])?
        {
            return Ok(false);
        }
    }
    if let Some(channel) = member_channel
        && channel_post_revoked(tx, channel, id, None)?
    {
        return Ok(false);
    }
    Ok(true)
}

// A signed reply can arrive without a cached root. A newer point observation
// can lift a body denial without ever inserting the root in the timeline.
pub(super) fn reaction_root_permitted(
    tx: &Transaction<'_>,
    root: &str,
    channel: &str,
    team: &str,
) -> rusqlite::Result<bool> {
    let (deleted,cached,denied):(bool,bool,bool)=tx.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM history_post_deletion WHERE channel_id=?2 AND post_id=?1),
                EXISTS(SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2),
                EXISTS(SELECT 1 FROM history_body_access WHERE post_id=?1 AND denied_at IS NOT NULL)"
    )?.query_row(params![root,channel],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?)))?;
    if deleted {
        return Ok(false);
    }
    if cached {
        return post_permitted(tx, root, Some(channel), Some(team));
    }
    if channel_post_revoked(tx, channel, root, None)? {
        return Ok(false);
    }
    let Some(team_id) = super::departure::joined_permalink_team(tx, Some(channel), team)? else {
        return Ok(false);
    };
    let departure: Option<i64> = tx
        .prepare_cached("SELECT observation FROM permalink_team_departure WHERE team_id=?1")?
        .query_row([team_id], |row| row.get(0))
        .optional()?;
    let cutoff = tx
        .prepare_cached(KNOWN_CUTOFF)?
        .query_row([channel], |row| row.get(0))
        .optional()?
        .unwrap_or(0);
    if !denied && cutoff == 0 && departure.is_none() {
        return Ok(true);
    }
    super::read_access::signed_root_is_visible(
        tx,
        root,
        channel,
        cutoff,
        membership_revision(tx, channel)?.max(departure),
    )
}

fn read_permitted_post(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    member_channel: Option<&str>,
    source_team: Option<&str>,
) -> rusqlite::Result<Option<StoredPost>> {
    if !post_permitted(tx, id, member_channel, source_team)? {
        return Ok(None);
    }
    tx.prepare_cached(READ)?
        .query_row([id], StoredPost::from_row)
        .optional()
        .map(|row| {
            row.filter(|post| member_channel.is_none_or(|channel| post.channel_id == channel))
        })
}

pub(super) fn channel_post_revoked(
    tx: &Transaction<'_>,
    channel: &str,
    post: &str,
    signed_root: Option<&str>,
) -> rusqlite::Result<bool> {
    if super::departure::is_departed(tx, channel)? {
        return Ok(true);
    }
    tx.prepare_cached(
        "SELECT 1 FROM permalink_restriction WHERE channel_id=?1
         AND post_id IN ('',?2,?3,(SELECT root_id FROM history_post WHERE id=?2))",
    )?
    .exists(params![channel, post, signed_root])
}

fn deletion_revision(tx: &Transaction<'_>, channel: &str) -> rusqlite::Result<i64> {
    tx.prepare("SELECT revision FROM history_channel_deletion WHERE channel_id = ?1")?
        .query_row([channel], |row| row.get(0))
        .optional()
        .map(Option::unwrap_or_default)
}

fn last_channel_invalidation(tx: &Transaction<'_>, channel: &str) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached("SELECT observation FROM history_channel_deletion WHERE channel_id=?1")?
        .query_row([channel], |row| row.get(0))
        .optional()
        .map(Option::flatten)
}

pub(super) const QUOTE_PARENT_REVOKED: &str = "SELECT 1 FROM channel_team_observation c
     LEFT JOIN joined_team t USING(team_id)
     LEFT JOIN permalink_team_departure d USING(team_id)
     WHERE c.channel_id=?1 AND c.team_id IS NOT NULL AND
       (t.team_id IS NULL OR d.observation >=
         coalesce((SELECT confirmed_at FROM history_body_access WHERE post_id=?2),0))";

pub(super) const QUOTE_DELETED: &str =
    "SELECT 1 FROM history_post_deletion WHERE channel_id=?1 AND post_id IN (?2,?3)";

struct KnownPostChannel {
    id: String,
    point: Option<(i64, i64)>,
    root_id: Option<String>,
    stored: bool,
}

// A point read can establish the channel without inserting a timeline row.
pub(super) const KNOWN_POST_CHANNEL: &str =
    "SELECT channel_id,1,root_id,NULL,NULL FROM history_post WHERE id=?1
     UNION ALL SELECT channel_id,0,point_root_id,point_created,point_at FROM history_body_access WHERE post_id=?1 AND channel_id IS NOT NULL
     LIMIT 1";

fn known_post_channel(
    tx: &Transaction<'_>,
    post_id: &str,
) -> rusqlite::Result<Option<KnownPostChannel>> {
    tx.prepare_cached(KNOWN_POST_CHANNEL)?
        .query_row([post_id], |row| {
            Ok(KnownPostChannel {
                id: row.get(0)?,
                point: row.get::<_, Option<i64>>(3)?.zip(row.get(4)?),
                stored: row.get(1)?,
                root_id: row.get(2)?,
            })
        })
        .optional()
}

pub(super) fn reserve_observation(tx: &Transaction<'_>) -> rusqlite::Result<i64> {
    // Reserve before dispatch; responses may commit in either order.
    tx.prepare_cached(ADVANCE_POST_OBSERVATION)?
        .query_row([], |row| row.get(0))
}

// The same login can have several history connections. Register tickets while
// reserving their observation under the SQLite writer lock. A ticket outlives
// its commit and is also dropped on cancellation or session teardown.
// A failed commit can release the writer and let SQLite reuse its order
// before the abandoned ticket is dropped. Keep the two lifetimes distinct.
type LoadKey = ([u8; 16], i64, u64);
static NEXT_LOAD: AtomicU64 = AtomicU64::new(0);
static ACTIVE_LOADS: Mutex<BTreeMap<LoadKey, String>> = Mutex::new(BTreeMap::new());

impl Drop for ChannelPostLoad {
    fn drop(&mut self) {
        self.unregister();
    }
}

impl PublishedPostLoad {
    pub(crate) fn confirm_removal(&mut self) {
        // A local retry of a signed deletion can no longer introduce a body.
        self.history.unregister();
    }
}

impl ChannelPostLoad {
    fn unregister(&mut self) {
        if let Some(id) = self.registration.take() {
            ACTIVE_LOADS.lock().unwrap().remove(&(
                self.owner.generation,
                self.observation_order,
                id,
            ));
        }
    }

    pub(super) fn pending_before(generation: [u8; 16], channel: &str, revision: i64) -> bool {
        ACTIVE_LOADS
            .lock()
            .unwrap()
            .range((generation, 0, 0)..(generation, revision, 0))
            .any(|(_, id)| id == channel)
    }

    pub(super) fn begin(
        tx: &Transaction<'_>,
        owner: HistoryOwner,
        channel_id: String,
    ) -> rusqlite::Result<Self> {
        let id = NEXT_LOAD.fetch_add(1, Ordering::Relaxed);
        let load = Self {
            registration: Some(id),
            owner,
            revision: deletion_revision(tx, &channel_id)?,
            channel_id,
            observed_attachments: tx
                .query_row(attachments::LAST_OBSERVATION, [], |row| row.get(0))?,
            observation_order: reserve_observation(tx)?,
        };
        ACTIVE_LOADS.lock().unwrap().insert(
            (load.owner.generation, load.observation_order, id),
            load.channel_id.clone(),
        );
        Ok(load)
    }

    pub(super) fn commit_events(
        &self,
        tx: &Transaction<'_>,
        changes: Vec<PostChange>,
        archived: Vec<String>,
        deleted_reply_roots: &[String],
    ) -> Result<PostEventWrite, HistoryError> {
        if !self.is_current(tx)? {
            return Ok(PostEventWrite::Superseded);
        }
        let mut denied = Vec::new();
        for id in archived {
            if !is_mattermost_id(&id)
                || known_post_channel(tx, &id)?.is_some_and(|channel| channel.id != self.channel_id)
            {
                return Err(HistoryError::InvalidPost);
            }
            if super::read_access::archive_body(
                tx,
                Some(&self.channel_id),
                &id,
                self.observation_order,
            )? {
                denied.push(id);
            }
        }
        let mut accepted = Vec::with_capacity(changes.len());
        let mut seen = HashSet::new();
        for change in &changes {
            change.checked_id(&self.channel_id, &mut seen)?;
        }
        for change in changes {
            if let PostChange::Save(post) = &change {
                if known_post_channel(tx, &post.id)?
                    .is_some_and(|channel| channel.id != self.channel_id)
                {
                    return Err(HistoryError::InvalidPost);
                }
                if !super::read_access::observe_edit(tx, post, self.observation_order)? {
                    if super::read_access::known_hidden(tx, &post.id)? {
                        denied.push(post.id.clone());
                    }
                    continue;
                }
            }
            accepted.push(change);
        }
        write_changes(tx, self, &accepted, false, None)?;
        super::read_access::confirm_bodies(tx, &accepted, self.observation_order)?;
        // The projection clock orders UI publications, including unchanged snapshots.
        // Only a persisted reaction read at or after dispatch confirms coverage.
        let mut read = tx.prepare_cached(post_projection!(
            "p.id=?1",
            ", coalesce(p.reaction_observation,0)>=?2 AS reactions_covered"
        ))?;
        let mut confirmed_reactions = Vec::new();
        let mut confirmed = Vec::new();
        confirm_visible_changes(tx, &accepted, &mut confirmed, None)?;
        let mut committed = Vec::with_capacity(accepted.len());
        for change in accepted {
            match change {
                PostChange::Save(post) => {
                    if !super::read_access::visible(tx, &post.id)? {
                        denied.push(post.id);
                    } else if let Some((current, covered)) = read
                        .query_row(params![post.id, self.observation_order], |row| {
                            Ok((
                                StoredPost::from_row(row)?,
                                row.get::<_, bool>("reactions_covered")?,
                            ))
                        })
                        .optional()?
                    {
                        if covered {
                            confirmed_reactions.push(post.id);
                        }
                        committed.push(PostChange::Save(Box::new(current)));
                    }
                }
                change @ PostChange::Remove { .. } => committed.push(change),
            }
        }
        // The signed removal advances the channel deletion revision, so an
        // older in-flight page cannot restore this event's previous count.
        for root in deleted_reply_roots {
            if !is_mattermost_id(root) {
                return Err(HistoryError::InvalidPost);
            }
            if ThreadSummary::invalidate_event(tx, &self.channel_id, root)? {
                let current =
                    read.query_row(params![root, self.observation_order], StoredPost::from_row)?;
                committed.push(PostChange::Save(Box::new(current)));
            }
        }
        Ok(PostEventWrite::Applied {
            changes: committed,
            confirmed,
            confirmed_reactions,
            archived: denied,
        })
    }

    fn is_current(&self, tx: &Transaction<'_>) -> rusqlite::Result<bool> {
        Ok(deletion_revision(tx, &self.channel_id)? == self.revision
            && !super::departure::is_departed(tx, &self.channel_id)?)
    }
}

impl PublishedPostTarget {
    fn matches(&self, post: &StoredPost) -> bool {
        self.id == post.id
            && self.channel_id == post.channel_id
            && self.user_id == post.user_id
            && self.root_id == post.root_id
    }
}

fn moderation_target_visible(
    tx: &Transaction<'_>,
    target: &PublishedPostTarget,
    membership: Option<i64>,
) -> rusqlite::Result<bool> {
    Ok(!channel_post_revoked(
        tx,
        &target.channel_id,
        &target.id,
        target.root_id.as_deref(),
    )? && super::read_access::can_moderate_target(tx, target, membership)?)
}

fn membership_revision(tx: &Transaction<'_>, channel: &str) -> rusqlite::Result<Option<i64>> {
    tx.prepare_cached("SELECT observation FROM channel_membership_revision WHERE channel_id=?1")?
        .query_row([channel], |row| row.get(0))
        .optional()
}

pub(super) fn advance_membership_revision(
    tx: &Transaction<'_>,
    channel: &str,
) -> rusqlite::Result<i64> {
    advance_membership_at(tx, channel, None)
}

pub(super) fn advance_membership_at(
    tx: &Transaction<'_>,
    channel: &str,
    observed: Option<i64>,
) -> rusqlite::Result<i64> {
    let order = match observed {
        Some(order) => record_deletion_revision(tx, channel, order)?,
        None => advance_deletion_revision(tx, channel)?,
    };
    tx.prepare_cached(
        "INSERT INTO channel_membership_revision(channel_id,observation) VALUES(?1,?2)
         ON CONFLICT(channel_id) DO UPDATE SET observation=excluded.observation",
    )?
    .execute(params![channel, order])?;
    tx.execute("DELETE FROM thread_window WHERE channel_id=?1", [channel])?;
    Ok(order)
}

fn confirmed_edit_is_visible(
    tx: &Transaction<'_>,
    post: &StoredPost,
    prior: Option<&StoredPost>,
    moderated_point: bool,
    membership: Option<i64>,
) -> rusqlite::Result<bool> {
    let cutoff: i64 = tx
        .prepare_cached(KNOWN_CUTOFF)?
        .query_row([&post.channel_id], |row| row.get(0))
        .optional()?
        .unwrap_or(0);
    if post.create_at <= cutoff || prior.is_some_and(|row| row.create_at <= cutoff) {
        return Ok(false);
    }
    let Some(root) = &post.root_id else {
        return Ok(true);
    };
    if cutoff == 0
        || (moderated_point
            && super::read_access::signed_root_is_visible(
                tx,
                root,
                &post.channel_id,
                cutoff,
                membership,
            )?)
    {
        return Ok(true);
    }
    // A limited thread needs a visible root. A previously observed flat page
    // confirms a visible position for the reply independently of its root.
    tx.prepare_cached(
        "SELECT EXISTS(SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2 AND create_at>?3)
            OR EXISTS(SELECT 1 FROM history_window_post p JOIN history_window w ON w.id=p.window_id
                       WHERE p.post_id=?4 AND p.collapsed=0 AND w.channel_id=?2)",
    )?
    .query_row(params![root, post.channel_id, cutoff, post.id], |row| {
        row.get(0)
    })
}

impl AccountHistory {
    /// Discard server-backed history after the mounted channel outruns its event buffer.
    pub fn discard_channel_history(&mut self, channel: &str) -> Result<(), HistoryError> {
        if !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidPost);
        }
        self.write(|tx| {
            advance_deletion_revision(tx, channel)?;
            tx.execute(super::departure::REMOVE_WINDOWS, [channel])?;
            tx.execute(super::departure::REMOVE_POSTS, [channel])?;
            tx.prepare_cached(
                "UPDATE history_body_access SET point_at=NULL WHERE channel_id=?1 AND point_at IS NOT NULL",
            )?
            .execute([channel])?;
            Ok(())
        })
    }

    pub(crate) fn begin_published_post_change(
        &mut self,
        target: PublishedPostTarget,
    ) -> Result<PublishedPostLoad, HistoryError> {
        if !is_mattermost_id(&target.user_id)
            || !is_mattermost_id(&target.id)
            || !is_mattermost_id(&target.channel_id)
            || target
                .root_id
                .as_deref()
                .is_some_and(|root| !is_mattermost_id(root) || root == target.id)
        {
            return Err(HistoryError::InvalidPost);
        }
        let owner = self.owner.clone();
        self.database
            .access(&owner, TransactionBehavior::Immediate, |tx| {
                if super::departure::is_departed(tx, &target.channel_id)? {
                    return Err(HistoryError::InvalidPost);
                }
                let membership = membership_revision(tx, &target.channel_id)?;
                if target.user_id != owner.account.user_id()
                    && !moderation_target_visible(tx, &target, membership)?
                {
                    return Err(HistoryError::InvalidPost);
                }
                Ok(PublishedPostLoad {
                    membership_revision: membership,
                    history: ChannelPostLoad::begin(tx, owner.clone(), target.channel_id.clone())?,
                    target,
                })
            })
    }

    pub(crate) fn store_published_post_change(
        &mut self,
        load: &PublishedPostLoad,
        change: &PostChange,
    ) -> Result<PublishedPostWrite, HistoryError> {
        if load.history.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        let target = &load.target;
        let channel = &target.channel_id;
        if change.identity()? != (target.id.as_str(), channel.as_str())
            || matches!(change, PostChange::Save(post) if !target.matches(post))
        {
            return Err(HistoryError::InvalidPost);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                if super::departure::is_departed(tx, channel)?
                    || membership_revision(tx, channel)? != load.membership_revision
                {
                    return Ok(PublishedPostWrite::Unavailable);
                }
                let mut read = tx.prepare_cached(READ)?;
                let prior = read
                    .query_row([&target.id], StoredPost::from_row)
                    .optional()?;
                if prior.as_ref().is_some_and(|post| !target.matches(post)) {
                    return Err(HistoryError::InvalidPost);
                }
                if let PostChange::Save(post) = change {
                    // Moderation can also have an exact signed address without a saved row.
                    // Own writes retain their existing channel revision check before the first row.
                    let moderated = target.user_id != self.owner.account.user_id();
                    let moderated_point = prior.is_none() && moderated;
                    let removed = if prior.is_some() {
                        false
                    } else if moderated_point {
                        !moderation_target_visible(tx, target, load.membership_revision)?
                    } else {
                        deletion_revision(tx, channel)? != load.history.revision
                    };
                    if moderated
                        && let Some(version) = super::read_access::known_version(tx, post)?
                        && version > post.update_at
                    {
                        if let Some(prior) = prior
                            && prior.update_at >= version
                            && super::read_access::visible(tx, &target.id)?
                        {
                            return Ok(PublishedPostWrite::Current {
                                post: Box::new(prior),
                            });
                        }
                        return Ok(PublishedPostWrite::Unavailable);
                    }
                    if removed
                        || !super::read_access::observe_edit(
                            tx,
                            post,
                            load.history.observation_order,
                        )?
                        || !confirmed_edit_is_visible(
                            tx,
                            post,
                            prior.as_ref(),
                            moderated_point,
                            load.membership_revision,
                        )?
                    {
                        return Ok(PublishedPostWrite::Unavailable);
                    }
                }
                write_changes(
                    tx,
                    &load.history,
                    std::slice::from_ref(change),
                    false,
                    target.root_id.is_none().then_some(target.id.as_str()),
                )?;
                match change {
                    PostChange::Save(_) => {
                        super::read_access::confirm_bodies(
                            tx,
                            std::slice::from_ref(change),
                            load.history.observation_order,
                        )?;
                        if !super::read_access::visible(tx, &target.id)? {
                            return Ok(PublishedPostWrite::Unavailable);
                        }
                        Ok(PublishedPostWrite::Current {
                            post: Box::new(read.query_row([&target.id], StoredPost::from_row)?),
                        })
                    }
                    PostChange::Remove { .. } => {
                        let event_root = if let Some(root) = &target.root_id {
                            ThreadSummary::invalidate_event(tx, channel, root)?
                                .then(|| read.query_row([root], StoredPost::from_row))
                                .transpose()?
                                .map(Box::new)
                        } else {
                            // Even an unsaved editor needs a new revision after this deletion.
                            super::drafts::write_draft(
                                tx,
                                channel,
                                &target.id,
                                super::drafts::DraftWrite {
                                    content: super::drafts::DraftContentChange::Clear,
                                    ..super::drafts::DraftWrite::default()
                                },
                            )?;
                            None
                        };
                        Ok(PublishedPostWrite::Removed { event_root })
                    }
                }
            })
    }

    pub fn begin_channel_load(
        &mut self,
        channel_id: &str,
    ) -> Result<ChannelPostLoad, HistoryError> {
        if !is_mattermost_id(channel_id) {
            return Err(HistoryError::InvalidPost);
        }
        let owner = self.owner.clone();
        self.write(|tx| ChannelPostLoad::begin(tx, owner, channel_id.to_owned()))
    }

    #[cfg(any(test, all(target_os = "android", feature = "native-http-check")))]
    pub(crate) fn begin_cached_post_observation(
        &mut self,
        post_id: String,
    ) -> Result<CachedPostObservation, HistoryError> {
        self.begin_post_observation(post_id, None)
    }

    pub(crate) fn begin_post_observation(
        &mut self,
        post_id: String,
        focused_channel: Option<String>,
    ) -> Result<CachedPostObservation, HistoryError> {
        if !is_mattermost_id(&post_id)
            || focused_channel
                .as_deref()
                .is_some_and(|id| !is_mattermost_id(id))
        {
            return Err(HistoryError::InvalidPost);
        }
        let owner = self.owner.clone();
        self.write(|tx| {
            let channel_revision = known_post_channel(tx, &post_id)?
                .map(|channel| {
                    deletion_revision(tx, &channel.id).map(|revision| (channel, revision))
                })
                .transpose()?;
            let focused_load = focused_channel
                .map(|id| ChannelPostLoad::begin(tx, owner.clone(), id))
                .transpose()?;
            let observation_order = match &focused_load {
                Some(load) => load.observation_order,
                None => reserve_observation(tx)?,
            };
            Ok(CachedPostObservation {
                owner,
                post_id,
                channel_revision,
                focused_load,
                observation_order,
            })
        })
    }

    pub(crate) fn observe_destination(
        &mut self,
        ticket: CachedPostObservation,
        channel: String,
        channel_joined: bool,
        team: Option<(String, bool)>,
    ) -> Result<CachedPostRead, HistoryError> {
        if ticket.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        if !is_mattermost_id(&channel)
            || team.as_ref().is_some_and(|(id, _)| !is_mattermost_id(id))
            || ticket
                .channel_revision
                .as_ref()
                .is_some_and(|(known, _)| known.id != channel)
        {
            return Err(HistoryError::InvalidPost);
        }
        self.write(|tx| {
            let order = ticket.observation_order;
            let newer_disagrees = |scope: &str, id: &str, joined: bool| {
                tx.prepare_cached(
                    "SELECT 1 FROM history_destination_proof
                     WHERE scope=?1 AND id=?2 AND observation>?3 AND joined<>?4",
                )?.exists(params![scope, id, order, joined])
            };
            let sidebar_disagrees = tx.prepare_cached(
                "SELECT 1 FROM channel_team_observation
                 WHERE channel_id=?1 AND observation>?2 AND (team_id IS NOT ?3 OR NOT ?4)",
            )?.exists(params![channel, order, team.as_ref().map(|(id, _)| id), channel_joined])?;
            // The info endpoint returns membership but no root ID. A reply can
            // disappear with its root between dispatch and completion.
            let prior_root = ticket.channel_revision.as_ref().and_then(|(post, _)| post.root_id.as_deref());
            let current = known_post_channel(tx, &ticket.post_id)?;
            let current_root = current.as_ref().and_then(|post| post.root_id.as_deref());
            let target_changed = tx.prepare_cached(
                "SELECT 1 FROM history_post_deletion WHERE channel_id=?1 AND post_id IN (?2,?3,?4) AND confirmed_at>?5
                 UNION ALL SELECT 1 FROM history_body_access WHERE post_id IN (?2,?3,?4) AND denied_at>?5",
            )?.exists(params![channel, ticket.post_id, prior_root, current_root, order])?;
            if sidebar_disagrees
                || target_changed
                || newer_disagrees("channel", &channel, channel_joined)?
                || membership_revision(tx, &channel)?.is_some_and(|stamp| stamp > order)
            {
                return Ok(CachedPostRead::Superseded);
            }
            if let Some((id, joined)) = &team {
                let roster_disagrees = tx.prepare_cached(
                    "SELECT 1 FROM history_roster_observation WHERE observation>?1
                       AND (EXISTS(SELECT 1 FROM joined_team WHERE team_id=?2))<>?3
                     UNION ALL SELECT 1 FROM permalink_team_departure
                       WHERE team_id=?2 AND observation>?1 AND ?3
                       AND NOT EXISTS(SELECT 1 FROM joined_team WHERE team_id=?2)",
                )?.exists(params![order, id, joined])?;
                if roster_disagrees || newer_disagrees("team", id, *joined)? {
                    return Ok(CachedPostRead::Superseded);
                }
            }
            let mut proof = tx.prepare_cached(
                "INSERT INTO history_destination_proof(scope,id,observation,joined) VALUES(?1,?2,?3,?4)
                 ON CONFLICT(scope,id) DO UPDATE SET observation=excluded.observation,joined=excluded.joined
                 WHERE excluded.observation>history_destination_proof.observation",
            )?;
            proof.execute(params!["channel", channel, order, channel_joined])?;
            if let Some((id, joined)) = &team {
                proof.execute(params!["team", id, order, joined])?;
                if !joined {
                    super::directory::remove_departed_team_at(tx, id, order)?;
                }
            }
            let within_team = team.is_none_or(|(_, joined)| joined);
            if !channel_joined || within_team {
                super::read_access::set_membership_at(tx, &channel, channel_joined, Some(order))?;
            }
            if channel_joined && within_team {
                Ok(CachedPostRead::Uncached)
            } else {
                Ok(CachedPostRead::Archived { channel_id: Some(channel) })
            }
        })
    }

    pub(crate) fn archive_cached_post(
        &mut self,
        ticket: CachedPostObservation,
    ) -> Result<CachedPostRead, HistoryError> {
        if ticket.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.write(|tx| {
            let channel = known_post_channel(tx, &ticket.post_id)?.map(|channel| channel.id);
            if let Some((known, revision)) = &ticket.channel_revision {
                if channel.as_ref() != Some(&known.id)
                    || deletion_revision(tx, &known.id)? != *revision
                {
                    return Ok(CachedPostRead::Superseded);
                }
            } else if let Some(id) = &channel
                && last_channel_invalidation(tx, id)?
                    .is_some_and(|order| order > ticket.observation_order)
            {
                return Ok(CachedPostRead::Superseded);
            }
            if !super::read_access::archive_body(
                tx,
                channel.as_deref(),
                &ticket.post_id,
                ticket.observation_order,
            )? {
                return Ok(CachedPostRead::Superseded);
            }
            Ok(CachedPostRead::Archived {
                channel_id: channel,
            })
        })
    }

    pub(crate) fn observe_cached_post(
        &mut self,
        ticket: CachedPostObservation,
        mut observation: PostObservation,
    ) -> Result<CachedPostRead, HistoryError> {
        if ticket.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        let focused_reply = observation.focused_reply.take();
        let ai = observation.ai_attribution.as_ref();
        let channel_mentions = encode_json(&observation.channel_mentions)?;
        let cards = observation
            .cards
            .as_deref()
            .map(cards::encode)
            .transpose()?;
        let channel_id = observation.channel_id.as_str();
        if !is_mattermost_id(channel_id)
            || ticket
                .channel_revision
                .as_ref()
                .is_some_and(|(channel, _)| channel.id != channel_id)
            || observation
                .event_reply_count
                .is_some_and(|count| count < 0 || observation.root_id.is_some())
            || observation
                .user_id
                .as_deref()
                .is_some_and(|id| !is_mattermost_id(id))
            || observation.create_at <= 0
            || observation
                .root_id
                .as_ref()
                .is_some_and(|id| !is_mattermost_id(id) || id == &ticket.post_id)
            || observation.update_at <= 0
            || matches!(ai, Some(AiAttribution::Source {user_id, ..}) if !is_mattermost_id(user_id))
        {
            return Err(HistoryError::InvalidPost);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                // The post may have reached SQLite while this first GET was in flight.
                let current = known_post_channel(tx, &ticket.post_id)?;
                if current
                    .as_ref()
                    .is_some_and(|channel| channel.id != channel_id)
                {
                    return Err(HistoryError::InvalidPost);
                }
                if super::departure::is_departed(tx, channel_id)? {
                    return Ok(CachedPostRead::Unavailable);
                }
                let stored = current.is_some_and(|channel| channel.stored);
                let invalidated = if let Some((known, revision)) = ticket.channel_revision {
                    if known.stored && !stored {
                        return Ok(CachedPostRead::Unavailable);
                    }
                    deletion_revision(tx, channel_id)? != revision
                } else {
                    last_channel_invalidation(tx, channel_id)?
                        .is_some_and(|order| order > ticket.observation_order)
                };
                if invalidated {
                    return Ok(CachedPostRead::Superseded);
                }
                if !super::read_access::observe_point(
                    tx,
                    &ticket.post_id,
                    &observation,
                    ticket.observation_order,
                )? {
                    return Ok(CachedPostRead::Superseded);
                }
                let mut wrote_reply = false;
                if let Some(reply) = focused_reply {
                    let load = ticket
                        .focused_load
                        .as_ref()
                        .ok_or(HistoryError::InvalidPost)?;
                    if reply.id != ticket.post_id
                        || reply.channel_id != load.channel_id
                        || reply.channel_id != channel_id
                        || reply.root_id.is_none()
                        || reply.root_id != observation.root_id
                        || reply.create_at != observation.create_at
                        || reply.update_at != observation.update_at
                        || observation.user_id.as_ref() != Some(&reply.user_id)
                    {
                        return Err(HistoryError::InvalidPost);
                    }
                    if !load.is_current(tx)?
                        || !super::read_access::observe_edit(tx, &reply, load.observation_order)?
                    {
                        return Ok(CachedPostRead::Superseded);
                    }
                    if !tx
                        .prepare_cached(VISIBLE_VERSION_AT_LEAST)?
                        .exists(params![reply.id, reply.update_at])?
                    {
                        let body = PostChange::Save(reply);
                        write_changes(tx, load, [&body], false, None)?;
                        super::read_access::confirm_bodies(tx, [&body], load.observation_order)?;
                        wrote_reply = true;
                    }
                    if !super::read_access::visible(tx, &ticket.post_id)? {
                        return Ok(CachedPostRead::Unavailable);
                    }
                } else if !stored {
                    return Ok(CachedPostRead::Uncached);
                }
                // A focused reply can supply the excluded cursor body. Only a page proves adjacency.
                let (ai_source, ai_has_username) = ai.map(AiAttribution::columns).unzip();
                let count = tx.prepare_cached(CONFIRM_OBSERVATIONS)?.execute(params![
                    ticket.post_id,
                    observation.webhook_author.as_ref().map(|_| true),
                    observation.display_priority,
                    observation
                        .display_priority
                        .map(|_| ticket.observation_order),
                    ai_source,
                    ai_has_username,
                    channel_id,
                    observation.update_at,
                    encode_json(&observation.channel_event)?,
                    channel_mentions,
                    channel_mentions.as_ref().map(|_| ticket.observation_order),
                    encode_json(&observation.webhook_author)?,
                ])?;
                let counted = if let Some(reply_count) = observation.event_reply_count {
                    ThreadSummary {
                        reply_count,
                        last_reply_at: 0,
                        participant_ids: None,
                    }
                    .store(
                        tx,
                        &ticket.post_id,
                        observation.update_at,
                        ticket.observation_order,
                        true,
                    )?
                } else {
                    false
                };
                let accepted_cards = if let Some(payload) = cards {
                    cards::store(
                        tx,
                        &ticket.post_id,
                        channel_id,
                        observation.update_at,
                        ticket.observation_order,
                        &payload,
                    )?
                } else {
                    false
                };
                let accepted_acknowledgements =
                    if let Some(acknowledgements) = &observation.acknowledgements {
                        post_acknowledgements::store(
                            tx,
                            &ticket.post_id,
                            channel_id,
                            observation.update_at,
                            ticket.observation_order,
                            acknowledgements,
                        )?
                    } else {
                        false
                    };
                let accepted_reminder = if let Some(target) = &observation.reminder_target {
                    post_reminders::store(
                        tx,
                        &ticket.post_id,
                        channel_id,
                        observation.update_at,
                        ticket.observation_order,
                        target,
                    )?
                } else {
                    false
                };
                let snapshot = tx
                    .prepare_cached(
                        "SELECT cards,card_update_at,card_observation,
                                acknowledgement_observation,acknowledgements,
                                reminder_observation,reminder_target,reminder_update_at,
                                CASE WHEN update_at=?3 THEN channel_mentions END,
                                CAST(channel_mentions_observation AS TEXT)
                           FROM history_post WHERE id=?1 AND channel_id=?2",
                    )?
                    .query_row(
                        params![ticket.post_id, channel_id, observation.update_at],
                        |row| {
                            Ok((
                                cards::snapshot(row)?,
                                post_acknowledgements::from_row(row, 3, 4)?,
                                post_reminders::from_row(row, 5, 6, &ticket.post_id)?,
                                StoredChannelMentions::from_row(row, 8)?.map(Box::new),
                            ))
                        },
                    )
                    .optional()?;
                Ok(match snapshot {
                    Some((cards, acknowledgements, reminder, channel_mentions)) => {
                        let discussion = if counted
                            && super::read_access::visible(tx, &ticket.post_id)?
                        {
                            Some(Box::new(
                                tx.prepare_cached(StoredThreadSummary::READ)?
                                    .query_row([&ticket.post_id], StoredThreadSummary::from_row)?,
                            ))
                        } else {
                            None
                        };
                        CachedPostRead::Cached {
                            discussion,
                            changed: wrote_reply
                                || counted
                                || accepted_cards
                                || accepted_acknowledgements
                                || accepted_reminder
                                || count != 0,
                            cards,
                            acknowledgements,
                            channel_mentions,
                            reminder,
                        }
                    }
                    None => CachedPostRead::Unavailable,
                })
            })
    }

    /// The thread index does not enforce history limits. For a previously restricted root,
    /// only the accepted SQLite body can supply its preview.
    pub(crate) fn check_thread_previews(
        &mut self,
        previews: &[ThreadPreview],
    ) -> Result<HashMap<String, Option<StoredPost>>, HistoryError> {
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                let checked = checked_previews(tx, previews.iter())?;
    // The index identifies the channel for future exact archive receipts.
    // It supplies neither a body version nor proof of access.
    let mut associate = tx.prepare_cached("INSERT INTO history_body_access(post_id,channel_id) VALUES(?1,?2)
                ON CONFLICT(post_id) DO UPDATE SET channel_id=excluded.channel_id WHERE channel_id IS NULL")?;
                for preview in previews {
                    associate.execute(params![preview.id, preview.channel_id])?;
                }
                Ok(checked)
            })
    }

    pub fn read_post(&mut self, id: &str) -> Result<Option<StoredPost>, HistoryError> {
        self.read_post_for_channel(id, None)
    }

    /// Check membership and read the quoted source using the same database snapshot.
    pub(crate) fn read_post_for_channel(
        &mut self,
        id: &str,
        member_channel: Option<&str>,
    ) -> Result<Option<StoredPost>, HistoryError> {
        self.read_post_for_team(id, member_channel, None)
    }

    pub(crate) fn read_post_for_team(
        &mut self,
        id: &str,
        member_channel: Option<&str>,
        source_team: Option<&str>,
    ) -> Result<Option<StoredPost>, HistoryError> {
        if !is_mattermost_id(id) {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| read_permitted_post(tx, id, member_channel, source_team))
    }

    // A null entry in read_saved_quotes is ambiguous: an absent body can be fetched,
    // a hidden body cannot. Recheck the referring post in the same snapshot.
    pub(super) fn missing_quote(
        &mut self,
        channel: &str,
        post: &str,
    ) -> Result<Option<QuoteReference>, HistoryError> {
        self.read(|tx| {
            let Some(target) = read_permitted_post(tx, post, Some(channel), None)?
                .and_then(|row| row.cards?.iter().find_map(IntegrationCard::quote))
            else {
                return Ok(None);
            };
            let id = &target.post_id;
            let source = &target.channel_id;
            if tx
                .prepare_cached(QUOTE_PARENT_REVOKED)?
                .exists(params![channel, post])?
            {
                return Ok(None);
            }
            // Only the parent has a cached body to confirm after rejoining.
            // For an unseen source, check current membership and any specific denial.
            if let Some(name) = target.source_team.as_deref()
                && super::departure::joined_permalink_team(tx, Some(source), name)?.is_none()
            {
                return Ok(None);
            }
            let known = known_post_channel(tx, id)?;
            // A signed anchor can establish a reply's root before we have
            // either body. A deletion of that root also covers this reply.
            let root = known.as_ref().and_then(|row| row.root_id.as_deref());
            if id == post
                || known
                    .as_ref()
                    .is_some_and(|row| row.stored || row.id != *source)
                || super::read_access::known_hidden(tx, id)?
                || channel_post_revoked(tx, source, id, root)?
                || tx
                    .prepare_cached(QUOTE_DELETED)?
                    .exists(params![source, id, root])?
            {
                return Ok(None);
            }
            if let Some((created, observed)) = known.as_ref().and_then(|row| row.point)
                && super::read_access::document_cutoff(tx, source, id, root, created, observed)?
            {
                return Ok(None);
            }
            Ok(Some(target))
        })
    }

    pub(crate) fn read_saved_quotes(
        &mut self,
        references: &[QuoteReference],
    ) -> Result<Vec<Option<StoredPost>>, HistoryError> {
        if references.iter().any(|reference| {
            !is_mattermost_id(&reference.post_id) || !is_mattermost_id(&reference.channel_id)
        }) {
            return Err(HistoryError::InvalidPost);
        }
        self.read(|tx| {
            references
                .iter()
                .map(|reference| {
                    read_permitted_post(
                        tx,
                        &reference.post_id,
                        Some(&reference.channel_id),
                        reference.source_team.as_deref(),
                    )
                })
                .collect()
        })
    }

    pub(crate) fn document_observation(&mut self) -> Result<i64, HistoryError> {
        self.read(|tx| Ok(reactions::projection(tx).optional()?.unwrap_or_default()))
    }

    pub(crate) fn attachment_access(
        &mut self,
        request: &AttachmentRequest,
    ) -> Result<DocumentAccess, HistoryError> {
        self.read(|tx| request.access(tx))
    }

    pub(crate) fn video_access_is_current(
        &mut self,
        request: &AttachmentRequest,
        grant: &DocumentAccess,
    ) -> Result<bool, HistoryError> {
        self.read(|tx| {
            if request.post.is_none() {
                return Ok(request.access(tx)? == *grant);
            }
            // A post-backed stream checks its own row, root, file and permissions
            // on every range. Deleting a different post does not revoke that stream.
            let current = request.evaluate(tx, false)?;
            Ok(matches!((grant, current),
                (DocumentAccess::Granted { channel, membership, .. },
                 DocumentAccess::Granted { channel: now, membership: revision, .. })
                    if *channel == now && *membership == revision))
        })
    }

    pub(crate) fn card_image_visibility(
        &mut self,
        channel: &str,
        post: &str,
    ) -> Result<CardImageVisibility, HistoryError> {
        self.read(|tx| {
            let post_version = tx
                .prepare_cached(
                    "SELECT max(update_at,coalesce(card_update_at,0)) FROM history_post
                     WHERE id=?1 AND channel_id=?2",
                )?
                .query_row(params![post, channel], |row| row.get(0))
                .optional()?;
            Ok(CardImageVisibility {
                membership_revision: membership_revision(tx, channel)?,
                departed: super::departure::is_departed(tx, channel)?,
                deletion_revision: deletion_revision(tx, channel)?,
                post_version,
            })
        })
    }

    pub fn apply_channel_page(
        &mut self,
        load: ChannelPostLoad,
        changes: &[PostChange],
    ) -> Result<PageWrite, HistoryError> {
        Ok(self.store_page(load, changes, None, &[])?.window)
    }

    /// Return the rows that survived the transaction, including a newer saved version.
    pub(crate) fn apply_channel_events(
        &mut self,
        load: ChannelPostLoad,
        changes: Vec<PostChange>,
        archived: Vec<String>,
        deleted_reply_roots: &[String],
    ) -> Result<PostEventWrite, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                load.commit_events(tx, changes, archived, deleted_reply_roots)
            })
    }

    pub fn apply_channel_window(
        &mut self,
        load: ChannelPostLoad,
        page: &ChannelHistoryPage,
    ) -> Result<PageWrite, HistoryError> {
        Ok(self.commit_channel_window(load, page)?.window)
    }

    pub fn commit_channel_window(
        &mut self,
        load: ChannelPostLoad,
        page: &ChannelHistoryPage,
    ) -> Result<PageCommit, HistoryError> {
        self.commit_with_previews(load, page, &[])
    }

    pub(crate) fn commit_with_previews(
        &mut self,
        load: ChannelPostLoad,
        page: &ChannelHistoryPage,
        previews: &[ThreadPreview],
    ) -> Result<PageCommit, HistoryError> {
        self.store_page(load, &page.changes, Some(page), previews)
    }

    fn store_page(
        &mut self,
        load: ChannelPostLoad,
        changes: &[PostChange],
        page: Option<&ChannelHistoryPage>,
        previews: &[ThreadPreview],
    ) -> Result<PageCommit, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                let mut receipt = PageCommit {
                    window: PageWrite::Superseded,
                    confirmed: vec![],
                    reaction_updates: None,
                    channel_mention_snapshots: HashMap::new(),
                    card_snapshots: HashMap::new(),
                    thread_summary_snapshots: HashMap::new(),
                    withheld: vec![],
                    preview_access: None,
                    retained_order: vec![],
                };
                if !load.is_current(tx)? {
                    return Ok(receipt);
                }

                let scope = page.and_then(ChannelHistoryPage::restricted_scope);
                let candidates = if let Some((channel, Some(root))) = scope {
                    Some(
                        tx.prepare_cached(THREAD_CANDIDATES)?
                            .query_row(params![channel, root], |r| r.get::<_, String>(0))?,
                    )
                } else {
                    None
                };
                receipt.window = write_page(tx, &load, changes, page, &mut receipt)?;
                receipt.thread_summary_snapshots =
                    confirmed_thread_summary_snapshots(tx, changes, &receipt.confirmed)?;
                receipt.channel_mention_snapshots =
                    confirmed_channel_mentions(tx, changes, &receipt.confirmed)?;
                if let Some((channel_id, thread_id)) = scope {
                    let bodies = checked_previews(
                        tx,
                        previews.iter().filter(|p| {
                            p.channel_id == channel_id && thread_id.is_none_or(|id| id == p.id)
                        }),
                    )?;
                    receipt.preview_access = Some(PreviewAccess {
                        channel_id: channel_id.to_owned(),
                        thread_id: thread_id.map(str::to_owned),
                        bodies,
                    });
                    // A cutoff may survive even when its cursor does not. Publish the exact
                    // bodies it still hides after all confirmations in this transaction.
                    receipt.withheld = if let Some(ids) = candidates {
                        tx.prepare_cached(WITHHELD_THREAD)?
                            .query_map(params![ids, load.observation_order], |r| r.get(0))?
                            .collect::<Result<_, _>>()?
                    } else {
                        tx.prepare_cached(WITHHELD_BODIES)?
                            .query_map(params![channel_id, load.observation_order], |r| r.get(0))?
                            .collect::<Result<_, _>>()?
                    };
                }
                Ok(receipt)
            })
    }
}

fn checked_previews<'a>(
    tx: &Transaction<'_>,
    previews: impl Iterator<Item = &'a ThreadPreview>,
) -> Result<HashMap<String, Option<StoredPost>>, HistoryError> {
    let mut query = tx.prepare_cached(THREAD_PREVIEW_LIMIT)?;
    let mut checked = HashMap::new();
    for preview in previews {
        if !is_mattermost_id(&preview.id)
            || !is_mattermost_id(&preview.channel_id)
            || preview.create_at <= 0
            || preview.update_at <= 0
        {
            return Err(HistoryError::InvalidPost);
        }
        if !query.query_row(
            params![preview.id, preview.channel_id, preview.create_at],
            |row| row.get::<_, bool>(0),
        )? {
            continue;
        }
        let post = if super::read_access::visible(tx, &preview.id)? {
            tx.prepare_cached(READ)?
                .query_row([&preview.id], StoredPost::from_row)
                .optional()?
                .filter(|post| {
                    post.channel_id == preview.channel_id
                        && post.root_id.is_none()
                        && post.create_at == preview.create_at
                        && post.update_at >= preview.update_at
                })
        } else {
            None
        };
        checked.insert(preview.id.clone(), post);
    }
    Ok(checked)
}

fn write_page(
    tx: &Transaction<'_>,
    load: &ChannelPostLoad,
    changes: &[PostChange],
    page: Option<&ChannelHistoryPage>,
    receipt: &mut PageCommit,
) -> Result<PageWrite, HistoryError> {
    let mut current = true;
    if let Some(page) = page {
        page.validate(&load.channel_id)?;
        current = super::read_access::observe(tx, page, load.observation_order)?;
        if current
            && matches!(page.source, WindowSource::Thread { .. })
            && let Some(cutoff) = page.first_inaccessible_post_time
        {
            return Ok(PageWrite::Inaccessible {
                first_inaccessible_post_time: cutoff,
            });
        }
    }
    let independent_bodies =
        !current || page.is_some_and(|p| matches!(p.source, WindowSource::Thread { .. }));
    let mut accepted = Vec::with_capacity(changes.len());
    let mut seen = HashSet::new();
    for change in changes {
        if independent_bodies {
            change.checked_id(&load.channel_id, &mut seen)?;
            if let PostChange::Save(post) = change
                && !super::read_access::observe_edit(tx, post, load.observation_order)?
            {
                continue;
            }
        }
        accepted.push(change);
    }
    // A paginated thread cannot certify adjacency across a newer refusal.
    // Keep the accepted bodies and let a fresh page update the saved interval.
    if accepted.len() != changes.len()
        && page.is_some_and(|p| matches!(p.source, WindowSource::Thread { page: Some(_), .. }))
    {
        current = false;
    }
    let (removed, reaction_updates) = write_changes(
        tx,
        load,
        accepted.iter().copied(),
        page.is_some_and(ChannelHistoryPage::includes_thread_summaries),
        None,
    )?;
    if let Some(page) = page {
        super::read_access::confirm_bodies(tx, accepted.iter().copied(), load.observation_order)?;
        // A current thread page already returns ordered snapshots for its
        // root and replies. Other pages need the winner with each notice.
        let ordered = current && matches!(page.source, WindowSource::Thread { .. });
        confirm_visible_changes(
            tx,
            accepted,
            &mut receipt.confirmed,
            (!ordered).then_some(&mut receipt.card_snapshots),
        )?;
        if let Some(mut updates) = reaction_updates {
            let visible: HashSet<_> = receipt.confirmed.iter().map(String::as_str).collect();
            updates.post_ids.retain(|id| visible.contains(id.as_str()));
            if !updates.post_ids.is_empty() {
                receipt.reaction_updates = Some(updates);
            }
        }
        if !current {
            return windows::record(
                tx,
                page,
                &removed,
                load.observation_order,
                current,
                &mut receipt.retained_order,
            );
        }
        if page.order.is_empty()
            && let WindowSource::Focused { thread_cutoff, .. } = page.source
            && thread_cutoff > 0
        {
            return Ok(PageWrite::Inaccessible {
                first_inaccessible_post_time: thread_cutoff,
            });
        }
        if matches!(page.source, WindowSource::Thread { .. }) {
            let accepted: HashSet<_> = receipt.confirmed.iter().map(String::as_str).collect();
            let mut newer_bodies = HashMap::new();
            let mut body = tx.prepare_cached(READ)?;
            let projection = reactions::projection(tx)?;
            let mut read = tx.prepare_cached(
                            "SELECT cards,card_update_at,card_observation,reactions,
                                    acknowledgement_observation,acknowledgements,
                                    reminder_observation,reminder_target,reminder_update_at,c.pending_id
                               FROM history_post p LEFT JOIN post_confirmation c ON c.post_id=p.id
                               WHERE p.id=?1 AND p.channel_id=?2",
                        )?;
            let mut pending_post_ids = HashMap::new();
            let mut cards = Vec::with_capacity(changes.len());
            let mut reactions = Vec::with_capacity(changes.len());
            let mut acknowledgements = Vec::with_capacity(changes.len());
            let mut reminders = Vec::with_capacity(changes.len());
            for change in changes {
                let (id, channel) = change.identity()?;
                // A page can still own its cursor after losing a body edit to a newer read.
                if let PostChange::Save(received) = change
                    && !accepted.contains(id)
                    && super::read_access::visible(tx, id)?
                {
                    let stored = body.query_row([id], StoredPost::from_row)?;
                    if stored.update_at > received.update_at
                        && stored.channel_id == received.channel_id
                        && stored.root_id == received.root_id
                    {
                        newer_bodies.insert(id.to_owned(), stored);
                    }
                }
                if !accepted.contains(id) && !newer_bodies.contains_key(id) {
                    cards.push(None);
                    reactions.push(None);
                    acknowledgements.push(None);
                    reminders.push(None);
                    continue;
                }
                let (card_snapshot, reaction_rows, acknowledgement_state, reminder, pending_id) =
                    read.query_row(params![id, channel], |row| {
                        Ok((
                            cards::snapshot(row)?,
                            reactions::from_row(row, 3, id, channel)?
                                .map(|rows| ReactionSnapshot::at(rows, projection)),
                            post_acknowledgements::from_row(row, 4, 5)?,
                            post_reminders::from_row(row, 6, 7, id)?,
                            row.get::<_, Option<String>>(9)?,
                        ))
                    })?;
                if let Some(pending_id) = pending_id {
                    pending_post_ids.insert(id.to_owned(), pending_id);
                }
                cards.push(card_snapshot);
                reactions.push(reaction_rows);
                acknowledgements.push(acknowledgement_state);
                reminders.push(reminder);
            }
            let reminders = reminders.iter().any(Option::is_some).then_some(reminders);
            if let WindowSource::Thread {
                root_id,
                page: Some(bounds),
            } = &page.source
            {
                super::thread_windows::record(
                    tx,
                    &page.channel_id,
                    root_id,
                    bounds,
                    changes,
                    load.observation_order,
                )?;
            }
            return Ok(PageWrite::Thread {
                newer_bodies,
                pending_post_ids,
                cards,
                reactions,
                acknowledgements,
                reminders,
            });
        }
        return windows::record(
            tx,
            page,
            &removed,
            load.observation_order,
            current,
            &mut receipt.retained_order,
        );
    }
    Ok(PageWrite::Applied)
}

impl StoredThreadSummary {
    const READ: &str = "SELECT s.reply_count,s.last_reply_at,s.participant_ids,s.point_reply_count,CAST(clock.priority AS TEXT)
         FROM history_post_observation clock LEFT JOIN history_thread_summary s ON s.post_id=?1 WHERE clock.owner=1";

    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            thread_summary: ThreadSummary::from_row(row, 0)?,
            thread_summary_observation: row.get(4)?,
        })
    }
}

fn confirmed_thread_summary_snapshots(
    tx: &Transaction<'_>,
    changes: &[PostChange],
    confirmed: &[String],
) -> rusqlite::Result<HashMap<String, StoredThreadSummary>> {
    let confirmed: HashSet<_> = confirmed.iter().map(String::as_str).collect();
    let mut snapshots = HashMap::new();
    let mut read = tx.prepare_cached(StoredThreadSummary::READ)?;
    for change in changes {
        if let PostChange::Save(post) = change
            && post.thread_summary.is_some()
            && confirmed.contains(post.id.as_str())
        {
            let committed = read.query_row([&post.id], StoredThreadSummary::from_row)?;
            snapshots.insert(post.id.clone(), committed);
        }
    }
    Ok(snapshots)
}

fn confirmed_channel_mentions(
    tx: &Transaction<'_>,
    changes: &[PostChange],
    confirmed: &[String],
) -> rusqlite::Result<HashMap<String, StoredChannelMentions>> {
    let confirmed: HashSet<_> = confirmed.iter().map(String::as_str).collect();
    let mut snapshots = HashMap::new();
    let mut read = tx.prepare_cached(
        "SELECT channel_mentions, CAST(channel_mentions_observation AS TEXT)
         FROM history_post WHERE id=?1 AND update_at=?2",
    )?;
    for change in changes {
        if let PostChange::Save(post) = change
            && post.message.contains('~')
            && confirmed.contains(post.id.as_str())
            && let Some(snapshot) = read.query_row(params![post.id, post.update_at], |row| {
                StoredChannelMentions::from_row(row, 0)
            })?
        {
            snapshots.insert(post.id.clone(), snapshot);
        }
    }
    Ok(snapshots)
}

pub(super) const VISIBLE_CHANGE: &str = "SELECT cards, card_update_at, card_observation FROM history_visible_post WHERE id=?1 AND update_at=?2";

fn confirm_visible_changes<'a>(
    tx: &Transaction<'_>,
    changes: impl IntoIterator<Item = &'a PostChange>,
    confirmed: &mut Vec<String>,
    mut snapshots: Option<&mut HashMap<String, CardSnapshot>>,
) -> rusqlite::Result<()> {
    let mut visible = tx.prepare_cached(VISIBLE_CHANGE)?;
    for change in changes {
        match change {
            PostChange::Save(post) => {
                let mut rows = visible.query(params![post.id, post.update_at])?;
                let Some(row) = rows.next()? else { continue };
                confirmed.push(post.id.clone());
                if let Some(cards) = snapshots.as_deref_mut()
                    && let Some(snapshot) = cards::snapshot(row)?
                {
                    cards.insert(post.id.clone(), snapshot);
                }
            }
            PostChange::Remove { id, .. } => confirmed.push(id.clone()),
        }
    }
    Ok(())
}

fn write_changes<'a>(
    tx: &Transaction<'_>,
    load: &ChannelPostLoad,
    changes: impl IntoIterator<Item = &'a PostChange>,
    full_thread_summaries: bool,
    signed_root: Option<&str>,
) -> Result<(HashSet<String>, Option<CommittedReactions>), HistoryError> {
    let channel = load.channel_id.as_str();
    let mut previous = tx.prepare_cached(
        "SELECT channel_id, update_at, create_at, root_id FROM history_post WHERE id = ?1",
    )?;
    let mut save = tx.prepare_cached(SAVE)?;
    let mut ids = HashSet::new();
    let mut removals = Vec::new();
    let mut reaction_posts = Vec::new();
    for change in changes {
        let id = change.checked_id(channel, &mut ids)?;
        let stored = previous
            .query_row([id], |r| {
                Ok(PreviousPost {
                    channel_id: r.get(0)?,
                    update_at: r.get(1)?,
                    create_at: r.get(2)?,
                    root_id: r.get(3)?,
                })
            })
            .optional()?;
        if stored.as_ref().is_some_and(|row| row.channel_id != channel) {
            return Err(HistoryError::InvalidPost);
        }
        match change {
            PostChange::Save(p) => {
                if p.user_id == load.owner.account.user_id()
                    && let Some(pending_id) = &p.pending_post_id
                {
                    super::confirmation::attach(
                        tx,
                        pending_id,
                        &p.id,
                        channel,
                        p.root_id.as_deref(),
                    )?;
                }
                if let Some(summary) = &p.thread_summary {
                    if p.root_id.is_some()
                        || (!full_thread_summaries
                            && (!p.post_type.starts_with("system_")
                                || p.post_type == "system_auto_responder"
                                || summary.last_reply_at != 0
                                || summary.participant_ids.is_some()))
                    {
                        return Err(HistoryError::InvalidPost);
                    }
                    summary.validate()?;
                }
                if let Some(attachments) = &p.attachments {
                    attachments.validate()?;
                }
                let cards = p.cards.as_deref().map(cards::encode).transpose()?;
                let reactions = p
                    .reactions
                    .as_deref()
                    .map(|rows| reactions::encode(rows, id, channel))
                    .transpose()?;
                let store_reminder = || -> Result<(), HistoryError> {
                    if let Some(target) = &p.reminder_target {
                        post_reminders::store(
                            tx,
                            id,
                            channel,
                            p.update_at,
                            load.observation_order,
                            target,
                        )?;
                    }
                    Ok(())
                };
                let old_version = stored.as_ref().map(|row| row.update_at);
                if old_version.is_some_and(|version| version > p.update_at) {
                    store_reminder()?;
                    continue;
                }
                let event = encode_json(&p.channel_event)?;
                let webhook_author = if p.from_webhook == Some(true) {
                    encode_json(&p.webhook_author)?
                } else {
                    None
                };
                let channel_mentions = encode_json(&p.channel_mentions)?;
                let mention_stamp = channel_mentions.as_ref().map(|_| load.observation_order);
                let newer = old_version != Some(p.update_at);
                let priority = p.display_priority;
                let stamp = priority.map(|_| load.observation_order);
                let (ai_source, ai_has_username) = p
                    .ai_attribution
                    .as_ref()
                    .map(AiAttribution::columns)
                    .unzip();
                if newer {
                    if let Some(old) = &stored {
                        if old.create_at != p.create_at {
                            windows::move_post_time(tx, id, p.create_at)?;
                        }
                        if old.create_at != p.create_at || old.root_id != p.root_id {
                            let old_root = old.root_id.as_deref().unwrap_or(id);
                            let new_root = p.root_id.as_deref().unwrap_or(id);
                            // Body revision decides placement. Even a newer request can
                            // have published adjacency for the now superseded key.
                            tx.execute(
                                "DELETE FROM thread_window WHERE channel_id=?1 AND root_id IN (?2,?3)",
                                params![channel, old_root, new_root],
                            )?;
                            super::thread_windows::invalidate(
                                tx,
                                channel,
                                old_root,
                                load.observation_order,
                            )?;
                            if new_root != old_root {
                                super::thread_windows::invalidate(
                                    tx,
                                    channel,
                                    new_root,
                                    load.observation_order,
                                )?;
                            }
                        }
                    }
                    save.execute(params![
                        p.id,
                        p.channel_id,
                        p.user_id,
                        p.root_id,
                        p.create_at,
                        p.update_at,
                        p.edit_at,
                        p.post_type,
                        p.message,
                        p.message_source,
                        p.hashtags,
                        p.is_pinned,
                        p.from_webhook,
                        priority,
                        stamp,
                        ai_source,
                        ai_has_username,
                        event,
                        channel_mentions,
                        mention_stamp,
                        webhook_author,
                    ])?;
                } else if event.is_some()
                    || priority.is_some()
                    || p.from_webhook.is_some()
                    || ai_source.is_some()
                    || channel_mentions.is_some()
                {
                    tx.prepare_cached(CONFIRM_OBSERVATIONS)?.execute(params![
                        id,
                        p.from_webhook,
                        priority,
                        stamp,
                        ai_source,
                        ai_has_username,
                        channel,
                        p.update_at,
                        event,
                        channel_mentions,
                        mention_stamp,
                        webhook_author,
                    ])?;
                }
                if let Some(payload) = cards {
                    cards::store(
                        tx,
                        id,
                        channel,
                        p.update_at,
                        load.observation_order,
                        &payload,
                    )?;
                }
                if let Some(payload) = reactions
                    && reactions::store(
                        tx,
                        id,
                        channel,
                        p.update_at,
                        load.observation_order,
                        &payload,
                    )?
                {
                    reaction_posts.push(id.to_owned());
                }
                if let Some(acknowledgements) = &p.acknowledgements {
                    post_acknowledgements::store(
                        tx,
                        id,
                        channel,
                        p.update_at,
                        load.observation_order,
                        acknowledgements,
                    )?;
                }
                store_reminder()?;
                attachments::store(tx, p, load.observed_attachments)?;
                if let Some(summary) = &p.thread_summary {
                    summary.store(
                        tx,
                        &p.id,
                        p.update_at,
                        load.observation_order,
                        !full_thread_summaries,
                    )?;
                }
            }
            PostChange::Remove { .. } => removals.push(id),
        }
    }
    let reaction_updates = if reaction_posts.is_empty() {
        None
    } else {
        // Readers need a publication order independent of the dispatch order of
        // a REST page. Only a transaction that changed reactions advances it.
        Some(CommittedReactions {
            post_ids: reaction_posts,
            observation: reserve_observation(tx)?.to_string(),
        })
    };
    let mut removed = HashSet::new();
    if !removals.is_empty() {
        // Remember affected IDs only for this transaction, including replies to a deleted root.
        let mut replies = tx.prepare_cached(REPLIES_TO_REMOVE)?;
        let mut remove = tx.prepare_cached(REMOVE)?;
        let mut forget_point = tx.prepare_cached(
            "UPDATE history_body_access SET point_at=NULL
             WHERE post_id=?2 AND channel_id=?1 AND point_at IS NOT NULL",
        )?;
        let mut forget_reply_points = tx.prepare_cached(
            "UPDATE history_body_access SET point_at=NULL
             WHERE channel_id=?1 AND point_root_id=?2 AND point_at IS NOT NULL",
        )?;
        // The server can apply a deletion after a later GET has already started.
        // Fence the pending destination at commit, but preserve the request
        // observation for ordering competing evidence about the readonly draft.
        let confirmed = advance_deletion_revision(tx, channel)?;
        for &id in &removals {
            let is_root = signed_root == Some(id) || tx
                .prepare_cached(
                    "SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2 AND root_id IS NULL",
                )?
                .exists(params![id, channel])?;
            super::read_access::record_post_deletion(
                tx,
                channel,
                id,
                is_root,
                load.observation_order,
                confirmed,
            )?;
            removed.insert(id.to_owned());
            for affected_id in replies.query_map(params![channel, id], |r| r.get(0))? {
                removed.insert(affected_id?);
            }
        }
        windows::forget_posts(tx, channel, &removed)?;
        for id in &removed {
            remove.execute(params![channel, id])?;
        }
        for id in removals {
            forget_point.execute(params![channel, id])?;
            forget_reply_points.execute(params![channel, id])?;
            super::confirmation::remove_confirmed(tx, channel, id)?;
        }
    }
    Ok((removed, reaction_updates))
}
