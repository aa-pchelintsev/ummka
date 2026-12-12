//! Project one working copy per address from a single history snapshot.
use super::{
    AccountHistory, ComposerDraft, HistoryError,
    drafts::{
        AdoptedDraftContent, DraftContentChange, DraftWrite, draft, empty_revision, read_row,
        root_key, text_drafts, validate_revision, visible_draft_channel, write_draft,
    },
    has_text,
    pending::{MAX_FILES, PendingPostFile, file_adds_to_draft},
    server_drafts::{self, ServerDraft, ServerDraftState},
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use std::{collections::HashMap, fmt::Write};

const VISIBLE_ADDRESS: &str = concat!(
    "SELECT ",
    visible_draft_channel!(),
    " FROM (SELECT ?2 AS channel_id) AS draft"
);

pub(super) const LIST_SERVER_CONTENT: &str = concat!(
    "SELECT json_remove(draft.payload, '$.metadata'),
        local.revision IS NOT NULL, local.discarded_server
     FROM server_draft AS draft LEFT JOIN composer_draft AS local USING (channel_id, root_id)
     WHERE draft.team_id IN (?1,'') AND ",
    visible_draft_channel!()
);

pub(super) const STORED_LOCAL: &str =
    "SELECT message, revision, cleared_by_submission, command_pending, adopted_content, discarded_server
     FROM composer_draft WHERE channel_id=?1 AND root_id=?2";

const PREVIEW_CHARACTERS: usize = 256;

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum WorkingDraftOrigin {
    Empty,
    Local,
    Server,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DraftPreview {
    message: String,
    file_count: usize,
    edited_at: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    server_version: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkingDraftSummary {
    channel_id: String,
    root_id: Option<String>,
    origin: WorkingDraftOrigin,
    #[serde(flatten)]
    preview: DraftPreview,
    server_alternative: Option<DraftPreview>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkingDraftDetail {
    origin: WorkingDraftOrigin,
    local: ComposerDraft,
    // With a local or empty origin this is a separate version, never part of the local copy.
    server_draft: Option<ServerDraft>,
    server_version: Option<String>,
    server_adoption: Option<ServerAdoption>,
    server_comparison: Option<ServerComparison>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum ServerComparison {
    Same,
    Missing,
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum ServerAdoption {
    Ready {
        file_count: usize,
        #[serde(skip)]
        content: AdoptedDraftContent,
    },
    Unsupported,
    FileLimit {
        file_count: usize,
        limit: usize,
    },
    CommandPending,
}

impl ServerAdoption {
    fn prepare(server: &ServerDraft, local: &ComposerDraft, files: &WorkingDraftFiles) -> Self {
        if local.command_pending {
            return Self::CommandPending;
        }
        let Some(mut content) = server.adoptable_content() else {
            return Self::Unsupported;
        };
        if let Some(previous) = &local.adopted {
            for file in &previous.files {
                if file_adds_to_draft(&content.files, Some(&file.id)) {
                    content.files.push(file.clone());
                }
            }
        }
        let file_count = files.combined_count(&content.files);
        if file_count > MAX_FILES {
            return Self::FileLimit {
                file_count,
                limit: MAX_FILES,
            };
        }
        Self::Ready {
            file_count,
            content,
        }
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum WorkingDraftWrite {
    Adopted { draft: ComposerDraft },
    Cleared { draft: ComposerDraft },
    Updated { draft: ComposerDraft },
    Conflict,
    Unsupported,
}

pub(crate) struct WorkingDraftRevision<'a> {
    pub team: &'a str,
    pub channel: &'a str,
    pub root: Option<&'a str>,
    pub local_revision: Option<&'a str>,
}

impl WorkingDraftRevision<'_> {
    fn root_key(&self) -> Result<&str, HistoryError> {
        let root = root_key(self.channel, self.root)?;
        if !is_mattermost_id(self.team) {
            return Err(HistoryError::InvalidDraft);
        }
        if let Some(revision) = self.local_revision {
            validate_revision(revision)?;
        }
        Ok(root)
    }
}

pub(crate) enum WorkingDraftChange<'a> {
    AdoptServer(&'a str),
    DiscardLocal,
    RemoveRetainedFile(&'a str),
}

fn validate_server_version(version: &str) -> Result<(), HistoryError> {
    if version.len() != 64
        || !version
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(HistoryError::InvalidDraft);
    }
    Ok(())
}

#[derive(Default)]
pub(crate) struct WorkingDraftFiles {
    pub edited_at: Option<i64>,
    // A source without a successful upload still occupies a slot of its own.
    pub selected_ids: Vec<Option<String>>,
}

impl WorkingDraftFiles {
    fn additions<'a>(
        &'a self,
        adopted: &'a [PendingPostFile],
    ) -> impl Iterator<Item = Option<&'a str>> + 'a {
        self.selected_ids
            .iter()
            .map(Option::as_deref)
            .filter(move |id| file_adds_to_draft(adopted, *id))
    }

    fn combined_count(&self, adopted: &[PendingPostFile]) -> usize {
        adopted.len() + self.additions(adopted).count()
    }
}

#[derive(Default)]
struct ListDraft {
    written: bool,
    local_message: String,
    local_edited_at: Option<i64>,
    adopted: Option<AdoptedDraftContent>,
    discarded: Option<Vec<u8>>,
    files: WorkingDraftFiles,
    server: Option<ServerDraft>,
}

type Address = (String, Option<String>);

fn choose(
    local: Option<&str>,
    adopted: Option<&AdoptedDraftContent>,
    files: &WorkingDraftFiles,
    discarded: Option<&[u8]>,
    server: Option<&ServerDraft>,
    server_state: ServerDraftState,
) -> (WorkingDraftOrigin, bool, Option<ServerComparison>) {
    let current_server =
        server.filter(|row| discarded.is_none_or(|previous| row.fingerprint() != previous));
    let origin = if adopted.is_some_and(|content| !content.files.is_empty())
        || !files.selected_ids.is_empty()
        || local.is_some_and(has_text)
    {
        WorkingDraftOrigin::Local
    } else if local.is_none() && current_server.is_some() {
        WorkingDraftOrigin::Server
    } else {
        WorkingDraftOrigin::Empty
    };
    let adopted_files = adopted.map_or(&[][..], |content| content.files.as_slice());
    let include_server = current_server.is_some_and(|row| {
        origin != WorkingDraftOrigin::Local
            || files.selected_ids.iter().any(Option::is_none)
            || !row.matches_local(
                local.unwrap_or_default(),
                adopted_files
                    .iter()
                    .map(|file| file.id.as_str())
                    .chain(files.additions(adopted_files).flatten()),
                adopted.map(|content| &content.fields),
            )
    });
    let comparison = match server {
        None if server_state == ServerDraftState::Available => Some(ServerComparison::Missing),
        Some(row) if !has_server_content(row) => Some(ServerComparison::Missing),
        Some(_) if !include_server && current_server.is_some() => Some(ServerComparison::Same),
        _ => None,
    };
    (origin, include_server, comparison)
}

fn preview(message: &str, count: usize, edited_at: Option<i64>) -> DraftPreview {
    DraftPreview {
        message: message.chars().take(PREVIEW_CHARACTERS).collect(),
        file_count: count,
        edited_at,
        server_version: None,
    }
}

fn server_preview(draft: &ServerDraft) -> DraftPreview {
    DraftPreview {
        server_version: Some(fingerprint_id(&draft.fingerprint())),
        ..preview(&draft.message, draft.file_ids.len(), Some(draft.update_at))
    }
}

fn has_server_content(draft: &ServerDraft) -> bool {
    has_text(&draft.message) || !draft.file_ids.is_empty()
}

fn fingerprint_id(bytes: &[u8; 32]) -> String {
    let mut result = String::with_capacity(64);
    for byte in bytes {
        write!(result, "{byte:02x}").expect("hex bytes fit in a string");
    }
    result
}

pub(crate) fn working_server_state(
    tx: &Transaction<'_>,
    team: &str,
) -> rusqlite::Result<ServerDraftState> {
    server_drafts::state(tx, team)
}

pub(crate) fn working_address_visible(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
) -> rusqlite::Result<bool> {
    tx.prepare_cached(VISIBLE_ADDRESS)?
        .query_row([team, channel], |row| row.get(0))
}

pub(crate) fn working_draft(
    tx: &Transaction<'_>,
    team: &str,
    channel: &str,
    root: Option<&str>,
    files: &WorkingDraftFiles,
    server_state: ServerDraftState,
) -> rusqlite::Result<WorkingDraftDetail> {
    let root = root.unwrap_or_default();
    let stored = tx
        .prepare_cached(STORED_LOCAL)?
        .query_row([channel, root], |row| {
            Ok((read_row(row)?, row.get::<_, Option<Vec<u8>>>(5)?))
        })
        .optional()?;
    let server = if server_state == ServerDraftState::Available {
        server_drafts::addressed(tx, team, channel, root)?
    } else {
        None
    };
    let discarded = stored
        .as_ref()
        .and_then(|(_, discarded)| discarded.as_deref());
    let (origin, include_server, server_comparison) = choose(
        stored.as_ref().map(|(local, _)| local.message.as_str()),
        stored
            .as_ref()
            .and_then(|(local, _)| local.adopted.as_ref()),
        files,
        discarded,
        server.as_ref(),
        server_state,
    );
    let local = match stored {
        Some((local, _)) => local,
        None => ComposerDraft {
            revision: empty_revision(tx, channel)?,
            ..ComposerDraft::default()
        },
    };
    let server_draft = server.filter(|_| include_server);
    let server_version = server_draft
        .as_ref()
        .map(|row| fingerprint_id(&row.fingerprint()));
    let server_adoption = server_draft
        .as_ref()
        .map(|row| ServerAdoption::prepare(row, &local, files));
    Ok(WorkingDraftDetail {
        local,
        origin,
        server_draft,
        server_version,
        server_adoption,
        server_comparison,
    })
}

fn apply_working_draft_change(
    tx: &Transaction<'_>,
    choice: &WorkingDraftRevision<'_>,
    root: &str,
    files: &WorkingDraftFiles,
    change: WorkingDraftChange<'_>,
) -> rusqlite::Result<WorkingDraftWrite> {
    let WorkingDraftRevision {
        team,
        channel,
        local_revision,
        ..
    } = *choice;
    if !working_address_visible(tx, team, channel)? {
        return Ok(WorkingDraftWrite::Conflict);
    }
    match change {
        WorkingDraftChange::DiscardLocal => {
            let current = draft(tx, channel, root)?;
            if current.revision.as_deref() != local_revision
                || current.command_pending
                || (current.message.is_empty()
                    && current.adopted.is_none()
                    && files.selected_ids.is_empty())
            {
                return Ok(WorkingDraftWrite::Conflict);
            }
            let draft = write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    cleared_by_submission: Some(false),
                    content: DraftContentChange::Clear,
                    ..DraftWrite::default()
                },
            )?;
            Ok(WorkingDraftWrite::Cleared { draft })
        }
        WorkingDraftChange::RemoveRetainedFile(file) => {
            let current = draft(tx, channel, root)?;
            if current.revision.as_deref() != local_revision || current.command_pending {
                return Ok(WorkingDraftWrite::Conflict);
            }
            let Some(mut adopted) = current.adopted else {
                return Ok(WorkingDraftWrite::Conflict);
            };
            let Some(index) = adopted.files.iter().position(|row| row.id == file) else {
                return Ok(WorkingDraftWrite::Conflict);
            };
            adopted.files.remove(index);
            let empty = current.message.is_empty()
                && adopted.files.is_empty()
                && files
                    .selected_ids
                    .iter()
                    .all(|id| id.as_deref() == Some(file));
            let content = if empty {
                DraftContentChange::Clear
            } else {
                DraftContentChange::Adopt(&adopted)
            };
            let draft = write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    message: &current.message,
                    cleared_by_submission: empty.then_some(false),
                    content,
                    ..DraftWrite::default()
                },
            )?;
            Ok(WorkingDraftWrite::Updated { draft })
        }
        WorkingDraftChange::AdoptServer(version) => {
            let current = working_draft(
                tx,
                team,
                channel,
                choice.root,
                files,
                server_drafts::state(tx, team)?,
            )?;
            if current.local.revision.as_deref() != local_revision
                || current.server_version.as_deref() != Some(version)
            {
                return Ok(WorkingDraftWrite::Conflict);
            }
            let Some(server) = current.server_draft else {
                return Ok(WorkingDraftWrite::Conflict);
            };
            let content = match current.server_adoption {
                Some(ServerAdoption::Ready { content, .. }) => content,
                Some(ServerAdoption::Unsupported) => return Ok(WorkingDraftWrite::Unsupported),
                _ => return Ok(WorkingDraftWrite::Conflict),
            };
            let draft = write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    message: &server.message,
                    discarded: Some(server.fingerprint()),
                    content: DraftContentChange::Adopt(&content),
                    ..DraftWrite::default()
                },
            )?;
            Ok(WorkingDraftWrite::Adopted { draft })
        }
    }
}

impl AccountHistory {
    pub(crate) fn change_working_draft<G>(
        &mut self,
        choice: WorkingDraftRevision<'_>,
        files: &WorkingDraftFiles,
        change: WorkingDraftChange<'_>,
        claim: impl FnOnce(&Transaction<'_>) -> Result<Option<G>, HistoryError>,
    ) -> Result<WorkingDraftWrite, HistoryError> {
        let root = choice.root_key()?;
        match change {
            WorkingDraftChange::AdoptServer(version) => validate_server_version(version)?,
            WorkingDraftChange::RemoveRetainedFile(file) if !is_mattermost_id(file) => {
                return Err(HistoryError::InvalidDraft);
            }
            _ => {}
        }
        let (result, _claim) =
            self.database
                .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                    let guard = claim(tx)?;
                    let result = if guard.is_some() {
                        apply_working_draft_change(tx, &choice, root, files, change)?
                    } else {
                        WorkingDraftWrite::Conflict
                    };
                    Ok((result, guard))
                })?;
        Ok(result)
    }

    pub(crate) fn clear_working_server_draft(
        &mut self,
        team: &str,
        channel: &str,
        root: Option<&str>,
        expected_local_revision: Option<&str>,
        server_version: &str,
    ) -> Result<bool, HistoryError> {
        let choice = WorkingDraftRevision {
            team,
            channel,
            root,
            local_revision: expected_local_revision,
        };
        let root = choice.root_key()?;
        validate_server_version(server_version)?;
        self.write(|tx| {
            if server_drafts::state(tx, team)? != ServerDraftState::Available {
                return Ok(false);
            }
            let Some(server) = server_drafts::addressed(tx, team, channel, root)? else {
                return Ok(false);
            };
            let current = draft(tx, channel, root)?;
            let fingerprint = server.fingerprint();
            if current.revision.as_deref() != expected_local_revision
                || !current.message.is_empty()
                || current.command_pending
                || current.adopted.is_some()
                || fingerprint_id(&fingerprint) != server_version
            {
                return Ok(false);
            }
            write_draft(
                tx,
                channel,
                root,
                DraftWrite {
                    cleared_by_submission: Some(false),
                    discarded: Some(fingerprint),
                    ..DraftWrite::default()
                },
            )?;
            Ok(true)
        })
    }
}

pub(crate) fn working_drafts(
    tx: &Transaction<'_>,
    team: &str,
    files: impl IntoIterator<Item = (Address, WorkingDraftFiles)>,
    server_state: ServerDraftState,
) -> rusqlite::Result<Vec<WorkingDraftSummary>> {
    let mut drafts: HashMap<_, _> = text_drafts(tx, team)?
        .into_iter()
        .map(|text| {
            (
                (text.channel_id, text.root_id),
                ListDraft {
                    written: true,
                    local_message: text.message,
                    local_edited_at: text.edited_at,
                    adopted: text.adopted,
                    ..ListDraft::default()
                },
            )
        })
        .collect();
    for (address, files) in files {
        drafts.entry(address).or_default().files = files;
    }
    if server_state == ServerDraftState::Available {
        let mut list = tx.prepare_cached(LIST_SERVER_CONTENT)?;
        let mut rows = list.query([team])?;
        while let Some(row) = rows.next()? {
            let server = server_drafts::row_draft(row)?;
            let address = (server.channel_id.clone(), server.root_id.clone());
            let entry = drafts.entry(address).or_default();
            entry.written = row.get(1)?;
            entry.discarded = row.get(2)?;
            entry.server = Some(server);
        }
    }
    let mut summaries: Vec<_> = drafts
        .into_iter()
        .filter_map(|((channel_id, root_id), draft)| {
            let (origin, include_server, server_comparison) = choose(
                draft.written.then_some(draft.local_message.as_str()),
                draft.adopted.as_ref(),
                &draft.files,
                draft.discarded.as_deref(),
                draft.server.as_ref(),
                server_state,
            );
            let server = draft.server.as_ref().filter(|_| include_server);
            let server_has_content = server.is_some() && server_comparison.is_none();
            let adopted_files = draft
                .adopted
                .as_ref()
                .map_or(&[][..], |content| content.files.as_slice());
            let file_count = draft.files.combined_count(adopted_files);
            if !has_text(&draft.local_message) && file_count == 0 && !server_has_content {
                return None;
            }
            // Exact storage retains empty copies. Decide before truncating the preview.
            let server_alternative = server
                .filter(|_| server_has_content && origin != WorkingDraftOrigin::Server)
                .map(server_preview);
            let mut preview = match origin {
                WorkingDraftOrigin::Server => server_preview(server?),
                WorkingDraftOrigin::Local => preview(
                    &draft.local_message,
                    file_count,
                    draft.local_edited_at.max(draft.files.edited_at),
                ),
                WorkingDraftOrigin::Empty => preview("", 0, None),
            };
            // A matching server copy belongs to this row, not a second choice.
            if let Some(ServerComparison::Same) = server_comparison {
                preview.server_version = draft
                    .server
                    .as_ref()
                    .map(|row| fingerprint_id(&row.fingerprint()));
            }
            Some(WorkingDraftSummary {
                channel_id,
                root_id,
                origin,
                preview,
                server_alternative,
            })
        })
        .collect();
    summaries.sort_unstable_by(|left, right| {
        let time = |entry: &WorkingDraftSummary| {
            if entry.origin == WorkingDraftOrigin::Empty {
                entry
                    .server_alternative
                    .as_ref()
                    .and_then(|preview| preview.edited_at)
            } else {
                entry.preview.edited_at
            }
        };
        time(right)
            .cmp(&time(left))
            .then_with(|| left.channel_id.cmp(&right.channel_id))
            .then_with(|| left.root_id.cmp(&right.root_id))
    });
    Ok(summaries)
}
