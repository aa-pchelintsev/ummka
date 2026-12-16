import {
  type Channel,
  type ChannelsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { channelIdentity, membershipGoverned } from "./channel-identity.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";

export interface DirectoryPageQuery {
  teamId: string;
  kind: "public" | "archived";
  page: number;
}

const pageSize = 50;

export async function readChannelDirectoryPage(
  channels: Pick<
    ChannelsApi,
    "getPublicChannelsForTeam" | "getDeletedChannelsForTeam"
  >,
  { teamId, kind, page }: DirectoryPageQuery,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (!isMattermostId(teamId) || (kind !== "public" && kind !== "archived"))
    throw new TypeError("Invalid Mattermost channel directory scope.");
  if (
    !Number.isSafeInteger(page) ||
    page < 0 ||
    !Number.isSafeInteger(page * pageSize)
  )
    throw new RangeError("Invalid Mattermost channel directory page.");
  const request = { teamId, page, perPage: pageSize };
  const rows =
    kind === "public"
      ? await channels.getPublicChannelsForTeam(request, { signal })
      : await channels.getDeletedChannelsForTeam(request, { signal });
  signal?.throwIfAborted();
  const items = directoryItems(rows, teamId, kind);
  return { items, hasMore: items.length === pageSize };
}

export async function searchChannelDirectory(
  channels: Pick<ChannelsApi, "autocompleteChannelsForTeam">,
  teamId: string,
  name: string,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (
    !isMattermostId(teamId) ||
    typeof name !== "string" ||
    (name !== "" && !name.trim())
  )
    throw new TypeError("Invalid Mattermost channel directory search.");
  const rows = await channels.autocompleteChannelsForTeam(
    { teamId, name: name.trim() },
    { signal },
  );
  signal?.throwIfAborted();
  return directoryItems(rows, teamId, "search");
}

export async function searchGuestInviteChannels(
  channels: Pick<ChannelsApi, "searchChannels">,
  teamId: string,
  name: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId) || typeof name !== "string")
    throw new TypeError("Invalid Mattermost guest channel search.");
  const rows = await channels.searchChannels(
    { teamId, searchChannelsRequest: { term: name.trim() } },
    { signal },
  );
  signal.throwIfAborted();
  return directoryItems(rows, teamId, "search", 100).flatMap((row, index) =>
    row.kind === "O" && row.deleteAt === 0
      ? [{ ...row, membershipGoverned: membershipGoverned(rows[index]) }]
      : [],
  );
}

export async function readGuestInviteChannelPolicies(
  channels: Pick<ChannelsApi, "getChannelsForTeamForUser">,
  teamId: string,
  signal: AbortSignal,
): Promise<ReadonlyMap<string, boolean>> {
  signal.throwIfAborted();
  if (!isMattermostId(teamId))
    throw new TypeError("Invalid Mattermost guest channel scope.");
  const rows = await channels.getChannelsForTeamForUser(
    { teamId, userId: "me", includeDeleted: false },
    { signal },
  );
  signal.throwIfAborted();
  if (!Array.isArray(rows))
    throw new TypeError("Invalid Mattermost guest channel list.");
  const policies = new Map<string, boolean>();
  for (const row of rows) {
    if (row?.type === "D" || row?.type === "G") continue;
    if (
      !isMattermostId(row?.id) ||
      policies.has(row.id) ||
      row.teamId !== teamId ||
      (row.type !== "O" && row.type !== "P") ||
      row.deleteAt !== 0
    )
      throw new TypeError("Invalid Mattermost guest channel entry.");
    policies.set(row.id, membershipGoverned(row));
  }
  return policies;
}

export async function readGuestInvitePublicChannelEligibility(
  channels: Pick<ChannelsApi, "getChannelRaw">,
  teamId: string,
  channelId: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!isMattermostId(teamId) || !isMattermostId(channelId))
    throw new TypeError("Invalid Mattermost guest channel scope.");
  try {
    const reply = await channels.getChannelRaw({ channelId }, { signal });
    if (reply.raw.status !== 200) {
      await reply.raw.body?.cancel();
      throw new TypeError("Incomplete Mattermost guest channel response.");
    }
    const row = await reply.value();
    signal.throwIfAborted();
    const identity = channelIdentity(row);
    if (identity.id !== channelId)
      throw new TypeError("Invalid Mattermost guest channel identity.");
    return (
      identity.teamId === teamId &&
      identity.kind === "O" &&
      identity.deleteAt === 0 &&
      !membershipGoverned(row)
    );
  } catch (error) {
    if (
      !(error instanceof ResponseError) ||
      error === signal.reason ||
      (error.response.status !== 403 && error.response.status !== 404)
    )
      throw error;
    await releaseErrorBody(error);
    signal.throwIfAborted();
    return false;
  }
}

function directoryItems(
  rows: Channel[],
  teamId: string,
  kind: DirectoryPageQuery["kind"] | "search",
  limit = pageSize,
) {
  if (!Array.isArray(rows) || rows.length > limit)
    throw new TypeError("Invalid Mattermost channel directory page.");

  const seen = new Set<string>();
  return rows.map((channel) => {
    if (
      !isMattermostId(channel?.id) ||
      seen.has(channel.id) ||
      channel.teamId !== teamId ||
      (channel.type !== "O" && channel.type !== "P") ||
      !isMattermostTime(channel.deleteAt, 0) ||
      (kind === "public" && (channel.type !== "O" || channel.deleteAt !== 0)) ||
      (kind === "archived" && channel.deleteAt === 0) ||
      typeof channel.name !== "string" ||
      !channel.name ||
      typeof channel.displayName !== "string" ||
      !channel.displayName ||
      (channel.header != null && typeof channel.header !== "string") ||
      (channel.purpose != null && typeof channel.purpose !== "string")
    )
      throw new TypeError("Invalid Mattermost channel directory entry.");
    seen.add(channel.id);
    return {
      id: channel.id,
      kind: channel.type,
      name: channel.name,
      displayName: channel.displayName,
      ...(channel.header ? { header: channel.header } : {}),
      purpose: channel.purpose ?? "",
      deleteAt: channel.deleteAt,
    };
  });
}
