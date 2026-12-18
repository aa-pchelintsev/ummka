use super::{AccountHistory, HistoryError, HistoryOwner};
use crate::rest::is_mattermost_id;
use rusqlite::{OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SidebarChannel {
    pub id: String,
    pub kind: String,
    pub name: String,
    pub display_name: String,
    pub header: String,
    pub purpose: String,
    pub create_at: Option<i64>,
    pub delete_at: i64,
    pub last_post_at: Option<i64>,
    pub last_root_post_at: Option<i64>,
    pub total_msg_count: Option<i64>,
    pub total_msg_count_root: Option<i64>,
    pub last_viewed_at: Option<i64>,
    pub msg_count: Option<i64>,
    pub msg_count_root: Option<i64>,
    pub mention_count: Option<i64>,
    pub mention_count_root: Option<i64>,
    pub urgent_mention_count: Option<i64>,
    pub muted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub roles: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shared: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_constrained: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SidebarCategory {
    pub id: String,
    pub kind: String,
    pub display_name: String,
    pub sorting: String,
    pub collapsed: bool,
    pub muted: bool,
    pub channel_ids: Vec<String>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SidebarData {
    pub channels: Vec<SidebarChannel>,
    pub categories: Vec<SidebarCategory>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SidebarSnapshot {
    pub data: SidebarData,
    pub selected_channel: Option<String>,
    pub selection: SidebarSelection,
    pub member_orders: BTreeMap<String, String>,
    pub total_orders: BTreeMap<String, String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SidebarSelection {
    Initial { version: String },
    Channel { channel_id: String, version: String },
    List { version: String },
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SidebarSelectionDestination {
    Initial,
    Channel { channel_id: String },
    List,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SidebarSelectionMode {
    ChooseActive,
    RestorePrevious,
}

#[derive(Debug, Serialize)]
pub struct SidebarSelectionReceipt {
    pub version: String,
    pub previous: SidebarSelectionDestination,
}

pub struct SidebarLoad {
    owner: HistoryOwner,
    team: String,
    id: [u8; 16],
    observation: i64,
}

pub struct ChannelMemberLoad {
    owner: HistoryOwner,
    team: String,
    channel: String,
    observation: i64,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChannelMemberCounts {
    totals: Option<ChannelTotals>,
    team_id: Option<String>,
    user_id: String,
    channel_id: String,
    last_viewed_at: Option<i64>,
    msg_count: Option<i64>,
    msg_count_root: Option<i64>,
    mention_count: Option<i64>,
    mention_count_root: Option<i64>,
    urgent_mention_count: Option<i64>,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ChannelTotals {
    total_msg_count: i64,
    total_msg_count_root: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredChannelRead {
    pub member_order: String,
    pub total_order: String,
    pub channel: SidebarChannel,
}

const VISIBLE_CHANNEL: &str = "SELECT EXISTS(SELECT 1 FROM sidebar_channel
    JOIN sidebar_team USING (team_id) JOIN joined_team USING (team_id)
    WHERE team_id=?1 AND channel_id=?2 AND published=1 AND delete_at=0
    AND (?3 IS NULL OR (?3='' AND kind IN ('D','G')) OR (?3=team_id AND kind IN ('O','P'))))";

macro_rules! sidebar_channel_columns {
    () => {
        "sidebar_channel.channel_id, sidebar_channel.kind, sidebar_channel.name,
         sidebar_channel.display_name, sidebar_channel.header, sidebar_channel.purpose,
         sidebar_channel.delete_at, sidebar_channel.last_post_at, sidebar_channel.last_root_post_at,
         channel_read_state.total_msg_count, channel_read_state.total_msg_count_root,
         channel_read_state.last_viewed_at, channel_read_state.msg_count, channel_read_state.msg_count_root,
         channel_read_state.mention_count, channel_read_state.mention_count_root,
         channel_read_state.urgent_mention_count, sidebar_channel.muted, sidebar_channel.create_at,
         sidebar_channel.roles, sidebar_channel.shared, sidebar_channel.group_constrained"
    };
}

const READ_CHANNELS: &str = concat!(
    "SELECT ",
    sidebar_channel_columns!(),
    ", channel_read_state.member_order, channel_read_state.total_order
     FROM sidebar_channel LEFT JOIN channel_read_state USING (channel_id) WHERE team_id = ?1 ORDER BY position"
);
const WORKING_PERSONAL_CHANNEL: &str = concat!(
    "SELECT ",
    sidebar_channel_columns!(),
    ", team_id AS catalog_team_id FROM sidebar_channel
      LEFT JOIN channel_read_state USING (channel_id)
      JOIN sidebar_team USING (team_id)
      JOIN joined_team USING (team_id)
      WHERE sidebar_channel.channel_id = ?2 AND sidebar_channel.kind IN ('D','G')
        AND sidebar_channel.delete_at = 0 AND sidebar_team.published = 1
      ORDER BY (team_id = ?1) DESC, team_id LIMIT 1"
);
const STORE_MEMBER_COUNTS: &str = "INSERT INTO channel_read_state
    (channel_id, member_order, last_viewed_at, msg_count, msg_count_root, mention_count,
     mention_count_root, urgent_mention_count)
    VALUES (?1,?2,?3,?4,?5,?6,?7,?8)
    ON CONFLICT(channel_id) DO UPDATE SET member_order=excluded.member_order,
        last_viewed_at=excluded.last_viewed_at, msg_count=excluded.msg_count,
        msg_count_root=excluded.msg_count_root, mention_count=excluded.mention_count,
        mention_count_root=excluded.mention_count_root, urgent_mention_count=excluded.urgent_mention_count
    WHERE excluded.member_order > channel_read_state.member_order";
const STORE_CHANNEL_TOTALS: &str = "INSERT INTO channel_read_state
    (channel_id, total_order, total_msg_count, total_msg_count_root) VALUES (?1,?2,?3,?4)
    ON CONFLICT(channel_id) DO UPDATE SET total_order=excluded.total_order,
        total_msg_count=excluded.total_msg_count, total_msg_count_root=excluded.total_msg_count_root
    WHERE excluded.total_order > channel_read_state.total_order";
const READ_STATE_TEAMS: &str = "SELECT c.channel_id,t.team_id
    FROM joined_team t JOIN sidebar_team s USING(team_id)
    CROSS JOIN json_each(?2) id
    CROSS JOIN sidebar_channel c ON c.team_id=t.team_id AND c.channel_id=id.value
    WHERE s.published=1 AND c.delete_at=0
    ORDER BY (t.team_id=?1) DESC,t.position";
const READ_CATEGORIES: &str =
    "SELECT category_id, kind, display_name, sorting, collapsed, muted FROM sidebar_category
    WHERE team_id = ?1 ORDER BY position";
const READ_ITEMS: &str = "SELECT category_position, channel_id FROM sidebar_item
    WHERE team_id = ?1 ORDER BY category_position, position";
const PRIOR_SELECTION: &str = "SELECT selected_channel, explicit_list FROM sidebar_team
    JOIN sidebar_channel USING (team_id) WHERE team_id = ?1 AND channel_id = ?2";
const REPLACE_SELECTION: &str = "UPDATE sidebar_team SET
    selected_channel = ?3, explicit_list = ?4, selection_version = lower(hex(randomblob(16)))
    WHERE team_id = ?1 AND published = 1 AND selection_version = ?2
    AND (?3 IS NULL OR EXISTS(SELECT 1 FROM sidebar_channel
        WHERE team_id = ?1 AND channel_id = ?3 AND (delete_at = 0 OR ?5)))";

impl SidebarChannel {
    fn read_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            kind: r.get(1)?,
            name: r.get(2)?,
            display_name: r.get(3)?,
            header: r.get(4)?,
            purpose: r.get(5)?,
            delete_at: r.get(6)?,
            last_post_at: r.get(7)?,
            last_root_post_at: r.get(8)?,
            total_msg_count: r.get(9)?,
            total_msg_count_root: r.get(10)?,
            last_viewed_at: r.get(11)?,
            msg_count: r.get(12)?,
            msg_count_root: r.get(13)?,
            mention_count: r.get(14)?,
            mention_count_root: r.get(15)?,
            urgent_mention_count: r.get(16)?,
            muted: r.get(17)?,
            create_at: r.get(18)?,
            roles: r.get(19)?,
            shared: r.get(20)?,
            group_constrained: r.get(21)?,
        })
    }

    pub(crate) fn read_working_personal(
        tx: &Transaction<'_>,
        team: &str,
        channel: &str,
    ) -> rusqlite::Result<Option<(String, Self)>> {
        tx.prepare_cached(WORKING_PERSONAL_CHANNEL)?
            .query_row([team, channel], |row| {
                Ok((row.get("catalog_team_id")?, Self::read_row(row)?))
            })
            .optional()
    }
}

impl SidebarData {
    fn valid(&self) -> bool {
        let mut channels = HashSet::with_capacity(self.channels.len());
        let mut categories = HashSet::with_capacity(self.categories.len());
        self.channels.iter().all(|c| {
            is_mattermost_id(&c.id)
                && channels.insert(c.id.as_str())
                && matches!(c.kind.as_str(), "O" | "P" | "D" | "G")
                && [
                    c.create_at,
                    Some(c.delete_at),
                    c.last_post_at,
                    c.last_root_post_at,
                    c.total_msg_count,
                    c.total_msg_count_root,
                    c.last_viewed_at,
                    c.msg_count,
                    c.msg_count_root,
                    c.mention_count,
                    c.mention_count_root,
                    c.urgent_mention_count,
                ]
                .into_iter()
                .flatten()
                .all(|number| (0..(1i64 << 53)).contains(&number))
        }) && self.categories.iter().all(|c| {
            !c.id.is_empty()
                && categories.insert(c.id.as_str())
                && c.channel_ids
                    .iter()
                    .all(|id| channels.contains(id.as_str()))
        })
    }

    fn read_categories(tx: &Transaction<'_>, team: &str) -> rusqlite::Result<Vec<SidebarCategory>> {
        let mut categories = tx
            .prepare_cached(READ_CATEGORIES)?
            .query_map([team], |r| {
                Ok(SidebarCategory {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    display_name: r.get(2)?,
                    sorting: r.get(3)?,
                    collapsed: r.get(4)?,
                    muted: r.get(5)?,
                    channel_ids: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut query = tx.prepare_cached(READ_ITEMS)?;
        let mut rows = query.query([team])?;
        while let Some(row) = rows.next()? {
            let index = usize::try_from(row.get::<_, i64>(0)?)
                .map_err(|_| rusqlite::Error::InvalidQuery)?;
            let category = categories
                .get_mut(index)
                .ok_or(rusqlite::Error::InvalidQuery)?;
            category.channel_ids.push(row.get(1)?);
        }
        Ok(categories)
    }

    fn replace(&self, tx: &Transaction<'_>, team: &str, observation: i64) -> rusqlite::Result<()> {
        tx.execute("DELETE FROM sidebar_category WHERE team_id = ?1", [team])?;
        tx.execute("DELETE FROM sidebar_channel WHERE team_id = ?1", [team])?;
        let mut channel = tx.prepare_cached("INSERT INTO sidebar_channel(team_id,position,channel_id,kind,name,display_name,header,purpose,
            delete_at,last_post_at,last_root_post_at,muted,create_at,roles,shared,group_constrained)
            VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)")?;
        let mut totals = tx.prepare_cached(STORE_CHANNEL_TOTALS)?;
        let mut member = tx.prepare_cached(STORE_MEMBER_COUNTS)?;
        for (position, c) in (0_i64..).zip(&self.channels) {
            channel.execute(params![
                team,
                position,
                c.id,
                c.kind,
                c.name,
                c.display_name,
                c.header,
                c.purpose,
                c.delete_at,
                c.last_post_at,
                c.last_root_post_at,
                c.muted,
                c.create_at,
                c.roles,
                c.shared,
                c.group_constrained
            ])?;
            totals.execute(params![
                c.id,
                observation,
                c.total_msg_count,
                c.total_msg_count_root
            ])?;
            member.execute(params![
                c.id,
                observation,
                c.last_viewed_at,
                c.msg_count,
                c.msg_count_root,
                c.mention_count,
                c.mention_count_root,
                c.urgent_mention_count
            ])?;
        }
        let mut category = tx.prepare_cached("INSERT INTO sidebar_category(team_id,position,category_id,kind,display_name,sorting,collapsed,muted)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8)")?;
        let mut item = tx.prepare_cached("INSERT INTO sidebar_item(team_id,category_position,position,channel_id) VALUES(?1,?2,?3,?4)")?;
        for (position, c) in (0_i64..).zip(&self.categories) {
            category.execute(params![
                team,
                position,
                c.id,
                c.kind,
                c.display_name,
                c.sorting,
                c.collapsed,
                c.muted
            ])?;
            for (order, id) in (0_i64..).zip(&c.channel_ids) {
                item.execute(params![team, position, order, id])?;
            }
        }
        Ok(())
    }
}

impl AccountHistory {
    /// One joined catalog per affected channel is enough to refresh shared DM counts.
    pub fn read_state_teams(
        &mut self,
        preferred: &str,
        channels: Option<&[String]>,
    ) -> Result<BTreeMap<String, Vec<String>>, HistoryError> {
        if !is_mattermost_id(preferred)
            || channels.is_some_and(|ids| ids.iter().any(|id| !is_mattermost_id(id)))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| {
            if let Some(channels) = channels {
                let mut teams = BTreeMap::<String, Vec<String>>::new();
                let mut matched = HashSet::new();
                let json = serde_json::Value::from(channels.to_vec()).to_string();
                let mut stmt = tx.prepare_cached(READ_STATE_TEAMS)?;
                let mut rows = stmt.query(params![preferred, json])?;
                while let Some(row) = rows.next()? {
                    let channel: String = row.get(0)?;
                    let team: String = row.get(1)?;
                    if matched.insert(channel.clone()) {
                        teams.entry(team).or_default().push(channel);
                    }
                }
                Ok(teams)
            } else {
                tx.prepare_cached(
                    "SELECT team_id FROM joined_team JOIN sidebar_team USING(team_id)
                    WHERE sidebar_team.published=1 ORDER BY joined_team.position",
                )?
                .query_map([], |row| Ok((row.get(0)?, Vec::new())))?
                .collect()
            }
        })
    }

    pub fn read_sidebar(&mut self, team: &str) -> Result<Option<SidebarSnapshot>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.read(|tx| {
            let saved = tx.query_row(
                "SELECT selected_channel, explicit_list, selection_version FROM sidebar_team WHERE team_id = ?1 AND published = 1",
                [team],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, bool>(1)?, row.get::<_, String>(2)?)),
            ).optional()?;
            let Some((selected_channel, explicit_list, version)) = saved else {
                return Ok(None);
            };
            let selection = match selected_channel.as_ref() {
                Some(channel_id) => SidebarSelection::Channel { channel_id: channel_id.clone(), version },
                None if explicit_list => SidebarSelection::List { version },
                None => SidebarSelection::Initial { version },
            };
            let mut channels = Vec::new();
            let mut member_orders = BTreeMap::new();
            let mut total_orders = BTreeMap::new();
            let mut query = tx.prepare_cached(READ_CHANNELS)?;
            let mut rows = query.query([team])?;
            while let Some(row) = rows.next()? {
                let channel = SidebarChannel::read_row(row)?;
                // Both orders are non-null together. A missing read state has no entry.
                if let Some(member) = row.get::<_, Option<i64>>(22)? {
                    member_orders.insert(channel.id.clone(), member.to_string());
                    total_orders.insert(channel.id.clone(), row.get::<_, i64>(23)?.to_string());
                }
                channels.push(channel);
            }
            Ok(Some(SidebarSnapshot {
                data: SidebarData { channels, categories: SidebarData::read_categories(tx, team)? },
                member_orders,
                total_orders,
                selected_channel,
                selection,
            }))
        })
    }

    /// Permission is issued only for a currently joined team. A later load in this team supersedes it.
    pub fn begin_sidebar_load(&mut self, team: &str) -> Result<Option<SidebarLoad>, HistoryError> {
        if !is_mattermost_id(team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let reservation = self.write(|tx| {
            let id = tx.query_row(
                "INSERT INTO sidebar_team(team_id,pending,selection_version)
            SELECT team_id,randomblob(16),lower(hex(randomblob(16))) FROM joined_team WHERE team_id = ?1
            ON CONFLICT(team_id) DO UPDATE SET pending = excluded.pending RETURNING pending",
                [team],
                |row| row.get(0),
            )
            .optional()?;
            id.map(|id| Ok((id, super::posts::reserve_observation(tx)?))).transpose()
        })?;
        Ok(reservation.map(|(id, observation)| SidebarLoad {
            owner: self.owner.clone(),
            team: team.to_owned(),
            id,
            observation,
        }))
    }

    pub fn store_sidebar(
        &mut self,
        load: SidebarLoad,
        data: &SidebarData,
    ) -> Result<bool, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        if !data.valid() {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let changed = tx.execute("UPDATE sidebar_team SET pending = NULL, published = 1 WHERE team_id = ?1 AND pending = ?2",params![load.team,load.id])?;
            if changed == 0 { return Ok(false); }
            data.replace(tx,&load.team,load.observation)?;
            tx.prepare_cached(
                "INSERT INTO channel_team_observation(channel_id,team_id,observation)
                 SELECT channel_id,CASE WHEN kind IN ('O','P') THEN team_id END,?2
                 FROM sidebar_channel WHERE team_id=?1
                 ON CONFLICT(channel_id) DO UPDATE SET team_id=excluded.team_id,observation=excluded.observation
                 WHERE excluded.observation>channel_team_observation.observation"
            )?.execute(params![load.team,load.observation])?;
            // A move retires old-team receipts immediately. Only membership evidence
            // newer than the departure, from another team, reopens the channel.
            let mut affected = tx.prepare_cached(
                "SELECT m.channel_id,m.departed,
                    (m.departed_team IS NOT NULL AND m.departed_team<>?1 AND m.departed_order<?2) AS rejoined
                 FROM sidebar_channel c JOIN channel_team_observation o USING(channel_id)
                 JOIN channel_membership_change m USING(channel_id)
                 WHERE c.team_id=?1 AND o.team_id=?1 AND o.observation=?2
                   AND (m.team_id<>?1 OR rejoined)"
            )?;
            let changed = affected.query_map(params![load.team,load.observation], |row| {
                Ok((row.get::<_,String>(0)?,row.get::<_,bool>(1)?,row.get::<_,bool>(2)?))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            let mut reconcile = tx.prepare_cached(
                "UPDATE channel_membership_change SET team_id=?1,
                    pending=CASE WHEN team_id=?1 THEN pending END,
                    observed_member=CASE WHEN team_id=?1 THEN observed_member END,
                    departed=CASE WHEN ?3 THEN 0 ELSE departed END,
                    departed_team=CASE WHEN ?3 THEN NULL ELSE departed_team END,
                    departed_order=CASE WHEN ?3 THEN NULL ELSE departed_order END,
                    empty_revision=CASE WHEN departed=1 AND ?3 THEN lower(hex(randomblob(16))) ELSE empty_revision END
                 WHERE channel_id=?2"
            )?;
            for (channel, departed, rejoined) in changed {
                reconcile.execute(params![load.team, channel, rejoined])?;
                if rejoined {
                    tx.prepare_cached("DELETE FROM permalink_restriction WHERE channel_id=?1 AND post_id=''")?
                        .execute([&channel])?;
                }
                if !departed || rejoined {
                    super::posts::advance_membership_revision(tx, &channel)?;
                }
            }
            tx.execute("DELETE FROM sidebar_channel WHERE team_id=?1 AND kind IN ('O','P') AND EXISTS
                (SELECT 1 FROM channel_membership_change m WHERE m.channel_id=sidebar_channel.channel_id AND m.departed=1)", [&load.team])?;
            tx.execute("UPDATE sidebar_team SET selected_channel = NULL, selection_version = lower(hex(randomblob(16)))
                WHERE team_id = ?1 AND selected_channel IS NOT NULL
                AND NOT EXISTS(SELECT 1 FROM sidebar_channel WHERE team_id = ?1 AND channel_id = sidebar_team.selected_channel)",[load.team])?;
            Ok(true)
        })
    }

    pub fn reserve_channel_read_order(&mut self) -> Result<String, HistoryError> {
        self.write(|tx| Ok(super::posts::reserve_observation(tx)?.to_string()))
    }

    pub fn begin_channel_member_load(
        &mut self,
        team: String,
        channel: String,
    ) -> Result<Option<ChannelMemberLoad>, HistoryError> {
        if !is_mattermost_id(&team) || !is_mattermost_id(&channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        let order = self.write(|tx| {
            let visible: bool = tx.query_row(
                VISIBLE_CHANNEL,
                params![team, channel, Option::<String>::None],
                |row| row.get(0),
            )?;
            visible
                .then(|| super::posts::reserve_observation(tx))
                .transpose()
        })?;
        Ok(order.map(|observation| ChannelMemberLoad {
            owner: self.owner.clone(),
            team,
            channel,
            observation,
        }))
    }

    pub fn store_channel_member_counts(
        &mut self,
        load: ChannelMemberLoad,
        totals_load: Option<ChannelMemberLoad>,
        counts: ChannelMemberCounts,
    ) -> Result<Option<StoredChannelRead>, HistoryError> {
        if self.owner != load.owner {
            return Err(HistoryError::StaleOwner);
        }
        let totals_order = match (totals_load, &counts.totals) {
            (Some(totals), Some(_))
                if totals.owner == load.owner
                    && totals.team == load.team
                    && totals.channel == load.channel
                    && totals.observation > load.observation =>
            {
                Some(totals.observation)
            }
            (None, None) => None,
            _ => return Err(HistoryError::InvalidDirectory),
        };
        if counts
            .team_id
            .as_ref()
            .is_some_and(|team| !team.is_empty() && team != &load.team)
            || counts.user_id != self.owner.account.user_id()
            || counts.channel_id != load.channel
            || [
                counts.last_viewed_at,
                counts.msg_count,
                counts.msg_count_root,
                counts.mention_count,
                counts.mention_count_root,
                counts.urgent_mention_count,
                counts.totals.as_ref().map(|v| v.total_msg_count),
                counts.totals.as_ref().map(|v| v.total_msg_count_root),
            ]
            .into_iter()
            .flatten()
            .any(|count| !(0..(1i64 << 53)).contains(&count))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let visible: bool = tx.query_row(
                VISIBLE_CHANNEL,
                params![load.team, load.channel, counts.team_id],
                |row| row.get(0),
            )?;
            if !visible {
                return Ok(None);
            }
            // A signed POST confirms a write. A catalog that started before the
            // acknowledgement may have read the former membership. GETs keep
            // the order issued before their request.
            let order = if counts.team_id.is_some() {
                super::posts::reserve_observation(tx)?
            } else {
                load.observation
            };
            let changed = tx.execute(
                STORE_MEMBER_COUNTS,
                params![
                    load.channel,
                    order,
                    counts.last_viewed_at,
                    counts.msg_count,
                    counts.msg_count_root,
                    counts.mention_count,
                    counts.mention_count_root,
                    counts.urgent_mention_count
                ],
            )?;
            let totals_changed = if let Some((totals, observed)) = counts.totals.zip(totals_order) {
                tx.execute(STORE_CHANNEL_TOTALS, params![load.channel, observed, totals.total_msg_count, totals.total_msg_count_root])?
            } else { 0 };
            if changed == 0 && totals_changed == 0 { return Ok(None); }
            // Either half can lose to a newer catalog or member observation.
            // Publish the committed pair even when just one half changed.
            tx.query_row(concat!("SELECT ", sidebar_channel_columns!(),
                ",CAST(member_order AS TEXT) AS member_stamp, CAST(total_order AS TEXT) AS total_stamp
                 FROM sidebar_channel JOIN channel_read_state USING(channel_id)
                 WHERE team_id=?1 AND channel_id=?2"), params![load.team,load.channel], |row| {
                    Ok(StoredChannelRead { member_order: row.get("member_stamp")?, total_order: row.get("total_stamp")?, channel: SidebarChannel::read_row(row)? })
                 }).map(Some)
        })
    }

    pub fn select_sidebar_channel(
        &mut self,
        team: &str,
        channel: &str,
    ) -> Result<Option<SidebarSelectionReceipt>, HistoryError> {
        if !is_mattermost_id(team) || !is_mattermost_id(channel) {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let previous = tx
                .query_row(PRIOR_SELECTION, [team, channel], |row| {
                    Ok(match row.get::<_, Option<String>>(0)? {
                        Some(channel_id) => SidebarSelectionDestination::Channel { channel_id },
                        None if row.get::<_, bool>(1)? => SidebarSelectionDestination::List,
                        None => SidebarSelectionDestination::Initial,
                    })
                })
                .optional()?;
            let Some(previous) = previous else {
                return Ok(None);
            };
            let version = tx.query_row(
                "UPDATE sidebar_team SET selected_channel = ?2, explicit_list = 0,
                    selection_version = lower(hex(randomblob(16))) WHERE team_id = ?1
                    RETURNING selection_version",
                [team, channel],
                |row| row.get(0),
            )?;
            Ok(Some(SidebarSelectionReceipt { version, previous }))
        })
    }

    pub fn replace_sidebar_selection(
        &mut self,
        team: &str,
        expected_version: &str,
        destination: &SidebarSelectionDestination,
        mode: SidebarSelectionMode,
    ) -> Result<bool, HistoryError> {
        let channel = match destination {
            SidebarSelectionDestination::Channel { channel_id } => Some(channel_id.as_str()),
            SidebarSelectionDestination::Initial | SidebarSelectionDestination::List => None,
        };
        if !is_mattermost_id(team)
            || channel.is_some_and(|id| !is_mattermost_id(id))
            || expected_version.len() != 32
            || !expected_version
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(HistoryError::InvalidDirectory);
        }
        self.write(|tx| {
            let list = matches!(destination, SidebarSelectionDestination::List);
            Ok(tx.execute(
                REPLACE_SELECTION,
                params![
                    team,
                    expected_version,
                    channel,
                    list,
                    matches!(mode, SidebarSelectionMode::RestorePrevious)
                ],
            )? == 1)
        })
    }
}

#[cfg(test)]
mod tests;
