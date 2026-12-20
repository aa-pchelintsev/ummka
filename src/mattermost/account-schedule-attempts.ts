import { invoke } from "@tauri-apps/api/core";
import type { ScheduledPost } from "../../vendor/mattermost/index.js";
import type { PublicationFields } from "./account-delivery.ts";
import type { RecentSchedulePreference } from "./account-recent-schedule.ts";
import type { AccountRequest } from "./account-request.ts";
import type { accountScheduledPosts } from "./account-scheduled-posts.ts";
import type { ComposerDraft, DraftLocation } from "./native-rest.ts";

type AttemptLocation = DraftLocation & { teamId: string };

export type ScheduleAttempt = {
  id: string;
  teamId: string;
  channelId: string;
  rootId: string | null;
  includeDirectChannels: boolean;
  scheduledAt: number;
  manualSelectedAt: number | null;
  checkedMissing: boolean;
};

type Reservation =
  | ({
      kind: "ready";
      attempt: ScheduleAttempt;
      reservation: number;
      message: string;
      fileIds: string[];
    } & PublicationFields)
  | { kind: "existing"; attempt: ScheduleAttempt }
  | { kind: "changed" };

type Confirmation =
  | {
      kind: "confirmed";
      draft: ComposerDraft | null;
      recentManualChoice: RecentSchedulePreference | null;
    }
  | { kind: "changed" };

type Verification = {
  attempt: ScheduleAttempt;
  mayRecordMissing: boolean;
};

type RestSchedule = Pick<
  ReturnType<typeof accountScheduledPosts>,
  "createScheduledPost" | "readScheduledPosts"
>;

type ScheduleDraftRequest = {
  location: AttemptLocation;
  revision: string | null;
  selected: readonly string[];
  scheduledAt: number;
  manualSelectedAt?: number;
  weeklyTimeZone?: string;
  replaceMissingId?: string;
};

function target({ channelId, rootId }: AttemptLocation) {
  return { channelId, rootId: rootId ?? null };
}

export function accountScheduleAttempts(
  rid: number,
  userId: string,
  scheduled: RestSchedule,
  whileOpen: AccountRequest,
  draftChanged: () => void,
) {
  function readAttempt(location: AttemptLocation) {
    return invoke<ScheduleAttempt | null>("read_schedule_attempt", {
      rid,
      teamId: location.teamId,
      address: target(location),
    });
  }

  async function confirm(workspace: number, post: ScheduledPost) {
    const { id, userId, channelId, rootId } = post;
    const confirmation = await invoke<Confirmation>(
      "confirm_schedule_attempt",
      { rid, workspace, receipt: { id, userId, channelId, rootId } },
    );
    if (confirmation.kind === "changed") return confirmation;
    if (confirmation.draft) draftChanged();
    return { ...confirmation, post };
  }

  return {
    readScheduleAttempt(location: AttemptLocation, signal?: AbortSignal) {
      return whileOpen(() => readAttempt(location), signal);
    },

    attach(workspace: number) {
      return {
        scheduleDraft(
          {
            location,
            revision,
            selected,
            scheduledAt,
            manualSelectedAt,
            weeklyTimeZone,
            replaceMissingId,
          }: ScheduleDraftRequest,
          signal?: AbortSignal,
        ) {
          return whileOpen(async (active) => {
            active.throwIfAborted();
            if (weeklyTimeZone !== undefined && !weeklyTimeZone.trim())
              throw new TypeError(
                "Missing Mattermost recurring schedule timezone.",
              );
            const reserved = await invoke<Reservation>(
              "reserve_schedule_attempt",
              {
                rid,
                workspace,
                request: {
                  teamId: location.teamId,
                  address: target(location),
                  expectedRevision: revision,
                  scheduledAt,
                  manualSelectedAt,
                  selected,
                  replaceMissingId,
                },
              },
            );
            if (reserved.kind !== "ready") {
              active.throwIfAborted();
              return reserved;
            }
            const { attempt, reservation, message, fileIds, props, priority } =
              reserved;
            try {
              active.throwIfAborted();
              const result = await scheduled.createScheduledPost(
                {
                  id: attempt.id,
                  channelId: attempt.channelId,
                  rootId: attempt.rootId ?? "",
                  scheduledAt: attempt.scheduledAt,
                  message,
                  fileIds,
                  props,
                  priority,
                  ...(weeklyTimeZone !== undefined && {
                    repeatType: "weekly",
                    repeatTimezone: weeklyTimeZone,
                  }),
                },
                active,
              );
              if (result.kind === "confirmed")
                return await confirm(workspace, result.post);
              if (
                result.kind === "refused" ||
                result.kind === "recurrenceUnavailable"
              ) {
                await invoke<void>("refuse_schedule_attempt", {
                  rid,
                  id: attempt.id,
                });
                return result;
              }
              return { ...result, attempt };
            } finally {
              await invoke<void>("release_schedule_dispatch", {
                rid,
                reservation,
              });
            }
          }, signal);
        },

        verifyScheduleAttempt(
          location: AttemptLocation,
          expectedId: string,
          signal?: AbortSignal,
        ) {
          return whileOpen(async (active) => {
            active.throwIfAborted();
            const address = target(location);
            const check = await invoke<Verification | null>(
              "begin_schedule_verification",
              {
                rid,
                teamId: location.teamId,
                address,
                id: expectedId,
              },
            );
            active.throwIfAborted();
            if (!check) return { kind: "changed" } as const;
            const { attempt, mayRecordMissing } = check;
            const groups = await scheduled.readScheduledPosts(
              attempt.includeDirectChannels ? location.teamId : attempt.teamId,
              attempt.includeDirectChannels,
              active,
            );
            active.throwIfAborted();
            const rows = attempt.includeDirectChannels
              ? groups.directChannels
              : groups.team;
            const post = rows?.find(
              (row) =>
                row.id === attempt.id &&
                row.userId === userId &&
                row.channelId === attempt.channelId &&
                row.rootId === (attempt.rootId ?? ""),
            );
            if (post) return confirm(workspace, post);
            const missing = await invoke<ScheduleAttempt | null>(
              "record_schedule_attempt_missing",
              {
                rid,
                teamId: location.teamId,
                address,
                id: expectedId,
                mayRecordMissing,
              },
            );
            return missing
              ? { kind: "unconfirmed" as const, attempt: missing }
              : { kind: "changed" as const };
          }, signal);
        },
      };
    },
  };
}
