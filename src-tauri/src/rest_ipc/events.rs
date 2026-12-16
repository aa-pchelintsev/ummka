use super::{Session, exchange::ExchangeError, session};
use crate::realtime::{
    ChannelPostChange, ChannelTyping, Continuity, EventActivity, EventAvailability,
    EventConnectionError, EventRoute, EventSettings, FollowedThreadChange, OwnDraftChange,
    OwnPostReminderReceipt, OwnReadChange, OwnScheduledPostChange, PersonalPost,
    PostReactionAddress, ProfilePictureChange, ProfileStatusChange, TypingSlot,
};
use crate::sessions::{Account, AccountSessions};
use serde::Serialize;
use std::time::Instant;

mod membership;
use membership::{ActiveMembers, ChannelAudienceChange, OwnChannelMembership, own_membership};
use tauri::{Manager, ResourceId, Runtime, Webview, ipc::Channel};
use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Notice {
    PersistentNotification {
        change: ChannelPostChange,
        #[serde(rename = "eventId")]
        event_id: String,
    },
    Posts {
        changes: Vec<ChannelPostChange>,
    },
    Reactions {
        addresses: Vec<PostReactionAddress>,
    },
    OwnChannelMembership(OwnChannelMembership),
    FollowedThreadsChanged {
        #[serde(flatten)]
        change: FollowedThreadChange,
    },
    ChannelStateChanged {
        archived: bool,
        #[serde(rename = "channelId")]
        channel_id: String,
    },
    ChannelPrivacyChanged {
        #[serde(rename = "teamId")]
        team_id: String,
        #[serde(rename = "channelId")]
        channel_id: String,
    },
    ThreadModeChanged,
    CollapsePreference {
        collapsed: bool,
    },
    OwnReadChange(OwnReadChange),
    OwnDraftChange(OwnDraftChange),
    OwnScheduledPostChange(OwnScheduledPostChange),
    OwnPostReminderReceipt(OwnPostReminderReceipt),
    PersonalPost(PersonalPost),
    ProfilePicture(ProfilePictureChange),
    ProfileStatus(ProfileStatusChange),
    Typing {
        #[serde(flatten)]
        address: ChannelTyping,
        #[serde(rename = "ageMs")]
        age_ms: u64,
        #[serde(rename = "decodedOffsetMs")]
        decoded_offset_ms: u64,
    },
    Reconcile {
        #[serde(rename = "joinedTeams", skip_serializing_if = "Option::is_none")]
        joined_teams: Option<Vec<String>>,
    },
}

#[derive(Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum WorkspaceActivity {
    ChannelReadIntent {
        #[serde(flatten)]
        change: OwnReadChange,
    },
    PostActivity {
        channel_ids: Vec<String>,
        deleted_reply: bool,
        post: ActivityPost,
    },
    FollowedThreadsChanged {
        #[serde(flatten)]
        change: FollowedThreadChange,
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActivityPost {
    #[serde(skip_serializing_if = "Option::is_none")]
    visit: Option<crate::realtime::VisitPost>,
    kind: crate::realtime::PostChangeKind,
    channel_id: String,
    post_id: String,
    root_id: Option<String>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum EventPacket {
    Activity {
        generation: u32,
        notice: WorkspaceActivity,
    },
    Reader {
        generation: u32,
        active: bool,
    },
    Notice {
        #[serde(rename = "membershipId", skip_serializing_if = "Option::is_none")]
        membership_id: Option<String>,
        receipt: String,
        generation: u32,
        notice: Notice,
    },
    Cancel {
        receipt: String,
    },
    Socket {
        generation: u32,
        socket: Option<String>,
        #[serde(rename = "policyGeneration", skip_serializing_if = "Option::is_none")]
        policy_generation: Option<u32>,
    },
    Audience {
        #[serde(rename = "membershipId", skip_serializing_if = "Option::is_none")]
        membership_id: Option<String>,
        generation: u32,
        socket: Option<String>,
        revision: u32,
        change: ChannelAudienceChange,
        #[serde(rename = "policyGeneration", skip_serializing_if = "Option::is_none")]
        policy_generation: Option<u32>,
    },
}

struct Listener {
    activity_position: Option<crate::realtime::EventCursor>,
    receipts: Option<crate::realtime::ReceiptWriter>,
    id: String,
    available: bool,
    generation: u32,
    switch: EventActivity,
    receiver: Option<EventAvailability>,
    pending: Option<Receipt>,
    connection_id: Option<String>,
    output: Option<EventOutput>,
}

struct EventOutput {
    socket: String,
    typing: TypingSlot,
    generation: CancellationToken,
    revision: u32,
    pending: Option<PendingTyping>,
}

struct PendingTyping {
    channel_id: String,
    team_id: Option<String>,
    permit: CancellationToken,
}

impl EventOutput {
    fn offer(
        &mut self,
        revision: u32,
        channel_id: String,
        team_id: Option<String>,
        root_id: Option<String>,
    ) -> Option<oneshot::Receiver<()>> {
        if self.revision != revision || self.generation.is_cancelled() {
            return None;
        }
        let permit = self.generation.child_token();
        let accepted = self
            .typing
            .offer(channel_id.clone(), root_id, permit.clone())?;
        // The writer only offers another slot once the previous send has ended.
        self.pending = Some(PendingTyping {
            channel_id,
            team_id,
            permit,
        });
        Some(accepted)
    }

    fn invalidate(&mut self, change: &ChannelAudienceChange) -> Result<u32, EventConnectionError> {
        self.revision = self
            .revision
            .checked_add(1)
            .ok_or(EventConnectionError::Protocol(
                crate::realtime::StreamError::InvalidFrame,
            ))?;
        if matches!(change, ChannelAudienceChange::ReadingPaused) {
            self.generation.cancel();
        }
        if let Some(pending) = &self.pending
            && change.affects(&pending.channel_id, pending.team_id.as_deref())
        {
            pending.permit.cancel();
        }
        Ok(self.revision)
    }
}

impl Drop for EventOutput {
    fn drop(&mut self) {
        self.generation.cancel();
    }
}

struct Receipt {
    id: String,
    valid: bool,
    ack: oneshot::Sender<()>,
}

impl Listener {
    fn set_running(&mut self, active: bool) {
        self.switch.set_active(active);
        if !active {
            self.receipts = None;
            self.connection_id = None;
            self.output = None;
            if let Some(receipt) = &mut self.pending {
                receipt.valid = false;
            }
        }
    }
}

#[derive(Default)]
pub(super) struct WindowEvents {
    allowed: bool,
    listener: Option<Listener>,
    policy_generation: u32,
    confirmed_policy_generation: u32,
}

impl WindowEvents {
    pub(super) fn policy_generation(&self) -> u32 {
        self.policy_generation
    }

    pub(super) fn confirm_policy(&mut self, generation: u32, route: &EventRoute) -> bool {
        if self.policy_generation != generation {
            return false;
        }
        self.confirmed_policy_generation = generation;
        self.allowed = matches!(route, EventRoute::SameInstallation);
        if let Some(listener) = &mut self.listener {
            listener.set_running(self.allowed && listener.available);
        }
        true
    }

    fn typing_output(&mut self, socket: &str) -> Option<&mut EventOutput> {
        if self.unconfirmed_policy().is_some() {
            return None;
        }
        self.listener
            .as_mut()?
            .output
            .as_mut()
            .filter(|output| output.socket == socket)
    }

    fn current(&mut self, id: &str) -> Option<&mut Listener> {
        self.listener.as_mut().filter(|listener| listener.id == id)
    }

    fn unconfirmed_policy(&self) -> Option<u32> {
        (self.policy_generation != self.confirmed_policy_generation)
            .then_some(self.policy_generation)
    }
}

#[tauri::command]
pub(crate) fn prepare_channel_observer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    active: bool,
) -> Result<String, ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::InvalidExchangeState)?;
    let _open = owner.open_resources()?;
    let mut window = owner.events.lock().unwrap();
    if window.listener.is_some() {
        return Err(ExchangeError::InvalidExchangeState);
    }
    let id = Uuid::new_v4().to_string();
    let (switch, receiver) = EventActivity::new(window.allowed && active);
    window.listener = Some(Listener {
        activity_position: None,
        receipts: None,
        id: id.clone(),
        available: active,
        generation: 0,
        switch,
        receiver: Some(receiver),
        pending: None,
        connection_id: None,
        output: None,
    });
    Ok(id)
}

#[tauri::command]
pub(crate) fn read_account_event_connection_id<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
) -> Result<Option<String>, ExchangeError> {
    let owner = session(&webview, rid)?;
    owner
        .http
        .account()
        .ok_or(ExchangeError::InvalidExchangeState)?;
    let _open = owner.open_resources()?;
    Ok(owner
        .events
        .lock()
        .unwrap()
        .listener
        .as_ref()
        .and_then(|listener| listener.connection_id.clone()))
}

#[tauri::command]
pub(crate) async fn report_post_notification<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    post_id: String,
    status: crate::realtime::NotificationStatus,
    reason: Option<String>,
) -> Result<bool, ExchangeError> {
    if !crate::rest::is_mattermost_id(&post_id)
        || reason.as_deref().is_some_and(|s| {
            s.len() > 64 || !s.bytes().all(|b| b.is_ascii_lowercase() || b == b'_')
        })
    {
        return Ok(false);
    }
    let owner = session(&webview, rid)?;
    let writer = {
        let _open = owner.open_resources()?;
        let state = owner.events.lock().unwrap();
        state
            .listener
            .as_ref()
            .filter(|l| state.allowed && l.available)
            .and_then(|l| l.receipts.clone())
    };
    let Some(writer) = writer else {
        return Ok(false);
    };
    let (sent, completed) = oneshot::channel();
    let receipt = crate::realtime::NotificationReceipt {
        post_id,
        status,
        reason,
        user_agent: if cfg!(target_os = "linux") {
            "Ummka (Linux)"
        } else {
            "Ummka (macOS)"
        },
    };
    Ok(writer.send((receipt, sent)).await.is_ok() && completed.await.is_ok())
}

#[tauri::command]
pub(crate) async fn send_channel_typing<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    socket: String,
    revision: u32,
    channel_id: String,
    team_id: Option<String>,
    root_id: Option<String>,
) -> Result<bool, ExchangeError> {
    if !crate::rest::is_mattermost_id(&channel_id)
        || team_id
            .as_deref()
            .is_some_and(|id| !crate::rest::is_mattermost_id(id))
        || root_id
            .as_deref()
            .is_some_and(|id| !crate::rest::is_mattermost_id(id))
    {
        return Ok(false);
    }
    let owner = session(&webview, rid)?;
    let accepted = {
        let _open = owner.open_resources()?;
        owner
            .events
            .lock()
            .unwrap()
            .typing_output(&socket)
            .and_then(|output| output.offer(revision, channel_id, team_id, root_id))
    };
    Ok(match accepted {
        Some(sent) => sent.await.is_ok(),
        None => false,
    })
}

#[tauri::command]
pub(crate) fn set_channel_observer_active<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    observer: String,
    active: bool,
    generation: u32,
) -> Result<(), ExchangeError> {
    let owner = session(&webview, rid)?;
    let mut state = owner.events.lock().unwrap();
    let allowed = state.allowed;
    let listener = state.current(&observer).ok_or(ExchangeError::Cancelled)?;
    if generation > listener.generation {
        listener.generation = generation;
        listener.activity_position = None;
        listener.available = active;
        listener.set_running(allowed && active);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn close_channel_observer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    observer: String,
) -> Result<(), ExchangeError> {
    let owner = session(&webview, rid)?;
    let mut state = owner.events.lock().unwrap();
    if state.current(&observer).is_some() {
        state.listener = None;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn acknowledge_channel_notice<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    observer: String,
    receipt: String,
) -> Result<bool, ExchangeError> {
    let owner = session(&webview, rid)?;
    let mut state = owner.events.lock().unwrap();
    if !state.allowed {
        return Ok(false);
    }
    let Some(listener) = state.current(&observer) else {
        return Ok(false);
    };
    if !listener.available
        || !listener
            .pending
            .as_ref()
            .is_some_and(|pending| pending.valid && pending.id == receipt)
    {
        return Ok(false);
    }
    Ok(listener
        .pending
        .take()
        .expect("matched receipt")
        .ack
        .send(())
        .is_ok())
}

struct Delivery<'a> {
    owner: &'a Session,
    observer: &'a str,
    events: &'a Channel<EventPacket>,
    receipt: String,
    done: bool,
}

impl Drop for Delivery<'_> {
    fn drop(&mut self) {
        if self.done {
            return;
        }
        if let Some(listener) = self.owner.events.lock().unwrap().current(self.observer)
            && listener
                .pending
                .as_ref()
                .is_some_and(|pending| pending.id == self.receipt)
        {
            listener.pending = None;
        }
        let _ = self.events.send(EventPacket::Cancel {
            receipt: std::mem::take(&mut self.receipt),
        });
    }
}

async fn deliver(
    owner: &Session,
    observer: &str,
    events: &Channel<EventPacket>,
    notice: Notice,
    membership_id: Option<String>,
) -> Result<(), EventConnectionError> {
    let receipt = Uuid::new_v4().to_string();
    let (sent, completed) = oneshot::channel();
    let generation = {
        let mut state = owner.events.lock().unwrap();
        let listener = state
            .current(observer)
            .ok_or(EventConnectionError::ConsumerUnavailable)?;
        listener.pending = Some(Receipt {
            id: receipt.clone(),
            valid: true,
            ack: sent,
        });
        listener.generation
    };
    let mut pending = Delivery {
        owner,
        observer,
        events,
        receipt: receipt.clone(),
        done: false,
    };
    events
        .send(EventPacket::Notice {
            membership_id,
            receipt,
            generation,
            notice,
        })
        .map_err(|_| EventConnectionError::ConsumerUnavailable)?;
    completed
        .await
        .map_err(|_| EventConnectionError::ConsumerUnavailable)?;
    pending.done = true;
    Ok(())
}

fn history_event_error(error: ExchangeError) -> EventConnectionError {
    match error {
        ExchangeError::Cancelled => EventConnectionError::SessionUnavailable,
        _ => EventConnectionError::History(crate::history::HistoryError::Storage),
    }
}

enum Address {
    PersistentNotification(ChannelPostChange, String),
    Post(ChannelPostChange),
    Reaction(PostReactionAddress),
    Membership(OwnChannelMembership, crate::realtime::EventCursor),
    TeamDeparture(String, String),
    FollowedThreadsChanged(FollowedThreadChange),
    ChannelStateChanged { channel_id: String, archived: bool },
    ChannelPrivacyChanged { team_id: String, channel_id: String },
    ThreadModeChanged,
    CollapsePreference(bool),
    Read(OwnReadChange),
    Draft(OwnDraftChange),
    ScheduledPost(OwnScheduledPostChange),
    ReminderReceipt(OwnPostReminderReceipt),
    PersonalPost(PersonalPost),
    ProfilePicture(ProfilePictureChange),
    ProfileStatus(ProfileStatusChange, Option<ProfilePictureChange>),
    Typing(ChannelTyping, Instant),
    Reconcile,
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ActivityMode {
    ChannelVisits,
    Workspace,
}

struct WindowSink {
    live_activity: Option<ActivityMode>,
    started: Instant,
    account: Account,
    sessions: AccountSessions,
    owner: std::sync::Arc<Session>,
    observer: String,
    events: Channel<EventPacket>,
    active_members: std::sync::Mutex<ActiveMembers>,
}

// Both the immediate audience change and its ordered delivery can replay
// when a later item in the same native batch fails to be acknowledged.
fn membership_id(cursor: &crate::realtime::EventCursor) -> String {
    format!("{}:{}", cursor.connection_id(), cursor.next_sequence())
}

impl WindowSink {
    fn workspace_activity(
        &self,
        cursor: &crate::realtime::EventCursor,
        notice: WorkspaceActivity,
    ) -> Result<(), EventConnectionError> {
        let mut window = self.owner.events.lock().unwrap();
        if !window.allowed {
            return Ok(());
        }
        let Some(listener) = window.current(&self.observer) else {
            return Ok(());
        };
        if !listener.available {
            return Ok(());
        }
        let generation = listener.generation;
        // A replay still goes through ordered history. The same active WebView
        // has already received the earlier projection, even if history was interrupted.
        cursor
            .clone()
            .apply_once(&mut listener.activity_position, || {
                self.events
                    .send(EventPacket::Activity { generation, notice })
                    .map_err(|_| EventConnectionError::ConsumerUnavailable)
            })
    }

    fn audience_changed(&self, change: ChannelAudienceChange) -> Result<(), EventConnectionError> {
        self.audience_event(change, None)
    }
    fn audience_event(
        &self,
        change: ChannelAudienceChange,
        membership_id: Option<String>,
    ) -> Result<(), EventConnectionError> {
        let packet = {
            let mut window = self.owner.events.lock().unwrap();
            let allowed = window.allowed;
            let policy_generation = if matches!(change, ChannelAudienceChange::PolicyChanged { .. })
                && window.current(&self.observer).is_some()
            {
                window.policy_generation = window.policy_generation.checked_add(1).ok_or(
                    EventConnectionError::Protocol(crate::realtime::StreamError::InvalidFrame),
                )?;
                Some(window.policy_generation)
            } else {
                None
            };
            let Some(listener) = window.current(&self.observer) else {
                return Ok(());
            };
            if !allowed || !listener.available {
                return Ok(());
            }
            // Authentication and replay do not depend on the availability of
            // the outgoing writer. Generation still scopes these notices.
            let (socket, revision) = match listener.output.as_mut() {
                Some(output) => (Some(output.socket.clone()), output.invalidate(&change)?),
                None => (None, 0),
            };
            EventPacket::Audience {
                membership_id,
                generation: listener.generation,
                socket,
                revision,
                change,
                policy_generation,
            }
        };
        self.events
            .send(packet)
            .map_err(|_| EventConnectionError::ConsumerUnavailable)
    }
}

impl crate::realtime::EventConsumer for WindowSink {
    type Item = Address;
    const LIMIT: usize = 32;
    const PROBE_RESUME: bool = true;
    fn receipt_writer(&self, sender: Option<crate::realtime::ReceiptWriter>) {
        if let Some(listener) = self.owner.events.lock().unwrap().current(&self.observer) {
            listener.receipts = sender;
        }
    }
    fn connection_id(&self, id: Option<&str>) {
        let packet = {
            let mut window = self.owner.events.lock().unwrap();
            let allowed = window.allowed;
            let Some(listener) = window.current(&self.observer) else {
                return;
            };
            let was_active = listener.connection_id.is_some();
            listener.connection_id = id
                .filter(|_| allowed && listener.available)
                .map(str::to_owned);
            let active = listener.connection_id.is_some();
            // The route or availability switch can clear the lookup ID before
            // this reader drops. Its consumer still owns a published lifetime.
            if id.is_some() && was_active == active {
                return;
            }
            EventPacket::Reader {
                generation: listener.generation,
                active,
            }
        };
        let _ = self.events.send(packet);
    }
    fn socket(&self, typing: Option<&TypingSlot>) {
        if typing.is_none() {
            self.active_members.lock().unwrap().clear();
        }
        let packet = {
            let mut window = self.owner.events.lock().unwrap();
            let allowed = window.allowed;
            let policy_generation = window.unconfirmed_policy();
            let Some(listener) = window.current(&self.observer) else {
                return;
            };
            listener.output = typing
                .filter(|_| allowed && listener.available)
                .map(|typing| EventOutput {
                    socket: Uuid::new_v4().to_string(),
                    typing: typing.clone(),
                    generation: CancellationToken::new(),
                    revision: 0,
                    pending: None,
                });
            EventPacket::Socket {
                generation: listener.generation,
                socket: listener.output.as_ref().map(|output| output.socket.clone()),
                policy_generation: listener.output.as_ref().and(policy_generation),
            }
        };
        let _ = self.events.send(packet);
    }
    fn fresh_queue(&self) -> Result<(), EventConnectionError> {
        // A fresh queue cannot replay configuration changes before its subscription.
        self.audience_changed(ChannelAudienceChange::PolicyChanged { fresh_queue: true })
    }
    fn suspend_typing(&self) -> Result<(), EventConnectionError> {
        self.audience_changed(ChannelAudienceChange::ReadingPaused)
    }
    fn project(
        &self,
        event: crate::realtime::ServerEvent,
        continuity: Continuity,
        cursor: &crate::realtime::EventCursor,
    ) -> Result<Option<Address>, EventConnectionError> {
        if continuity == Continuity::ReplacedConnection {
            return Ok(Some(Address::Reconcile));
        }
        if let Some(change) = event.followed_thread_change(self.account.user_id())? {
            if self.live_activity == Some(ActivityMode::Workspace) {
                self.workspace_activity(
                    cursor,
                    WorkspaceActivity::FollowedThreadsChanged {
                        change: change.clone(),
                    },
                )?;
            }
            return Ok(Some(Address::FollowedThreadsChanged(change)));
        }
        if let Some((team_id, channel_id)) = event
            .converted_channel()
            .map_err(EventConnectionError::Protocol)?
        {
            return Ok(Some(Address::ChannelPrivacyChanged {
                team_id: team_id.to_owned(),
                channel_id: channel_id.to_owned(),
            }));
        }
        if let Some(channel) = event
            .archived_channel(self.account.user_id())
            .map_err(EventConnectionError::Protocol)?
        {
            return Ok(Some(Address::ChannelStateChanged {
                channel_id: channel,
                archived: true,
            }));
        }
        if let Some(channel) = event
            .updated_member_channel(self.account.user_id())
            .map_err(EventConnectionError::Protocol)?
        {
            return Ok(Some(Address::ChannelStateChanged {
                channel_id: channel,
                archived: false,
            }));
        }
        if event.thread_mode_changed(self.account.user_id())? {
            return Ok(Some(Address::ThreadModeChanged));
        }
        if let Some(collapsed) = event.collapse_preference(self.account.user_id())? {
            return Ok(Some(Address::CollapsePreference(collapsed)));
        }
        if event
            .workspace_policy_changed()
            .map_err(EventConnectionError::Protocol)?
        {
            self.audience_changed(ChannelAudienceChange::PolicyChanged { fresh_queue: false })?;
            return Ok(None);
        }
        if let Some(membership) = event
            .channel_membership(&self.account)
            .map_err(EventConnectionError::Protocol)?
        {
            let audience = ChannelAudienceChange::from(&membership);
            let own = own_membership(membership);
            let departure = matches!(own, Some(OwnChannelMembership::Left { .. }))
                .then(|| membership_id(cursor));
            self.audience_event(audience, departure)?;
            return Ok(own.map(|change| Address::Membership(change, cursor.clone())));
        }
        if let Some((team_id, own)) = event
            .departed_team(&self.account)
            .map_err(EventConnectionError::Protocol)?
        {
            self.audience_event(
                ChannelAudienceChange::TeamDeparture {
                    team_id: team_id.to_owned(),
                    own,
                },
                own.then(|| membership_id(cursor)),
            )?;
            return Ok(
                own.then(|| Address::TeamDeparture(team_id.to_owned(), membership_id(cursor)))
            );
        }
        if event
            .guests_deactivated()
            .map_err(EventConnectionError::Protocol)?
        {
            self.active_members.lock().unwrap().clear();
            self.audience_changed(ChannelAudienceChange::ActiveMembersChanged)?;
            return Ok(None);
        }
        if let Some(change) = event.own_read_change(self.account.user_id())? {
            // Both the pooled desktop reader and the direct mobile reader can
            // have an earlier history receipt in flight when the user marks unread.
            if self.live_activity.is_some()
                && matches!(
                    change,
                    OwnReadChange::ChannelUnread { .. } | OwnReadChange::ChannelViews { .. }
                )
            {
                self.workspace_activity(
                    cursor,
                    WorkspaceActivity::ChannelReadIntent {
                        change: change.clone(),
                    },
                )?;
            }
            return Ok(Some(Address::Read(change)));
        }
        if let Some(change) = event.own_draft_change(self.account.user_id())? {
            return Ok(Some(Address::Draft(change)));
        }
        if let Some(change) = event.own_scheduled_post_change(self.account.user_id())? {
            return Ok(Some(Address::ScheduledPost(change)));
        }
        if let Some(receipt) = event.own_post_reminder_receipt(self.account.user_id()) {
            return Ok(Some(Address::ReminderReceipt(receipt)));
        }
        if let Some(post) = event.personal_post(self.account.user_id()) {
            return Ok(Some(Address::PersonalPost(post)));
        }
        if let Some(user) = event.updated_user(self.account.user_id())? {
            if let Some(active) = user.active()?
                && self.active_members.lock().unwrap().record(user.id, active)
            {
                self.audience_changed(ChannelAudienceChange::ActiveMembersChanged)?;
            }
            let picture = user.picture_change()?;
            return Ok(if let Some(status) = user.status_change() {
                Some(Address::ProfileStatus(status, picture))
            } else {
                picture.map(Address::ProfilePicture)
            });
        }
        if let Some(change) = event.post_reaction_address(self.account.user_id())? {
            return Ok(Some(Address::Reaction(change)));
        }
        if let Some(typing) = event.channel_typing(self.account.user_id()) {
            return Ok(Some(Address::Typing(typing, Instant::now())));
        }
        let Some(mut change) = event.channel_post_change(self.account.user_id())? else {
            return Ok(None);
        };
        if event.name == "persistent_notification_triggered" {
            // A replay has the same server queue position. A later reminder for the same post has a new one.
            return Ok(Some(Address::PersistentNotification(
                change,
                format!("{}:{}", cursor.connection_id(), cursor.next_sequence()),
            )));
        }
        use crate::realtime::PostChangeKind;
        if self.live_activity.is_some() && change.kind != PostChangeKind::Edited {
            let workspace = self.live_activity == Some(ActivityMode::Workspace);
            // The desktop pool derives sidebar activity from its ordered post batch.
            // Both readers report the address immediately to the open channel.
            self.workspace_activity(
                cursor,
                WorkspaceActivity::PostActivity {
                    channel_ids: if workspace && change.kind == PostChangeKind::Created {
                        vec![change.channel_id.clone()]
                    } else {
                        Vec::new()
                    },
                    deleted_reply: workspace
                        && change.kind == PostChangeKind::Deleted
                        && change.root_id.is_some(),
                    post: ActivityPost {
                        visit: change.visit.take(),
                        kind: change.kind,
                        channel_id: change.channel_id.clone(),
                        post_id: change.post_id.clone(),
                        root_id: change.root_id.clone(),
                    },
                },
            )?;
        }
        Ok(Some(Address::Post(change)))
    }
    async fn apply(&self, addresses: Vec<Address>) -> Result<(), EventConnectionError> {
        let mut addresses = addresses.into_iter().peekable();
        while let Some(address) = addresses.next() {
            let membership = match &address {
                Address::TeamDeparture(_, id) => Some(id.clone()),
                Address::Membership(_, cursor) => Some(membership_id(cursor)),
                _ => None,
            };
            let notice = match address {
                Address::PersistentNotification(change, event_id) => {
                    Notice::PersistentNotification { change, event_id }
                }
                Address::Post(post) => {
                    let mut changes = vec![post];
                    while let Some(Address::Post(post)) =
                        addresses.next_if(|row| matches!(row, Address::Post(_)))
                    {
                        changes.push(post);
                    }
                    let deleted: Vec<_> = changes
                        .iter()
                        .filter(|row| row.kind == crate::realtime::PostChangeKind::Deleted)
                        .map(|row| {
                            (
                                row.channel_id.clone(),
                                row.post_id.clone(),
                                row.root_id.is_none(),
                            )
                        })
                        .collect();
                    if !deleted.is_empty() {
                        self.owner
                            .with_history(&self.sessions, move |view| {
                                view.revoke_deleted_bodies(&deleted)
                            })
                            .await
                            .map_err(history_event_error)?;
                    }
                    Notice::Posts { changes }
                }
                Address::Reaction(reaction) => {
                    let mut changes = vec![reaction];
                    while let Some(Address::Reaction(reaction)) =
                        addresses.next_if(|row| matches!(row, Address::Reaction(_)))
                    {
                        changes.push(reaction);
                    }
                    // Hold the cursor until the invalidation is durable. Network
                    // refreshes are scheduled by the visible window after delivery.
                    let addresses = self
                        .owner
                        .with_history(&self.sessions, move |view| {
                            view.invalidate_post_reactions(changes)
                        })
                        .await
                        .map_err(history_event_error)?;
                    if addresses.is_empty() {
                        continue;
                    }
                    Notice::Reactions { addresses }
                }
                Address::Membership(change, cursor) => {
                    let (channel, member) = match &change {
                        OwnChannelMembership::Left { channel_id } => (channel_id.clone(), false),
                        OwnChannelMembership::Joined { channel_id, .. } => {
                            (channel_id.clone(), true)
                        }
                    };
                    let owner = self.owner.clone();
                    self.owner
                        .with_history(&self.sessions, move |view| {
                            // A cancelled async delivery can leave its SQLite worker running.
                            // Commit the projection and mark its position in that same worker.
                            cursor
                                .apply_once(&mut owner.membership_position.lock().unwrap(), || {
                                    view.set_permalink_membership(&channel, member)
                                })
                        })
                        .await
                        .map_err(history_event_error)?;
                    Notice::OwnChannelMembership(change)
                }
                Address::TeamDeparture(team, _) => {
                    let teams = self
                        .owner
                        .with_history(&self.sessions, move |view| view.remove_departed_team(&team))
                        .await
                        .map_err(history_event_error)?;
                    Notice::Reconcile {
                        joined_teams: Some(teams),
                    }
                }
                Address::FollowedThreadsChanged(change) => {
                    Notice::FollowedThreadsChanged { change }
                }
                Address::ChannelStateChanged {
                    channel_id,
                    archived,
                } => Notice::ChannelStateChanged {
                    channel_id,
                    archived,
                },
                Address::ChannelPrivacyChanged {
                    team_id,
                    channel_id,
                } => Notice::ChannelPrivacyChanged {
                    team_id,
                    channel_id,
                },
                Address::ThreadModeChanged => Notice::ThreadModeChanged,
                Address::CollapsePreference(collapsed) => Notice::CollapsePreference { collapsed },
                Address::Read(change) => Notice::OwnReadChange(change),
                Address::Draft(change) => Notice::OwnDraftChange(change),
                Address::ScheduledPost(change) => Notice::OwnScheduledPostChange(change),
                Address::PersonalPost(post) => Notice::PersonalPost(post),
                Address::ReminderReceipt(receipt) => Notice::OwnPostReminderReceipt(receipt),
                Address::ProfilePicture(change) => Notice::ProfilePicture(change),
                Address::ProfileStatus(status, picture) => {
                    if let Some(change) = picture {
                        deliver(
                            &self.owner,
                            &self.observer,
                            &self.events,
                            Notice::ProfilePicture(change),
                            None,
                        )
                        .await?;
                    }
                    Notice::ProfileStatus(status)
                }
                Address::Typing(address, received) => Notice::Typing {
                    address,
                    decoded_offset_ms: u64::try_from(
                        received.duration_since(self.started).as_millis(),
                    )
                    .unwrap_or(u64::MAX),
                    age_ms: u64::try_from(received.elapsed().as_millis()).unwrap_or(u64::MAX),
                },
                Address::Reconcile => Notice::Reconcile { joined_teams: None },
            };
            deliver(
                &self.owner,
                &self.observer,
                &self.events,
                notice,
                membership,
            )
            .await?;
        }
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn run_channel_observer<R: Runtime>(
    webview: Webview<R>,
    rid: ResourceId,
    observer: String,
    events: Channel<EventPacket>,
    posted_ack: Option<bool>,
    live_activity: Option<ActivityMode>,
) -> Result<(), ExchangeError> {
    let owner = session(&webview, rid)?;
    let active = owner
        .events
        .lock()
        .unwrap()
        .current(&observer)
        .and_then(|listener| listener.receiver.take())
        .ok_or(ExchangeError::InvalidExchangeState)?;
    let account = owner
        .http
        .account()
        .ok_or(ExchangeError::InvalidExchangeState)?;
    let sink = WindowSink {
        live_activity,
        started: Instant::now(),
        account: account.clone(),
        sessions: webview.state::<AccountSessions>().inner().clone(),
        owner: owner.clone(),
        observer,
        events,
        active_members: std::sync::Mutex::default(),
    };
    let run = async {
        let mut applied = owner.event_position.lock().await;
        crate::realtime::run_groups(
            &owner.http,
            &mut applied,
            active,
            EventSettings {
                posted_ack: cfg!(any(target_os = "macos", target_os = "linux"))
                    && posted_ack == Some(true),
                ..Default::default()
            },
            sink,
            tokio::time::sleep,
        )
        .await
    };
    tokio::select! {
        biased;
        () = owner.lifetime.cancelled() => Err(ExchangeError::Cancelled),
        result = run => result.map_err(|error| match error {
            EventConnectionError::SessionUnavailable => ExchangeError::Cancelled,
            _ => ExchangeError::EventStreamFailed,
        }),
    }
}

#[cfg(test)]
mod tests;
