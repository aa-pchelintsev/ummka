import { invoke } from "@tauri-apps/api/core";
import type {
  accountSyncedDrafts,
  SyncedServerDraft,
} from "./account-synced-drafts.ts";
import type { DraftLocation } from "./native-rest.ts";
import { withSnapshotLoad } from "./snapshot-load.ts";

export type StoredSyncedDrafts =
  | { kind: "unloaded" | "forbidden" }
  | { kind: "disabled"; scope: "installation" | "user" }
  | { kind: "available"; drafts: SyncedServerDraft[] };

type ConfirmedDraftState = Exclude<StoredSyncedDrafts["kind"], "unloaded">;
type DraftRefresh = {
  installation?: boolean;
  published: (kind: ConfirmedDraftState) => void;
};

export function storedSyncedDrafts(
  rid: number,
  readList: ReturnType<typeof accountSyncedDrafts>["readListForStorage"],
  whileOpen: <T>(
    read: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  return {
    readStoredSyncedDrafts(teamId: string, address?: DraftLocation) {
      return whileOpen(() =>
        invoke<StoredSyncedDrafts>("read_stored_synced_drafts", {
          rid,
          teamId,
          address,
        }),
      );
    },
    refreshStoredSyncedDrafts(
      teamId: string,
      signal?: AbortSignal,
      observation?: DraftRefresh,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        const load = await invoke<number | null>("begin_server_draft_load", {
          rid,
          teamId,
        });
        if (load === null) return false;
        return withSnapshotLoad(
          active,
          "cancel_server_draft_load",
          { rid, load },
          async () => {
            const result = await readList(
              teamId,
              active,
              observation?.installation,
            );
            active.throwIfAborted();
            const publication =
              result.kind === "available"
                ? { kind: result.kind, drafts: result.drafts }
                : result;
            const applied = await invoke<boolean>("publish_server_drafts", {
              rid,
              load,
              publication,
            });
            active.throwIfAborted();
            if (applied) observation?.published(publication.kind);
            return applied;
          },
        );
      }, signal);
    },
  };
}
