import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { ComposerFiles } from "./composer-file-workspace.ts";

export type WorkingDraftFiles = Pick<
  ComposerFiles,
  "readWorkingDrafts" | "readWorkingDraft" | "adoptWorkingServerDraft"
>;
export type WorkingDraftRow = Awaited<
  ReturnType<WorkingDraftFiles["readWorkingDrafts"]>
>["drafts"][number];
type Detail = Awaited<ReturnType<WorkingDraftFiles["readWorkingDraft"]>>;
type Source = "local" | "server";
export type WorkingDraftSelection =
  | {
      kind: "ready";
      teamId: string;
      address: DraftLocation;
      personalChannel?: Detail["personalChannel"];
      signal: AbortSignal;
    }
  | {
      kind: "choice" | "changed";
      detail: Detail;
      select(source: Source): Promise<WorkingDraftSelection>;
    }
  | { kind: "missing" | "unavailable" | "cancelled" | "failed" };

export function hasDraftContent(message: string, fileCount: number) {
  return fileCount > 0 || message.trim().length > 0;
}

export async function prepareWorkingDraftSelection({
  files,
  teamId,
  row,
  signal,
  serverEnabled,
  failure,
}: {
  files: WorkingDraftFiles;
  teamId: string;
  row: WorkingDraftRow;
  signal: AbortSignal;
  serverEnabled: () => boolean;
  failure: (error: unknown) => WorkingDraftSelection;
}): Promise<WorkingDraftSelection> {
  const address = {
    channelId: row.channelId,
    ...(row.rootId !== null && { rootId: row.rootId }),
  };

  async function read() {
    signal.throwIfAborted();
    const detail = await files.readWorkingDraft(address, signal);
    signal.throwIfAborted();
    const { draft } = detail;
    const copy = draft?.serverDraft;
    const enabled = serverEnabled() || detail.server.kind !== "available";
    if (
      enabled &&
      (!copy || hasDraftContent(copy.message, copy.fileIds.length))
    )
      return detail;
    // Exact storage retains empty server rows. They have no selectable content.
    return {
      ...detail,
      server: enabled
        ? detail.server
        : { kind: "disabled", scope: "installation" },
      draft: draft && {
        ...draft,
        origin: draft.origin === "server" ? "empty" : draft.origin,
        serverDraft: null,
        serverVersion: null,
        serverAdoption: null,
        serverComparison: enabled ? draft.serverComparison : null,
      },
    } satisfies Detail;
  }

  const ready = (exact: Detail): WorkingDraftSelection =>
    signal.aborted
      ? { kind: "cancelled" }
      : {
          kind: "ready",
          teamId,
          address,
          ...(exact.personalChannel && {
            personalChannel: exact.personalChannel,
          }),
          signal,
        };
  const failed = (error: unknown): WorkingDraftSelection =>
    signal.aborted ? { kind: "cancelled" } : failure(error);

  async function takeServer(shown: Detail): Promise<WorkingDraftSelection> {
    try {
      signal.throwIfAborted();
      if (serverEnabled()) {
        const result = await files.adoptWorkingServerDraft(
          address,
          shown,
          signal,
        );
        signal.throwIfAborted();
        if (result.kind === "adopted") return ready(shown);
      }
      return offer("changed", await read());
    } catch (error) {
      return failed(error);
    }
  }

  function offer(
    kind: "choice" | "changed",
    detail: Detail,
  ): WorkingDraftSelection {
    if (signal.aborted) return { kind: "cancelled" };
    let used = false;
    return {
      kind,
      detail,
      async select(source) {
        if (used || signal.aborted) return { kind: "cancelled" };
        const { draft } = detail;
        if (!draft || detail.server.kind === "forbidden")
          return { kind: "unavailable" };
        if (source === "server") {
          if (draft.serverAdoption?.kind !== "ready")
            return { kind: "unavailable" };
          used = true;
          return takeServer(detail);
        }
        if (draft.origin !== "local") return { kind: "unavailable" };
        used = true;
        try {
          const current = await read();
          return current.draft?.origin === "local" &&
            current.server.kind !== "forbidden"
            ? ready(current)
            : offer("changed", current);
        } catch (error) {
          return failed(error);
        }
      },
    };
  }

  try {
    const detail = await read();
    signal.throwIfAborted();
    const { draft } = detail;
    if (!draft || detail.server.kind === "forbidden")
      return { kind: "unavailable" };
    if (draft.origin === "local") {
      if (draft.serverDraft) return offer("choice", detail);
      return row.serverAlternative ? offer("changed", detail) : ready(detail);
    }
    if (draft.serverDraft) {
      const listedVersion =
        row.origin === "local"
          ? undefined
          : (row.serverVersion ?? row.serverAlternative?.serverVersion);
      if (listedVersion !== draft.serverVersion)
        return offer("changed", detail);
      return draft.serverAdoption?.kind === "ready"
        ? takeServer(detail)
        : offer("choice", detail);
    }
    return detail.server.kind === "unloaded"
      ? { kind: "unavailable" }
      : { kind: "missing" };
  } catch (error) {
    return failed(error);
  }
}
