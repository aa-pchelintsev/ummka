import {
  type ChannelsApi,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure, readMutationRefusal } from "./mutation-error.ts";

type Address = { channelId: string; userId: string };
const missingMember = "app.channel.get_member.missing.app_error";
export type ChannelMemberAction =
  | { kind: "add"; postRootId?: string }
  | { kind: "remove" }
  | { kind: "role"; admin: boolean };

export async function confirmedChannelMembership(
  channels: ChannelsApi,
  { channelId, userId, postRootId }: Address & { postRootId?: string },
  adding: boolean,
  signal?: AbortSignal,
) {
  if (adding) {
    const reply = await channels.addChannelMemberRaw(
      {
        channelId,
        addChannelMemberRequest: { userId, postRootId },
      },
      { signal },
    );
    const member = await reply.value();
    return (
      reply.raw.status === 201 &&
      member?.channelId === channelId &&
      member.userId === userId
    );
  }
  const reply = await channels.removeUserFromChannelRaw(
    { channelId, userId },
    { signal },
  );
  const result = await reply.value();
  return reply.raw.status === 200 && result?.status === "OK";
}

async function readAddressedMember(
  channels: ChannelsApi,
  address: Address,
  signal?: AbortSignal,
) {
  const reply = await channels.getChannelMemberRaw(address, { signal });
  if (reply.raw.status !== 200) {
    await reply.raw.body?.cancel();
    throw TypeError("Mattermost did not confirm the requested channel member.");
  }
  const member = await reply.value();
  signal?.throwIfAborted();
  if (
    member?.channelId !== address.channelId ||
    member.userId !== address.userId
  ) {
    throw new TypeError("Mattermost returned a different channel member.");
  }
  return member;
}

export async function readChannelMemberState(
  channels: ChannelsApi,
  { channelId, userId }: Address,
  signal?: AbortSignal,
) {
  if (!isMattermostId(channelId) || !isMattermostId(userId))
    throw new TypeError("Invalid Mattermost channel member address.");
  signal?.throwIfAborted();
  try {
    const member = await readAddressedMember(
      channels,
      { channelId, userId },
      signal,
    );
    if (typeof member.schemeAdmin !== "boolean")
      throw TypeError("Mattermost did not confirm the channel member's role.");
    return { kind: "member", admin: member.schemeAdmin } as const;
  } catch (error) {
    if (error === signal?.reason || !(error instanceof ResponseError))
      throw error;
    if (signal?.aborted || error.response.status !== 404) {
      await releaseErrorBody(error);
      signal?.throwIfAborted();
      throw error;
    }
    const refusal = await readMutationRefusal(error.response);
    signal?.throwIfAborted();
    if (refusal?.code !== missingMember) throw error;
    return { kind: "absent" } as const;
  }
}

async function changeChannelAdmin(
  channels: ChannelsApi,
  address: Address,
  admin: boolean,
  signal?: AbortSignal,
) {
  const member = await readAddressedMember(channels, address, signal);
  if (member.schemeGuest !== false || member.schemeUser !== true)
    return "ineligible" as const;
  if (member.schemeAdmin === admin) return true;
  const reply = await channels.updateChannelMemberSchemeRolesRaw(
    {
      ...address,
      updateChannelMemberSchemeRolesRequest: {
        schemeUser: member.schemeUser,
        schemeAdmin: admin,
      },
    },
    { signal },
  );
  const status = await reply.value();
  signal?.throwIfAborted();
  return reply.raw.status === 200 && status?.status === "OK";
}

export async function changeChannelMember(
  channels: ChannelsApi,
  accountId: string,
  { channelId, userId }: Address,
  action: ChannelMemberAction,
  signal?: AbortSignal,
) {
  const postRootId = action.kind === "add" ? action.postRootId : undefined;
  if (
    !isMattermostId(accountId) ||
    !isMattermostId(channelId) ||
    !isMattermostId(userId) ||
    userId === accountId ||
    !(
      (action.kind === "add" &&
        (postRootId === undefined || isMattermostId(postRootId))) ||
      action.kind === "remove" ||
      (action.kind === "role" && typeof action.admin === "boolean")
    )
  ) {
    throw new TypeError("Invalid Mattermost channel member change.");
  }
  signal?.throwIfAborted();
  const address = { channelId, userId, postRootId };
  try {
    const applied =
      action.kind === "role"
        ? await changeChannelAdmin(channels, address, action.admin, signal)
        : await confirmedChannelMembership(
            channels,
            address,
            action.kind === "add",
            signal,
          );
    signal?.throwIfAborted();
    if (applied === "ineligible") return { kind: "ineligible" } as const;
    return applied
      ? ({ kind: "applied" } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal?.throwIfAborted();
    const failure = await mutationFailure(error);
    signal?.throwIfAborted();
    if (
      action.kind === "role" &&
      failure.kind === "refused" &&
      failure.refusal.status === 404 &&
      failure.refusal.code === missingMember
    )
      return { kind: "absent" } as const;
    return failure;
  }
}
