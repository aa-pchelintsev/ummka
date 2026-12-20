import {
  type ApiResponse,
  type Configuration,
  type Draft,
  DraftsApi,
  type DraftUpsertRequest,
  ResponseError,
  SystemApi,
} from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import { readStringFields } from "./installation-profile.ts";
import { isMattermostId, isMattermostTime } from "./model-fields.ts";
import { mutationFailure } from "./mutation-error.ts";
import type { DraftLocation } from "./native-rest.ts";
import { readOwnPreferences } from "./navigation-data.ts";

type DraftContent = Omit<DraftUpsertRequest, "channelId" | "rootId">;

function address({ channelId, rootId }: DraftLocation) {
  if (
    !isMattermostId(channelId) ||
    (rootId !== undefined && !isMattermostId(rootId))
  )
    throw new TypeError("Invalid Mattermost draft location.");
  return { channelId, rootId };
}

function validFileIds(fileIds: unknown): fileIds is string[] {
  return Array.isArray(fileIds) && fileIds.every(isMattermostId);
}

function confirmedDraft(row: Draft, owner: string, target?: DraftLocation) {
  const { channelId, rootId, message, createAt, updateAt, deleteAt, fileIds } =
    row ?? {};
  if (
    row?.userId !== owner ||
    !isMattermostId(channelId) ||
    (rootId !== "" && !isMattermostId(rootId)) ||
    (target &&
      (channelId !== target.channelId || rootId !== (target.rootId ?? ""))) ||
    typeof message !== "string" ||
    !isMattermostTime(createAt, 1) ||
    !isMattermostTime(updateAt, 1) ||
    deleteAt !== 0 ||
    (fileIds !== undefined && !validFileIds(fileIds))
  )
    throw new TypeError("Invalid Mattermost synced draft.");
  return {
    ...row,
    userId: owner,
    channelId,
    rootId: rootId === "" ? null : rootId,
    message,
    createAt,
    updateAt,
    fileIds: fileIds ?? [],
  };
}

export type SyncedServerDraft = ReturnType<typeof confirmedDraft>;

async function confirmedListFailure(error: unknown) {
  if (!(error instanceof ResponseError)) throw error;
  const response = error.response;
  if (response.status !== 403 && response.status !== 501) throw error;
  const body = await response
    .clone()
    .json()
    .catch(() => null);
  if (body?.status_code === response.status) {
    if (
      response.status === 403 &&
      body.id === "api.context.permissions.app_error"
    ) {
      void response.body?.cancel().catch(() => {});
      return { kind: "forbidden" } as const;
    }
    if (
      response.status === 501 &&
      body.id === "api.drafts.disabled.app_error"
    ) {
      void response.body?.cancel().catch(() => {});
      return { kind: "disabled", scope: "installation" } as const;
    }
  }
  throw error;
}

async function value<T>(response: ApiResponse<T>, status: number) {
  if (response.raw.status !== status) {
    void response.raw.body?.cancel().catch(() => {});
    throw new TypeError("Unexpected Mattermost draft response status.");
  }
  return response.value();
}

export function accountSyncedDrafts(
  config: Configuration,
  userId: string,
  whileOpen: AccountRequest,
  socketId: () => Promise<string | null>,
) {
  const api = new DraftsApi(config);
  const system = new SystemApi(config);

  function duringAccount<T>(
    operation: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return whileOpen(async (active) => {
      try {
        active.throwIfAborted();
        return await operation(active);
      } finally {
        // The generated client wraps cancellations before response headers.
        active.throwIfAborted();
      }
    }, signal);
  }

  async function access(signal: AbortSignal, installation?: boolean) {
    signal.throwIfAborted();
    if (installation === undefined) {
      const { AllowSyncedDrafts } = await readStringFields(
        system.getClientConfigRaw({ format: "old" }, { signal }),
        ["AllowSyncedDrafts"],
      );
      signal.throwIfAborted();
      if (
        AllowSyncedDrafts !== undefined &&
        AllowSyncedDrafts !== "false" &&
        AllowSyncedDrafts !== "true"
      )
        throw new TypeError("Invalid Mattermost synced drafts flag.");
      installation = AllowSyncedDrafts === "true";
    }
    if (!installation)
      return { kind: "disabled", scope: "installation" } as const;

    const preferences = await readOwnPreferences(config, userId, { signal });
    signal.throwIfAborted();
    if (
      preferences.some(
        ({ category, name, value }) =>
          category === "advanced_settings" &&
          name === "sync_drafts" &&
          value === "false",
      )
    )
      return { kind: "disabled", scope: "user" } as const;
    return { kind: "enabled" } as const;
  }

  async function mutate<T>(
    active: AbortSignal,
    send: (connectionId: string | undefined) => Promise<T>,
  ) {
    const allowed = await access(active);
    if (allowed.kind === "disabled") return allowed;
    const connectionId = await socketId();
    active.throwIfAborted();
    if (connectionId !== null && !isMattermostId(connectionId))
      throw new TypeError("Invalid Mattermost draft connection ID.");
    try {
      return await send(connectionId ?? undefined);
    } catch (error) {
      active.throwIfAborted();
      return mutationFailure(error);
    }
  }

  function readList<T = never>(
    teamId: string,
    signal?: AbortSignal,
    listFailure?: (error: unknown) => Promise<T>,
    installation?: boolean,
  ) {
    return duringAccount(async (active) => {
      if (!isMattermostId(teamId))
        throw new TypeError("Invalid Mattermost draft team.");
      const allowed = await access(active, installation);
      if (allowed.kind === "disabled") return allowed;
      try {
        const rows = await value(
          await api.getDraftsRaw({ userId: "me", teamId }, { signal: active }),
          200,
        );
        const seen = new Set<string>();
        const drafts = (rows ?? []).map((row) => {
          const draft = confirmedDraft(row, userId);
          const key = [draft.channelId, draft.rootId].join("/");
          if (seen.has(key)) throw new TypeError("Duplicate Mattermost draft.");
          seen.add(key);
          return draft;
        });
        return { kind: "available", teamId, drafts } as const;
      } catch (error) {
        if (!listFailure) throw error;
        return listFailure(error);
      }
    }, signal);
  }

  return {
    readSyncedDrafts: (teamId: string, signal?: AbortSignal) =>
      readList(teamId, signal),
    readListForStorage: (
      teamId: string,
      signal?: AbortSignal,
      installation?: boolean,
    ) => readList(teamId, signal, confirmedListFailure, installation),
    upsertSyncedDraft(
      target: DraftLocation,
      content: DraftContent,
      signal?: AbortSignal,
    ) {
      return duringAccount(async (active) => {
        const location = address(target);
        const { message, createAt, fileIds } = content;
        if (
          typeof message !== "string" ||
          (createAt !== undefined && !isMattermostTime(createAt, 0)) ||
          (fileIds !== undefined && !validFileIds(fileIds))
        )
          throw new TypeError("Invalid Mattermost draft content.");
        return mutate(active, async (connectionId) => {
          const row = await value(
            await api.upsertDraftRaw(
              {
                draftUpsertRequest: { ...content, ...location },
                connectionId,
              },
              { signal: active },
            ),
            201,
          );
          if (row === null && message === "")
            return { kind: "absent" } as const;
          if (row === null || message === "")
            throw new TypeError("Invalid Mattermost draft upsert result.");
          return {
            kind: "saved",
            draft: confirmedDraft(row, userId, location),
          } as const;
        });
      }, signal);
    },
    deleteSyncedDraft(target: DraftLocation, signal?: AbortSignal) {
      return duringAccount(async (active) => {
        const { channelId, rootId } = address(target);
        return mutate(active, async (connectionId) => {
          const params = { userId: "me", channelId, connectionId };
          const options = { signal: active };
          const reply = rootId
            ? await api.deleteDraftForThreadRaw(
                { ...params, threadId: rootId },
                options,
              )
            : await api.deleteDraftRaw(params, options);
          if ((await value(reply, 200))?.status !== "OK")
            throw new TypeError("Invalid Mattermost draft delete result.");
          return { kind: "deleted" } as const;
        });
      }, signal);
    },
  };
}
