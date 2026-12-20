use super::exchange::{ExchangeError, Session};
use crate::{
    history::{
        AccountHistory, CachedPostObservation, CachedPostRead, ChannelHistoryPage, ChannelPostLoad,
        HistoryError, PageCommit, PostChange, PostEventWrite, PostObservation, PostReaction,
        PublishedPostLoad, PublishedPostTarget, PublishedPostWrite, ReactionLoad, ReactionRead,
        ReactionSnapshot, StoredPost, WindowSlice,
    },
    realtime::PostReactionAddress,
    rest::TransportError,
    sessions::AccountSessions,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Weak};
use tauri::{Manager, Resource, ResourceId, Runtime, Webview};
use tokio::sync::{Mutex, OnceCell};
use tokio_util::sync::{CancellationToken, DropGuard};

// Mattermost v10.10.1 server/channels/web/params.go bounds one response at 200 posts.
pub(super) const MAX_POSTS: u32 = 200;

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum ChannelWindowQuery {
    Latest {
        channel_id: String,
        collapsed_threads: bool,
        limit: u16,
        #[serde(default)]
        include_historical: bool,
    },
    Around {
        #[serde(default)]
        visited_posts: Option<Vec<String>>,
        channel_id: String,
        collapsed_threads: bool,
        post_id: String,
        newer: u16,
        older: u16,
    },
    Unread {
        channel_id: String,
        collapsed_threads: bool,
        last_viewed_at: i64,
        newer: u16,
        older: u16,
    },
    AroundFirst {
        #[serde(default)]
        newest_first: bool,
        channel_id: String,
        collapsed_threads: bool,
        candidates: Vec<String>,
        newer: u16,
        older: u16,
    },
}

impl ChannelWindowQuery {
    fn read(self, history: &mut AccountHistory) -> Result<Option<WindowSlice>, HistoryError> {
        match self {
            Self::Latest {
                channel_id,
                collapsed_threads,
                limit,
                include_historical,
            } if u32::from(limit) <= MAX_POSTS => {
                if include_historical {
                    history.read_latest_saved_window(&channel_id, collapsed_threads, limit)
                } else {
                    history.read_latest_window(&channel_id, collapsed_threads, limit)
                }
            }
            Self::Around {
                visited_posts,
                channel_id,
                collapsed_threads,
                post_id,
                newer,
                older,
            } if 1 + u32::from(newer) + u32::from(older) <= MAX_POSTS => {
                if let Some(posts) = visited_posts {
                    history.read_visited_window(
                        &channel_id,
                        collapsed_threads,
                        &post_id,
                        newer,
                        older,
                        &posts,
                    )
                } else {
                    history.read_window_around(
                        &channel_id,
                        collapsed_threads,
                        &post_id,
                        newer,
                        older,
                    )
                }
            }
            Self::Unread {
                channel_id,
                collapsed_threads,
                last_viewed_at,
                newer,
                older,
            } if 1 + u32::from(newer) + u32::from(older) <= MAX_POSTS => history
                .read_unread_window(&channel_id, collapsed_threads, last_viewed_at, newer, older),
            Self::AroundFirst {
                newest_first,
                channel_id,
                collapsed_threads,
                candidates,
                newer,
                older,
            } if 1 + u32::from(newer) + u32::from(older) <= MAX_POSTS => history
                .read_window_around_first(
                    &channel_id,
                    collapsed_threads,
                    &candidates,
                    newest_first,
                    newer,
                    older,
                ),
            _ => Err(HistoryError::InvalidPost),
        }
    }
}

impl From<HistoryError> for ExchangeError {
    fn from(cause: HistoryError) -> Self {
        match cause {
            HistoryError::InvalidPost
            | HistoryError::InvalidInstallation
            | HistoryError::InvalidDraft
            | HistoryError::InvalidRecentEmoji => ExchangeError::InvalidHistoryRequest,
            HistoryError::InvalidDirectory => ExchangeError::InvalidDirectory,
            HistoryError::Cancelled => ExchangeError::Cancelled,
            HistoryError::StaleOwner | HistoryError::OwnerConflict => {
                ExchangeError::Transport(TransportError::SessionUnavailable)
            }
            HistoryError::Storage | HistoryError::UnsupportedSchema => {
                ExchangeError::Transport(TransportError::HistoryStorageUnavailable)
            }
        }
    }
}

pub(super) type LocalHistory = OnceCell<Weak<Mutex<AccountHistory>>>;

impl Session {
    fn cache_history(&self, view: AccountHistory) -> Weak<Mutex<AccountHistory>> {
        let history = Arc::new(Mutex::new(view));
        let cached = Arc::downgrade(&history);
        let lifetime = self.lifetime.clone();
        // Either closing this WebView resource or retiring its parent login releases
        // the idle SQLite connection, even if the renderer keeps the old resource ID.
        tauri::async_runtime::spawn(async move {
            lifetime.cancelled().await;
            drop(history);
        });
        cached
    }

    pub(super) async fn with_history<T: Send + 'static>(
        &self,
        sessions: &AccountSessions,
        operation: impl FnOnce(&mut AccountHistory) -> Result<T, HistoryError> + Send + 'static,
    ) -> Result<T, ExchangeError> {
        let work = async {
            let history = self
                .history
                .get_or_try_init(|| async {
                    self.http
                        .open_history(sessions)
                        .await
                        .map(|view| self.cache_history(view))
                        .map_err(ExchangeError::Transport)
                })
                .await?
                .upgrade()
                .ok_or(ExchangeError::Cancelled)?;
            // Queue on this connection before assigning a blocking worker to SQLite.
            let mut view = history.lock_owned().await;
            let lifetime = self.lifetime.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if lifetime.is_cancelled() {
                    return Err(ExchangeError::Cancelled);
                }
                operation(&mut view).map_err(ExchangeError::from)
            })
            .await
            .map_err(|_| ExchangeError::Transport(TransportError::HistoryStorageUnavailable))?
        };
        tokio::select! {
            biased;
            _=self.lifetime.cancelled()=>Err(ExchangeError::Cancelled),
            answer=work=>self.finish_if_open(answer),
        }
    }

    async fn read_channel_window(
        &self,
        sessions: &AccountSessions,
        query: ChannelWindowQuery,
    ) -> Result<Option<WindowSlice>, ExchangeError> {
        self.with_history(sessions, move |view| query.read(view))
            .await
    }

    async fn begin_history_load(
        &self,
        sessions: &AccountSessions,
        channel_id: String,
    ) -> Result<ResourceId, ExchangeError> {
        let load = self
            .with_history(sessions, move |view| view.begin_channel_load(&channel_id))
            .await?;
        Ok(self.open_resources()?.add(PendingLoad::Page(load)))
    }

    fn take_history_load(&self, load: ResourceId) -> Result<ChannelPostLoad, ExchangeError> {
        match self.take_pending::<PendingLoad>(load, ExchangeError::UnknownHistoryLoad)? {
            PendingLoad::Page(load) => Ok(load),
            _ => Err(ExchangeError::UnknownHistoryLoad),
        }
    }

    async fn store_history_page(
        &self,
        sessions: &AccountSessions,
        load: ResourceId,
        page: serde_json::Value,
    ) -> Result<PageCommit, ExchangeError> {
        let ticket = self.take_history_load(load)?;
        self.with_history(sessions, move |view| {
            // Consume the ticket even when the renderer submits an invalid page.
            #[derive(Deserialize)]
            #[serde(rename_all = "camelCase")]
            struct PageInput {
                #[serde(flatten)]
                page: ChannelHistoryPage,
                #[serde(default)]
                mounted_previews: Vec<crate::history::ThreadPreview>,
            }
            let input: PageInput =
                serde_json::from_value(page).map_err(|_| HistoryError::InvalidPost)?;
            view.commit_with_previews(ticket, &input.page, &input.mounted_previews)
        })
        .await
    }
}

enum PendingLoad {
    Search(crate::history::ReactionSearch),
    Page(ChannelPostLoad),
    PublishedPost(PublishedPostLoad),
    Reaction(ReactionLoad),
}
impl Resource for PendingLoad {}

struct PendingCachedPostObservation(CachedPostObservation);
impl Resource for PendingCachedPostObservation {}

#[tauri::command]
pub(crate) async fn begin_cached_post_observation<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    post_id: String,
    focused_channel: Option<String>,
) -> Result<ResourceId, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let ticket = session
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_post_observation(post_id, focused_channel)
        })
        .await?;
    Ok(session
        .open_resources()?
        .add(PendingCachedPostObservation(ticket)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct DestinationMembership {
    channel_id: String,
    channel_joined: bool,
    team: Option<(String, bool)>,
}

#[tauri::command]
pub(crate) async fn finish_cached_post_observation<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    observation: Option<serde_json::Value>,
    destination: Option<DestinationMembership>,
) -> Result<Option<CachedPostRead>, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let ticket = session
        .take_pending::<PendingCachedPostObservation>(load, ExchangeError::UnknownHistoryLoad)?;
    if let Some(destination) = destination {
        if observation.is_some() {
            return Err(ExchangeError::InvalidHistoryRequest);
        }
        return session
            .with_history(&webview.state::<AccountSessions>(), move |view| {
                view.observe_destination(
                    ticket.0,
                    destination.channel_id,
                    destination.channel_joined,
                    destination.team,
                )
                .map(Some)
            })
            .await;
    }
    let Some(observation) = observation else {
        return Ok(None);
    };
    if observation.as_str() == Some("archived") {
        return session
            .with_history(&webview.state::<AccountSessions>(), move |view| {
                view.archive_cached_post(ticket.0).map(Some)
            })
            .await;
    }
    // Invalid observations consume the ticket as well.
    let observation = serde_json::from_value::<PostObservation>(observation)
        .map_err(|_| ExchangeError::InvalidHistoryRequest)?;
    session
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.observe_cached_post(ticket.0, observation).map(Some)
        })
        .await
}

#[tauri::command]
pub(crate) async fn discard_channel_history<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    channel_id: String,
) -> Result<(), ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.discard_channel_history(&channel_id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_channel_history_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    channel_id: String,
) -> Result<ResourceId, ExchangeError> {
    super::session(&webview, rid)?
        .begin_history_load(&webview.state::<AccountSessions>(), channel_id)
        .await
}

#[tauri::command]
pub(crate) async fn begin_published_post_history_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    target: PublishedPostTarget,
) -> Result<ResourceId, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let load = session
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_published_post_change(target)
        })
        .await?;
    Ok(session
        .open_resources()?
        .add(PendingLoad::PublishedPost(load)))
}

// A failed local commit retains only this connection's exact confirmed change.
struct ConfirmedPublishedPost {
    ticket: PublishedPostLoad,
    change: PostChange,
}

struct PendingPublishedPostRetry {
    confirmation: Arc<ConfirmedPublishedPost>,
    applying: Mutex<()>,
    _release: DropGuard,
}
impl Resource for PendingPublishedPostRetry {}

impl ConfirmedPublishedPost {
    async fn write(
        self: &Arc<Self>,
        session: &Session,
        sessions: &AccountSessions,
    ) -> Result<Option<PublishedPostWrite>, ExchangeError> {
        let confirmed = self.clone();
        let result = session
            .with_history(sessions, move |view| {
                Ok(view.store_published_post_change(&confirmed.ticket, &confirmed.change))
            })
            .await;
        self.write_result(result)
    }

    fn write_result(
        &self,
        result: Result<Result<PublishedPostWrite, HistoryError>, ExchangeError>,
    ) -> Result<Option<PublishedPostWrite>, ExchangeError> {
        match result {
            Ok(Ok(written)) => Ok(Some(written)),
            Ok(Err(HistoryError::Storage))
            | Err(ExchangeError::Transport(TransportError::HistoryStorageUnavailable))
                if matches!(self.change, PostChange::Remove { .. }) =>
            {
                Ok(None)
            }
            Ok(Err(error)) => Err(error.into()),
            Err(error) => Err(error),
        }
    }
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum PublishedPostCommit {
    Written(PublishedPostWrite),
    Retryable { retry: ResourceId },
}

#[tauri::command]
pub(crate) async fn store_published_post_history_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    change: serde_json::Value,
) -> Result<PublishedPostCommit, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let PendingLoad::PublishedPost(mut ticket) =
        session.take_pending::<PendingLoad>(load, ExchangeError::UnknownHistoryLoad)?
    else {
        return Err(ExchangeError::UnknownHistoryLoad);
    };
    let change =
        serde_json::from_value(change).map_err(|_| ExchangeError::InvalidHistoryRequest)?;
    if matches!(change, PostChange::Remove { .. }) {
        ticket.confirm_removal();
    }
    let confirmed = Arc::new(ConfirmedPublishedPost { ticket, change });
    match confirmed
        .write(&session, &webview.state::<AccountSessions>())
        .await?
    {
        Some(written) => Ok(PublishedPostCommit::Written(written)),
        None => {
            let released = CancellationToken::new();
            let retry = session.retain_until_retired(
                PendingPublishedPostRetry {
                    confirmation: confirmed,
                    applying: Mutex::new(()),
                    _release: released.clone().drop_guard(),
                },
                released,
            )?;
            Ok(PublishedPostCommit::Retryable { retry })
        }
    }
}

#[tauri::command]
pub(crate) async fn retry_published_post_history_change<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<PublishedPostCommit, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let pending = session
        .open_resources()?
        .get::<PendingPublishedPostRetry>(load)
        .map_err(|_| ExchangeError::UnknownHistoryLoad)?;
    let _applying = pending
        .applying
        .try_lock()
        .map_err(|_| ExchangeError::InvalidExchangeState)?;
    let written = pending
        .confirmation
        .write(&session, &webview.state::<AccountSessions>())
        .await;
    if !matches!(written, Ok(None)) {
        let mut resources = session.open_resources()?;
        if resources
            .get::<PendingPublishedPostRetry>(load)
            .is_ok_and(|entry| Arc::ptr_eq(&entry, &pending))
        {
            let _ = resources.take::<PendingPublishedPostRetry>(load);
        }
    }
    Ok(match written? {
        Some(written) => PublishedPostCommit::Written(written),
        None => PublishedPostCommit::Retryable { retry: load },
    })
}

#[tauri::command]
pub(crate) async fn store_channel_history_page<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    page: serde_json::Value,
) -> Result<PageCommit, ExchangeError> {
    super::session(&webview, rid)?
        .store_history_page(&webview.state::<AccountSessions>(), load, page)
        .await
}

#[tauri::command]
pub(crate) async fn store_channel_history_changes<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    changes: serde_json::Value,
    archived: Option<Vec<String>>,
    deleted_reply_roots: Option<Vec<String>>,
) -> Result<PostEventWrite, ExchangeError> {
    let session = super::session(&webview, rid)?;
    let ticket = session.take_history_load(load)?;
    session
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let count = changes.as_array().ok_or(HistoryError::InvalidPost)?.len();
            let archived = archived.unwrap_or_default();
            if count.saturating_add(archived.len()) > MAX_POSTS as usize {
                return Err(HistoryError::InvalidPost);
            }
            let changes: Vec<PostChange> =
                serde_json::from_value(changes).map_err(|_| HistoryError::InvalidPost)?;
            let roots = deleted_reply_roots.unwrap_or_default();
            if roots.len()
                > changes
                    .iter()
                    .filter(|row| matches!(row, PostChange::Remove { .. }))
                    .count()
            {
                return Err(HistoryError::InvalidPost);
            }
            view.apply_channel_events(ticket, changes, archived, &roots)
        })
        .await
}

#[tauri::command]
pub(crate) fn cancel_channel_history_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
) -> Result<(), ExchangeError> {
    let session = super::session(&webview, rid)?;
    let mut resources = session.open_resources()?;
    if resources.take::<PendingLoad>(load).is_ok()
        || resources.take::<PendingPublishedPostRetry>(load).is_ok()
    {
        Ok(())
    } else {
        Err(ExchangeError::UnknownHistoryLoad)
    }
}

#[tauri::command]
pub(crate) async fn begin_live_reaction_load<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    address: PostReactionAddress,
    exact: Option<bool>,
) -> Result<ReactionRead<ResourceId>, ExchangeError> {
    let owner = super::session(&webview, rid)?;
    let read = owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_live_reaction_load(address, exact.unwrap_or(false))
        })
        .await?;
    Ok(match read {
        ReactionRead::Needed { load } => ReactionRead::Needed {
            load: owner.open_resources()?.add(PendingLoad::Reaction(load)),
        },
        ReactionRead::Confirmed { snapshot } => ReactionRead::Confirmed { snapshot },
        ReactionRead::Unavailable => ReactionRead::Unavailable,
    })
}

#[tauri::command]
pub(crate) async fn store_live_reactions<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    rows: serde_json::Value,
) -> Result<Option<ReactionSnapshot>, ExchangeError> {
    let owner = super::session(&webview, rid)?;
    let PendingLoad::Reaction(load) =
        owner.take_pending(load, ExchangeError::UnknownHistoryLoad)?
    else {
        return Err(ExchangeError::UnknownHistoryLoad);
    };
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            let rows: Vec<PostReaction> =
                serde_json::from_value(rows).map_err(|_| HistoryError::InvalidPost)?;
            view.store_live_reactions(load, rows)
        })
        .await
}

#[tauri::command]
pub(crate) async fn begin_reaction_search<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
) -> Result<ResourceId, ExchangeError> {
    let owner = super::session(&webview, rid)?;
    let ticket = owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.begin_reaction_search(team_id)
        })
        .await?;
    Ok(owner.open_resources()?.add(PendingLoad::Search(ticket)))
}

#[tauri::command]
pub(crate) async fn store_reaction_search<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    load: ResourceId,
    changes: serde_json::Value,
) -> Result<Option<std::collections::BTreeMap<String, PostEventWrite>>, ExchangeError> {
    let owner = super::session(&webview, rid)?;
    let PendingLoad::Search(ticket) =
        owner.take_pending::<PendingLoad>(load, ExchangeError::UnknownHistoryLoad)?
    else {
        return Err(ExchangeError::UnknownHistoryLoad);
    };
    owner
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            if changes
                .as_array()
                .is_none_or(|rows| rows.len() > MAX_POSTS as usize)
            {
                return Err(HistoryError::InvalidPost);
            }
            let changes = serde_json::from_value(changes).map_err(|_| HistoryError::InvalidPost)?;
            view.store_reaction_search(ticket, changes)
        })
        .await
}

#[tauri::command]
pub(crate) async fn reaction_activity<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    operation: crate::history::received::Operation,
) -> Result<crate::history::received::Activity, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.reaction_activity(&team_id, operation)
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_received_reactions<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    team_id: String,
    before: Option<crate::history::received::Cursor>,
    limit: usize,
    retained: Option<Vec<String>>,
) -> Result<crate::history::received::Page, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(
            &webview.state::<AccountSessions>(),
            move |view| match retained {
                Some(ids) => view.retained_reactions(&team_id, &ids),
                None => view.read_received_reactions(&team_id, before, limit),
            },
        )
        .await
}

#[tauri::command]
pub(crate) async fn check_thread_previews<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    previews: Vec<crate::history::ThreadPreview>,
) -> Result<std::collections::HashMap<String, Option<StoredPost>>, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.check_thread_previews(&previews)
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_saved_quotes<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    references: Vec<crate::history::QuoteReference>,
) -> Result<Vec<Option<StoredPost>>, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.read_saved_quotes(&references)
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_saved_post<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    channel_id: String,
    post_id: String,
    require_membership: Option<bool>,
    source_team: Option<String>,
) -> Result<Option<StoredPost>, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            if !crate::rest::is_mattermost_id(&channel_id) {
                return Err(HistoryError::InvalidPost);
            }
            Ok(view
                .read_post_for_team(
                    &post_id,
                    require_membership
                        .unwrap_or(false)
                        .then_some(channel_id.as_str()),
                    source_team.as_deref(),
                )?
                .filter(|post| post.channel_id == channel_id))
        })
        .await
}

#[tauri::command]
pub(crate) async fn has_cached_original<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    file_id: String,
) -> Result<bool, ExchangeError> {
    if !crate::rest::is_mattermost_id(&file_id) {
        return Err(ExchangeError::InvalidHistoryRequest);
    }
    let session = super::session(&webview, rid)?;
    if session.http.account().is_none() {
        return Err(ExchangeError::Transport(TransportError::SessionUnavailable));
    }
    session
        .with_history(&webview.state::<AccountSessions>(), move |view| {
            view.has_cached_original(&file_id)
        })
        .await
}

#[tauri::command]
pub(crate) async fn history_sync<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    operation: crate::history::sync::Operation,
) -> Result<crate::history::sync::State, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            operation.apply(history)
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_thread_window<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    query: crate::history::thread_windows::read::Query,
) -> Result<crate::history::thread_windows::read::Slice, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            query.read(history)
        })
        .await
}

#[tauri::command]
pub(crate) async fn first_readable_channel<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    channels: Vec<String>,
    collapsed_threads: bool,
) -> Result<Option<String>, ExchangeError> {
    super::session(&webview, rid)?
        .with_history(&webview.state::<AccountSessions>(), move |history| {
            history.first_readable_channel(&channels, collapsed_threads)
        })
        .await
}

#[tauri::command]
pub(crate) async fn read_channel_window<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    query: ChannelWindowQuery,
) -> Result<Option<WindowSlice>, ExchangeError> {
    super::session(&webview, rid)?
        .read_channel_window(&webview.state::<AccountSessions>(), query)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ipc_test::{LOCAL, invoke},
        rest::RestConnection,
        sessions::{Account, fixture},
    };
    use serde_json::{Value, json};
    use std::time::Duration;
    use tauri::{Resource, WebviewWindowBuilder, test::mock_builder};

    #[tokio::test]
    async fn retiring_an_account_cancels_a_queued_write_without_restoring_its_post() {
        let base = "https://local.example.test/replace";
        let user = "a".repeat(26);
        let channel = "c".repeat(26);
        let id = "r".repeat(26);
        let root = tempfile::tempdir().unwrap();
        let sessions = AccountSessions::default();
        sessions.activate(base, &user, "old").await.unwrap();
        let account = Account::new(base, &user).unwrap();
        let session = Session::new(
            RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let opened = session.cache_history(AccountHistory::open(root.path(), &account).unwrap());
        assert!(session.history.set(opened.clone()).is_ok());

        let load = session
            .begin_history_load(&sessions, channel.clone())
            .await
            .unwrap();
        let exchange = session.prepare(None).unwrap();
        assert_eq!(session.cancel(load), Err(ExchangeError::UnknownExchange));
        assert!(matches!(
            session.take_history_load(exchange),
            Err(ExchangeError::UnknownHistoryLoad)
        ));
        session.cancel(exchange).unwrap();

        let data = serde_json::json!({
            "channelId": channel, "source": {"kind":"latest"}, "collapsedThreads": false, "order":[id],
            "changes":[{"kind":"save", "id":id, "channelId":channel, "userId":user, "rootId":null,
                       "createAt":100,"updateAt":100,"editAt":0,"type":"","message":"old","messageSource":null,
                       "hashtags":"","isPinned":false}]
        });
        let mut view = opened.upgrade().unwrap().lock_owned().await;
        let write = session.store_history_page(&sessions, load, data);
        tokio::pin!(write);
        tokio::select! { biased; ready = &mut write => panic!("write was not pending: {ready:?}"), _=std::future::ready(())=>{} }
        sessions.activate(base, &user, "new").await.unwrap();
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(5), write)
                .await
                .unwrap(),
            Err(ExchangeError::Cancelled)
        );
        assert!(view.read_post(&id).unwrap().is_none());
    }

    #[tokio::test]
    async fn a_queued_read_loses_access_on_close_or_replacement() {
        let base = "https://local.example.test/offline";
        let user = "a".repeat(26);
        for replace in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let sessions = AccountSessions::default();
            sessions.activate(base, &user, "first").await.unwrap();
            let http = RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap();
            let session = Arc::new(Session::new(http));
            let account = Account::new(base, &user).unwrap();
            let opened =
                session.cache_history(AccountHistory::open(root.path(), &account).unwrap());
            assert!(session.history.set(opened.clone()).is_ok());
            let guard = opened.upgrade().unwrap().lock_owned().await;
            let query = ChannelWindowQuery::Latest {
                channel_id: "c".repeat(26),
                collapsed_threads: false,
                limit: 1,
                include_historical: false,
            };
            let read = session.read_channel_window(&sessions, query);
            tokio::pin!(read);
            // Poll once with the real database held; the read is pending on its connection.
            tokio::select! { biased; ready = &mut read => panic!("read was not pending: {ready:?}"), _=std::future::ready(())=>{} }
            if replace {
                sessions.activate(base, &user, "second").await.unwrap();
            } else {
                session.clone().close();
            }
            assert_eq!(
                tokio::time::timeout(Duration::from_secs(5), read)
                    .await
                    .unwrap(),
                Err(ExchangeError::Cancelled)
            );
            drop(guard);
            // The renderer may keep the retired resource ID indefinitely.
            tokio::time::timeout(Duration::from_secs(1), async {
                while opened.strong_count() > 0 {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("retired resource kept its SQLite connection");
        }
    }

    #[tokio::test]
    async fn own_post_storage_retries_when_opening_history_fails_before_the_writer_runs() {
        let base = "https://chat.example.test/missing-local-store";
        let user = "u".repeat(26);
        let channel = "c".repeat(26);
        let id = "p".repeat(26);
        let root = tempfile::tempdir().unwrap();
        let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
        sessions
            .activate(base, &user, "fixture-token")
            .await
            .unwrap();
        let account = Account::new(base, &user).unwrap();
        let mut history = AccountHistory::open(root.path(), &account).unwrap();
        let session = Session::new(
            RestConnection::new(base)
                .unwrap()
                .for_account(&sessions, &user)
                .await
                .unwrap(),
        );
        let operation = Arc::new(ConfirmedPublishedPost {
            ticket: history
                .begin_published_post_change(PublishedPostTarget {
                    id: id.clone(),
                    user_id: user,
                    channel_id: channel.clone(),
                    root_id: None,
                })
                .unwrap(),
            change: PostChange::Remove {
                id,
                channel_id: channel,
            },
        });
        // The signed test vault has a credential and deliberately lacks a history store.
        assert_eq!(operation.write(&session, &sessions).await, Ok(None));
        assert!(session.history.get().is_none());
        assert!(session.history.set(session.cache_history(history)).is_ok());
        let failed_worker: Result<Result<PublishedPostWrite, HistoryError>, ExchangeError> =
            session
                .with_history(&sessions, |_: &mut AccountHistory| {
                    panic!("fixture worker failure")
                })
                .await;
        assert_eq!(
            failed_worker,
            Err(ExchangeError::Transport(
                TransportError::HistoryStorageUnavailable
            ))
        );
        assert_eq!(operation.write_result(failed_worker), Ok(None));
        // An unsupported schema is terminal even when projected to the same public string.
        assert_eq!(
            operation.write_result(Ok(Err(HistoryError::UnsupportedSchema))),
            Err(ExchangeError::Transport(
                TransportError::HistoryStorageUnavailable
            ))
        );
    }

    fn trigger(view: &Mutex<AccountHistory>, statement: &str) {
        view.blocking_lock()
            .write(|tx| tx.execute_batch(statement))
            .unwrap();
    }

    #[test]
    fn own_post_retry_is_bound_to_its_connection_and_consumed_at_a_terminal_result() {
        let app = crate::build(mock_builder(), crate::context()).unwrap();
        let window = WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .unwrap();
        let main = window.as_ref();
        let base = "https://chat.example.test/delete-draft";
        let user = "u".repeat(26);
        let channel = "c".repeat(26);
        let root = "r".repeat(26);
        let other = "o".repeat(26);
        let root_dir = tempfile::tempdir().unwrap();
        let account = Account::new(base, &user).unwrap();
        let open_history = || {
            Arc::new(Mutex::new(
                AccountHistory::open(root_dir.path(), &account).unwrap(),
            ))
        };
        let history = open_history();
        let observer = open_history();
        let cancel = |rid, load| {
            invoke(
                main,
                "cancel_channel_history_load",
                LOCAL,
                json!({ "rid": rid, "load": load }),
            )
            .map(drop)
        };
        for post in [&root, &other] {
            history
                .blocking_lock()
                .save_draft(&channel, Some(post), None, "saved")
                .unwrap();
        }
        trigger(
            &history,
            "CREATE TRIGGER refuse_local_deletion BEFORE UPDATE ON composer_draft
         WHEN NEW.message='' BEGIN SELECT RAISE(ABORT,'fixture'); END;",
        );
        let sessions = fixture::using(Arc::new(fixture::TestVault::default()));
        tauri::async_runtime::block_on(sessions.activate(base, &user, "fixture-token")).unwrap();
        let open = |view: &Arc<Mutex<AccountHistory>>| {
            let connection = tauri::async_runtime::block_on(
                RestConnection::new(base)
                    .unwrap()
                    .for_account(&sessions, &user),
            )
            .unwrap();
            let signed = Session::new(connection);
            signed.history.set(Arc::downgrade(view)).unwrap();
            main.resources_table().add(signed)
        };
        let rid = open(&history);
        let other_rid = open(&observer);
        let call =
            |name, args| invoke(main, name, LOCAL, args).map(|r| r.deserialize::<Value>().unwrap());
        let confirmed_deletion = |post: &str| {
            let load = call(
            "begin_published_post_history_change",
            json!({"rid":rid,"target":{"id":post,"userId":user,"channelId":channel,"rootId":null}}),
        )
        .unwrap();
            assert!(load.is_u64());
            let change = json!({"kind":"remove","channelId":channel,"id":post});
            let result = call(
                "store_published_post_history_change",
                json!({"rid":rid,"load":load,"change":change}),
            )
            .unwrap();
            assert_eq!(
                call(
                    "store_published_post_history_change",
                    json!({"rid":rid,"load":load,"change":change})
                ),
                Err(json!("unknown_history_load"))
            );
            result["retry"].as_u64().unwrap() as ResourceId
        };
        let draft = |post: &str| {
            observer
                .blocking_lock()
                .read_draft(&channel, Some(post))
                .unwrap()
                .message
        };
        let retry = |rid, load| {
            call(
                "retry_published_post_history_change",
                json!({"rid":rid,"load":load}),
            )
        };

        let proof = confirmed_deletion(&root);
        // A retained removal cannot introduce a stale body for another post.
        {
            use crate::history::sync::{Operation, State};
            let mut view = observer.blocking_lock();
            let peer = "p".repeat(26);
            view.invalidate_post_reactions(vec![crate::realtime::PostReactionAddress {
                channel_id: channel.clone(),
                post_id: peer.clone(),
            }])
            .unwrap();
            let revision: i64 = view
                .write(|tx| {
                    tx.query_row(
                        "SELECT revision FROM history_reaction_work WHERE post_id=?1",
                        [&peer],
                        |row| row.get(0),
                    )
                })
                .unwrap();
            let finish = Operation::Finish {
                channel_id: channel.clone(),
                post_id: peer,
                revision: revision.to_string(),
                ownership_only: true,
            };
            assert!(matches!(
                finish.apply(&mut view).unwrap(),
                State::Changed(true)
            ));
        }
        let discarded = confirmed_deletion(&other);
        assert_eq!(retry(other_rid, proof), Err(json!("unknown_history_load")));
        assert_eq!(cancel(other_rid, proof), Err(json!("unknown_history_load")));
        let session = crate::rest_ipc::session(main, rid).unwrap();
        let retained = session
            .open_resources()
            .unwrap()
            .get::<PendingPublishedPostRetry>(proof)
            .unwrap();
        {
            // Keep the existing attempt gate locked as it would be while SQLite is busy.
            let _in_flight = retained.applying.blocking_lock();
            assert_eq!(retry(rid, proof), Err(json!("invalid_exchange_state")));
        }
        assert_eq!(retry(rid, proof), Ok(json!({"retry":proof})));
        assert_eq!(draft(&root), "saved");
        cancel(rid, discarded).unwrap();
        assert_eq!(retry(rid, discarded), Err(json!("unknown_history_load")));
        let retired = confirmed_deletion(&other);
        let superseded = confirmed_deletion(&other);
        let released = Arc::downgrade(
            &session
                .open_resources()
                .unwrap()
                .get::<PendingPublishedPostRetry>(retired)
                .unwrap(),
        );

        trigger(&history, "DROP TRIGGER refuse_local_deletion;");
        assert_eq!(retry(rid, proof), Ok(json!({"kind":"removed"})));
        assert_eq!(retry(rid, proof), Err(json!("unknown_history_load")));
        assert_eq!(draft(&root), "");
        assert_eq!(draft(&other), "saved");
        let mut current = observer.blocking_lock();
        current.set_permalink_membership(&channel, false).unwrap();
        current.set_permalink_membership(&channel, true).unwrap();
        drop(current);
        assert_eq!(retry(rid, superseded), Ok(json!({"kind":"unavailable"})));
        assert_eq!(retry(rid, superseded), Err(json!("unknown_history_load")));

        tauri::async_runtime::block_on(sessions.activate(base, &user, "next-fixture-token"))
            .unwrap();
        assert_eq!(retry(rid, retired), Err(json!("unknown_connection")));
        assert_eq!(
            retry(open(&observer), retired),
            Err(json!("unknown_history_load"))
        );
        tauri::async_runtime::block_on(async {
            tokio::time::timeout(Duration::from_secs(1), async {
                while released.strong_count() > 0 {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .expect("the previous login retained the pending proof");
        });
        assert_eq!(draft(&other), "saved");
    }
}
