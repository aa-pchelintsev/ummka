use super::{
    AccountHistory, HistoryError, HistoryOwner, RecentSchedule, SidebarPreferences,
    composer_preferences, visibility,
};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Eq, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectoryTeam {
    pub id: String,
    pub name: String,
    pub display_name: String,
    pub preference_rank: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roles: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_constrained: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_team_icon_update: Option<i64>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamDirectory {
    pub teams: Vec<DirectoryTeam>,
    pub selected_team: Option<String>,
}

/// Held by the calling connection. Another refresh, even in another process, supersedes it.
pub struct TeamDirectoryLoad {
    observation: i64,
    owner: HistoryOwner,
    id: [u8; 16],
    visibility_epoch: i64,
    composer_revision: i64,
    pub(crate) recovery_check: Option<RecentSchedule>,
}

const ORDERED: &str = "SELECT team_id, name, display_name, preference_rank, selected, roles, group_constrained, last_team_icon_update FROM joined_team ORDER BY position";
const SELECTED: &str = "SELECT team_id FROM joined_team WHERE selected = 1";
const HAS_TEAM: &str = "SELECT EXISTS(SELECT 1 FROM joined_team WHERE team_id = ?1)";
const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

fn record_team_departure(
    tx: &rusqlite::Transaction,
    team: &str,
    order: i64,
) -> rusqlite::Result<()> {
    tx.execute("DELETE FROM history_reaction_view WHERE team_id=?1", [team])?;
    // A sidebar started before departure must not publish after the account rejoins.
    tx.execute(
        "UPDATE sidebar_team SET pending=NULL WHERE team_id=?1",
        [team],
    )?;
    tx.execute(
        "INSERT INTO permalink_team_departure(team_id,observation) VALUES(?1,?2)
                 ON CONFLICT(team_id) DO UPDATE SET observation=max(observation,excluded.observation)",
        params![team, order],
    )?;
    tx.execute(
        "DELETE FROM thread_window WHERE channel_id IN (
            SELECT channel_id FROM channel_team_observation WHERE team_id=?1
            UNION SELECT s.channel_id FROM sidebar_channel s WHERE s.team_id=?1 AND s.kind IN ('O','P')
              AND NOT EXISTS(SELECT 1 FROM channel_team_observation c WHERE c.channel_id=s.channel_id)
        )",
        [team],
    )?;
    Ok(())
}

pub(super) enum DocumentTeamAccess {
    Current,
    Departed,
    ConfirmAfter(i64),
}

pub(super) fn document_team_access(
    tx: &rusqlite::Transaction<'_>,
    channel: &str,
) -> rusqlite::Result<DocumentTeamAccess> {
    // The catalog orders observations across teams even when two sidebar
    // responses arrive out of order or a departed team's sidebar is gone.
    let scope = tx
        .prepare_cached(
            "SELECT d.observation,t.team_id IS NOT NULL FROM channel_team_observation c
         LEFT JOIN permalink_team_departure d USING(team_id)
         LEFT JOIN joined_team t USING(team_id) WHERE c.channel_id=?1",
        )?
        .query_row([channel], |row| {
            Ok((row.get::<_, Option<i64>>(0)?, row.get::<_, bool>(1)?))
        })
        .optional()?;
    match scope {
        Some((Some(order), true)) => Ok(DocumentTeamAccess::ConfirmAfter(order)),
        Some((Some(_), false)) => Ok(DocumentTeamAccess::Departed),
        Some((None, _)) => Ok(DocumentTeamAccess::Current),
        None => {
            let last: Option<i64> = tx.query_row(
                "SELECT max(observation) FROM permalink_team_departure",
                [],
                |row| row.get(0),
            )?;
            Ok(last.map_or(
                DocumentTeamAccess::Current,
                DocumentTeamAccess::ConfirmAfter,
            ))
        }
    }
}

pub(super) fn remove_departed_team(tx: &rusqlite::Transaction, team: &str) -> rusqlite::Result<()> {
    // This event is observed now and supersedes every already dispatched roster.
    tx.execute("UPDATE team_directory SET pending=NULL WHERE owner=1", [])?;
    remove_departed_team_at(tx, team, super::posts::reserve_observation(tx)?)
}

pub(super) fn remove_departed_team_at(
    tx: &rusqlite::Transaction,
    team: &str,
    order: i64,
) -> rusqlite::Result<()> {
    // The destination proof orders a signed refusal against pending rosters
    // when they publish, including a newer roster that confirms rejoining.
    record_team_departure(tx, team, order)?;
    tx.execute("DELETE FROM joined_team WHERE team_id=?1", [team])?;
    Ok(())
}

impl AccountHistory {
    pub(crate) fn remove_departed_team(&mut self, team: &str) -> Result<Vec<String>, HistoryError> {
        self.write(|tx| {
            remove_departed_team(tx, team)?;
            let mut query = tx.prepare_cached("SELECT name FROM joined_team")?;
            query.query_map([], |row| row.get(0))?.collect()
        })
    }

    pub fn read_team_directory(&mut self) -> Result<Option<TeamDirectory>, HistoryError> {
        self.read(|tx| {
            let published: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM team_directory WHERE owner = 1 AND published = 1)",
                [],
                |row| row.get(0),
            )?;
            if !published {
                return Ok(None);
            }
            let mut result = TeamDirectory {
                teams: Vec::new(),
                selected_team: None,
            };
            let mut query = tx.prepare_cached(ORDERED)?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let team = DirectoryTeam {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    display_name: row.get(2)?,
                    preference_rank: row.get(3)?,
                    roles: row.get(5)?,
                    group_constrained: row.get(6)?,
                    last_team_icon_update: row.get(7)?,
                };
                if row.get::<_, bool>(4)? {
                    result.selected_team = Some(team.id.clone());
                }
                result.teams.push(team);
            }
            Ok(Some(result))
        })
    }

    pub fn begin_team_directory_load(&mut self) -> Result<TeamDirectoryLoad, HistoryError> {
        let (id, visibility_epoch, composer_revision, observation) = self.write(|tx| {
            let id = tx.query_row(
                "INSERT INTO team_directory(owner, pending) VALUES (1, randomblob(16))
                 ON CONFLICT(owner) DO UPDATE SET pending = excluded.pending RETURNING pending",
                [],
                |row| row.get(0),
            )?;
            Ok((
                id,
                visibility::visibility_epoch(tx)?,
                composer_preferences::next_revision(tx)?,
                super::posts::reserve_observation(tx)?,
            ))
        })?;
        Ok(TeamDirectoryLoad {
            observation,
            owner: self.owner.clone(),
            id,
            visibility_epoch,
            composer_revision,
            recovery_check: None,
        })
    }

    /// Returns false when a newer refresh already owns the next snapshot.
    pub fn store_team_directory(
        &mut self,
        load: TeamDirectoryLoad,
        teams: &[DirectoryTeam],
        preferences: Option<&SidebarPreferences>,
    ) -> Result<bool, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        let mut ids = HashSet::with_capacity(teams.len());
        let mut ranks = HashSet::new();
        if preferences.is_some_and(|prefs| !prefs.valid())
            || teams.iter().any(|team| {
                !is_mattermost_id(&team.id)
                    || !ids.insert(&team.id)
                    || team.preference_rank.is_some_and(|rank| !ranks.insert(rank))
                    || team
                        .last_team_icon_update
                        .is_some_and(|stamp| !(1..=MAX_SAFE_INTEGER).contains(&stamp))
            })
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            // The roster is one snapshot. A newer signed point can disprove
            // membership of one team without supplying a new full directory.
            let mut newer = tx.prepare_cached(
                "SELECT id,joined FROM history_destination_proof WHERE scope='team' AND observation>?1",
            )?;
            let proof = newer.query_map([load.observation], |row| {
                Ok((row.get::<_,String>(0)?, row.get::<_,bool>(1)?))
            })?;
            for row in proof {
                let (team, joined) = row?;
                if ids.contains(&team) != joined {
                    tx.execute("UPDATE team_directory SET pending=NULL WHERE owner=1 AND pending=?1", [&load.id])?;
                    return Ok(false);
                }
            }
            let changed = tx.execute(
                "UPDATE team_directory SET pending = NULL, published = 1 WHERE owner = 1 AND pending = ?1",
                [load.id],
            )?;
            if changed == 0 {
                return Ok(false);
            }
            tx.execute("INSERT INTO history_roster_observation(owner,observation) VALUES(1,?1)
                        ON CONFLICT(owner) DO UPDATE SET observation=excluded.observation",[load.observation])?;
            if let Some(prefs) = preferences {
                if let Some(visibility) = &prefs.precise_visibility {
                    visibility::publish_visibility(tx, load.visibility_epoch, visibility)?;
                }
                if let Some(composer) = &prefs.composer_preferences {
                    composer.publish(tx, load.composer_revision, load.recovery_check)?;
                }
                prefs.publish(tx)?;
            }
            let selected: Option<String> = tx.query_row(SELECTED, [], |row| row.get(0)).optional()?;
            // Opening the sole joined team is implicit. Record it in this same transaction
            // so a renderer cannot overwrite a concurrent choice using an older snapshot.
            let selected = match teams {
                [only] => Some(only.id.as_str()),
                _ => selected.as_deref(),
            };
            let mut previous = tx.prepare_cached("SELECT team_id FROM joined_team")?;
            for team in previous.query_map([], |row| row.get::<_, String>(0))? {
                let team = team?;
                if !ids.contains(&team) {
                    record_team_departure(tx, &team, load.observation)?;
                }
            }
            tx.execute("DELETE FROM joined_team", [])?;
            let mut insert = tx.prepare_cached(
                "INSERT INTO joined_team(position, team_id, name, display_name, preference_rank, selected, roles, group_constrained, last_team_icon_update)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
            )?;
            for (position, team) in (0_i64..).zip(teams) {
                insert.execute(params![position, team.id, team.name, team.display_name, team.preference_rank, selected == Some(team.id.as_str()), team.roles, team.group_constrained, team.last_team_icon_update])?;
            }
            tx.execute(
                "DELETE FROM sidebar_team WHERE NOT EXISTS
                 (SELECT 1 FROM joined_team WHERE joined_team.team_id = sidebar_team.team_id)",
                [],
            )?;
            tx.execute("DELETE FROM team_search WHERE team_id NOT IN (SELECT team_id FROM joined_team)", [])?;
            tx.execute("DELETE FROM server_draft_team WHERE team_id NOT IN (SELECT team_id FROM joined_team)", [])?;
            tx.execute("DELETE FROM server_draft WHERE team_id <> '' AND team_id NOT IN (SELECT team_id FROM joined_team)", [])?;
            tx.execute("DELETE FROM team_command_catalog WHERE team_id NOT IN (SELECT team_id FROM joined_team)", [])?;
            Ok(true)
        })
    }

    /// An unknown team leaves the current choice intact.
    pub fn select_team(&mut self, id: &str) -> Result<bool, HistoryError> {
        if !is_mattermost_id(id) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let known: bool = tx.query_row(HAS_TEAM, [id], |row| row.get(0))?;
            if known {
                tx.execute("UPDATE joined_team SET selected = 0 WHERE selected = 1", [])?;
                tx.execute(
                    "UPDATE joined_team SET selected = 1 WHERE team_id = ?1",
                    [id],
                )?;
            }
            Ok(known)
        })
    }
}

#[cfg(test)]
mod tests;
