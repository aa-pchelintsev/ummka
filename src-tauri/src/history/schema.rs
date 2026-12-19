use super::{HistoryError, stored_owner};
use crate::rest::is_mattermost_id;
use rusqlite::{Connection, TransactionBehavior};
use std::time::{Duration, Instant};

pub(super) const LOCK_WAIT: Duration = Duration::from_secs(5);

fn enable_wal(connection: &Connection, wait: Duration) -> Result<(), HistoryError> {
    let mode: String = connection.pragma_query_value(None, "journal_mode", |row| row.get(0))?;
    if mode == "wal" {
        return Ok(());
    }
    // Two connections can both hold a read lock while promoting a rollback journal.
    // SQLite can return BUSY immediately to break that cycle, skipping its busy handler.
    let deadline = Instant::now() + wait;
    connection.busy_timeout(Duration::ZERO)?;
    let result = loop {
        match connection.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0)) {
            Ok(mode) if mode == "wal" => break Ok(()),
            Err(error) if error.sqlite_error_code() == Some(rusqlite::ErrorCode::DatabaseBusy) => {
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    break Err(HistoryError::Storage);
                }
                std::thread::sleep(remaining.min(Duration::from_millis(5)));
            }
            _ => break Err(HistoryError::Storage),
        }
    };
    connection.busy_timeout(LOCK_WAIT)?;
    result
}

pub(super) const APPLICATION_ID: i64 = 0x554d4849; // UMHI
pub(super) const CREATE_OWNER: &str = include_str!("migrations/0001_owner.sql");
const CREATE_POSTS: &str = include_str!("migrations/0002_posts.sql");
const INDEX_REPLIES: &str = include_str!("migrations/0002_replies.sql");
const CREATE_DELETIONS: &str = include_str!("migrations/0002_channel_deletions.sql");

const WINDOWS: &str = include_str!("migrations/0003_windows.sql");
const WINDOW_POSTS: &str = include_str!("migrations/0003_window_posts.sql");
const NEIGHBORS: &str = include_str!("migrations/0003_window_neighbors.sql");
const RECENT: &str = "CREATE UNIQUE INDEX history_window_recent ON history_window(channel_id, collapsed) WHERE recent = 1";
const ORDER: &str =
    "CREATE INDEX history_window_order ON history_window_post(window_id, created DESC, tie DESC)";
const TIES: &str = "CREATE INDEX history_window_ties ON history_window_post(created, tie)";
const NEIGHBOR_ID: &str =
    "CREATE INDEX history_window_neighbor_id ON history_window_neighbor(post_id, window_id)";

const NEWER_HINT: &str = "CREATE INDEX history_window_newer ON history_window(newer, channel_id) WHERE newer IS NOT NULL";
const OLDER_HINT: &str = "CREATE INDEX history_window_older ON history_window(older, channel_id) WHERE older IS NOT NULL";

const TEAM_DIRECTORY: &str = include_str!("migrations/0004_team_directory.sql");
const JOINED_TEAMS: &str = include_str!("migrations/0004_joined_teams.sql");
const SELECTED_TEAM: &str =
    "CREATE UNIQUE INDEX joined_team_selected ON joined_team(selected) WHERE selected = 1";

const SIDEBAR_TEAM: &str = include_str!("migrations/0005_sidebar_team.sql");
const SIDEBAR_TEAM_V37: &str = include_str!("migrations/0037_sidebar_team_schema.sql");
const ADD_SIDEBAR_LIST: &str = "ALTER TABLE sidebar_team ADD COLUMN explicit_list INTEGER NOT NULL DEFAULT 0 CHECK (explicit_list IN (0, 1) AND (explicit_list = 0 OR selected_channel IS NULL))";
const ADD_SIDEBAR_SELECTION_VERSION: &str = "ALTER TABLE sidebar_team ADD COLUMN selection_version TEXT CHECK (length(selection_version) = 32 AND selection_version NOT GLOB '*[^0-9a-f]*')";
const SEED_SIDEBAR_SELECTION_VERSIONS: &str =
    "UPDATE sidebar_team SET selection_version = lower(hex(randomblob(16)))";
const SIDEBAR_CHANNEL: &str = include_str!("migrations/0005_sidebar_channel.sql");
const SIDEBAR_CATEGORY: &str = include_str!("migrations/0005_sidebar_category.sql");
const SIDEBAR_ITEM: &str = include_str!("migrations/0005_sidebar_item.sql");
const SIDEBAR_ITEM_BY_CHANNEL: &str =
    "CREATE INDEX sidebar_item_by_channel ON sidebar_item(team_id, channel_id)";

const CHANNEL_PROFILE: &str = include_str!("migrations/0006_channel_profile.sql");
const PROFILE_BY_USERNAME: &str =
    "CREATE INDEX channel_profile_by_username ON channel_profile(username)";

const ADD_CHANNEL_CREATED: &str = "ALTER TABLE sidebar_channel ADD COLUMN create_at INTEGER";
const SIDEBAR_CHANNEL_V7: &str = include_str!("migrations/0007_sidebar_channel_schema.sql");
const WORKSPACE_SETTINGS: &str = include_str!("migrations/0007_workspace_settings.sql");

const COMPOSER_DRAFT: &str = include_str!("migrations/0008_composer_draft.sql");
const PENDING_POST: &str = include_str!("migrations/0009_pending_post.sql");
const PENDING_BY_CONVERSATION: &str =
    "CREATE INDEX pending_post_by_conversation ON pending_post(channel_id, root_id)";
const POST_CONFIRMATION: &str = include_str!("migrations/0010_post_confirmation.sql");
const POST_ATTEMPT: &str = include_str!("migrations/0011_post_attempt.sql");
const ADD_DRAFT_ORIGIN: &str = "ALTER TABLE composer_draft ADD COLUMN cleared_by_submission INTEGER CHECK (cleared_by_submission IS NULL OR (cleared_by_submission IN (0,1) AND message = ''));";
const COMPOSER_DRAFT_V12: &str = include_str!("migrations/0012_composer_draft_schema.sql");
const ADD_TEAM_ROLES: &str = "ALTER TABLE joined_team ADD COLUMN roles TEXT";
const ADD_CHANNEL_ROLES: &str = "ALTER TABLE sidebar_channel ADD COLUMN roles TEXT";
const ADD_DRAFT_COMMAND_PENDING: &str = "ALTER TABLE composer_draft ADD COLUMN command_pending INTEGER NOT NULL DEFAULT 0 CHECK (command_pending IN (0,1) AND (command_pending = 0 OR substr(message,1,1) = '/'))";
const COMPOSER_DRAFT_V21: &str = include_str!("migrations/0021_composer_draft_schema.sql");
const ADD_DRAFT_EDITED_AT: &str = "ALTER TABLE composer_draft ADD COLUMN edited_at INTEGER";
const COMPOSER_DRAFT_V34: &str = include_str!("migrations/0034_composer_draft_schema.sql");
const COMPOSER_DRAFT_V36: &str = include_str!("migrations/0036_composer_draft_schema.sql");
const ADD_DISCARDED_SERVER_DRAFT: &str = "ALTER TABLE composer_draft ADD COLUMN discarded_server BLOB CHECK (discarded_server IS NULL OR length(discarded_server) = 32)";
const TEXT_DRAFT_ORDER: &str = "CREATE INDEX composer_draft_visible_order ON composer_draft(edited_at DESC, channel_id, root_id) WHERE message <> ''";
const ACTIVE_DIRECT_BY_CHANNEL: &str = "CREATE INDEX sidebar_active_direct_by_channel ON sidebar_channel(channel_id, team_id) WHERE delete_at = 0 AND kind IN ('D', 'G')";
const SERVER_DRAFT: &str = include_str!("migrations/0035_server_draft.sql");
const SERVER_DRAFT_TEAM: &str = include_str!("migrations/0035_server_draft_team.sql");
const SERVER_DRAFT_STATE: &str = include_str!("migrations/0035_server_draft_state.sql");
const SERVER_DRAFT_ORDER: &str = "CREATE INDEX server_draft_scope_order ON server_draft(team_id, updated DESC, channel_id, root_id)";
const JOINED_TEAMS_V13: &str = include_str!("migrations/0013_joined_team_schema.sql");
const SIDEBAR_CHANNEL_V13: &str = include_str!("migrations/0013_sidebar_channel_schema.sql");
const POST_ATTEMPT_V14: &str = include_str!("migrations/0014_post_attempt.sql");
const ADD_CHANNEL_SHARED: &str =
    "ALTER TABLE sidebar_channel ADD COLUMN shared INTEGER CHECK (shared IN (0,1))";
const SIDEBAR_CHANNEL_V16: &str = include_str!("migrations/0016_sidebar_channel_schema.sql");
const ADD_JOINED_TEAM_GROUP_CONSTRAINED: &str = "ALTER TABLE joined_team ADD COLUMN group_constrained INTEGER CHECK (group_constrained IN (0,1))";
const JOINED_TEAM_V19: &str = include_str!("migrations/0019_joined_team_schema.sql");
const ADD_SIDEBAR_CHANNEL_GROUP_CONSTRAINED: &str = "ALTER TABLE sidebar_channel ADD COLUMN group_constrained INTEGER CHECK (group_constrained IN (0,1))";
const SIDEBAR_CHANNEL_V19: &str = include_str!("migrations/0019_sidebar_channel_schema.sql");
const TEAM_ROLE_SNAPSHOT: &str = include_str!("migrations/0015_team_role_snapshot.sql");
const COPY_POST_ATTEMPTS: &str = "INSERT INTO post_attempt(pending_id,attempt,prior_uncertain,refusal_status,refusal_code,refusal_message)
    SELECT pending_id,attempt,prior_uncertain,refusal_status,refusal_code,refusal_message FROM old_post_attempt";

/// Each entry advances user_version by one. Keep published entries in order.
pub(super) struct Migration {
    pub(super) statements: &'static [&'static str],
    pub(super) objects: &'static [&'static str],
}

const TEAM_SEARCH: &str = include_str!("migrations/0022_team_search.sql");
const TEAM_SEARCH_ORDER: &str =
    "CREATE INDEX team_search_order ON team_search(team_id, position DESC)";

macro_rules! directory_objects {
    ($joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@posts CREATE_POSTS; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@posts $posts:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@history $posts, CREATE_DELETIONS; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@history $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@sidebar SIDEBAR_TEAM; $posts, $deletions; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@sidebar $sidebar_team:expr; $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@profiles CHANNEL_PROFILE; $sidebar_team; $posts, $deletions; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@profiles $profiles:expr; $sidebar_team:expr; $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@pending PENDING_POST; $profiles; $sidebar_team; $posts, $deletions; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@pending $pending:expr; $profiles:expr; $sidebar_team:expr; $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@owner CREATE_OWNER; $pending; $profiles; $sidebar_team; $posts, $deletions; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@owner $owner:expr; $pending:expr; $profiles:expr; $sidebar_team:expr; $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(@owner $owner, WINDOWS; $pending; $profiles; $sidebar_team; $posts, $deletions; $joined_teams, $sidebar_channel, $composer_draft $(, $extra)*)
    };
    (@owner $owner:expr, $windows:expr; $pending:expr; $profiles:expr; $sidebar_team:expr; $posts:expr, $deletions:expr; $joined_teams:expr, $sidebar_channel:expr, $composer_draft:expr $(, $extra:expr)* $(,)?) => {
        [
            $owner,
            $posts,
            INDEX_REPLIES,
            $deletions,
            $windows,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            $joined_teams,
            SELECTED_TEAM,
            $sidebar_team,
            $sidebar_channel,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            $profiles,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            $composer_draft,
            $pending,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT_V14,
            TEAM_ROLE_SNAPSHOT,
            $($extra,)*
        ]
    };
}

macro_rules! card_objects {
    ($drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@sidebar SIDEBAR_TEAM; $drafts $(, $extra)*)
    };
    (@sidebar $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@profiles CHANNEL_PROFILE; $sidebar_team; $drafts $(, $extra)*)
    };
    (@profiles $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@teams JOINED_TEAM_V19; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@teams $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@posts POSTS_V31; $joined_teams; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@posts $posts:expr; $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@pending PENDING_POST; $posts; $joined_teams; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@pending $pending:expr; $posts:expr; $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@owner CREATE_OWNER; $pending; $posts; $joined_teams; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@owner $owner:expr $(, $windows:expr)?; $pending:expr; $posts:expr; $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@channel SIDEBAR_CHANNEL_V19; $owner $(, $windows)?; $pending; $posts; $joined_teams; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@channel $channel:expr; $owner:expr $(, $windows:expr)?; $pending:expr; $posts:expr; $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        card_objects!(@channel $channel, CHANNEL_MEMBERSHIP_CHANGE; $owner $(, $windows)?; $pending; $posts; $joined_teams; $profiles; $sidebar_team; $drafts $(, $extra)*)
    };
    (@channel $channel:expr, $membership:expr; $($rest:tt)*) => {
        card_objects!(@channel $channel, $membership, THREAD_SUMMARY; $($rest)*)
    };
    (@channel $channel:expr, $membership:expr, $summary:expr; $owner:expr $(, $windows:expr)?; $pending:expr; $posts:expr; $joined_teams:expr; $profiles:expr; $sidebar_team:expr; $drafts:expr $(, $extra:expr)* $(,)?) => {
        directory_objects!(
            @owner $owner $(, $windows)?; $pending; $profiles; $sidebar_team; $posts, DELETIONS_V31;
            $joined_teams,
            $channel,
            $drafts,
            TEAM_SEARCH,
            TEAM_SEARCH_ORDER,
            $summary,
            POST_ATTACHMENT,
            $membership,
            DEPARTED_BY_TEAM,
            POSTS_BY_CHANNEL,
            WINDOWS_BY_CHANNEL,
            POST_OBSERVATION,
            $($extra,)*
        )
    };
}
const SHARED_CHANNEL_OBJECTS: &[&str] =
    &directory_objects!(JOINED_TEAMS_V13, SIDEBAR_CHANNEL_V16, COMPOSER_DRAFT_V12);

macro_rules! reaction_event_objects {
    (@drafts $drafts:expr, $pending:expr, $files:expr, $order:expr; $($extra:expr),* $(,)?) => {
        reaction_event_objects!(@posts POSTS_V46; $drafts, $pending, $files, $order; $($extra),*)
    };
    (@posts $posts:expr; $drafts:expr, $pending:expr, $files:expr, $order:expr; $($extra:expr),* $(,)?) => {
        reaction_event_objects!(@profiles CHANNEL_PROFILE_V39; $posts; $drafts, $pending, $files, $order; $($extra),*)
    };
    (@profiles $profiles:expr; $posts:expr; $drafts:expr, $pending:expr, $files:expr, $order:expr; $($extra:expr),* $(,)?) => {
        reaction_event_objects!(@owner CREATE_OWNER; $profiles; $posts; $drafts, $pending, $files, $order; $($extra),*)
    };
    (@owner $owner:expr $(, $windows:expr)?; $profiles:expr; $posts:expr; $drafts:expr, $pending:expr, $files:expr, $order:expr; $($extra:expr),* $(,)?) => {
        reaction_event_objects!(@channel SIDEBAR_CHANNEL_V19; $owner $(, $windows)?; $profiles; $posts; $drafts, $pending, $files, $order; $($extra),*)
    };
    (@channel $channel:expr $(, $membership:expr $(, $summary:expr)?)?; $owner:expr $(, $windows:expr)?; $profiles:expr; $posts:expr; $drafts:expr, $pending:expr, $files:expr, $order:expr; $($extra:expr),* $(,)?) => {
        card_objects!(
            @channel $channel $(, $membership $(, $summary)?)?; $owner $(, $windows)?; $pending; $posts; JOINED_TEAM_V41; $profiles; SIDEBAR_TEAM_V37;
            $drafts,
            $files,
            $order,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG,
            RECENT_EMOJI,
            RECENT_EMOJI_IDENTITY,
            COMPOSER_PREFERENCE,
            COMPOSER_PREFERENCE_CLOCK
            $(, $extra)*
        )
    };
    ($($extra:expr),* $(,)?) => {
        reaction_event_objects!(
            @drafts COMPOSER_DRAFT_V36, PENDING_POST,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER;
            $($extra),*
        )
    };
}

pub(super) const MIGRATIONS: &[Migration] = &[
    Migration {
        statements: &[CREATE_OWNER],
        objects: &[CREATE_OWNER],
    },
    Migration {
        statements: &[CREATE_POSTS, INDEX_REPLIES, CREATE_DELETIONS],
        objects: &[CREATE_OWNER, CREATE_POSTS, INDEX_REPLIES, CREATE_DELETIONS],
    },
    Migration {
        statements: &[
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
        ],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
        ],
    },
    Migration {
        statements: &[TEAM_DIRECTORY, JOINED_TEAMS, SELECTED_TEAM],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
        ],
    },
    Migration {
        statements: &[
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
        ],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
        ],
    },
    Migration {
        statements: &[CHANNEL_PROFILE, PROFILE_BY_USERNAME],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
        ],
    },
    Migration {
        statements: &[ADD_CHANNEL_CREATED, WORKSPACE_SETTINGS],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
        ],
    },
    Migration {
        statements: &[COMPOSER_DRAFT],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT,
        ],
    },
    Migration {
        statements: &[PENDING_POST, PENDING_BY_CONVERSATION],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
        ],
    },
    Migration {
        statements: &[POST_CONFIRMATION],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
        ],
    },
    Migration {
        statements: &[POST_ATTEMPT],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT,
        ],
    },
    Migration {
        statements: &[ADD_DRAFT_ORIGIN],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V7,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT_V12,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT,
        ],
    },
    Migration {
        statements: &[ADD_TEAM_ROLES, ADD_CHANNEL_ROLES],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS_V13,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V13,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT_V12,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT,
        ],
    },
    Migration {
        statements: &[
            "ALTER TABLE post_attempt RENAME TO old_post_attempt",
            POST_ATTEMPT_V14,
            COPY_POST_ATTEMPTS,
            "DROP TABLE old_post_attempt",
            // Keep a freshly created or previously purged database free of spare pages.
            // A populated history can reuse space from the copy until the next sign-out.
            "PRAGMA incremental_vacuum(1)",
        ],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS_V13,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V13,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT_V12,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT_V14,
        ],
    },
    Migration {
        statements: &[TEAM_ROLE_SNAPSHOT],
        objects: &[
            CREATE_OWNER,
            CREATE_POSTS,
            INDEX_REPLIES,
            CREATE_DELETIONS,
            WINDOWS,
            WINDOW_POSTS,
            NEIGHBORS,
            RECENT,
            ORDER,
            TIES,
            NEIGHBOR_ID,
            NEWER_HINT,
            OLDER_HINT,
            TEAM_DIRECTORY,
            JOINED_TEAMS_V13,
            SELECTED_TEAM,
            SIDEBAR_TEAM,
            SIDEBAR_CHANNEL_V13,
            SIDEBAR_CATEGORY,
            SIDEBAR_ITEM,
            SIDEBAR_ITEM_BY_CHANNEL,
            CHANNEL_PROFILE,
            PROFILE_BY_USERNAME,
            WORKSPACE_SETTINGS,
            COMPOSER_DRAFT_V12,
            PENDING_POST,
            PENDING_BY_CONVERSATION,
            POST_CONFIRMATION,
            POST_ATTEMPT_V14,
            TEAM_ROLE_SNAPSHOT,
        ],
    },
    Migration {
        statements: &[ADD_CHANNEL_SHARED],
        objects: SHARED_CHANNEL_OBJECTS,
    },
    // Format 17 adds composerKeys to the strict JSON stored in workspace_settings.
    Migration {
        statements: &[],
        objects: SHARED_CHANNEL_OBJECTS,
    },
    // Format 18 adds mention settings to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: SHARED_CHANNEL_OBJECTS,
    },
    Migration {
        statements: &[
            ADD_JOINED_TEAM_GROUP_CONSTRAINED,
            ADD_SIDEBAR_CHANNEL_GROUP_CONSTRAINED,
        ],
        objects: &directory_objects!(JOINED_TEAM_V19, SIDEBAR_CHANNEL_V19, COMPOSER_DRAFT_V12),
    },
    // Older readers reject unknown server policy JSON fields.
    Migration {
        statements: &[],
        objects: &directory_objects!(JOINED_TEAM_V19, SIDEBAR_CHANNEL_V19, COMPOSER_DRAFT_V12),
    },
    Migration {
        statements: &[ADD_DRAFT_COMMAND_PENDING],
        objects: &directory_objects!(JOINED_TEAM_V19, SIDEBAR_CHANNEL_V19, COMPOSER_DRAFT_V21),
    },
    Migration {
        statements: &[TEAM_SEARCH, TEAM_SEARCH_ORDER],
        objects: SEARCH_OBJECTS,
    },
    // Format 23 adds search settings to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: SEARCH_OBJECTS,
    },
    Migration {
        statements: &[THREAD_SUMMARY],
        objects: THREAD_OBJECTS,
    },
    // Format 25 adds the signed edit limit to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: THREAD_OBJECTS,
    },
    // Older readers reject the recipient scope in the server policy JSON.
    Migration {
        statements: &[],
        objects: THREAD_OBJECTS,
    },
    Migration {
        statements: &[POST_ATTACHMENT],
        objects: &directory_objects!(
            JOINED_TEAM_V19,
            SIDEBAR_CHANNEL_V19,
            COMPOSER_DRAFT_V21,
            TEAM_SEARCH,
            TEAM_SEARCH_ORDER,
            THREAD_SUMMARY,
            POST_ATTACHMENT
        ),
    },
    Migration {
        statements: &[
            CHANNEL_MEMBERSHIP_CHANGE,
            DEPARTED_BY_TEAM,
            POSTS_BY_CHANNEL,
            WINDOWS_BY_CHANNEL,
        ],
        objects: &directory_objects!(
            JOINED_TEAM_V19,
            SIDEBAR_CHANNEL_V19,
            COMPOSER_DRAFT_V21,
            TEAM_SEARCH,
            TEAM_SEARCH_ORDER,
            THREAD_SUMMARY,
            POST_ATTACHMENT,
            CHANNEL_MEMBERSHIP_CHANGE,
            DEPARTED_BY_TEAM,
            POSTS_BY_CHANNEL,
            WINDOWS_BY_CHANNEL
        ),
    },
    Migration {
        statements: &[ADD_POST_WEBHOOK_ORIGIN],
        objects: &directory_objects!(
            @posts POSTS_V29;
            JOINED_TEAM_V19,
            SIDEBAR_CHANNEL_V19,
            COMPOSER_DRAFT_V21,
            TEAM_SEARCH,
            TEAM_SEARCH_ORDER,
            THREAD_SUMMARY,
            POST_ATTACHMENT,
            CHANNEL_MEMBERSHIP_CHANGE,
            DEPARTED_BY_TEAM,
            POSTS_BY_CHANNEL,
            WINDOWS_BY_CHANNEL,
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE history_post ADD COLUMN display_priority TEXT CHECK (display_priority IN ('standard', 'important', 'urgent', 'other'))",
            "ALTER TABLE history_post ADD COLUMN priority_observation INTEGER CHECK (priority_observation > 0)",
            "ALTER TABLE history_post ADD COLUMN ai_source TEXT",
            "ALTER TABLE history_post ADD COLUMN ai_has_username INTEGER CHECK (ai_has_username IN (0, 1))",
            POST_OBSERVATION,
        ],
        objects: &directory_objects!(
            @posts POSTS_V30;
            JOINED_TEAM_V19,
            SIDEBAR_CHANNEL_V19,
            COMPOSER_DRAFT_V21,
            TEAM_SEARCH,
            TEAM_SEARCH_ORDER,
            THREAD_SUMMARY,
            POST_ATTACHMENT,
            CHANNEL_MEMBERSHIP_CHANGE,
            DEPARTED_BY_TEAM,
            POSTS_BY_CHANNEL,
            WINDOWS_BY_CHANNEL,
            POST_OBSERVATION,
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE history_post ADD COLUMN cards TEXT",
            "ALTER TABLE history_post ADD COLUMN card_update_at INTEGER CHECK (card_update_at > 0)",
            "ALTER TABLE history_post ADD COLUMN card_observation INTEGER CHECK (card_observation > 0)",
            "ALTER TABLE history_channel_deletion ADD COLUMN observation INTEGER CHECK (observation > 0)",
        ],
        objects: CARD_OBJECTS,
    },
    // Format 32 adds the guest tag flag to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: CARD_OBJECTS,
    },
    Migration {
        statements: &[PENDING_POST_FILE],
        objects: &card_objects!(COMPOSER_DRAFT_V21, PENDING_POST_FILE),
    },
    Migration {
        statements: &[
            ADD_DRAFT_EDITED_AT,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
        ],
        objects: &card_objects!(
            COMPOSER_DRAFT_V34,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL
        ),
    },
    Migration {
        statements: &[
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
        ],
        objects: &card_objects!(
            COMPOSER_DRAFT_V34,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER
        ),
    },
    Migration {
        statements: &[ADD_DISCARDED_SERVER_DRAFT],
        objects: &card_objects!(
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER
        ),
    },
    Migration {
        statements: &[
            ADD_SIDEBAR_LIST,
            ADD_SIDEBAR_SELECTION_VERSION,
            SEED_SIDEBAR_SELECTION_VERSIONS,
        ],
        objects: &card_objects!(
            @sidebar SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER
        ),
    },
    Migration {
        statements: &[CONVERSATION_VISIBILITY, VISIBILITY_VERSION_INDEX],
        objects: &card_objects!(
            @sidebar SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE channel_profile ADD COLUMN name_observation INTEGER CHECK (name_observation > 0)",
        ],
        objects: &card_objects!(
            @profiles CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX
        ),
    },
    Migration {
        statements: &[TEAM_COMMAND_CATALOG],
        objects: &card_objects!(
            @profiles CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE joined_team ADD COLUMN last_team_icon_update INTEGER CHECK (last_team_icon_update BETWEEN 1 AND 9007199254740991)",
        ],
        objects: &card_objects!(
            @teams JOINED_TEAM_V41; CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG
        ),
    },
    Migration {
        statements: &[RECENT_EMOJI, RECENT_EMOJI_IDENTITY],
        objects: &card_objects!(
            @teams JOINED_TEAM_V41; CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG,
            RECENT_EMOJI,
            RECENT_EMOJI_IDENTITY
        ),
    },
    Migration {
        statements: &[COMPOSER_PREFERENCE],
        objects: &card_objects!(
            @teams JOINED_TEAM_V41; CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG,
            RECENT_EMOJI,
            RECENT_EMOJI_IDENTITY,
            COMPOSER_PREFERENCE
        ),
    },
    Migration {
        statements: &[
            ADD_POST_REACTIONS,
            ADD_REACTION_UPDATE,
            ADD_REACTION_OBSERVATION,
        ],
        objects: &card_objects!(
            @posts POSTS_V44; JOINED_TEAM_V41; CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG,
            RECENT_EMOJI,
            RECENT_EMOJI_IDENTITY,
            COMPOSER_PREFERENCE
        ),
    },
    Migration {
        statements: &[COMPOSER_PREFERENCE_CLOCK],
        objects: &card_objects!(
            @posts POSTS_V44; JOINED_TEAM_V41; CHANNEL_PROFILE_V39; SIDEBAR_TEAM_V37;
            COMPOSER_DRAFT_V36,
            PENDING_POST_FILE,
            TEXT_DRAFT_ORDER,
            ACTIVE_DIRECT_BY_CHANNEL,
            SERVER_DRAFT,
            SERVER_DRAFT_TEAM,
            SERVER_DRAFT_STATE,
            SERVER_DRAFT_ORDER,
            CONVERSATION_VISIBILITY,
            VISIBILITY_VERSION_INDEX,
            TEAM_COMMAND_CATALOG,
            RECENT_EMOJI,
            RECENT_EMOJI_IDENTITY,
            COMPOSER_PREFERENCE,
            COMPOSER_PREFERENCE_CLOCK
        ),
    },
    Migration {
        statements: &[ADD_REACTION_EVENT_OBSERVATION],
        objects: REACTION_EVENT_OBJECTS,
    },
    // Format 47 adds display to the strict workspace settings JSON.
    Migration {
        statements: &[],
        objects: REACTION_EVENT_OBJECTS,
    },
    Migration {
        statements: &[SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER],
        objects: SCHEDULE_OBJECTS,
    },
    // Format 49 adds scheduledPostsEnabled to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: SCHEDULE_OBJECTS,
    },
    Migration {
        statements: &[
            ADD_ADOPTED_CONTENT,
            ADD_PUBLICATION_FIELDS,
            "ALTER TABLE pending_post_file RENAME TO previous_pending_post_file",
            PENDING_POST_FILE_V50,
            "INSERT INTO pending_post_file (pending_id,position,file_id,name,size)
             SELECT pending_id,position,file_id,name,size FROM previous_pending_post_file",
            "DROP TABLE previous_pending_post_file",
            "DROP INDEX composer_draft_visible_order",
            TEXT_DRAFT_ORDER_V50,
            // The old file table had a primary and a unique index root.
            // Keep both spare pages out of a freshly opened or signed-out database.
            "PRAGMA incremental_vacuum(1)",
            "PRAGMA incremental_vacuum(1)",
        ],
        objects: ADOPTED_DRAFT_OBJECTS,
    },
    // Format 51 adds recurringScheduledPostsEnabled to the strict server policy JSON.
    Migration {
        statements: &[],
        objects: ADOPTED_DRAFT_OBJECTS,
    },
    Migration {
        statements: &[COMPOSER_RECENT_SCHEDULE],
        objects: &reaction_event_objects!(
            @drafts COMPOSER_DRAFT_V50, PENDING_POST_V50,
            PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER, COMPOSER_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &[SCHEDULE_ATTEMPT],
        objects: &reaction_event_objects!(
            @drafts COMPOSER_DRAFT_V50, PENDING_POST_V50,
            PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT
        ),
    },
    Migration {
        statements: &[include_str!("migrations/0054_post_acknowledgements.sql")],
        objects: &reaction_event_objects!(
            @posts POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50,
            PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE channel_profile ADD COLUMN time_zone TEXT CHECK (length(time_zone) BETWEEN 1 AND 256)",
        ],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V55; POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT
        ),
    },
    Migration {
        statements: &["ALTER TABLE channel_profile ADD COLUMN bot_description TEXT"],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER, COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE schedule_attempt ADD COLUMN manual_selected_at INTEGER CHECK (manual_selected_at BETWEEN 1 AND 9007199254740991)",
        ],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER, COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT_V57
        ),
    },
    Migration {
        statements: &[CHANNEL_PROFILE_VISIBILITY],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER, COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY
        ),
    },
    Migration {
        statements: &[PENDING_RECENT_SCHEDULE],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V54; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER, COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE history_post ADD COLUMN reminder_observation INTEGER CHECK (reminder_observation > 0)",
            "ALTER TABLE history_post ADD COLUMN reminder_update_at INTEGER CHECK (reminder_update_at > 0)",
            "ALTER TABLE history_post ADD COLUMN reminder_target TEXT CHECK (reminder_target IS NULL OR (reminder_observation IS NOT NULL AND reminder_update_at IS NOT NULL AND json_type(reminder_target) = 'object'))",
        ],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE composer_recent_schedule ADD COLUMN latest_selection_at INTEGER CHECK (latest_selection_at BETWEEN 1 AND 9007199254740991)",
        ],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &["UPDATE composer_recent_schedule SET latest_selection_at=updated_at"],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &[
            "DELETE FROM channel_profile WHERE id IN (SELECT id FROM channel_profile_visibility WHERE denied_observation > 0)",
            "UPDATE channel_profile SET name_observation = NULL WHERE name_observation IS NOT NULL",
        ],
        objects: &reaction_event_objects!(
            @profiles CHANNEL_PROFILE_V56; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
            SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
            COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
        ),
    },
    Migration {
        statements: &[
            "ALTER TABLE history_owner ADD COLUMN profile_alias_floor INTEGER NOT NULL DEFAULT 0 CHECK (profile_alias_floor >= 0)",
            "ALTER TABLE channel_profile ADD COLUMN alias_allowed INTEGER NOT NULL DEFAULT 0 CHECK (alias_allowed IN (0,1))",
        ],
        objects: PROFILE_ALIAS_OBJECTS,
    },
    Migration {
        statements: &[include_str!(
            "migrations/0065_backfill_profile_alias_authority.sql"
        )],
        objects: PROFILE_ALIAS_OBJECTS,
    },
    Migration {
        statements: &[HISTORY_ACCESS, VISIBLE_POSTS],
        objects: HISTORY_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[include_str!("migrations/0067_backfill_history_access.sql")],
        objects: HISTORY_ACCESS_OBJECTS,
    },
    Migration {
        statements: &["DROP VIEW history_visible_post", SCOPED_VISIBLE_POSTS],
        objects: SCOPED_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER],
        objects: SIGNED_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[
            HIDDEN_BODY,
            POST_PROOF_LOOKUP,
            "DROP VIEW history_visible_post",
            BODY_VISIBLE_POSTS,
        ],
        objects: BODY_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[
            "INSERT INTO history_hidden_body(post_id,channel_id,observation,min_version) SELECT id,channel_id,0,update_at FROM history_post p WHERE NOT EXISTS(SELECT 1 FROM history_visible_post v WHERE v.id=p.id)",
        ],
        objects: BODY_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[
            "CREATE TEMP TABLE saved_body_denials AS SELECT post_id,channel_id,observation,min_version FROM history_hidden_body",
            "DROP VIEW history_visible_post",
            "DROP TABLE history_hidden_body",
            BODY_ACCESS,
            "INSERT INTO history_body_access(post_id,channel_id,denied_at,known_version) SELECT post_id,channel_id,observation,min_version FROM saved_body_denials",
            "DROP TABLE temp.saved_body_denials",
            VERSIONED_VISIBLE_POSTS,
        ],
        objects: VERSIONED_ACCESS_OBJECTS,
    },
    Migration {
        statements: &[
            SIGNED_CUTOFF,
            "INSERT INTO history_signed_cutoff(channel_id,thread_id,observation,cutoff) SELECT channel_id,thread_id,observation,cutoff FROM history_access WHERE cutoff>0",
        ],
        objects: SIGNED_CUTOFF_OBJECTS,
    },
    Migration {
        statements: &[RECENT_OBSERVATION],
        objects: RECENT_OBSERVATION_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_window RENAME COLUMN inaccessible TO covered_from",
            "UPDATE history_window SET covered_from=coalesce((SELECT m.created FROM history_window_post m WHERE m.window_id=history_window.id ORDER BY m.created,m.tie LIMIT 1),0)",
        ],
        objects: WINDOW_SPAN_OBJECTS,
    },
    Migration {
        statements: &["ALTER TABLE history_post ADD COLUMN channel_event TEXT"],
        objects: SYSTEM_EVENT_OBJECTS,
    },
    Migration {
        statements: &[CHANNEL_READ_STATE],
        objects: CHANNEL_READ_STATE_OBJECTS,
    },
    Migration {
        statements: &[include_str!("migrations/0078_copy_channel_read_state.sql")],
        objects: CHANNEL_READ_STATE_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE sidebar_channel DROP COLUMN total_msg_count",
            "ALTER TABLE sidebar_channel DROP COLUMN total_msg_count_root",
            "ALTER TABLE sidebar_channel DROP COLUMN last_viewed_at",
            "ALTER TABLE sidebar_channel DROP COLUMN msg_count",
            "ALTER TABLE sidebar_channel DROP COLUMN msg_count_root",
            "ALTER TABLE sidebar_channel DROP COLUMN mention_count",
            "ALTER TABLE sidebar_channel DROP COLUMN mention_count_root",
            "ALTER TABLE sidebar_channel DROP COLUMN urgent_mention_count",
        ],
        objects: NORMALIZED_SIDEBAR_OBJECTS,
    },
    Migration {
        statements: &[
            PERMALINK_RESTRICTIONS,
            ADD_MEMBERSHIP_OBSERVATION,
            PERMALINK_TEAM_DEPARTURE,
        ],
        objects: PERMALINK_OBJECTS,
    },
    Migration {
        statements: &[
            CHANNEL_TEAM_OBSERVATION,
            "ALTER TABLE channel_membership_change ADD COLUMN departed_team TEXT",
            "ALTER TABLE channel_membership_change ADD COLUMN departed_order INTEGER CHECK (departed_order >= 0)",
        ],
        objects: CHANNEL_TEAM_OBJECTS,
    },
    Migration {
        statements: &[include_str!(
            "migrations/0082_observe_saved_channel_teams.sql"
        )],
        objects: CHANNEL_TEAM_OBJECTS,
    },
    Migration {
        statements: &[SERVER_MEMBERSHIP_REVISION],
        objects: SERVER_MEMBERSHIP_OBJECTS,
    },
    Migration {
        statements: &[include_str!(
            "migrations/0084_observe_saved_channel_leaves.sql"
        )],
        objects: SERVER_MEMBERSHIP_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_post ADD COLUMN channel_mentions TEXT CHECK (channel_mentions IS NULL OR json_type(channel_mentions) = 'object')",
            "ALTER TABLE history_post ADD COLUMN channel_mentions_observation INTEGER CHECK (channel_mentions_observation > 0)",
        ],
        objects: POST_CHANNEL_MENTION_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_body_access ADD COLUMN point_user_id TEXT",
            "ALTER TABLE history_body_access ADD COLUMN point_root_id TEXT",
            "ALTER TABLE history_body_access ADD COLUMN point_created INTEGER CHECK (point_created > 0)",
            "ALTER TABLE history_body_access ADD COLUMN point_at INTEGER CHECK (point_at > 0)",
            POINT_TARGET_ROOT,
        ],
        objects: POINT_TARGET_OBJECTS,
    },
    // Format 87 adds the post avatar status preference to strict settings JSON.
    Migration {
        statements: &[],
        objects: POINT_TARGET_OBJECTS,
    },
    Migration {
        statements: &[
            THREAD_WINDOW,
            THREAD_MEMBER,
            THREAD_INVALIDATION,
            POST_DELETION,
            THREAD_LOWER,
            THREAD_UPPER,
            THREAD_MEMBER_ORDER,
            THREAD_MEMBER_POST,
            CONFIRMED_THREAD_ORDER,
            ROSTER_OBSERVATION,
            DESTINATION_PROOF,
        ],
        objects: THREAD_WINDOW_OBJECTS,
    },
    // Format 89 adds clickToReply to the strict workspace settings JSON.
    Migration {
        statements: &[],
        objects: THREAD_WINDOW_OBJECTS,
    },
    Migration {
        statements: &[
            HISTORY_SYNC_WORK,
            HISTORY_SYNC_CHECKPOINT,
            HISTORY_BODY_TIME,
        ],
        objects: HISTORY_SYNC_OBJECTS,
    },
    // Format 91 adds renderEmoticons to the strict workspace settings JSON.
    Migration {
        statements: &[],
        objects: HISTORY_SYNC_OBJECTS,
    },
    Migration {
        statements: &[ACCOUNT_DISPLAY_LANGUAGE],
        objects: ACCOUNT_DISPLAY_LANGUAGE_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_window ADD COLUMN older_pending INTEGER NOT NULL DEFAULT 0 CHECK (older_pending IN (0, 1, 2))",
        ],
        objects: WINDOW_PROOF_OBJECTS,
    },
    // Earlier writers did not retain the requested page size. Preserve the rows
    // and recheck an empty cursor lazily when the unread range needs it.
    Migration {
        statements: &[
            "UPDATE history_window SET older_pending=2 WHERE older='' AND EXISTS (SELECT 1 FROM history_window_post WHERE window_id=history_window.id)",
        ],
        objects: WINDOW_PROOF_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_thread_summary ADD COLUMN dispatch INTEGER NOT NULL DEFAULT 0 CHECK (dispatch >= 0)",
            "ALTER TABLE history_thread_summary ADD COLUMN metadata_dispatch INTEGER NOT NULL DEFAULT 0 CHECK (metadata_dispatch >= 0)",
            "ALTER TABLE history_thread_summary ADD COLUMN point_reply_count INTEGER CHECK (point_reply_count >= 0)",
        ],
        objects: SUMMARY_DISPATCH_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE channel_profile ADD COLUMN time_zone_automatic INTEGER CHECK (time_zone_automatic IN (0,1))",
        ],
        objects: PROFILE_TIME_ZONE_OBJECTS,
    },
    // Format 97 shares the before/after pair across channel names, headers and descriptions.
    Migration {
        statements: &[
            "UPDATE history_post SET channel_event=json_set(channel_event, '$.kind', 'change')
             WHERE channel_event IS NOT NULL AND json_extract(channel_event, '$.kind')='rename'",
        ],
        objects: PROFILE_TIME_ZONE_OBJECTS,
    },
    // Format 98 allows published controls in the strict card JSON.
    Migration {
        statements: &[],
        objects: PROFILE_TIME_ZONE_OBJECTS,
    },
    Migration {
        statements: &[
            "ALTER TABLE history_post ADD COLUMN last_peer_reaction_at INTEGER",
            "ALTER TABLE history_post ADD COLUMN reaction_hidden INTEGER NOT NULL DEFAULT 0",
            "ALTER TABLE history_post ADD COLUMN reaction_root_at INTEGER",
            RECEIVED_ROOT_INSERT,
            RECEIVED_ROOT_CHANGE,
            RECEIVED_ROOT_DELETE,
            RECEIVED_VISIBILITY,
            RECEIVED_INDEX,
            RECEIVED_TIME,
            RECEIVED_TRIGGER,
            RECEIVED_CUTOFF_INSERT,
            RECEIVED_CUTOFF_CHANGE,
            RECEIVED_CUTOFF_DELETE,
            BODY_VERSIONS,
        ],
        objects: RECEIVED_OBJECTS,
    },
    // All writers attach the snapshot after saving the body. Replay that same trigger on upgrade.
    Migration {
        statements: &[
            "UPDATE history_post SET reactions=reactions WHERE reactions IS NOT NULL AND user_id=(SELECT user_id FROM history_owner WHERE slot=1)",
        ],
        objects: RECEIVED_OBJECTS,
    },
    Migration {
        statements: &[REACTION_VIEW, RESET_REACTION_VIEW],
        objects: REACTION_VIEW_OBJECTS,
    },
    Migration {
        statements: &[REACTION_WORK],
        objects: REACTION_WORK_OBJECTS,
    },
    // An event received before the journal existed can still be awaiting a signed read.
    Migration {
        statements: &[
            "INSERT INTO history_reaction_work(channel_id,post_id,revision)
            SELECT channel_id,id,reaction_event_observation FROM history_post
            WHERE user_id=(SELECT user_id FROM history_owner WHERE slot=1)
              AND reaction_event_observation>coalesce(reaction_observation,0)
            ON CONFLICT(channel_id,post_id) DO UPDATE SET revision=max(revision,excluded.revision)",
        ],
        objects: REACTION_WORK_OBJECTS,
    },
    // Format 104 extends the strict channel_event JSON with actions and group conversions.
    Migration {
        statements: &[],
        objects: REACTION_WORK_OBJECTS,
    },
    Migration {
        statements: &[DELETED_EMOJI],
        objects: DELETED_EMOJI_OBJECTS,
    },
    Migration {
        statements: &["ALTER TABLE history_post ADD COLUMN webhook_author TEXT"],
        objects: WEBHOOK_AUTHOR_OBJECTS,
    },
];

const OWNER_V64: &str = include_str!("migrations/0064_owner_schema.sql");
const CHANNEL_PROFILE_V64: &str = include_str!("migrations/0064_channel_profile_schema.sql");
const PROFILE_ALIAS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE
);

const HISTORY_ACCESS: &str = include_str!("migrations/0066_history_access.sql");
const VISIBLE_POSTS: &str = include_str!("migrations/0066_visible_posts.sql");
const HISTORY_ACCESS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, VISIBLE_POSTS
);
const SCOPED_VISIBLE_POSTS: &str = include_str!("migrations/0068_scoped_visible_posts.sql");
const SCOPED_ACCESS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, SCOPED_VISIBLE_POSTS
);
const SIGNED_POST_ACCESS: &str = include_str!("migrations/0069_signed_post_access.sql");
const SIGNED_POST_ACCESS_ORDER: &str =
    "CREATE INDEX signed_post_access_order ON signed_post_access(channel_id,observation,created)";
const SIGNED_ACCESS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, SCOPED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER
);
const POST_PROOF_LOOKUP: &str =
    "CREATE INDEX signed_post_access_id ON signed_post_access(post_id, observation)";
const HIDDEN_BODY: &str = include_str!("migrations/0070_hidden_body.sql");
const BODY_VISIBLE_POSTS: &str = include_str!("migrations/0070_visible_posts.sql");
const BODY_ACCESS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, HIDDEN_BODY, POST_PROOF_LOOKUP, BODY_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER
);
const BODY_ACCESS: &str = include_str!("migrations/0072_body_access.sql");
const VERSIONED_VISIBLE_POSTS: &str = include_str!("migrations/0072_visible_posts.sql");
const VERSIONED_ACCESS_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER
);
const SIGNED_CUTOFF: &str = include_str!("migrations/0073_signed_cutoff.sql");
const SIGNED_CUTOFF_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF
);
const RECENT_OBSERVATION: &str = include_str!("migrations/0074_recent_observation.sql");
const RECENT_OBSERVATION_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION
);
const WINDOWS_V75: &str = include_str!("migrations/0075_windows_schema.sql");
const WINDOW_SPAN_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V60; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION
);
const POSTS_V76: &str = include_str!("migrations/0076_posts_schema.sql");
const SYSTEM_EVENT_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION
);

const CHANNEL_READ_STATE: &str = include_str!("migrations/0077_channel_read_state.sql");
const SIDEBAR_CHANNEL_V79: &str = include_str!("migrations/0079_sidebar_channel_schema.sql");
const CHANNEL_READ_STATE_OBJECTS: &[&str] = &reaction_event_objects!(
    @owner OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE
);
const NORMALIZED_SIDEBAR_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE
);
const PERMALINK_TEAM_DEPARTURE: &str = include_str!("migrations/0080_permalink_team_departure.sql");
const PERMALINK_RESTRICTIONS: &str = include_str!("migrations/0080_permalink_restrictions.sql");
const ADD_MEMBERSHIP_OBSERVATION: &str = "ALTER TABLE channel_membership_change ADD COLUMN observed_member INTEGER CHECK (observed_member IN (0, 1))";
const MEMBERSHIP_WITH_OBSERVATION: &str =
    include_str!("migrations/0080_channel_membership_schema.sql");
const PERMALINK_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_OBSERVATION; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE
);
const CHANNEL_TEAM_OBSERVATION: &str = include_str!("migrations/0081_channel_team_observation.sql");
const MEMBERSHIP_WITH_DEPARTED_TEAM: &str =
    include_str!("migrations/0081_channel_membership_schema.sql");
const CHANNEL_TEAM_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION
);
const SERVER_MEMBERSHIP_REVISION: &str =
    include_str!("migrations/0083_channel_membership_revision.sql");
const SERVER_MEMBERSHIP_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V76; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION, SERVER_MEMBERSHIP_REVISION
);
const POSTS_V85: &str = include_str!("migrations/0085_posts_schema.sql");
const POST_CHANNEL_MENTION_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V85; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION, SERVER_MEMBERSHIP_REVISION
);
const BODY_ACCESS_V86: &str = include_str!("migrations/0086_body_access_schema.sql");
const POINT_TARGET_ROOT: &str = "CREATE INDEX history_point_target_root ON history_body_access(channel_id,point_root_id) WHERE point_at IS NOT NULL";
const POINT_TARGET_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V85; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS_V86, POINT_TARGET_ROOT, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION, SERVER_MEMBERSHIP_REVISION
);
const DESTINATION_PROOF: &str = "CREATE TABLE history_destination_proof (owner INTEGER NOT NULL DEFAULT 1 REFERENCES history_owner(slot) ON DELETE CASCADE, scope TEXT NOT NULL CHECK(scope IN ('team','channel')), id TEXT NOT NULL, joined INTEGER NOT NULL CHECK(joined IN(0,1)), observation INTEGER NOT NULL, PRIMARY KEY(scope,id)) STRICT, WITHOUT ROWID";
const ROSTER_OBSERVATION: &str = "CREATE TABLE history_roster_observation(owner INTEGER PRIMARY KEY REFERENCES history_owner(slot) ON DELETE CASCADE CHECK(owner=1),observation INTEGER NOT NULL CHECK(observation>0)) STRICT";
const THREAD_WINDOW: &str = include_str!("migrations/0088_thread_window.sql");
const THREAD_MEMBER: &str = include_str!("migrations/0088_thread_window_member.sql");
const POST_DELETION: &str = include_str!("migrations/0088_post_deletion.sql");
const THREAD_INVALIDATION: &str = include_str!("migrations/0088_thread_window_invalidation.sql");
const THREAD_LOWER: &str = "CREATE INDEX thread_window_lower ON thread_window(root_id,channel_id,collapsed,lower_time,lower_id)";
const THREAD_UPPER: &str = "CREATE INDEX thread_window_upper ON thread_window(channel_id,root_id,collapsed,upper_time,upper_id)";
const THREAD_MEMBER_ORDER: &str =
    "CREATE INDEX thread_member_order ON thread_window_member(window_id,created,post_id)";
const CONFIRMED_THREAD_ORDER: &str = "CREATE INDEX history_reply_order ON history_post(channel_id,root_id,create_at,id) WHERE root_id IS NOT NULL";
const THREAD_MEMBER_POST: &str =
    "CREATE INDEX thread_member_post ON thread_window_member(post_id,window_id)";
const THREAD_WINDOW_OBJECTS: &[&str] = &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM; OWNER_V64, WINDOWS_V75; CHANNEL_PROFILE_V64; POSTS_V85; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS_V86, POINT_TARGET_ROOT, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION, SERVER_MEMBERSHIP_REVISION, THREAD_WINDOW, THREAD_MEMBER, THREAD_INVALIDATION, POST_DELETION, THREAD_LOWER, THREAD_UPPER, THREAD_MEMBER_ORDER, THREAD_MEMBER_POST, CONFIRMED_THREAD_ORDER, ROSTER_OBSERVATION, DESTINATION_PROOF
);
const HISTORY_BODY_TIME: &str =
    "CREATE INDEX history_body_time ON history_post(channel_id,create_at) WHERE create_at>0";
const HISTORY_SYNC_WORK: &str = include_str!("migrations/0090_history_sync_work.sql");
const HISTORY_SYNC_CHECKPOINT: &str = include_str!("migrations/0090_history_sync_checkpoint.sql");
const ACCOUNT_DISPLAY_LANGUAGE: &str = include_str!("migrations/0092_display_language.sql");
macro_rules! history_sync_objects {
    ($window:expr $(=> $summary:expr)? $(, $extra:expr)*) => {
        history_sync_objects!(@profiles CHANNEL_PROFILE_V64; $window $(=> $summary)? $(, $extra)*)
    };
    (@profiles $profile:expr; $window:expr $(=> $summary:expr)? $(, $extra:expr)*) => {
        history_sync_objects!(@posts POSTS_V85, $profile; $window $(=> $summary)? $(, $extra)*)
    };
    (@posts $posts:expr, $profile:expr; $window:expr $(=> $summary:expr)? $(, $extra:expr)*) => { &reaction_event_objects!(
    @channel SIDEBAR_CHANNEL_V79, MEMBERSHIP_WITH_DEPARTED_TEAM $(, $summary)?; OWNER_V64, $window; $profile; $posts; COMPOSER_DRAFT_V50, PENDING_POST_V50, PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER,
    COMPOSER_RECENT_SCHEDULE_V61, SCHEDULE_ATTEMPT_V57, CHANNEL_PROFILE_VISIBILITY, PENDING_RECENT_SCHEDULE, HISTORY_ACCESS, BODY_ACCESS_V86, POINT_TARGET_ROOT, POST_PROOF_LOOKUP, VERSIONED_VISIBLE_POSTS, SIGNED_POST_ACCESS, SIGNED_POST_ACCESS_ORDER, SIGNED_CUTOFF, RECENT_OBSERVATION, CHANNEL_READ_STATE, PERMALINK_RESTRICTIONS, PERMALINK_TEAM_DEPARTURE, CHANNEL_TEAM_OBSERVATION, SERVER_MEMBERSHIP_REVISION, THREAD_WINDOW, THREAD_MEMBER, THREAD_INVALIDATION, POST_DELETION, THREAD_LOWER, THREAD_UPPER, THREAD_MEMBER_ORDER, THREAD_MEMBER_POST, CONFIRMED_THREAD_ORDER, ROSTER_OBSERVATION, DESTINATION_PROOF, HISTORY_SYNC_WORK, HISTORY_SYNC_CHECKPOINT, HISTORY_BODY_TIME $(, $extra)*
    ) };
}
const HISTORY_SYNC_OBJECTS: &[&str] = history_sync_objects!(WINDOWS_V75);
const ACCOUNT_DISPLAY_LANGUAGE_OBJECTS: &[&str] =
    history_sync_objects!(WINDOWS_V75, ACCOUNT_DISPLAY_LANGUAGE);
const WINDOWS_V93: &str = include_str!("migrations/0093_windows_schema.sql");
const WINDOW_PROOF_OBJECTS: &[&str] = history_sync_objects!(WINDOWS_V93, ACCOUNT_DISPLAY_LANGUAGE);

const SUMMARY_DISPATCH_OBJECTS: &[&str] =
    history_sync_objects!(WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE);
const CHANNEL_PROFILE_V96: &str = include_str!("migrations/0096_channel_profile_schema.sql");
const PROFILE_TIME_ZONE_OBJECTS: &[&str] = history_sync_objects!(@profiles CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE);

const POSTS_V99: &str = include_str!("migrations/0099_posts_schema.sql");
const RECEIVED_TRIGGER: &str = include_str!("migrations/0099_received_reactions.sql");
const RECEIVED_INDEX: &str = "CREATE INDEX history_received_order ON history_post(channel_id,last_peer_reaction_at DESC,id DESC) WHERE last_peer_reaction_at IS NOT NULL AND reaction_hidden=0";
// A root can arrive after its replies. An absent root still requires the
// signed-access check at read time. Only a cached root contributes a time.
const RECEIVED_ROOT_INSERT: &str =
    "CREATE TRIGGER received_root_insert AFTER INSERT ON history_post
    BEGIN UPDATE history_post SET reaction_root_at=NEW.create_at
    WHERE root_id=NEW.id AND channel_id=NEW.channel_id AND last_peer_reaction_at IS NOT NULL; END";
const RECEIVED_ROOT_CHANGE: &str = "CREATE TRIGGER received_root_change AFTER UPDATE OF create_at,channel_id ON history_post
    WHEN OLD.create_at<>NEW.create_at OR OLD.channel_id<>NEW.channel_id
    BEGIN UPDATE history_post SET reaction_root_at=CASE WHEN channel_id=NEW.channel_id THEN NEW.create_at END
    WHERE root_id=NEW.id AND last_peer_reaction_at IS NOT NULL; END";
const RECEIVED_ROOT_DELETE: &str =
    "CREATE TRIGGER received_root_delete AFTER DELETE ON history_post
    BEGIN UPDATE history_post SET reaction_root_at=NULL
    WHERE root_id=OLD.id AND channel_id=OLD.channel_id AND last_peer_reaction_at IS NOT NULL; END";
const RECEIVED_VISIBILITY: &str =
    "CREATE TRIGGER received_visibility AFTER UPDATE OF reaction_root_at ON history_post
    WHEN NEW.last_peer_reaction_at IS NOT NULL
    BEGIN UPDATE history_post SET reaction_hidden=EXISTS (
        SELECT 1 FROM history_access WHERE channel_id=NEW.channel_id AND thread_id=''
        AND cutoff>=min(NEW.create_at,coalesce(NEW.reaction_root_at,NEW.create_at))
    ) WHERE id=NEW.id; END";
const RECEIVED_TIME: &str = "CREATE INDEX history_received_time ON history_post(channel_id,min(create_at,coalesce(reaction_root_at,create_at))) WHERE last_peer_reaction_at IS NOT NULL";
const BODY_VERSIONS: &str =
    "CREATE INDEX history_post_by_version ON history_post(channel_id,update_at DESC)";
// Only the changed part of the sparse creation index is touched. Retain the
// reaction timestamp so a lower cutoff can restore order without parsing JSON.
const RECEIVED_CUTOFF_INSERT: &str =
    "CREATE TRIGGER received_cutoff_insert AFTER INSERT ON history_access
    WHEN NEW.thread_id='' AND NEW.cutoff>0 BEGIN
    UPDATE history_post SET reaction_hidden=1 WHERE channel_id=NEW.channel_id
    AND last_peer_reaction_at IS NOT NULL AND min(create_at,coalesce(reaction_root_at,create_at))<=NEW.cutoff; END";
const RECEIVED_CUTOFF_CHANGE: &str =
    "CREATE TRIGGER received_cutoff_change AFTER UPDATE OF cutoff ON history_access
    WHEN NEW.thread_id='' AND NEW.cutoff<>OLD.cutoff BEGIN
    UPDATE history_post SET reaction_hidden=(min(create_at,coalesce(reaction_root_at,create_at))<=NEW.cutoff) WHERE channel_id=NEW.channel_id
    AND last_peer_reaction_at IS NOT NULL AND min(create_at,coalesce(reaction_root_at,create_at))>min(OLD.cutoff,NEW.cutoff)
    AND min(create_at,coalesce(reaction_root_at,create_at))<=max(OLD.cutoff,NEW.cutoff); END";
const RECEIVED_CUTOFF_DELETE: &str =
    "CREATE TRIGGER received_cutoff_delete AFTER DELETE ON history_access
    WHEN OLD.thread_id='' AND OLD.cutoff>0 BEGIN
    UPDATE history_post SET reaction_hidden=0 WHERE channel_id=OLD.channel_id
    AND last_peer_reaction_at IS NOT NULL AND min(create_at,coalesce(reaction_root_at,create_at))<=OLD.cutoff; END";
const RECEIVED_OBJECTS: &[&str] = history_sync_objects!(@posts POSTS_V99, CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE, RECEIVED_TRIGGER, RECEIVED_INDEX, RECEIVED_TIME, RECEIVED_ROOT_INSERT, RECEIVED_ROOT_CHANGE, RECEIVED_ROOT_DELETE, RECEIVED_VISIBILITY, RECEIVED_CUTOFF_INSERT, RECEIVED_CUTOFF_CHANGE, RECEIVED_CUTOFF_DELETE, BODY_VERSIONS);

const REACTION_VIEW: &str = include_str!("migrations/0101_reaction_view.sql");
const RESET_REACTION_VIEW: &str = "CREATE TRIGGER reset_reaction_view AFTER UPDATE OF generation ON history_owner WHEN NEW.generation<>OLD.generation BEGIN DELETE FROM history_reaction_view WHERE owner=OLD.slot; END";
const REACTION_VIEW_OBJECTS: &[&str] = history_sync_objects!(@posts POSTS_V99, CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE, RECEIVED_TRIGGER, RECEIVED_INDEX, RECEIVED_TIME, RECEIVED_ROOT_INSERT, RECEIVED_ROOT_CHANGE, RECEIVED_ROOT_DELETE, RECEIVED_VISIBILITY, RECEIVED_CUTOFF_INSERT, RECEIVED_CUTOFF_CHANGE, RECEIVED_CUTOFF_DELETE, BODY_VERSIONS, REACTION_VIEW, RESET_REACTION_VIEW);

const REACTION_WORK: &str = include_str!("migrations/0102_reaction_work.sql");
const REACTION_WORK_OBJECTS: &[&str] = history_sync_objects!(@posts POSTS_V99, CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE, RECEIVED_TRIGGER, RECEIVED_INDEX, RECEIVED_TIME, RECEIVED_ROOT_INSERT, RECEIVED_ROOT_CHANGE, RECEIVED_ROOT_DELETE, RECEIVED_VISIBILITY, RECEIVED_CUTOFF_INSERT, RECEIVED_CUTOFF_CHANGE, RECEIVED_CUTOFF_DELETE, BODY_VERSIONS, REACTION_VIEW, RESET_REACTION_VIEW, REACTION_WORK);

const DELETED_EMOJI: &str = include_str!("migrations/0105_deleted_emoji.sql");
const DELETED_EMOJI_OBJECTS: &[&str] = history_sync_objects!(@posts POSTS_V99, CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE, RECEIVED_TRIGGER, RECEIVED_INDEX, RECEIVED_TIME, RECEIVED_ROOT_INSERT, RECEIVED_ROOT_CHANGE, RECEIVED_ROOT_DELETE, RECEIVED_VISIBILITY, RECEIVED_CUTOFF_INSERT, RECEIVED_CUTOFF_CHANGE, RECEIVED_CUTOFF_DELETE, BODY_VERSIONS, REACTION_VIEW, RESET_REACTION_VIEW, REACTION_WORK, DELETED_EMOJI);

const POSTS_V106: &str = include_str!("migrations/0106_posts_schema.sql");
const WEBHOOK_AUTHOR_OBJECTS: &[&str] = history_sync_objects!(@posts POSTS_V106, CHANNEL_PROFILE_V96; WINDOWS_V93 => THREAD_SUMMARY_V95, ACCOUNT_DISPLAY_LANGUAGE, RECEIVED_TRIGGER, RECEIVED_INDEX, RECEIVED_TIME, RECEIVED_ROOT_INSERT, RECEIVED_ROOT_CHANGE, RECEIVED_ROOT_DELETE, RECEIVED_VISIBILITY, RECEIVED_CUTOFF_INSERT, RECEIVED_CUTOFF_CHANGE, RECEIVED_CUTOFF_DELETE, BODY_VERSIONS, REACTION_VIEW, RESET_REACTION_VIEW, REACTION_WORK, DELETED_EMOJI);

const REACTION_EVENT_OBJECTS: &[&str] = &reaction_event_objects!();
const SCHEDULE_OBJECTS: &[&str] =
    &reaction_event_objects!(SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER);
const ADOPTED_DRAFT_OBJECTS: &[&str] = &reaction_event_objects!(
    @drafts COMPOSER_DRAFT_V50, PENDING_POST_V50,
    PENDING_POST_FILE_V50, TEXT_DRAFT_ORDER_V50;
    SCHEDULE_SCOPE, SCHEDULED_POST, SCHEDULED_POST_ORDER
);

const SCHEDULE_ATTEMPT: &str = include_str!("migrations/0053_schedule_attempt.sql");
const SCHEDULE_ATTEMPT_V57: &str = include_str!("migrations/0057_schedule_attempt.sql");
const SCHEDULE_SCOPE: &str = include_str!("migrations/0048_schedule_scope.sql");
const SCHEDULED_POST: &str = include_str!("migrations/0048_scheduled_post.sql");
const SCHEDULED_POST_ORDER: &str =
    "CREATE INDEX scheduled_post_order ON scheduled_post(scope, scheduled_at, created_at, id)";
const COMPOSER_DRAFT_V50: &str = include_str!("migrations/0050_composer_draft.sql");
const ADD_ADOPTED_CONTENT: &str = "ALTER TABLE composer_draft ADD COLUMN adopted_content TEXT CHECK (adopted_content IS NULL OR json_type(adopted_content) = 'object')";
const PENDING_POST_V50: &str = include_str!("migrations/0050_pending_post.sql");
const ADD_PUBLICATION_FIELDS: &str = "ALTER TABLE pending_post ADD COLUMN publication_fields TEXT CHECK (publication_fields IS NULL OR json_type(publication_fields) = 'object')";
const PENDING_POST_FILE_V50: &str = include_str!("migrations/0050_pending_post_file.sql");
const TEXT_DRAFT_ORDER_V50: &str = "CREATE INDEX composer_draft_visible_order ON composer_draft(edited_at DESC, channel_id, root_id) WHERE message <> '' OR adopted_content IS NOT NULL";

const POSTS_V54: &str = include_str!("migrations/0054_posts_schema.sql");
const POSTS_V60: &str = include_str!("migrations/0060_posts_schema.sql");
const POSTS_V46: &str = include_str!("migrations/0046_posts_schema.sql");
const ADD_REACTION_EVENT_OBSERVATION: &str = "ALTER TABLE history_post ADD COLUMN reaction_event_observation INTEGER CHECK (reaction_event_observation > 0)";
const POSTS_V44: &str = include_str!("migrations/0044_posts_schema.sql");
const ADD_POST_REACTIONS: &str = "ALTER TABLE history_post ADD COLUMN reactions TEXT";
const ADD_REACTION_UPDATE: &str =
    "ALTER TABLE history_post ADD COLUMN reaction_update_at INTEGER CHECK (reaction_update_at > 0)";
const ADD_REACTION_OBSERVATION: &str = "ALTER TABLE history_post ADD COLUMN reaction_observation INTEGER CHECK (reaction_observation > 0)";
const COMPOSER_PREFERENCE: &str = include_str!("migrations/0043_composer_preference.sql");
const COMPOSER_RECENT_SCHEDULE: &str = include_str!("migrations/0052_composer_recent_schedule.sql");
const COMPOSER_RECENT_SCHEDULE_V61: &str =
    include_str!("migrations/0061_composer_recent_schedule.sql");
const PENDING_RECENT_SCHEDULE: &str = include_str!("migrations/0059_pending_recent_schedule.sql");
const COMPOSER_PREFERENCE_CLOCK: &str =
    include_str!("migrations/0045_composer_preference_clock.sql");
const RECENT_EMOJI: &str = include_str!("migrations/0042_recent_emoji.sql");
const RECENT_EMOJI_IDENTITY: &str = "CREATE UNIQUE INDEX recent_emoji_identity ON recent_emoji(emoji_id IS NOT NULL, coalesce(emoji_id, name))";
const JOINED_TEAM_V41: &str = include_str!("migrations/0041_joined_team_schema.sql");
const TEAM_COMMAND_CATALOG: &str = include_str!("migrations/0040_team_command_catalog.sql");
const CHANNEL_PROFILE_V56: &str = include_str!("migrations/0056_channel_profile_schema.sql");
const CHANNEL_PROFILE_VISIBILITY: &str =
    include_str!("migrations/0058_channel_profile_visibility.sql");
const CHANNEL_PROFILE_V55: &str = include_str!("migrations/0055_channel_profile_schema.sql");
const CHANNEL_PROFILE_V39: &str = include_str!("migrations/0039_channel_profile_schema.sql");
const CONVERSATION_VISIBILITY: &str = include_str!("migrations/0038_conversation_visibility.sql");
const VISIBILITY_VERSION_INDEX: &str =
    "CREATE INDEX conversation_visibility_versions ON conversation_visibility(version)";

const CARD_OBJECTS: &[&str] = &card_objects!(COMPOSER_DRAFT_V21);

const ADD_POST_WEBHOOK_ORIGIN: &str =
    "ALTER TABLE history_post ADD COLUMN from_webhook INTEGER CHECK (from_webhook IN (0, 1))";
const POSTS_V29: &str = include_str!("migrations/0029_posts_schema.sql");
const POSTS_V30: &str = include_str!("migrations/0030_posts_schema.sql");
const POSTS_V31: &str = include_str!("migrations/0031_posts_schema.sql");
const DELETIONS_V31: &str = include_str!("migrations/0031_channel_deletions_schema.sql");
const POST_OBSERVATION: &str = include_str!("migrations/0030_post_observation.sql");

const THREAD_SUMMARY_V95: &str = include_str!("migrations/0095_thread_summary_schema.sql");
const THREAD_SUMMARY: &str = include_str!("migrations/0024_thread_summary.sql");

const CHANNEL_MEMBERSHIP_CHANGE: &str =
    include_str!("migrations/0028_channel_membership_change.sql");
const DEPARTED_BY_TEAM: &str = "CREATE INDEX departed_by_team ON channel_membership_change(team_id,channel_id) WHERE departed=1";
const POSTS_BY_CHANNEL: &str = "CREATE INDEX history_post_by_channel ON history_post(channel_id)";
const WINDOWS_BY_CHANNEL: &str =
    "CREATE INDEX history_window_by_channel ON history_window(channel_id)";
const POST_ATTACHMENT: &str = include_str!("migrations/0027_post_attachment.sql");
const PENDING_POST_FILE: &str = include_str!("migrations/0033_pending_post_file.sql");

const THREAD_OBJECTS: &[&str] = &directory_objects!(
    JOINED_TEAM_V19,
    SIDEBAR_CHANNEL_V19,
    COMPOSER_DRAFT_V21,
    TEAM_SEARCH,
    TEAM_SEARCH_ORDER,
    THREAD_SUMMARY
);

const SEARCH_OBJECTS: &[&str] = &directory_objects!(
    JOINED_TEAM_V19,
    SIDEBAR_CHANNEL_V19,
    COMPOSER_DRAFT_V21,
    TEAM_SEARCH,
    TEAM_SEARCH_ORDER
);

pub(super) fn version(connection: &Connection) -> rusqlite::Result<i64> {
    connection.pragma_query_value(None, "user_version", |row| row.get(0))
}

pub(super) fn inspect(
    connection: &Connection,
    installation: &str,
    migrations: &[Migration],
) -> Result<usize, HistoryError> {
    let id: i64 = connection.pragma_query_value(None, "application_id", |row| row.get(0))?;
    let version = version(connection)?;
    if (id, version) == (0, 0) {
        let empty: bool = connection.query_row(
            "SELECT NOT EXISTS(SELECT 1 FROM sqlite_schema)",
            [],
            |row| row.get(0),
        )?;
        return if empty {
            Ok(0)
        } else {
            Err(HistoryError::UnsupportedSchema)
        };
    }
    let current = usize::try_from(version).map_err(|_| HistoryError::UnsupportedSchema)?;
    if id != APPLICATION_ID || current == 0 || current > migrations.len() {
        return Err(HistoryError::UnsupportedSchema);
    }
    let expected = migrations[current - 1].objects;
    let mut stmt =
        connection.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*'")?;
    let objects = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    // SQLite omits a CREATE statement's terminal semicolon in sqlite_schema.
    if objects.len() != expected.len()
        || !expected.iter().all(|ddl| {
            objects
                .iter()
                .any(|actual| actual == ddl.trim().trim_end_matches(';'))
        })
    {
        return Err(HistoryError::UnsupportedSchema);
    }
    let vacuum: i64 = connection.pragma_query_value(None, "auto_vacuum", |row| row.get(0))?;
    if vacuum != 2 {
        return Err(HistoryError::UnsupportedSchema);
    }
    if let Some((url, user, _)) = stored_owner(connection)? {
        if url != installation {
            return Err(HistoryError::OwnerConflict);
        }
        if !is_mattermost_id(&user) {
            return Err(HistoryError::UnsupportedSchema);
        }
    }
    Ok(current)
}

/// Inspect before any persistent settings change, then recheck inside the single writer.
pub(super) fn upgrade(
    connection: &mut Connection,
    installation: &str,
    migrations: &[Migration],
) -> Result<i64, HistoryError> {
    let snapshot = connection.transaction()?;
    let current = inspect(&snapshot, installation, migrations)?;
    snapshot.commit()?;
    if current == 0 {
        // SQLite needs its page map before both the first table and its transaction.
        connection.pragma_update(None, "auto_vacuum", "INCREMENTAL")?;
    }
    enable_wal(connection, LOCK_WAIT)?;
    let target =
        i64::try_from(migrations.len()).expect("compiled migrations fit SQLite user_version");
    if current != migrations.len() {
        let tx = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let start = inspect(&tx, installation, migrations)?;
        if start == 0 {
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
        }
        for (index, migration) in migrations.iter().enumerate().skip(start) {
            for statement in migration.statements {
                tx.execute_batch(statement)?;
            }
            let next =
                i64::try_from(index + 1).expect("compiled migrations fit SQLite user_version");
            tx.pragma_update(None, "user_version", next)?;
            inspect(&tx, installation, migrations)?;
        }
        tx.commit()?;
    }
    Ok(target)
}

#[cfg(test)]
mod wal_tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn a_rollback_journal_reader_can_release_the_file_during_wal_activation() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("activation.sqlite");
        let mut reader = Connection::open(&path).unwrap();
        reader
            .execute_batch("CREATE TABLE kept(value); INSERT INTO kept VALUES (42)")
            .unwrap();
        let reading = reader.transaction().unwrap();
        assert_eq!(
            reading
                .query_row("SELECT value FROM kept", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            42
        );
        let (started, ready) = mpsc::channel();
        let (completed, result) = mpsc::channel();
        std::thread::scope(|scope| {
            scope.spawn(|| {
                let writer = Connection::open(&path).unwrap();
                // Keep the test independent of rusqlite's default busy handler.
                writer.busy_timeout(Duration::ZERO).unwrap();
                assert_eq!(
                    enable_wal(&writer, Duration::from_millis(20)),
                    Err(HistoryError::Storage)
                );
                started.send(()).unwrap();
                completed.send(enable_wal(&writer, LOCK_WAIT)).unwrap();
                let busy: u32 = writer
                    .pragma_query_value(None, "busy_timeout", |row| row.get(0))
                    .unwrap();
                assert_eq!(Duration::from_millis(busy.into()), LOCK_WAIT);
            });
            ready.recv_timeout(LOCK_WAIT).unwrap();
            assert_eq!(
                result.recv_timeout(Duration::from_millis(30)),
                Err(mpsc::RecvTimeoutError::Timeout)
            );
            reading.commit().unwrap();
            assert_eq!(result.recv_timeout(LOCK_WAIT).unwrap(), Ok(()));
        });
        let reopened = Connection::open(path).unwrap();
        let mode: String = reopened
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        assert_eq!(
            reopened
                .query_row("SELECT value FROM kept", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            42
        );
    }
}
