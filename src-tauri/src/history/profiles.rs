use super::{AccountHistory, HistoryError, HistoryOwner, posts::reserve_observation};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Row, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelProfile {
    pub id: String,
    pub username: String,
    pub first_name: String,
    pub last_name: String,
    pub nickname: String,
    pub position: String,
    pub update_at: Option<i64>,
    pub delete_at: Option<i64>,
    pub last_picture_update: Option<i64>,
    pub is_bot: bool,
    pub is_guest: bool,
    pub remote_username: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name_observation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_zone_automatic: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bot_description: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ProfileQuery {
    pub ids: Vec<String>,
    pub usernames: Vec<String>,
}

#[derive(Default, Debug, Serialize, PartialEq, Eq)]
pub struct ProfileLookup {
    #[serde(rename = "ownershipRevision", skip_serializing_if = "Option::is_none")]
    ownership_revision: Option<String>,
    /// Includes rows explicitly requested by ID and unambiguous rows requested by username.
    pub profiles: BTreeMap<String, ChannelProfile>,
    /// Only requested names with exactly one known owner appear here.
    pub usernames: BTreeMap<String, String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    visibility: BTreeMap<String, ProfileVisibility>,
    #[serde(
        rename = "ambiguousUsernames",
        skip_serializing_if = "BTreeSet::is_empty"
    )]
    ambiguous_usernames: BTreeSet<String>,
}

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProfileCommit {
    #[serde(skip_serializing_if = "Option::is_none")]
    ownership_revision: Option<String>,
    observation: String,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    name_claims: BTreeMap<String, Option<String>>,
    pub(crate) profiles: Vec<ChannelProfile>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    surviving_profiles: BTreeMap<String, ChannelProfile>,
    visibility: BTreeMap<String, ProfileVisibility>,
    #[serde(
        rename = "ambiguousUsernames",
        skip_serializing_if = "BTreeSet::is_empty"
    )]
    ambiguous_usernames: BTreeSet<String>,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProfileVisibility {
    granted_through: String,
    denied_through: String,
}

impl ProfileCommit {
    // A rename or removal can settle a name without updating its surviving owner.
    fn finish_name_claims(&mut self, tx: &Transaction<'_>) -> rusqlite::Result<()> {
        for profile in &self.profiles {
            self.name_claims.insert(profile.username.clone(), None);
        }
        if self.name_claims.is_empty() {
            return Ok(());
        }
        // Every returned body's username is resolved in this transaction,
        // including bodies echoed by a superseded request.
        self.ownership_revision = Some(reserve_observation(tx)?.to_string());
        let mut by_name = tx.prepare_cached(BY_NAME)?;
        let mut by_id = tx.prepare_cached(BY_ID)?;
        for (name, owner) in &mut self.name_claims {
            *owner = unique_owner(&mut by_name, name, &mut self.ambiguous_usernames)?;
            if let Some(id) = owner.as_ref()
                && !self.visibility.contains_key(id)
            {
                self.surviving_profiles
                    .insert(id.clone(), by_id.query_row([id], ChannelProfile::from_row)?);
            }
        }
        Ok(())
    }

    fn record_visibility(&mut self, id: &str, granted: i64, denied: i64) {
        self.visibility.insert(
            id.to_owned(),
            ProfileVisibility {
                granted_through: granted.to_string(),
                denied_through: denied.to_string(),
            },
        );
    }
}

pub(crate) struct ProfileLoad {
    owner: HistoryOwner,
    order: i64,
}

const BY_ID: &str = "SELECT id, username, first_name, last_name, nickname, position, update_at,
    delete_at, last_picture_update, is_bot, is_guest, remote_username, name_observation, time_zone, bot_description, time_zone_automatic
    FROM channel_profile WHERE id = ?1";
const BY_NAME: &str =
    "SELECT id FROM channel_profile WHERE username = ?1 AND alias_allowed = 1 LIMIT 2";
fn unique_owner(
    query: &mut rusqlite::Statement<'_>,
    name: &str,
    ambiguous: &mut BTreeSet<String>,
) -> rusqlite::Result<Option<String>> {
    let mut matches = query.query([name])?;
    let Some(row) = matches.next()? else {
        return Ok(None);
    };
    let id = row.get(0)?;
    if matches.next()?.is_some() {
        ambiguous.insert(name.to_owned());
        return Ok(None);
    }
    Ok(Some(id))
}

const ALLOWED_NAME: &str =
    "SELECT username FROM channel_profile WHERE id = ?1 AND alias_allowed = 1";
const LATEST_NAME_CLAIM: &str = "SELECT max(COALESCE(name_observation, 0)) FROM channel_profile
    WHERE username = ?1 AND id <> ?2 AND alias_allowed = 1";
const CLEAR_OLDER_NAME_CLAIMS: &str = "UPDATE channel_profile SET alias_allowed = 0
    WHERE username = ?1 AND id <> ?2 AND alias_allowed = 1 AND COALESCE(name_observation, 0) < ?3";
const RAISE_ALIAS_FLOOR: &str =
    "UPDATE history_owner SET profile_alias_floor = max(profile_alias_floor, ?1) WHERE slot = 1";
const VISIBILITY: &str =
    "SELECT granted_observation, denied_observation FROM channel_profile_visibility WHERE id = ?1";
const GRANT: &str = "INSERT INTO channel_profile_visibility(id, granted_observation) VALUES (?1, ?2)
    ON CONFLICT(id) DO UPDATE SET granted_observation = max(granted_observation, excluded.granted_observation)";
const DENY: &str = "INSERT INTO channel_profile_visibility(id, denied_observation) VALUES (?1, ?2)
    ON CONFLICT(id) DO UPDATE SET denied_observation = max(denied_observation, excluded.denied_observation)
    RETURNING granted_observation, denied_observation";
const UPSERT: &str = "INSERT INTO channel_profile(id, username, first_name, last_name, nickname, position,
    update_at, delete_at, last_picture_update, is_bot, is_guest, remote_username, name_observation, time_zone, bot_description, alias_allowed, time_zone_automatic)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
    ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name,
    last_name=excluded.last_name, nickname=excluded.nickname, position=excluded.position,
    update_at=excluded.update_at, delete_at=excluded.delete_at, last_picture_update=excluded.last_picture_update,
    is_bot=excluded.is_bot, is_guest=excluded.is_guest, remote_username=excluded.remote_username,
    name_observation=excluded.name_observation, time_zone=excluded.time_zone,
    time_zone_automatic=excluded.time_zone_automatic,
    bot_description=excluded.bot_description, alias_allowed=excluded.alias_allowed
    WHERE excluded.name_observation IS NOT NULL";

impl ChannelProfile {
    fn valid(&self) -> bool {
        is_mattermost_id(&self.id)
            && !self.username.trim().is_empty()
            && [self.update_at, self.delete_at]
                .into_iter()
                .flatten()
                .all(|n| (0..(1_i64 << 53)).contains(&n))
            && self
                .last_picture_update
                .is_none_or(|n| n.unsigned_abs() < (1_u64 << 53))
            && self
                .time_zone
                .as_ref()
                .is_none_or(|zone| (1..=256).contains(&zone.len()))
    }

    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            username: row.get(1)?,
            first_name: row.get(2)?,
            last_name: row.get(3)?,
            nickname: row.get(4)?,
            position: row.get(5)?,
            update_at: row.get(6)?,
            delete_at: row.get(7)?,
            last_picture_update: row.get(8)?,
            is_bot: row.get(9)?,
            is_guest: row.get(10)?,
            remote_username: row.get(11)?,
            name_observation: row
                .get::<_, Option<i64>>(12)?
                .map(|order| order.to_string()),
            time_zone: row.get(13)?,
            bot_description: row.get(14)?,
            time_zone_automatic: row.get(15)?,
        })
    }
}

fn deny_observation(tx: &Transaction<'_>, id: &str, order: i64) -> rusqlite::Result<ProfileCommit> {
    let (granted, denied): (i64, i64) = tx.query_row(DENY, params![id, order], |row| {
        Ok((row.get(0)?, row.get(1)?))
    })?;
    let mut result = ProfileCommit {
        observation: order.to_string(),
        ..ProfileCommit::default()
    };
    result.record_visibility(id, granted, denied);
    if granted > denied {
        result.profiles.extend(
            tx.query_row(BY_ID, [id], ChannelProfile::from_row)
                .optional()?,
        );
    } else {
        let name: Option<String> = tx
            .query_row(ALLOWED_NAME, [id], |row| row.get(0))
            .optional()?;
        tx.execute("DELETE FROM channel_profile WHERE id = ?1", [id])?;
        if let Some(name) = name {
            tx.prepare_cached(RAISE_ALIAS_FLOOR)?.execute([denied])?;
            result.name_claims.insert(name, None);
        }
    }
    result.finish_name_claims(tx)?;
    Ok(result)
}

impl AccountHistory {
    pub(crate) fn begin_profile_load(&mut self) -> Result<ProfileLoad, HistoryError> {
        let owner = self.owner.clone();
        self.write(|tx| {
            Ok(ProfileLoad {
                owner,
                order: reserve_observation(tx)?,
            })
        })
    }

    pub(crate) fn deny_profile(
        &mut self,
        load: ProfileLoad,
        id: &str,
    ) -> Result<ProfileCommit, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        if !is_mattermost_id(id) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| deny_observation(tx, id, load.order))
    }

    pub(crate) fn store_profiles(
        &mut self,
        load: ProfileLoad,
        rows: Vec<ChannelProfile>,
    ) -> Result<ProfileCommit, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        let mut seen = HashSet::with_capacity(rows.len());
        if !rows
            .iter()
            .all(|row| row.valid() && seen.insert(row.id.as_str()))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let mut insert = tx.prepare_cached(UPSERT)?;
            let mut by_id = tx.prepare_cached(BY_ID)?;
            let mut visibility = tx.prepare_cached(VISIBILITY)?;
            let mut grant = tx.prepare_cached(GRANT)?;
            let alias_floor: i64 = tx.query_row(
                "SELECT profile_alias_floor FROM history_owner WHERE slot = 1",
                [],
                |row| row.get(0),
            )?;
            let mut allowed_name = tx.prepare_cached(ALLOWED_NAME)?;
            let mut latest_claim = tx.prepare_cached(LATEST_NAME_CLAIM)?;
            let mut clear_claims = tx.prepare_cached(CLEAR_OLDER_NAME_CLAIMS)?;
            let mut raise_alias_floor = tx.prepare_cached(RAISE_ALIAS_FLOOR)?;
            let mut observed = ProfileCommit {
                observation: load.order.to_string(),
                profiles: Vec::with_capacity(rows.len()),
                ..ProfileCommit::default()
            };
            for mut profile in rows {
                let order = profile.update_at.map(|_| load.order);
                let (mut granted, denied): (i64, i64) = visibility
                    .query_row([&profile.id], |row| Ok((row.get(0)?, row.get(1)?)))
                    .optional()?
                    .unwrap_or_default();
                // A full answer owns every field only when its request started
                // after both visibility decisions already recorded for this ID.
                let can_write = match order {
                    Some(order) => order > granted.max(denied),
                    None => granted == 0 && denied == 0,
                };
                let mut alias_allowed = false;
                if let Some(order) = order.filter(|_| can_write) {
                    let previous: Option<String> = allowed_name
                        .query_row([&profile.id], |row| row.get(0))
                        .optional()?;
                    let active = profile.delete_at.unwrap_or_default() == 0;
                    let retained = active && previous.as_deref() == Some(&profile.username);
                    if !active || (previous.is_some() && !retained) {
                        raise_alias_floor.execute([order])?;
                        if let Some(previous) = previous {
                            observed.name_claims.insert(previous, None);
                        }
                    }
                    if active {
                        let rival: Option<i64> = latest_claim
                            .query_row(params![profile.username, profile.id], |row| row.get(0))?;
                        // Holders that still exist are compared by request start.
                        // A missing binding cannot be restored by a reply that
                        // predates the latest withdrawal in this account.
                        alias_allowed = match rival {
                            Some(rival) => order >= rival,
                            None => retained || order > alias_floor,
                        };
                    }
                    if alias_allowed || !active {
                        clear_claims.execute(params![profile.username, profile.id, order])?;
                    }
                }
                let written = can_write
                    && insert.execute(params![
                        profile.id,
                        profile.username,
                        profile.first_name,
                        profile.last_name,
                        profile.nickname,
                        profile.position,
                        profile.update_at,
                        profile.delete_at,
                        profile.last_picture_update,
                        profile.is_bot,
                        profile.is_guest,
                        profile.remote_username,
                        order,
                        profile.time_zone,
                        profile.bot_description,
                        alias_allowed,
                        profile.time_zone_automatic,
                    ])? != 0;
                if written && let Some(order) = order {
                    grant.execute(params![profile.id, order])?;
                    granted = order;
                }
                observed.record_visibility(&profile.id, granted, denied);
                if written {
                    profile.name_observation = order.map(|value| value.to_string());
                    observed.profiles.push(profile);
                } else if let Some(current) = by_id
                    .query_row([&profile.id], ChannelProfile::from_row)
                    .optional()?
                {
                    observed.profiles.push(current);
                }
            }
            observed.finish_name_claims(tx)?;
            Ok(observed)
        })
    }

    pub fn read_profiles(&mut self, query: &ProfileQuery) -> Result<ProfileLookup, HistoryError> {
        if !query.ids.iter().all(|id| is_mattermost_id(id))
            || query.usernames.iter().any(|name| name.trim().is_empty())
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| {
            let mut result = ProfileLookup::default();
            if !query.usernames.is_empty() {
                result.ownership_revision = Some(tx.query_row(
                    "SELECT CAST(COALESCE(MAX(priority),0) AS TEXT) FROM history_post_observation WHERE owner=1",
                    [], |row| row.get(0),
                )?);
            }
            let mut by_name = tx.prepare_cached(BY_NAME)?;
            for name in query.usernames.iter().collect::<HashSet<_>>() {
                if let Some(id) = unique_owner(&mut by_name, name, &mut result.ambiguous_usernames)?
                {
                    result.usernames.insert(name.clone(), id);
                }
            }
            let mut by_id = tx.prepare_cached(BY_ID)?;
            let ids: HashSet<_> = query.ids.iter().chain(result.usernames.values()).collect();
            let mut visibility = tx.prepare_cached(VISIBILITY)?;
            for id in ids {
                if let Some((granted, denied)) = visibility
                    .query_row([id], |row| {
                        Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
                    })
                    .optional()?
                    && denied > 0
                {
                    result.visibility.insert(
                        id.clone(),
                        ProfileVisibility {
                            granted_through: granted.to_string(),
                            denied_through: denied.to_string(),
                        },
                    );
                }
                if let Some(profile) = by_id.query_row([id], ChannelProfile::from_row).optional()? {
                    result.profiles.insert(id.clone(), profile);
                }
            }
            Ok(result)
        })
    }
}

#[cfg(test)]
mod tests;
