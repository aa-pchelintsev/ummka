import { invoke } from "@tauri-apps/api/core";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import {
  effectiveWorkspacePreferences,
  type SavedWorkspaceSettings,
} from "../../src/mattermost/workspace-preferences.ts";
import type {
  AccountEventRoute,
  ChannelTypingPolicy,
} from "../../src/mattermost/workspace-server.ts";
import { checkWindowEvents } from "./channel-events.ts";
import { fixtureStep } from "./fixture-step.ts";
import { withVisibleTestWindow } from "./visible-window.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
type Observe = (step: string, name: string) => Promise<void>;

async function rejected(action: Promise<unknown>, expected: string) {
  try {
    await action;
  } catch (error) {
    if (error === expected) return;
    throw error;
  }
  throw Error("server policy ticket was accepted unexpectedly");
}

async function checkTypingRefresh(
  account: Account,
  userId: string,
  observe: Observe,
) {
  const disabled = "false/1375/9223372036854775807";
  const enabled = "true/1000/1";
  const received: Array<string | null> = [];
  const callCount = () => received.length;
  function receive(
    route: AccountEventRoute,
    typing: ChannelTypingPolicy | null,
  ) {
    if (route !== "sameInstallation")
      throw Error("incorrect signed event route");
    received.push(
      typing && `${typing.enabled}/${typing.intervalMs}/${typing.maxMembers}`,
    );
  }
  const refresh = (signal?: AbortSignal) =>
    account.refreshWorkspaceServerPolicy(signal, receive);
  for (const [guest, policy, username, icon] of [
    [undefined, disabled, true, undefined],
    [false, null, undefined, true],
    [true, enabled, undefined, undefined],
  ] as const) {
    const calls = callCount();
    if (
      !(await refresh()) ||
      callCount() !== calls + 1 ||
      received.at(-1) !== policy
    )
      throw Error("incorrect signed typing policy");
    const { server } = await account.readWorkspaceSettings();
    if (
      server?.allowPostUsernameOverride !== username ||
      server?.allowPostIconOverride !== icon
    )
      throw Error("wrong saved webhook settings after signed policy refresh");
    if (
      server?.delayChannelAutocomplete !== (guest === false ? undefined : true)
    )
      throw Error(
        "wrong channel autocomplete delay after signed policy refresh",
      );
    if (
      !server ||
      server.hideGuestTags !== guest ||
      Object.hasOwn(server, "hideGuestTags") !== (guest !== undefined)
    )
      throw Error("wrong saved guest-tag policy");
  }
  try {
    await refresh();
    throw Error("malformed guest-tag setting was published");
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
  }
  const retained = (await account.readWorkspaceSettings()).server;
  if (retained?.hideGuestTags !== true || retained.nameFormat !== "full_name")
    throw Error("malformed guest-tag setting changed the confirmed policy");
  if (!(await refresh()) || callCount() !== 4 || received.at(-1) !== disabled)
    throw Error("last accepted policy did not survive malformed configuration");

  const stop = new AbortController();
  const cancelled = rejected(refresh(stop.signal), "cancelled typing refresh");
  await observe("received", "typing-cancel");
  stop.abort("cancelled typing refresh");
  await cancelled;
  await observe("closed", "typing-cancel");
  if (callCount() !== 4) throw Error("cancelled typing policy was published");

  const stale = refresh();
  await observe("received", "typing-stale");
  if (!(await refresh()) || received.at(-1) !== null)
    throw Error("lost configuration kept the previous typing policy");
  await observe("release-typing-stale", "typing-stale");
  if ((await stale) || callCount() !== 5)
    throw Error("stale typing policy was published");

  const old = await openAccountRestConnection(account.basePath, userId);
  const closing = old.refreshWorkspaceServerPolicy(undefined, receive).then(
    () => true,
    () => false,
  );
  await observe("received", "typing-retired");
  await old.close();
  await observe("closed", "typing-retired");
  if ((await closing) || callCount() !== 5)
    throw Error("closed account published its pending typing policy");
}

export async function checkWorkspaceSettings(
  account: Account,
  other: Account,
  userId: string,
  observe: Observe,
) {
  const local = await account.readWorkspaceSettings();
  if (
    local.preferences?.limit !== 18 ||
    local.preferences.nameFormat !== "nickname_full_name" ||
    local.server !== null
  )
    throw Error("team refresh did not publish its preferences independently");
  const begin = () =>
    invoke<number>("begin_workspace_policy_load", { rid: account.rid });
  const old = await begin(),
    active = await begin();
  async function publish(rid: number, load: number, server: unknown, url = "") {
    return invoke<AccountEventRoute | null>("store_workspace_policy", {
      rid,
      load,
      server,
      eventAddress: { url, securePort: "443" },
    });
  }
  const current = {
    collapsedThreads: "disabled",
    nameFormat: "username",
    lockNameFormat: false,
    separateUnreads: false,
  };
  if (await publish(account.rid, old, { ...current, hideGuestTags: true }))
    throw Error("late server policy accepted");
  await rejected(publish(other.rid, active, current), "unknown_directory_load");
  await rejected(
    publish(account.rid, active, { ...current, private: "not a policy field" }),
    "invalid_directory",
  );
  await rejected(
    publish(account.rid, active, current),
    "unknown_directory_load",
  );
  if (
    (await publish(
      account.rid,
      await begin(),
      current,
      "wss://elsewhere.example.test",
    )) !== "unsupported"
  )
    throw Error("separate WebSocket host was accepted");
  await rejected(
    publish(account.rid, await begin(), { ...current, hideGuestTags: null }),
    "invalid_directory",
  );
  await fixtureStep("signed-typing-configuration", () =>
    checkTypingRefresh(account, userId, observe),
  );
  if ((await other.readWorkspaceSettings()).server !== null)
    throw Error("server policy leaked to another account");
  const saved = await account.readWorkspaceSettings();
  if (!saved.server || !saved.preferences)
    throw Error("missing confirmed settings");
  const effective = effectiveWorkspacePreferences(
    saved.preferences,
    saved.server,
  );
  if (
    effective.nameFormat !== "full_name" ||
    !effective.collapsedThreads ||
    Object.hasOwn(saved.server, "eventAddress") ||
    Object.hasOwn(saved.server, "eventRoute") ||
    Object.hasOwn(saved.server, "typing") ||
    Object.hasOwn(saved.server, "syncedDraftsAllowed") ||
    saved.syncedDraftsAllowed !== false ||
    Object.hasOwn(saved.server, "EnableUserTypingMessages") ||
    Object.hasOwn(saved.server, "TimeBetweenUserTypingUpdatesMilliseconds") ||
    Object.hasOwn(saved.server, "MaxNotificationsPerChannel") ||
    saved.server.dmRecipientScope !== "team" ||
    saved.server.userStatusesEnabled !== false ||
    saved.server.hideGuestTags !== false ||
    effective.limit !== 18 ||
    effective.viewTimes["c".repeat(26)] !== 310 ||
    Object.hasOwn(effective.viewTimes, "historical-channel-key")
  )
    throw Error("server license and personal settings did not combine");
  const stored = await invoke<SavedWorkspaceSettings>(
    "read_workspace_settings",
    { rid: account.rid },
  );
  if (
    !stored.server ||
    Object.hasOwn(stored.server, "delayChannelAutocomplete")
  )
    throw Error(
      "The live autocomplete threshold was written to the offline policy",
    );
  const persistedPolicy = stored.server;
  await withVisibleTestWindow(() =>
    checkWindowEvents(
      account,
      other,
      async (allowed) => {
        const route = await publish(
          account.rid,
          await begin(),
          persistedPolicy,
          allowed ? "" : "wss://elsewhere.example.test",
        );
        if (route !== (allowed ? "sameInstallation" : "unsupported"))
          throw Error("event activity did not follow the accepted route");
      },
      () => observe("window-history-held", ""),
    ),
  );
}
