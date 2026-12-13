import {
  type Channel,
  type ChannelMember,
  ChannelsApi,
  type Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { rethrowWithoutBody } from "./account-directory-error.ts";
import type { accountFollowedThreads } from "./account-followed-threads.ts";
import { directPartnerId } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";
import { loadAccountDirectory, loadTeamDirectory } from "./navigation-data.ts";
import { channelUnreadCounts } from "./sidebar-rows.ts";
import { projectChannelTotals, projectMemberCounts } from "./team-sidebar.ts";
import { loadVisibleProfiles } from "./visible-profiles.ts";
import {
  effectiveWorkspacePreferences,
  sidebarPreferences,
} from "./workspace-preferences.ts";
import { loadWorkspaceConfiguration } from "./workspace-server.ts";

type Row = { channel: Channel; membership: ChannelMember };
type Threads = ReturnType<typeof accountFollowedThreads>;
export type DesktopUnread = { mentions: number; unread: boolean };

export function desktopTotals(accounts: Iterable<DesktopUnread>) {
  let mentions = 0;
  let unread = false;
  for (const account of accounts) {
    mentions += account.mentions;
    unread ||= account.unread;
  }
  return { mentions, unread };
}
export function dockLabel(accounts: Iterable<DesktopUnread>) {
  const { mentions, unread } = desktopTotals(accounts);
  return mentions ? String(mentions) : unread ? "•" : undefined;
}

export function desktopChannelUnread(
  rows: Iterable<Row>,
  userId: string,
  activePeers: ReadonlySet<string>,
  collapsed: boolean,
) {
  let mentions = 0;
  let unread = false;
  for (const { channel, membership } of rows) {
    if (
      channel.deleteAt !== 0 ||
      membership.notifyProps?.markUnread === "mention"
    )
      continue;
    if (
      channel.type === "D" &&
      !activePeers.has(directPartnerId(channel.name ?? "", userId) ?? "")
    )
      continue;
    const counts = channelUnreadCounts(
      {
        ...projectChannelTotals(channel),
        ...projectMemberCounts(membership),
        muted: false,
      },
      collapsed,
    );
    mentions += counts.mentions;
    unread ||= counts.unread;
  }
  return { mentions, unread };
}

// All maps belong to one login. A full snapshot replaces them after reconnect.
// Between snapshots a receipt refreshes only the affected channels.
export function accountDesktopUnread(
  config: Configuration,
  userId: string,
  threads: Threads,
) {
  const api = new ChannelsApi(config);
  let snapshot:
    | {
        rows: Map<string, Row>;
        teams: string[];
        collapsed: boolean;
        peers: Set<string>;
        thread: DesktopUnread;
      }
    | undefined;
  async function loadPolicy(signal: AbortSignal) {
    const [directory, { server, desktopPresentation: presentation }] =
      await Promise.all([
        loadAccountDirectory(config, userId, signal).catch(rethrowWithoutBody),
        loadWorkspaceConfiguration(config, signal).catch(rethrowWithoutBody),
      ]);
    const { collapsedThreads: collapsed, nameFormat } =
      effectiveWorkspacePreferences(
        sidebarPreferences(userId, directory.preferences),
        server,
      );
    const teams = directory.teams.map(({ team }) => team.id);
    return {
      teams,
      collapsed,
      nameFormat,
      names: new Map(directory.teams.map(({ team }) => [team.id, team.name])),
      statuses: server.userStatusesEnabled,
      presentation,
      allowGroups: Boolean(
        server.mentions?.customGroups || server.mentions?.ldapGroups,
      ),
    };
  }
  let currentPolicy: ReturnType<typeof loadPolicy> | undefined;
  function policy(signal: AbortSignal) {
    if (!currentPolicy) {
      const reading = loadPolicy(signal).catch((error) => {
        if (currentPolicy === reading) currentPolicy = undefined;
        throw error;
      });
      currentPolicy = reading;
    }
    return currentPolicy;
  }
  async function threadCounts(
    teams: string[],
    collapsed: boolean,
    signal: AbortSignal,
  ) {
    const result = { mentions: 0, unread: false };
    if (collapsed) {
      const totals = await Promise.all(
        teams.map((id, i) =>
          threads
            .readFollowedThreadTotals(id, signal, i > 0)
            .catch(rethrowWithoutBody),
        ),
      );
      for (const item of totals) {
        result.mentions += item.totalUnreadMentions;
        result.unread ||= item.totalUnreadThreads > 0;
      }
    }
    return result;
  }
  async function activePeers(rows: Iterable<Row>, signal: AbortSignal) {
    const ids = Array.from(rows).flatMap(({ channel }) =>
      channel.type === "D"
        ? (directPartnerId(channel.name ?? "", userId) ?? [])
        : [],
    );
    const profiles = await loadVisibleProfiles(
      config,
      { ids, usernames: [] },
      signal,
    );
    return new Set(profiles.filter((p) => p.deleteAt === 0).map((p) => p.id));
  }
  async function readRow(
    channelId: string,
    signal: AbortSignal,
  ): Promise<Row | null> {
    try {
      const [channel, membership] = await Promise.all([
        api.getChannel({ channelId }, { signal }).catch(rethrowWithoutBody),
        api
          .getChannelMember({ channelId, userId: "me" }, { signal })
          .catch(rethrowWithoutBody),
      ]);
      if (
        channel.id !== channelId ||
        membership.channelId !== channelId ||
        membership.userId !== userId
      )
        throw new TypeError("Invalid unread channel owner");
      return { channel, membership };
    } catch (error) {
      if (
        error instanceof ResponseError &&
        [403, 404].includes(error.response.status)
      )
        return null;
      throw error;
    }
  }
  const read = async (
    changes: {
      channels: readonly string[];
      threads: boolean;
      peers?: boolean;
    } | null,
    signal: AbortSignal,
  ) => {
    if (!changes) currentPolicy = undefined;
    if (!snapshot || !changes) {
      const { teams, collapsed } = await policy(signal);
      const [directories, thread] = await Promise.all([
        Promise.all(
          teams.map((id) =>
            loadTeamDirectory(config, userId, id, signal).catch(
              rethrowWithoutBody,
            ),
          ),
        ),
        threadCounts(teams, collapsed, signal),
      ]);
      const rows = new Map<string, Row>();
      for (const team of directories) {
        for (const row of team.channels)
          if (isMattermostId(row.channel.id)) rows.set(row.channel.id, row);
      }
      const peers = await activePeers(rows.values(), signal);
      signal.throwIfAborted();
      snapshot = {
        rows,
        peers,
        teams,
        collapsed,
        thread,
      };
    } else {
      const { teams, collapsed } = snapshot;
      const [updates, thread] = await Promise.all([
        Promise.all(
          changes.channels.map(async (id) => ({
            id,
            row: await readRow(id, signal),
          })),
        ),
        changes.threads
          ? threadCounts(teams, collapsed, signal)
          : snapshot.thread,
      ]);
      const direct = updates.flatMap(({ row }) =>
        row?.channel.type === "D" ? [row] : [],
      );
      const rows = new Map(snapshot.rows);
      for (const { id, row } of updates) {
        if (row) rows.set(id, row);
        else rows.delete(id);
      }
      const peers = await activePeers(
        changes.peers ? rows.values() : direct,
        signal,
      );
      signal.throwIfAborted();
      if (changes.peers) snapshot.peers = peers;
      else {
        for (const { channel } of direct) {
          const id = directPartnerId(channel.name ?? "", userId);
          if (id && !peers.has(id)) snapshot.peers.delete(id);
        }
        for (const id of peers) snapshot.peers.add(id);
      }
      snapshot.rows = rows;
      snapshot.thread = thread;
    }
    const result = desktopChannelUnread(
      snapshot.rows.values(),
      userId,
      snapshot.peers,
      snapshot.collapsed,
    );
    return {
      ...(changes === null && {
        views: Object.fromEntries(
          [...snapshot.rows]
            .filter(([, row]) => row.channel.deleteAt === 0)
            .map(([id, row]) => [id, row.membership.lastViewedAt ?? 0]),
        ),
      }),
      collapsed: snapshot.collapsed,
      mentions: result.mentions + snapshot.thread.mentions,
      unread: result.unread || snapshot.thread.unread,
    };
  };
  return {
    read,
    async threadMode(signal: AbortSignal) {
      return (await policy(signal)).collapsed;
    },
    invalidatePolicy() {
      currentPolicy = undefined;
    },
    async context(channelId: string, signal: AbortSignal) {
      let current = policy(signal);
      const [initial, row] = await Promise.all([
        current,
        readRow(channelId, signal),
      ]);
      if (row?.channel.deleteAt !== 0) return null;
      let settings = initial;
      while (current !== currentPolicy) {
        signal.throwIfAborted();
        current = policy(signal);
        settings = await current;
      }
      const teamId = row.channel.teamId || settings.teams[0];
      const team = settings.names.get(teamId);
      if (!team) return null;
      return {
        ...row,
        team,
        teamId,
        collapsed: settings.collapsed,
        nameFormat: settings.nameFormat,
        allowGroups: settings.allowGroups,
        statuses: settings.statuses,
        siteName: settings.presentation?.siteName ?? "",
        allowPostUsernameOverride:
          settings.presentation?.allowPostUsernameOverride === true,
      };
    },
  };
}
