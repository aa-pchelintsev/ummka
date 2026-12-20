import type {
  ApiResponse,
  Channel,
  ChannelsApi,
  CreateChannelRequest,
  PatchChannelRequest,
} from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import { isMattermostId } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";

type ChannelKind = "O" | "P";
type ChannelDraft = Omit<CreateChannelRequest, "teamId" | "type"> & {
  type: ChannelKind;
};
type TeamChannelTarget = { teamId: string; channelId: string };
type ChannelArchiveAction = "archive" | "restore";

function checkTarget(teamId: string, channelId: string) {
  if (!isMattermostId(teamId) || !isMattermostId(channelId))
    throw TypeError("Invalid Mattermost team or channel ID.");
}

function changes({ name, displayName, header, purpose }: PatchChannelRequest) {
  const patch = { name, displayName, header, purpose };
  if (
    Object.values(patch).some(
      (value) => value !== undefined && typeof value !== "string",
    )
  )
    throw TypeError("Invalid Mattermost channel properties.");
  return patch;
}

function activeTeamChannel(
  channel: Channel | undefined | null,
  teamId: string,
): channel is Channel & { id: string } {
  return (
    !!channel &&
    isMattermostId(channel.id) &&
    channel.teamId === teamId &&
    channel.deleteAt === 0 &&
    (channel.type === "O" || channel.type === "P")
  );
}

async function confirmChannelChange<T>(
  request: () => Promise<ApiResponse<T>>,
  status: number,
  confirmation: (value: T) => string | undefined,
  signal: AbortSignal,
) {
  try {
    const reply = await request();
    if (reply.raw.status !== status) {
      await reply.raw.body?.cancel();
      return { kind: "unconfirmed" } as const;
    }
    const value = await reply.value();
    signal.throwIfAborted();
    const channelId = confirmation(value);
    return channelId
      ? ({ kind: "applied", channelId } as const)
      : ({ kind: "unconfirmed" } as const);
  } catch (error) {
    signal.throwIfAborted();
    return mutationFailure(error);
  }
}

export function accountTeamChannelChanges(
  api: ChannelsApi,
  whileOpen: AccountRequest,
) {
  return {
    createTeamChannel(
      teamId: string,
      draft: ChannelDraft,
      signal?: AbortSignal,
    ) {
      return whileOpen((active) => {
        active.throwIfAborted();
        const { type, name, displayName, header, purpose } = draft;
        if (
          !isMattermostId(teamId) ||
          (type !== "O" && type !== "P") ||
          typeof name !== "string" ||
          typeof displayName !== "string"
        )
          throw TypeError("Invalid Mattermost channel creation.");
        const fields = changes({ header, purpose });
        return confirmChannelChange(
          () =>
            api.createChannelRaw(
              {
                createChannelRequest: {
                  teamId,
                  type,
                  name,
                  displayName,
                  header: fields.header,
                  purpose: fields.purpose,
                },
              },
              { signal: active },
            ),
          201,
          (channel) =>
            activeTeamChannel(channel, teamId) && channel.type === type
              ? channel.id
              : undefined,
          active,
        );
      }, signal);
    },
    patchTeamChannel(
      target: TeamChannelTarget,
      patch: PatchChannelRequest,
      signal?: AbortSignal,
    ) {
      return whileOpen((active) => {
        active.throwIfAborted();
        const { teamId, channelId } = target;
        checkTarget(teamId, channelId);
        const fields = changes(patch);
        if (Object.values(fields).every((value) => value === undefined))
          throw TypeError("Missing Mattermost channel properties.");
        return confirmChannelChange(
          () =>
            api.patchChannelRaw(
              { channelId, patchChannelRequest: fields },
              { signal: active },
            ),
          200,
          (channel) =>
            channel?.id === channelId && channel.teamId === teamId
              ? channelId
              : undefined,
          active,
        );
      }, signal);
    },
    changeTeamChannelArchive(
      target: TeamChannelTarget,
      action: ChannelArchiveAction,
      signal?: AbortSignal,
    ) {
      return whileOpen((active) => {
        active.throwIfAborted();
        const { teamId, channelId } = target;
        checkTarget(teamId, channelId);
        if (action === "archive") {
          return confirmChannelChange(
            () => api.deleteChannelRaw({ channelId }, { signal: active }),
            200,
            (reply) => (reply?.status === "OK" ? channelId : undefined),
            active,
          );
        }
        if (action !== "restore")
          throw TypeError("Invalid Mattermost channel archive action.");
        return confirmChannelChange(
          () => api.restoreChannelRaw({ channelId }, { signal: active }),
          200,
          (channel) =>
            activeTeamChannel(channel, teamId) && channel.id === channelId
              ? channelId
              : undefined,
          active,
        );
      }, signal);
    },
  };
}
