use super::{
    AccountHistory, ChannelPostLoad, HistoryError, HistoryOwner, PostChange, PostEventWrite,
    attachments, channel_post_revoked, is_mattermost_id, reserve_observation,
};
use rusqlite::{TransactionBehavior, params};
use std::collections::{BTreeMap, HashMap};

pub(crate) struct ReactionSearch {
    owner: HistoryOwner,
    team: String,
    revisions: HashMap<String, i64>,
    order: i64,
    attachments: i64,
}

// A team search does not reveal the channels until after dispatch. Capture
// their deletion fences in one read and use the same order for every result.
const CHANNELS: &str = "SELECT s.channel_id,coalesce(d.revision,0)
    FROM sidebar_channel s JOIN joined_team t USING(team_id)
    LEFT JOIN history_channel_deletion d USING(channel_id)
    WHERE s.team_id=?1 AND s.delete_at=0 AND NOT EXISTS (
        SELECT 1 FROM channel_team_observation c WHERE c.channel_id=s.channel_id AND c.team_id<>?1
    )";

impl AccountHistory {
    pub(crate) fn begin_reaction_search(
        &mut self,
        team: String,
    ) -> Result<ReactionSearch, HistoryError> {
        if !is_mattermost_id(&team) {
            return Err(HistoryError::InvalidDirectory);
        }
        let owner = self.owner.clone();
        self.write(|tx| {
            let revisions = tx
                .prepare_cached(CHANNELS)?
                .query_map([&team], |row| Ok((row.get(0)?, row.get(1)?)))?
                .collect::<Result<_, _>>()?;
            Ok(ReactionSearch {
                owner,
                team,
                revisions,
                order: reserve_observation(tx)?,
                attachments: tx.query_row(attachments::LAST_OBSERVATION, [], |r| r.get(0))?,
            })
        })
    }

    pub(crate) fn store_reaction_search(
        &mut self,
        ticket: ReactionSearch,
        changes: Vec<PostChange>,
    ) -> Result<Option<BTreeMap<String, PostEventWrite>>, HistoryError> {
        if self.owner != ticket.owner {
            return Err(HistoryError::StaleOwner);
        }
        self.database
            .access(&self.owner, TransactionBehavior::Immediate, |tx| {
                ticket.commit(tx, changes)
            })
    }
}

impl ReactionSearch {
    fn commit(
        self,
        tx: &rusqlite::Transaction<'_>,
        changes: Vec<PostChange>,
    ) -> Result<Option<BTreeMap<String, PostEventWrite>>, HistoryError> {
        let mut by_channel: BTreeMap<String, Vec<PostChange>> = BTreeMap::new();
        if tx
            .prepare_cached(
                "SELECT 1 FROM permalink_team_departure WHERE team_id=?1 AND observation>=?2",
            )?
            .exists(params![self.team, self.order])?
        {
            return Ok(None);
        }
        let mut present = tx.prepare_cached("SELECT 1 FROM sidebar_channel s JOIN joined_team USING(team_id)
            WHERE s.team_id=?1 AND s.channel_id=?2 AND s.delete_at=0
            AND NOT EXISTS (SELECT 1 FROM channel_team_observation WHERE channel_id=?2 AND team_id<>?1)")?;
        let mut known =
            tx.prepare_cached("SELECT 1 FROM history_post WHERE id=?1 AND channel_id=?2")?;
        for change in changes {
            let PostChange::Save(post) = &change else {
                return Err(HistoryError::InvalidPost);
            };
            let channel = &post.channel_id;
            if post.user_id != self.owner.account.user_id()
                || !present.exists(params![self.team, channel])?
                || channel_post_revoked(tx, channel, &post.id, post.root_id.as_deref())?
                || (post.reactions.as_ref().is_some_and(Vec::is_empty)
                    && !known.exists(params![post.id, channel])?)
            {
                continue;
            }
            by_channel.entry(channel.clone()).or_default().push(change);
        }
        by_channel
            .into_iter()
            .map(|(channel_id, changes)| {
                let Some(&revision) = self.revisions.get(&channel_id) else {
                    // The channel entered the catalog after dispatch. Only a
                    // fresh search can reserve its deletion fence.
                    return Ok((channel_id, PostEventWrite::Superseded));
                };
                let load = ChannelPostLoad {
                    // This search commits only the account owner's posts.
                    registration: None,
                    owner: self.owner.clone(),
                    revision,
                    channel_id: channel_id.clone(),
                    observed_attachments: self.attachments,
                    observation_order: self.order,
                };
                Ok((channel_id, load.commit_events(tx, changes, vec![], &[])?))
            })
            .collect::<Result<_, _>>()
            .map(Some)
    }
}
