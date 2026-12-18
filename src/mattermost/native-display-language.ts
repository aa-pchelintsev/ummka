import { invoke } from "@tauri-apps/api/core";
import type {
  Configuration,
  PatchUserRequestLocaleEnum,
} from "../../vendor/mattermost/index.js";
import {
  patchAccountDisplayLanguage,
  readAccountDisplayLanguage,
} from "./account-display-language.ts";

export function nativeDisplayLanguage(
  config: Configuration,
  userId: string,
  rid: number,
  readWhileOpen: <T>(
    read: () => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
  runAccountRequest: <T>(
    run: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>,
) {
  type Observation = Awaited<ReturnType<typeof readAccountDisplayLanguage>>;
  let latest: { observed: Observation; request: number } | undefined;
  let requestNumber = 0;
  let writes = Promise.resolve();
  function remember(observed: Observation, request: number) {
    if (
      latest &&
      (latest.observed.profileUpdatedAt > observed.profileUpdatedAt ||
        (latest.observed.profileUpdatedAt === observed.profileUpdatedAt &&
          latest.request > request))
    )
      return latest;
    latest = { observed, request };
    return latest;
  }
  function cache(observed: Observation, request: number, signal: AbortSignal) {
    signal.throwIfAborted();
    const observation = remember(observed, request);
    const store = writes.then(async () => {
      signal.throwIfAborted();
      // Earlier requests can return the same millisecond timestamp as a save.
      if (observation.request !== request || latest !== observation) return;
      try {
        const saved = await readWhileOpen(
          () =>
            invoke<Observation>("store_account_display_language", {
              rid,
              ...observed,
            }),
          signal,
        );
        remember(saved, request);
      } catch (error) {
        signal.throwIfAborted();
        if (error !== "history_storage_unavailable") throw error;
        // The signed result can still be applied to this session.
      }
    });
    writes = store.then(
      () => {},
      () => {},
    );
    return store.then(() => (latest ?? observation).observed.locale);
  }

  return {
    readCachedAccountDisplayLanguage() {
      return readWhileOpen(async () => {
        const saved = await invoke<Observation | null>(
          "read_account_display_language",
          { rid },
        );
        return saved
          ? remember(saved, 0).observed.locale
          : (latest?.observed.locale ?? null);
      });
    },
    refreshAccountDisplayLanguage(signal?: AbortSignal) {
      const request = ++requestNumber;
      return runAccountRequest(async (active) => {
        const observed = await readAccountDisplayLanguage(
          config,
          userId,
          active,
        );
        return cache(observed, request, active);
      }, signal);
    },
    updateAccountDisplayLanguage(
      locale: PatchUserRequestLocaleEnum,
      signal?: AbortSignal,
    ) {
      const request = ++requestNumber;
      return runAccountRequest(async (active) => {
        const observed = await patchAccountDisplayLanguage(
          config,
          userId,
          locale,
          active,
        );
        await cache(observed, request, active);
        return observed.locale;
      }, signal);
    },
  };
}
