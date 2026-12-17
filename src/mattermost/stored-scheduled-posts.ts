import { invoke } from "@tauri-apps/api/core";
import type { ScheduledPost } from "../../vendor/mattermost/index.js";
import type { accountScheduledPosts } from "./account-scheduled-posts.ts";
import { withSnapshotLoad } from "./snapshot-load.ts";

type StoredSchedule = {
  team: ScheduledPost[] | null;
  directChannels: ScheduledPost[] | null;
};

export function storedScheduledPosts(
  rid: number,
  readList: ReturnType<typeof accountScheduledPosts>["readScheduledPosts"],
  whileOpen: <T>(
    operation: (signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  return {
    readStoredScheduledPosts(teamId: string) {
      return whileOpen(() =>
        invoke<StoredSchedule>("read_stored_scheduled_posts", { rid, teamId }),
      );
    },

    refreshStoredScheduledPosts(
      teamId: string,
      includeDirectChannels: boolean,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        const load = await invoke<number>("begin_schedule_load", {
          rid,
          teamId,
          includeDirectChannels,
        });
        return withSnapshotLoad(
          active,
          "cancel_schedule_load",
          { rid, load },
          async () => {
            const snapshot = await readList(
              teamId,
              includeDirectChannels,
              active,
            );
            active.throwIfAborted();
            return invoke<boolean>("publish_schedule", {
              rid,
              load,
              snapshot,
            });
          },
        );
      }, signal);
    },
  };
}
