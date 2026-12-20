import {
  type ApiResponse,
  type Configuration,
  type CreateScheduledPostRequest,
  type ScheduledPost,
  ScheduledPostApi,
  type UpdateScheduledPostRequest,
} from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";
import type { ServerPolicy } from "./workspace-preferences.ts";

type RecurrenceChange = { kind: "weekly"; timeZone: string } | { kind: "stop" };

export function weeklyScheduleUnavailableReason(
  policy: ServerPolicy | null,
  { hasFiles, type }: { hasFiles: boolean; type?: string },
) {
  if (policy?.scheduledPostsEnabled !== true) return "schedulingUnavailable";
  if (policy.recurringScheduledPostsEnabled !== true)
    return "recurrenceDisabled";
  if (hasFiles) return "files";
  if (type === "burn_on_read") return "burnOnRead";
  return null;
}

function validRoot(value: unknown): boolean {
  return value === "" || isMattermostId(value);
}

function validateContent(post: CreateScheduledPostRequest) {
  if (
    !isMattermostId(post.channelId) ||
    !validRoot(post.rootId ?? "") ||
    !isMattermostTime(post.scheduledAt, 1) ||
    typeof post.message !== "string" ||
    (post.fileIds !== undefined &&
      (!Array.isArray(post.fileIds) || !post.fileIds.every(isMattermostId)))
  )
    throw new TypeError("Invalid Mattermost scheduled post content.");
}

async function expectStatus<T>(response: ApiResponse<T>, status: number) {
  if (response.raw.status !== status) {
    void response.raw.body?.cancel().catch(() => {});
    throw new TypeError(
      "Unexpected Mattermost scheduled post response status.",
    );
  }
  return response.value();
}

export function accountScheduledPosts(
  config: Configuration,
  userId: string,
  whileOpen: AccountRequest,
  socketId: () => Promise<string | null>,
  readPolicy: (signal: AbortSignal) => Promise<ServerPolicy | null>,
) {
  const api = new ScheduledPostApi(config);

  async function checkWeekly(
    post: CreateScheduledPostRequest,
    signal: AbortSignal,
  ) {
    // An omitted repeat_type keeps the stored interval and timezone on a reschedule.
    if (post.repeatType !== "weekly") return;
    signal.throwIfAborted();
    const reason = weeklyScheduleUnavailableReason(await readPolicy(signal), {
      hasFiles: Boolean(post.fileIds?.length),
      type: post.type,
    });
    signal.throwIfAborted();
    if (reason) return { kind: "recurrenceUnavailable", reason } as const;
    if (typeof post.repeatTimezone !== "string" || !post.repeatTimezone.trim())
      throw new TypeError("Missing Mattermost recurring schedule timezone.");
  }

  function confirmed(
    row: ScheduledPost,
    target?: { channelId: string; rootId?: string },
    id?: string,
  ) {
    if (
      row?.userId !== userId ||
      !isMattermostId(row.id) ||
      !isMattermostId(row.channelId) ||
      !validRoot(row.rootId) ||
      typeof row.message !== "string" ||
      !isMattermostTime(row.createAt, 1) ||
      !isMattermostTime(row.scheduledAt, 1) ||
      (target &&
        (row.channelId !== target.channelId ||
          row.rootId !== (target.rootId ?? ""))) ||
      (id && row.id !== id)
    )
      throw new TypeError("Invalid Mattermost scheduled post receipt.");
    return row;
  }

  async function mutate(
    active: AbortSignal,
    send: (
      connectionId: string | undefined,
    ) => Promise<ApiResponse<ScheduledPost>>,
    target?: { channelId: string; rootId?: string },
    id?: string,
  ) {
    active.throwIfAborted();
    const connectionId = await socketId();
    active.throwIfAborted();
    if (connectionId !== null && !isMattermostId(connectionId))
      throw new TypeError("Invalid Mattermost connection ID.");
    try {
      const post = await expectStatus(
        await send(connectionId ?? undefined),
        201,
      );
      return { kind: "confirmed", post: confirmed(post, target, id) } as const;
    } catch (error) {
      return await mutationFailure(error);
    } finally {
      // The generated transport can wrap an abort before response headers.
      active.throwIfAborted();
    }
  }

  return {
    readScheduledPosts(
      teamId: string,
      includeDirectChannels: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          typeof includeDirectChannels !== "boolean"
        )
          throw new TypeError("Invalid Mattermost scheduled post scope.");
        try {
          const groups = await expectStatus(
            await api.getUserScheduledPostsRaw(
              { teamId, includeDirectChannels },
              { signal: active },
            ),
            200,
          );
          const team = Object.hasOwn(groups, teamId) && groups[teamId];
          const direct =
            Object.hasOwn(groups, "directChannels") && groups.directChannels;
          if (
            !Array.isArray(team) ||
            (includeDirectChannels && !Array.isArray(direct))
          )
            throw new TypeError("Invalid Mattermost scheduled post groups.");
          for (const row of team) confirmed(row);
          if (includeDirectChannels && Array.isArray(direct)) {
            for (const row of direct) confirmed(row);
            return { team, directChannels: direct };
          }
          return { team };
        } finally {
          active.throwIfAborted();
        }
      }, signal);
    },

    createScheduledPost(
      { id, ...content }: CreateScheduledPostRequest,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        validateContent(content);
        if (id !== undefined && !isMattermostId(id))
          throw new TypeError("Invalid Mattermost scheduled post ID.");
        const unavailable = await checkWeekly(content, active);
        if (unavailable) return unavailable;
        return mutate(
          active,
          (connectionId) =>
            api.createScheduledPostRaw(
              { createScheduledPostRequest: { id, ...content }, connectionId },
              { signal: active },
            ),
          content,
          id,
        );
      }, signal);
    },

    updateScheduledPost(
      {
        repeatType: _storedInterval,
        repeatTimezone: _storedTimeZone,
        ...content
      }: UpdateScheduledPostRequest,
      {
        recurrence,
        signal,
      }: { recurrence?: RecurrenceChange; signal?: AbortSignal } = {},
    ) {
      // With no explicit recurrence change, let Mattermost preserve its current series.
      const post = !recurrence
        ? content
        : recurrence.kind === "weekly"
          ? {
              ...content,
              repeatType: "weekly",
              repeatTimezone: recurrence.timeZone,
            }
          : { ...content, repeatType: "", repeatTimezone: "" };
      return whileOpen(async (active) => {
        validateContent(post);
        if (
          post.userId !== userId ||
          !isMattermostId(post.id) ||
          !isMattermostTime(post.createAt, 1)
        )
          throw new TypeError("Invalid Mattermost scheduled post identity.");
        const unavailable = await checkWeekly(post, active);
        if (unavailable) return unavailable;
        return mutate(
          active,
          (connectionId) =>
            api.updateScheduledPostRaw(
              {
                scheduledPostId: post.id,
                updateScheduledPostRequest: post,
                connectionId,
              },
              { signal: active },
            ),
          post,
          post.id,
        );
      }, signal);
    },

    deleteScheduledPost(scheduledPostId: string, signal?: AbortSignal) {
      return whileOpen((active) => {
        if (!isMattermostId(scheduledPostId))
          throw new TypeError("Invalid Mattermost scheduled post ID.");
        return mutate(
          active,
          (connectionId) =>
            api.deleteScheduledPostRaw(
              { scheduledPostId, connectionId },
              { signal: active },
            ),
          undefined,
          scheduledPostId,
        );
      }, signal);
    },
  };
}
