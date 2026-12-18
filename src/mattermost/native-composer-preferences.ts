import { invoke } from "@tauri-apps/api/core";
import {
  type Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import { updateEmojiTonePreference } from "./account-emoji-tone.ts";
import {
  type FormattingBarContext,
  updateFormattingBarPreference,
} from "./account-formatting-bar.ts";
import {
  isRecentSchedulePreference,
  type RecentSchedulePreference,
  updateRecentSchedulePreference,
} from "./account-recent-schedule.ts";
import { readOwnPreferences } from "./navigation-data.ts";
import { refreshNavigation } from "./navigation-refresh.ts";
import {
  ComposerPreferenceBusyError,
  type ComposerPreferenceChange,
  projectComposerPreferences,
  type SavedComposerPreferences,
} from "./saved-composer-preferences.ts";
import type { StandardEmojiTone } from "./standard-emoji-picker.ts";

type AccountRequest = <T>(
  run: (active: AbortSignal) => Promise<T>,
  signal?: AbortSignal,
) => Promise<T>;

export function nativeComposerPreferences({
  config,
  userId,
  rid,
  readWhileOpen,
  withAccountLifetime,
  runMutation,
}: {
  config: Configuration;
  userId: string;
  rid: number;
  readWhileOpen: <T>(
    read: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  withAccountLifetime: AccountRequest;
  runMutation: AccountRequest;
}) {
  type RecentScheduleLease = {
    reservation: number;
    choice: RecentSchedulePreference;
    action: "write" | "check" | "readBeforeWrite";
  };
  type PreferenceChange =
    | ComposerPreferenceChange
    | { kind: "recoverRecentSchedule" };
  const reserveComposerPreference = (change: PreferenceChange) =>
    invoke<number | RecentScheduleLease | "superseded" | null>(
      "begin_composer_preference_write",
      { rid, change },
    );
  const releaseComposerPreference = (reservation: number) =>
    invoke<void>("end_composer_preference_write", { rid, reservation });
  function withComposerPreferenceWrite<T>(
    change: ComposerPreferenceChange,
    run: (
      lease: number | RecentScheduleLease,
      signal: AbortSignal,
    ) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return runMutation(reserveAndRun, signal);

    async function reserveAndRun(active: AbortSignal) {
      active.throwIfAborted();
      const lease = await reserveComposerPreference(change);
      const reservation =
        typeof lease === "number"
          ? lease
          : lease && typeof lease === "object"
            ? lease.reservation
            : undefined;
      try {
        active.throwIfAborted();
        if (lease === null) throw new ComposerPreferenceBusyError();
        if (lease === "superseded") return lease;
        return await run(lease, active);
      } finally {
        if (reservation !== undefined)
          await releaseComposerPreference(reservation);
      }
    }
  }

  async function writeComposerPreference(
    change: ComposerPreferenceChange,
    write: (signal: AbortSignal) => Promise<"confirmed">,
    signal?: AbortSignal,
  ) {
    return withComposerPreferenceWrite(
      change,
      async (lease, active) => {
        if (typeof lease !== "number")
          throw new TypeError("Unexpected composer preference lease");
        const confirmed = await readWhileOpen(() => write(active), active);
        active.throwIfAborted();
        await readWhileOpen(() =>
          invoke<void>("store_composer_preference", {
            rid,
            reservation: lease,
          }),
        );
        return confirmed;
      },
      signal,
    );
  }

  async function readComposerPreferences(active: AbortSignal) {
    return projectComposerPreferences(
      await readOwnPreferences(config, userId, { signal: active }),
    );
  }

  function refreshPreferenceCatalog(
    active: AbortSignal,
    reserve?: () => Promise<number | undefined>,
    observe?: (preference: RecentSchedulePreference | null) => void,
  ) {
    return refreshNavigation(
      active,
      () => invoke<number>("begin_composer_preferences_read", { rid }),
      async () => {
        const recoveryCheck = await reserve?.();
        const preferences = await readComposerPreferences(active);
        observe?.(preferences.recentSchedule);
        return {
          preferences,
          ...(recoveryCheck !== undefined && { recoveryCheck }),
        };
      },
      (load, data) =>
        invoke<SavedComposerPreferences>("store_composer_preferences_read", {
          rid,
          load,
          ...data,
        }),
      (load) => invoke<void>("cancel_composer_preferences_read", { rid, load }),
    );
  }
  // These optional requests cannot change an already accepted result.
  function discardScheduleError(error: unknown, active: AbortSignal) {
    if (error instanceof ResponseError && error !== active.reason)
      return releaseErrorBody(error);
  }
  async function writeRecentSchedule(
    reservation: number,
    choice: RecentSchedulePreference,
    active: AbortSignal,
  ) {
    const outcome = await readWhileOpen(
      () =>
        updateRecentSchedulePreference(
          config,
          userId,
          choice,
          active,
          reservation,
        ),
      active,
    );
    if (outcome !== "confirmed") return outcome;
    const settled = await readWhileOpen(
      () => invoke<boolean>("store_composer_preference", { rid, reservation }),
      active,
    );
    if (!settled) {
      // Resolve an overlapping observation with a read after the ACK, without recovery.
      await refreshPreferenceCatalog(active).catch((error: unknown) =>
        discardScheduleError(error, active),
      );
      active.throwIfAborted();
    }
    return outcome;
  }

  function synchronizeRecentSchedule(
    wanted: RecentSchedulePreference,
    signal?: AbortSignal,
  ) {
    return withComposerPreferenceWrite(
      { kind: "recentSchedule", choice: wanted },
      async (lease, active) => {
        if (typeof lease === "number" || lease.action === "readBeforeWrite")
          throw new TypeError("Unexpected recent schedule lease");
        const { reservation, choice, action } = lease;
        if (action === "write")
          return writeRecentSchedule(reservation, choice, active);
        const preferences = await readWhileOpen(
          () => readComposerPreferences(active),
          active,
        );
        const published = await readWhileOpen(
          () =>
            invoke<boolean>("store_composer_preference", {
              rid,
              reservation,
              observed: preferences.recentSchedule,
            }),
          active,
        );
        const observed = published ? preferences.recentSchedule : undefined;
        if (
          observed?.updatedAt === wanted.updatedAt &&
          observed?.scheduledAt === wanted.scheduledAt
        )
          return "confirmed";
        const superseded =
          choice.updatedAt > wanted.updatedAt ||
          (choice.updatedAt === wanted.updatedAt &&
            choice.scheduledAt !== wanted.scheduledAt) ||
          Boolean(observed && observed.updatedAt > choice.updatedAt);
        return superseded ? "superseded" : "unconfirmed";
      },
      signal,
    );
  }
  async function finishRecentScheduleRecovery(
    { reservation, choice, action }: RecentScheduleLease,
    observed: RecentSchedulePreference | null | undefined,
    active: AbortSignal,
  ) {
    let sending = false;
    try {
      if (action !== "readBeforeWrite" || observed === undefined) return;
      active.throwIfAborted();
      const authorized = await readWhileOpen(
        () =>
          invoke<boolean>("store_composer_preference", {
            rid,
            reservation,
            authorizeRecovery: true,
            observed,
          }),
        active,
      );
      if (!authorized) return;
      sending = true;
      void writeRecentSchedule(reservation, choice, active)
        .catch((error: unknown) => discardScheduleError(error, active))
        .finally(() => releaseComposerPreference(reservation))
        .catch(() => undefined);
    } finally {
      if (!sending) await releaseComposerPreference(reservation);
    }
  }
  async function refreshWithRecentScheduleRecovery<T>(
    active: AbortSignal,
    refresh: (
      reserve: () => Promise<number | undefined>,
      observe: (preference: RecentSchedulePreference | null) => void,
    ) => Promise<T>,
    accepted: (result: T) => boolean,
  ) {
    let lease: RecentScheduleLease | undefined;
    let observed: RecentSchedulePreference | null | undefined;
    let published = false;
    try {
      const result = await refresh(
        async () => {
          // Reserve before the signed GET so other local writers cannot race the read.
          const reserved = await reserveComposerPreference({
            kind: "recoverRecentSchedule",
          }).catch(() => null);
          if (reserved && typeof reserved === "object") lease = reserved;
          active.throwIfAborted();
          return lease?.action === "check" ? lease.reservation : undefined;
        },
        (preference) => {
          observed = preference;
        },
      );
      published = accepted(result);
      return result;
    } finally {
      // The catalog read has its own outcome, even when the optional PUT fails.
      if (lease)
        await finishRecentScheduleRecovery(
          lease,
          published ? observed : undefined,
          active,
        ).catch(() => undefined);
    }
  }

  return {
    refreshWithRecentScheduleRecovery,
    api: {
      refreshComposerPreferences(signal?: AbortSignal) {
        return withAccountLifetime(
          (active) =>
            refreshWithRecentScheduleRecovery(
              active,
              (reserve, observe) =>
                refreshPreferenceCatalog(active, reserve, observe),
              () => true,
            ),
          signal,
        );
      },
      readSavedComposerPreferences() {
        return readWhileOpen(() =>
          invoke<SavedComposerPreferences>("read_composer_preferences", {
            rid,
          }),
        );
      },
      updateFormattingBarPreference(
        context: FormattingBarContext,
        hidden: boolean,
        signal?: AbortSignal,
      ) {
        return writeComposerPreference(
          { kind: "formattingBar", context, hidden },
          (active) =>
            updateFormattingBarPreference(
              config,
              userId,
              context,
              hidden,
              active,
            ),
          signal,
        );
      },
      updateEmojiTonePreference(tone: StandardEmojiTone, signal?: AbortSignal) {
        return writeComposerPreference(
          { kind: "emojiTone", tone },
          (active) => updateEmojiTonePreference(config, userId, tone, active),
          signal,
        );
      },
      // The scheduling caller opts in after a confirmed, manual selection.
      async rememberRecentManualSchedule(
        choice: RecentSchedulePreference,
        signal?: AbortSignal,
      ) {
        signal?.throwIfAborted();
        if (!isRecentSchedulePreference(choice))
          throw new TypeError("Invalid Mattermost recent schedule preference.");
        return synchronizeRecentSchedule(choice, signal);
      },
    },
  };
}
