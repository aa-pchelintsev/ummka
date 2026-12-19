use super::composer_preferences::ObservedComposerPreferences;
use super::{AccountHistory, ConversationVisibility, HistoryError, HistoryOwner, visibility};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Deserializer, Serialize, de::DeserializeOwned};
use std::collections::BTreeMap;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedDisplayLanguage {
    locale: String,
    profile_updated_at: i64,
}

const READ_DISPLAY_LANGUAGE: &str =
    "SELECT locale,profile_updated_at FROM account_display_language WHERE owner=1";

impl SavedDisplayLanguage {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            locale: row.get(0)?,
            profile_updated_at: row.get(1)?,
        })
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum NameFormat {
    Username,
    NicknameFullName,
    FullName,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum ThreadMode {
    Disabled,
    DefaultOff,
    DefaultOn,
    AlwaysOn,
}

#[derive(Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SidebarPreferences {
    #[serde(skip_serializing_if = "Option::is_none")]
    composer_keys: Option<ComposerKeys>,
    #[serde(skip_serializing_if = "Option::is_none")]
    display: Option<DisplayPreferences>,
    name_format: Option<NameFormat>,
    collapsed_threads: Option<bool>,
    separate_unreads: Option<bool>,
    limit: Option<u64>,
    pub(super) direct_shown: BTreeMap<String, bool>,
    pub(super) group_shown: BTreeMap<String, bool>,
    pub(super) view_times: BTreeMap<String, u64>,
    #[serde(default, skip_serializing)]
    pub(super) precise_visibility: Option<ConversationVisibility>,
    #[serde(default, skip_serializing)]
    pub(super) composer_preferences: Option<ObservedComposerPreferences>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ComposerKeys {
    send_on_ctrl_enter: bool,
    code_block_on_ctrl_enter: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DisplayPreferences {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    collapse_previews: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    link_previews: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    show_post_presence: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    click_to_reply: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    render_emoticons: Option<bool>,
    use_military_time: bool,
    one_click_reactions_enabled: bool,
}

impl SidebarPreferences {
    pub(super) fn valid(&self) -> bool {
        self.direct_shown
            .iter()
            .chain(&self.group_shown)
            .all(|(id, shown)| *shown && is_mattermost_id(id))
            && self
                .view_times
                .iter()
                .all(|(id, value)| is_mattermost_id(id) && *value < (1 << 53))
            && self.limit.is_none_or(|value| value < (1 << 53))
            && self
                .precise_visibility
                .as_ref()
                .is_none_or(ConversationVisibility::valid)
    }
    pub(super) fn publish(&self, tx: &Transaction<'_>) -> rusqlite::Result<()> {
        let data = serde_json::to_string(self)
            .map_err(|error| rusqlite::Error::ToSqlConversionFailure(Box::new(error)))?;
        tx.execute(
            "INSERT INTO workspace_settings(owner,preferences) VALUES(1,?1)
            ON CONFLICT(owner) DO UPDATE SET preferences=excluded.preferences",
            [data],
        )?;
        Ok(())
    }
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SearchSettings {
    all_teams: bool,
    files: bool,
    archived_channels: bool,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum RecipientScope {
    Any,
    Team,
}

// This matches Mattermost's client behavior when the configuration key is absent.
fn user_statuses_enabled_by_default() -> bool {
    true
}

fn deserialize_present_bool<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<bool>, D::Error> {
    bool::deserialize(deserializer).map(Some)
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum DisplayLanguage {
    En,
    Ru,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ServerPolicy {
    #[serde(skip_serializing_if = "Option::is_none")]
    available_display_languages: Option<Vec<DisplayLanguage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_display_language: Option<DisplayLanguage>,
    #[serde(default)]
    scheduled_posts_enabled: bool,
    #[serde(default)]
    recurring_scheduled_posts_enabled: bool,
    #[serde(default = "user_statuses_enabled_by_default")]
    user_statuses_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    allow_post_username_override: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    allow_post_icon_override: Option<bool>,
    #[serde(
        default,
        deserialize_with = "deserialize_present_bool",
        skip_serializing_if = "Option::is_none"
    )]
    hide_guest_tags: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dm_recipient_scope: Option<RecipientScope>,
    #[serde(skip_serializing_if = "Option::is_none")]
    search: Option<SearchSettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    unique_reaction_limit: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    post_edit_limit_seconds: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mentions: Option<MentionSettings>,
    collapsed_threads: ThreadMode,
    separate_unreads: bool,
    name_format: NameFormat,
    lock_name_format: bool,
    #[serde(rename = "sharedChannelDMs", skip_serializing_if = "Option::is_none")]
    shared_channel_dms: Option<bool>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MentionSettings {
    confirm_notifications: bool,
    max_notifications_per_channel: String,
    custom_groups: bool,
    ldap_groups: bool,
}

fn canonical_i64(raw: &str) -> Option<i64> {
    raw.parse::<i64>()
        .ok()
        .filter(|value| value.to_string() == raw)
}

impl MentionSettings {
    fn valid(&self) -> bool {
        canonical_i64(&self.max_notifications_per_channel).is_some_and(|limit| limit > 0)
    }
}

#[derive(Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSettings {
    pub preferences: Option<SidebarPreferences>,
    pub server: Option<ServerPolicy>,
    #[serde(skip_serializing_if = "ConversationVisibility::is_empty")]
    pub conversation_visibility: ConversationVisibility,
}

pub struct ServerPolicyLoad {
    owner: HistoryOwner,
    id: [u8; 16],
}

const READ: &str = "SELECT preferences, server FROM workspace_settings WHERE owner=1";
fn stored<T: DeserializeOwned>(row: &Row<'_>, column: usize) -> rusqlite::Result<Option<T>> {
    let raw: Option<String> = row.get(column)?;
    raw.map(|value| {
        serde_json::from_str(&value).map_err(|error| {
            rusqlite::Error::FromSqlConversionFailure(
                column,
                rusqlite::types::Type::Text,
                Box::new(error),
            )
        })
    })
    .transpose()
}

impl AccountHistory {
    pub fn read_workspace_settings(&mut self) -> Result<WorkspaceSettings, HistoryError> {
        self.read(|tx| {
            let mut settings = tx
                .query_row(READ, [], |row| {
                    Ok(WorkspaceSettings {
                        preferences: stored(row, 0)?,
                        server: stored(row, 1)?,
                        ..Default::default()
                    })
                })
                .optional()?
                .unwrap_or_default();
            settings.conversation_visibility =
                visibility::read_visibility(tx, settings.preferences.as_mut())?;
            Ok(settings)
        })
    }

    pub fn read_account_display_language(
        &mut self,
    ) -> Result<Option<SavedDisplayLanguage>, HistoryError> {
        self.read(|tx| {
            tx.query_row(READ_DISPLAY_LANGUAGE, [], SavedDisplayLanguage::read)
                .optional()
        })
    }

    pub fn store_account_display_language(
        &mut self,
        locale: &str,
        profile_updated_at: i64,
    ) -> Result<SavedDisplayLanguage, HistoryError> {
        let valid_locale = locale.is_empty()
            || (locale.len() <= 35
                && locale.starts_with(|c: char| c.is_ascii_alphabetic())
                && locale
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')));
        if !valid_locale || profile_updated_at <= 0 {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            tx.execute(
                "INSERT INTO account_display_language(owner,locale,profile_updated_at) VALUES(1,?1,?2)
                ON CONFLICT(owner) DO UPDATE SET locale=excluded.locale,profile_updated_at=excluded.profile_updated_at
                WHERE excluded.profile_updated_at>=account_display_language.profile_updated_at",
                params![locale, profile_updated_at],
            )?;
            tx.query_row(READ_DISPLAY_LANGUAGE, [], SavedDisplayLanguage::read)
        })
    }

    pub fn begin_server_policy_load(&mut self) -> Result<ServerPolicyLoad, HistoryError> {
        let id = self.write(|tx| {
            tx.query_row(
                "INSERT INTO workspace_settings(owner,pending) VALUES(1,randomblob(16))
                ON CONFLICT(owner) DO UPDATE SET pending=excluded.pending RETURNING pending",
                [],
                |row| row.get(0),
            )
        })?;
        Ok(ServerPolicyLoad {
            owner: self.owner.clone(),
            id,
        })
    }

    pub fn store_server_policy(
        &mut self,
        load: ServerPolicyLoad,
        value: &ServerPolicy,
    ) -> Result<bool, HistoryError> {
        if load.owner != self.owner {
            return Err(HistoryError::StaleOwner);
        }
        if value
            .mentions
            .as_ref()
            .is_some_and(|settings| !settings.valid())
            || value
                .unique_reaction_limit
                .iter()
                .chain(&value.post_edit_limit_seconds)
                .any(|raw| canonical_i64(raw).is_none())
        {
            return Err(HistoryError::InvalidDirectory);
        }
        let data = serde_json::to_string(value).map_err(|_| HistoryError::InvalidDirectory)?;
        self.write(|tx| Ok(tx.execute("UPDATE workspace_settings SET server=?1, pending=NULL WHERE owner=1 AND pending=?2", params![data,load.id])? == 1))
    }
}

#[cfg(test)]
mod tests;
