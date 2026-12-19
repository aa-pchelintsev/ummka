use crate::sessions::{Account, validate_installation};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use sha2::{Digest, Sha256};
use std::{
    fmt,
    fmt::Write,
    fs,
    path::{Path, PathBuf},
};

#[cfg(any(test, all(target_os = "android", feature = "native-http-check")))]
pub(crate) mod checks;

mod visibility;
pub(crate) use visibility::VisibilityWrite;
pub use visibility::{ConversationVisibility, VisibilityObservation, VisibilityVersion};
mod attachments;
pub(crate) use attachments::text_document;
pub(crate) use attachments::{AttachmentFormat, VideoType};
mod attempts;
mod cards;
mod command_catalog;
pub(crate) use command_catalog::{CommandCatalogLoad, CommandCatalogRow};
mod composer_preferences;
pub(crate) use composer_preferences::{
    ComposerPreferenceChange, ComposerPreferencesLoad, ObservedComposerPreferences, RecentSchedule,
    RecentScheduleAction, SavedComposerPreferences,
};
mod file_reservation;
pub use attempts::{PostRefusal, RefusalScope, RetryPost};
pub(crate) use file_reservation::FileReservation;
mod departure;
pub use departure::ChannelMembershipUpdate;
mod directory;
pub(crate) mod emoji_cache;
mod recent_emoji;
pub(crate) use recent_emoji::RecentEmoji;
mod recent_searches;
pub use directory::{DirectoryTeam, TeamDirectory, TeamDirectoryLoad};
mod drafts;
pub use drafts::{ComposerDraft, DraftCommandAction, DraftSave, TextDraftListEntry};
pub(crate) use drafts::{
    DraftMembership, adopted_file_ids, draft as read_composer_draft, draft_membership,
    file_draft_channels, text_drafts,
};
mod confirmation;
mod lifecycle;
pub(crate) mod originals;
pub use confirmation::{DeliveryPost, DeliverySource};
mod pending;
pub(crate) use pending::has_text;
pub use pending::{PendingCursor, PendingPost, PendingPostFile, StagePost};
mod post_acknowledgements;
mod post_reminders;
mod posts;
pub(crate) use posts::{QuoteReference, reaction_search::ReactionSearch};
mod profiles;
mod reactions;
pub(crate) mod received;
pub(crate) use reactions::{PostReaction, ReactionLoad, ReactionRead, ReactionSnapshot};
pub(crate) mod sync;
mod thread_summary;
pub(crate) mod thread_windows;
pub use profiles::{ChannelProfile, ProfileLookup, ProfileQuery};
pub(crate) use profiles::{ProfileCommit, ProfileLoad};
mod reclamation;
pub use lifecycle::AccountHistory;
pub use post_acknowledgements::PostAcknowledgements;
pub(crate) use posts::{
    AttachmentRequest, CachedPostObservation, CachedPostRead, CardImageVisibility, DocumentAccess,
    PostEventWrite, PostObservation, PublishedPostLoad, PublishedPostTarget, PublishedPostWrite,
    ThreadPreview,
};
pub use posts::{ChannelPostLoad, PageCommit, PageWrite, PostChange, StoredPost};
mod schedule;
pub(crate) mod schedule_attempt;
mod schema;
pub(crate) use schedule::{ScheduleLoad, ScheduleSnapshot};
mod server_drafts;
pub(crate) use server_drafts::{
    ServerDraftLoad, ServerDraftPublication, ServerDraftState, StoredServerDrafts,
};
mod settings;
pub use settings::{
    SavedDisplayLanguage, ServerPolicy, ServerPolicyLoad, SidebarPreferences, WorkspaceSettings,
};
mod sidebar;
pub use sidebar::{
    ChannelMemberCounts, ChannelMemberLoad, SidebarCategory, SidebarChannel, SidebarData,
    SidebarLoad, SidebarSelectionDestination, SidebarSelectionMode, SidebarSelectionReceipt,
    SidebarSnapshot, StoredChannelRead,
};
mod team_roles;
pub use team_roles::{TeamRoleLoad, TeamRoleSnapshot};
mod read_access;
mod windows;
pub use windows::{ChannelHistoryPage, WindowEdge, WindowSlice, WindowSource};
pub(crate) mod working_drafts;

#[derive(Debug, PartialEq, Eq)]
pub enum HistoryError {
    InvalidInstallation,
    InvalidPost,
    InvalidDirectory,
    InvalidDraft,
    InvalidRecentEmoji,
    UnsupportedSchema,
    OwnerConflict,
    StaleOwner,
    Cancelled,
    Storage,
}

impl fmt::Display for HistoryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            Self::InvalidInstallation => "Invalid canonical HTTPS installation",
            Self::InvalidDraft => "Invalid composer draft key or revision",
            Self::InvalidRecentEmoji => "Invalid recent emoji identity",
            Self::InvalidDirectory => "Invalid directory data",
            Self::InvalidPost => "Invalid channel history record",
            Self::UnsupportedSchema => "Unsupported local history database",
            Self::OwnerConflict => "Local history belongs to another account or installation",
            Self::StaleOwner => "Local history access has expired",
            Self::Cancelled => "Local history operation was cancelled",
            Self::Storage => "Could not access local history",
        })
    }
}

impl std::error::Error for HistoryError {}

impl From<rusqlite::Error> for HistoryError {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}

/// Native access issued for one specific login on one installation.
#[derive(Clone, PartialEq, Eq)]
struct HistoryOwner {
    account: Account,
    generation: [u8; 16],
}

/// A file-backed history connection. Open it and execute its transactions on a blocking thread.
pub(crate) struct HistoryDatabase {
    connection: Connection,
    directory: PathBuf,
    installation: String,
    version: i64,
}

fn hex(bytes: &[u8]) -> String {
    let mut value = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(value, "{byte:02x}").expect("writing to a string is infallible");
    }
    value
}

fn filename(installation: &str) -> String {
    format!("{}.sqlite", hex(&Sha256::digest(installation.as_bytes())))
}

fn stored_owner(connection: &Connection) -> rusqlite::Result<Option<(String, String, [u8; 16])>> {
    connection
        .query_row(
            "SELECT installation, user_id, generation FROM history_owner WHERE slot = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
}

impl HistoryDatabase {
    fn open(private_root: &Path, installation: &str) -> Result<Self, HistoryError> {
        Self::open_with(private_root, installation, schema::MIGRATIONS)
    }

    fn open_with(
        private_root: &Path,
        installation: &str,
        migrations: &[schema::Migration],
    ) -> Result<Self, HistoryError> {
        validate_installation(installation).map_err(|_| HistoryError::InvalidInstallation)?;
        let dir = std::path::absolute(private_root)
            .map_err(|_| HistoryError::Storage)?
            .join("history");
        let mut builder = fs::DirBuilder::new();
        builder.recursive(true);
        #[cfg(unix)]
        std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
        builder.create(&dir).map_err(|_| HistoryError::Storage)?;
        let mut connection = Connection::open(dir.join(filename(installation)))?;
        connection.busy_timeout(schema::LOCK_WAIT)?;
        connection.pragma_update(None, "foreign_keys", true)?;

        let version = schema::upgrade(&mut connection, installation, migrations)?;
        Ok(Self {
            connection,
            directory: dir,
            installation: installation.to_owned(),
            version,
        })
    }

    /// Recover the existing generation for a confirmed saved session, including offline.
    fn restore(&mut self, account: &Account) -> Result<HistoryOwner, HistoryError> {
        self.bind(account, Login::Restored)
    }

    /// Rotate the generation of a newly authenticated session while preserving that user's rows.
    fn new_login(&mut self, account: &Account) -> Result<HistoryOwner, HistoryError> {
        self.bind(account, Login::New)
    }

    fn bind(&mut self, account: &Account, login: Login) -> Result<HistoryOwner, HistoryError> {
        if self.installation != account.installation() {
            return Err(HistoryError::OwnerConflict);
        }
        let tx = self.transaction(TransactionBehavior::Immediate)?;
        let (owner, _) = Self::bind_owner(&tx, account, login)?;
        tx.commit()?;
        Ok(owner)
    }

    fn bind_owner(
        tx: &Transaction<'_>,
        account: &Account,
        login: Login,
    ) -> Result<(HistoryOwner, bool), HistoryError> {
        let previous = stored_owner(tx)?;
        let had_owner = previous.is_some();
        let generation = match previous {
            None => tx.query_row(
                "INSERT INTO history_owner(slot, installation, user_id, generation) VALUES (1, ?1, ?2, randomblob(16)) RETURNING generation",
                params![account.installation(), account.user_id()],
                |row| row.get(0),
            )?,
            Some((url, user, generation)) => {
                if url != account.installation() || user != account.user_id() {
                    return Err(HistoryError::OwnerConflict);
                }
                match login {
                    Login::Restored => generation,
                    Login::New => tx.query_row(
                        "UPDATE history_owner SET generation = randomblob(16) WHERE slot = 1 RETURNING generation",
                        [], |row| row.get(0))?,
                }
            }
        };
        Ok((
            HistoryOwner {
                account: account.clone(),
                generation,
            },
            had_owner,
        ))
    }

    fn read<T>(
        &mut self,
        owner: &HistoryOwner,
        operation: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T, HistoryError> {
        self.access(owner, TransactionBehavior::Deferred, |tx| {
            Ok(operation(tx)?)
        })
    }

    fn write<T>(
        &mut self,
        owner: &HistoryOwner,
        operation: impl FnOnce(&Transaction<'_>) -> rusqlite::Result<T>,
    ) -> Result<T, HistoryError> {
        self.access(owner, TransactionBehavior::Immediate, |tx| {
            Ok(operation(tx)?)
        })
    }

    fn transaction(
        &mut self,
        behavior: TransactionBehavior,
    ) -> Result<Transaction<'_>, HistoryError> {
        self.connection.pragma_update(
            None,
            "query_only",
            matches!(behavior, TransactionBehavior::Deferred),
        )?;
        let tx = self.connection.transaction_with_behavior(behavior)?;
        if schema::version(&tx)? != self.version {
            return Err(HistoryError::UnsupportedSchema);
        }
        Ok(tx)
    }

    fn access<T>(
        &mut self,
        owner: &HistoryOwner,
        behavior: TransactionBehavior,
        operation: impl FnOnce(&Transaction<'_>) -> Result<T, HistoryError>,
    ) -> Result<T, HistoryError> {
        if self.installation != owner.account.installation() {
            return Err(HistoryError::StaleOwner);
        }
        let tx = self.transaction(behavior)?;
        let current: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM history_owner WHERE slot = 1 AND installation = ?1 AND user_id = ?2 AND generation = ?3)",
            params![owner.account.installation(), owner.account.user_id(), owner.generation], |row| row.get(0))?;
        if !current {
            return Err(HistoryError::StaleOwner);
        }
        let value = operation(&tx)?;
        tx.commit()?;
        Ok(value)
    }
}

enum Login {
    Restored,
    New,
}
