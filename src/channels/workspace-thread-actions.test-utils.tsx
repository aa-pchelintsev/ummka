import {
  type DraftFileOwner,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import { act, fireEvent, screen, within } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import type { Reaction } from "../../vendor/mattermost/index.js";
import * as buildPlatform from "../build-platform";
import { isAndroid } from "../build-platform.ts";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import type { OpenEventTarget } from "./use-account-post-observer.ts";
import { general, root, team, userId } from "./workspace-thread.test-utils.ts";

export function mockPointerHit(hit: () => Element) {
  const descriptor = Object.getOwnPropertyDescriptor(
    document,
    "elementFromPoint",
  );
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: hit,
  });
  onTestFinished(() => {
    if (descriptor)
      Object.defineProperty(document, "elementFromPoint", descriptor);
    else Reflect.deleteProperty(document, "elementFromPoint");
  });
}

export async function enterSearch() {
  const trigger = screen.getByRole("button", { name: "Search" });
  fireEvent.click(trigger);
  const dialog = within(await screen.findByRole("dialog"));
  fireEvent.change(dialog.getByRole("combobox"), {
    target: { value: "winter" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Search" }));
  return {
    trigger,
    panel: await screen.findByRole("complementary", { name: "Search results" }),
  };
}

export function liveWorkspace(
  collapsed = true,
  second = false,
  viewer?: string,
  options: { directoryPermissions?: string[]; rootMessage?: string } = {},
) {
  const slot: { current: OpenEventTarget | null } = { current: null };
  const deletedRoots = new Map<string, string>();
  const account = mount(collapsed, true, {
    eventSlot: slot,
    second,
    viewer,
    directoryPermissions: options.directoryPermissions,
    contents: options.rootMessage
      ? { message: options.rootMessage }
      : undefined,
    deletedRoots,
  });
  const target = () => {
    if (!slot.current) throw Error("No current channel event consumer");
    return slot.current;
  };
  return {
    account,
    target,
    async teamRead() {
      const current = target();
      await act(() =>
        current.apply(
          {
            kind: "ownReadChange",
            scope: "teamThreads",
            teamId: team.id,
            timestamp: null,
          },
          current.signal,
        ),
      );
    },
    async deliver(
      ...changes: Extract<
        Parameters<OpenEventTarget["apply"]>[0],
        { kind: "posts" }
      >["changes"]
    ) {
      const current = target();
      // The native event receiver commits the signed deletion before notifying a view.
      for (const change of changes)
        if (change.kind === "deleted" && change.rootId === null)
          deletedRoots.set(change.postId, change.channelId);
      await act(async () =>
        current.apply({ kind: "posts", changes }, current.signal),
      );
    },
    async openThread() {
      const row = (await screen.findByText(root.message)).closest("article");
      if (!row) throw Error("Missing original channel row");
      fireEvent.click(within(row).getByRole("button", { name: /Open thread/ }));
      const pane = await screen.findByRole("complementary", { name: "Thread" });
      await within(pane).findByRole("textbox", { name: "Reply in thread…" });
      return pane;
    },
  };
}

export function fixtureReaction(
  postId: string,
  emojiName: string,
  owner = userId,
): Reaction {
  return {
    postId,
    emojiName,
    userId: owner,
    channelId: general,
    createAt: 100,
    updateAt: 100,
    deleteAt: 0,
    remoteId: "",
  };
}

export function openReactionHint(badge: HTMLElement, input = "mouse") {
  const bounds = new DOMRect(100, 100, 24, 24);
  vi.spyOn(badge, "getClientRects").mockReturnValue(
    Object.assign([bounds], {
      item: (index: number) => (index === 0 ? bounds : null),
    }),
  );
  onTestFinished(observeTextTooltips(window));
  if (input === "keyboard") {
    document.documentElement.setAttribute("data-keyboard-navigation", "");
    onTestFinished(() =>
      document.documentElement.removeAttribute("data-keyboard-navigation"),
    );
    act(() => badge.focus());
  } else fireEvent.pointerOver(badge, { pointerType: "mouse" });
}

export const ownPostRights = ["edit_post", "delete_post"];

export async function invokeOwnAction(
  text: string,
  name: "Edit" | "Delete" | "Edit history",
  pane: Pick<typeof screen, "findByText"> = screen,
) {
  const row = (await pane.findByText(text)).closest("article");
  if (!row) throw Error("Missing published post");
  const opener = within(row).getByRole("button", { name: /Message actions/ });
  fireEvent.click(opener);
  const menu = await screen.findByRole("dialog", { name: "Message actions" });
  fireEvent.click(within(menu).getByRole("button", { name }));
  return opener;
}

export function mockNativeFilePicker() {
  const platform = vi
    .spyOn(buildPlatform, "targetPlatform", "get")
    .mockReturnValue(isAndroid ? "android" : "darwin");
  const picker = vi
    .spyOn(buildPlatform, "hasDocumentPicker", "get")
    .mockReturnValue(true);
  onTestFinished(() => {
    platform.mockRestore();
    picker.mockRestore();
  });
}

export function readyEditFiles(
  retainedFileIds: string[] = [],
  pickerResult?: Promise<void>,
) {
  const close = vi.fn(async () => {});
  const file = {
    id: "local-id",
    document: { name: "notes.txt", size: "16", mimeType: "text/plain" },
    upload: {
      kind: "ready",
      id: "a".repeat(26),
      name: "notes.txt",
      size: "16",
    },
  } as const;
  const openEdit = vi.fn<DraftFileOwner["openEdit"]>(async () => {
    let attached = false;
    let retained = [...retainedFileIds];
    return {
      choose: async () => {
        await pickerResult;
        attached = true;
        return [{ kind: "added" as const, file }];
      },
      read: async () => ({
        files: attached ? [file] : [],
        retainedFileIds: retained,
        channelDenial: null,
      }),
      startUpload: async () => file,
      remove: async (id) => {
        if (id === file.id) attached = false;
        retained = retained.filter((old) => old !== id);
      },
      confirmUploadPolicy: async () => true,
      close,
    };
  });
  return { openEdit, close };
}
