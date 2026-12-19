import {
  androidBack,
  handleEscape,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Install the native mocks before importing Tauri.

import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { isAndroid, usesMacOSOverlay } from "../build-platform.ts";
import { reply, root, team } from "./workspace-thread.test-utils.ts";
import {
  enterSearch,
  ownPostRights,
} from "./workspace-thread-actions.test-utils.tsx";

test("one return at a time preserves search, thread and channel, including each draft", async () => {
  const { readSearchTimezone, unmount } = mount(true);
  const channelDraft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(channelDraft, { target: { value: "Unsent channel text" } });
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  fireEvent.click(opener);
  const before = await screen.findByRole("complementary", { name: "Thread" });
  const replyDraft = await within(before).findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(replyDraft, { target: { value: "Unsent thread reply" } });
  const { trigger, panel } = await enterSearch();
  await within(panel).findByText("Found in search");
  const activeBack = androidBack;
  if (process.env.TAURI_ENV_PLATFORM === "android")
    expect(activeBack).toBeTypeOf("function");
  fireEvent.keyDown(trigger, { key: "Escape", isComposing: true });
  trigger.addEventListener("keydown", (event) => event.preventDefault(), {
    once: true,
  });
  fireEvent.keyDown(trigger, { key: "Escape" });
  expect(panel.isConnected).toBe(true);
  const step = () => (activeBack ? act(() => activeBack()) : handleEscape());
  const editQuery = within(panel).getByRole("button", {
    name: /Edit.*winter/i,
  });
  fireEvent.click(editQuery);
  const form = within(await screen.findByRole("dialog"));
  fireEvent.change(form.getByRole("combobox"), {
    target: { value: "unsubmitted" },
  });
  expect(androidBack).toBe(activeBack);
  step();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Search results" })).toBe(
    panel,
  );
  expect(readSearchTimezone).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(editQuery);
  step();
  const restored = await screen.findByRole("complementary", { name: "Thread" });
  expect(
    (
      await within(restored).findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Unsent thread reply");
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Back to results, winter/i }),
  );
  step();
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(channelDraft.value).toBe("Unsent channel text");
  fireEvent.click(opener);
  expect(
    (
      await screen.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      })
    ).value,
  ).toBe("Unsent thread reply");
  unmount();
  if (activeBack) {
    mount(true);
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const next = await screen.findByRole("complementary", { name: "Thread" });
    act(() => activeBack());
    expect(next.isConnected).toBe(true);
    expect(androidBack).not.toBe(activeBack);
  }
});

test("canceling a pending search edit and the account dialog leaves the channel search results intact", async () => {
  const { readSearchTimezone } = mount(true);
  await screen.findByRole("textbox", { name: "Message #General…" });
  const { panel } = await enterSearch();
  const step = () =>
    androidBack ? act(() => androidBack?.()) : handleEscape();
  await within(panel).findByText("Found in search");
  fireEvent.click(screen.getByRole("button", { name: /account/i }));
  await screen.findByRole("dialog");
  step();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("complementary", { name: "Search results" })).toBe(
    panel,
  );
  fireEvent.click(within(panel).getByRole("button", { name: /Edit.*winter/i }));
  const form = within(await screen.findByRole("dialog"));
  let finish!: (tz: string) => void;
  readSearchTimezone.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.change(form.getByRole("combobox"), {
    target: { value: "pending" },
  });
  fireEvent.click(form.getByRole("button", { name: "Search" }));
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  step();
  await act(async () => finish("UTC"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(within(panel).getByText("winter")).toBeTruthy();
  step();
  expect(panel.isConnected).toBe(false);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Back to results, winter/i }),
  );
  expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull();
});

test("the wide workspace owns Back only while its thread is open", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(1180);
  const listen = vi.mocked(onBackButtonPress);
  listen.mockClear();
  mount(true);
  const opener = await screen.findByRole("button", {
    name: /Open thread, 1 reply/,
  });
  expect(listen).not.toHaveBeenCalled();
  fireEvent.click(opener);
  const pane = await screen.findByRole("complementary", { name: "Thread" });

  if (process.env.TAURI_ENV_PLATFORM === "android") {
    expect(listen).toHaveBeenCalledOnce();
    const [press] = listen.mock.calls[0];
    const subscription = await listen.mock.results[0].value;
    await act(() => press({ canGoBack: false }));
    await waitFor(() => expect(subscription.unregister).toHaveBeenCalledOnce());

    // A queued event from the old listener must not affect the reopened thread.
    fireEvent.click(opener);
    const reopened = await screen.findByRole("complementary", {
      name: "Thread",
    });
    expect(listen).toHaveBeenCalledTimes(2);
    await act(() => press({ canGoBack: false }));
    expect(reopened.isConnected).toBe(true);
    fireEvent.click(
      within(reopened).getByRole("button", { name: "Close thread" }),
    );
  } else {
    expect(listen).not.toHaveBeenCalled();
    fireEvent.keyDown(pane, { key: "Escape" });
  }
  await waitFor(() =>
    expect(screen.queryByRole("complementary", { name: "Thread" })).toBeNull(),
  );
  expect(document.activeElement).toBe(opener);
});

test("global search returns to the same directory filter before leaving the catalog", async () => {
  mount(true);
  const draft = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #General…",
  });
  fireEvent.change(draft, { target: { value: "My pending message" } });
  fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const field = await screen.findByRole<HTMLInputElement>("searchbox", {
    name: "Find a channel",
  });
  fireEvent.change(field, { target: { value: "Des" } });
  field.focus();
  fireEvent.keyDown(field, {
    code: "KeyF",
    key: "F",
    shiftKey: true,
    metaKey: usesMacOSOverlay,
    ctrlKey: !usesMacOSOverlay,
  });
  const global = await screen.findByRole<HTMLInputElement>("combobox", {
    name: "Search messages",
  });
  expect(global.value).toBe("");
  fireEvent.keyDown(global, { key: "Escape" });
  expect(document.activeElement).toBe(field);
  const search = screen.getByRole("button", { name: "Search" });
  fireEvent.click(search);
  const form = await screen.findByRole("dialog");
  fireEvent(form, new Event("cancel", { cancelable: true }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("searchbox", { name: "Find a channel" })).toBe(field);
  const { panel } = await enterSearch();
  await within(panel).findByText("Found in search");
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(panel.isConnected).toBe(false));
  expect(screen.getByRole("searchbox", { name: "Find a channel" })).toBe(field);
  expect(field.value).toBe("Des");
  expect(
    screen.getByRole("button", { name: "Design, Public channel" }),
  ).toBeTruthy();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.getByRole("textbox", { name: "Message #General…" })).toBe(
    draft,
  );
  expect(draft.value).toBe("My pending message");
});

test("clearing a folded query preserves an independent addressed message and its saved return", async () => {
  const account = mount(true);
  await screen.findByText(root.message);
  const { panel } = await enterSearch();
  fireEvent.click(
    within(panel).getByRole("button", { name: "Collapse results" }),
  );
  account.setPosition({
    request: {
      kind: "focus",
      requestId: 1,
      rid: account.rid,
      teamId: team.id,
      post: { ...reply, messageSource: null },
    },
    membership: "",
    saved: {
      teamId: "z".repeat(26),
      teamName: "Summer",
      channelId: null,
      index: 0,
      scroll: 0,
      reading: null,
    },
  });
  await screen.findByRole("button", {
    name: "Back to saved messages in team “Summer”",
  });
  const previousClears = vi.mocked(account.messageNavigation.clear).mock.calls
    .length;
  fireEvent.click(screen.getByRole("button", { name: "Clear query" }));
  expect(account.messageNavigation.clear).toHaveBeenCalledTimes(previousClears);
  expect(account.messageNavigation.browser.stop).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Clear query" })).toBeNull();
  expect(
    await screen.findByRole("button", {
      name: "Back to saved messages in team “Summer”",
    }),
  ).toBeTruthy();
});

test("the results drawer retains the same thread editor and restores its own row without searching again", async () => {
  const account = mount(true);
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = await screen.findByRole("complementary", { name: "Thread" });
  const reply = await within(thread).findByRole<HTMLTextAreaElement>(
    "textbox",
    { name: "Reply in thread…" },
  );
  fireEvent.change(reply, { target: { value: "still editing" } });
  const { panel } = await enterSearch();
  const row = await within(panel).findByRole("button", {
    name: "Found in search",
  });
  expect(thread.isConnected).toBe(true);
  expect(
    within(thread).getByRole("textbox", { name: "Reply in thread…" }),
  ).toBe(reply);
  expect(
    within(thread).queryByRole("button", { name: "Close thread" }),
  ).toBeNull();
  row.focus();
  const list = row.closest<HTMLElement>(".search-result-list");
  if (!list) throw Error("No scroll container");
  list.scrollTop = 31;
  fireEvent.click(
    within(panel).getByRole("button", { name: "Collapse results" }),
  );
  const back = screen.getByRole("button", {
    name: /^Back to results, winter/i,
  });
  expect(document.activeElement).toBe(back);
  expect(await screen.findByRole("complementary", { name: "Thread" })).toBe(
    thread,
  );
  expect(reply.value).toBe("still editing");
  fireEvent.click(back);
  const restored = await screen.findByRole("button", {
    name: "Found in search",
  });
  await waitFor(() => expect(document.activeElement).toBe(restored));
  expect(restored.closest(".search-result-list")?.scrollTop).toBe(31);
  expect(account.readPostSearchPage).toHaveBeenCalledOnce();
});

test.runIf(isAndroid)(
  "rotating the open results keeps both the toolbar and the conversation covered",
  async () => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 840);
    mount(true);
    await screen.findByText(root.message);
    const { panel, trigger } = await enterSearch();
    const layer = panel.closest<HTMLElement>(".search-drawer-layer");
    const toolbar = trigger.closest<HTMLElement>(".channels-bar");
    expect(layer?.dataset.layout).toBe("screen");
    expect(toolbar?.hasAttribute("inert")).toBe(true);
    vi.stubGlobal("innerWidth", 840);
    vi.stubGlobal("innerHeight", 360);
    fireEvent.resize(window);
    expect(layer?.dataset.layout).toBe("screen");
    expect(toolbar?.hasAttribute("inert")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open channels" })).toBeNull();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Close search" }),
    );
    expect(toolbar?.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(trigger);
  },
);

test.each(["channel", "thread"])(
  "resuming results preserves a covered %s edit through Back",
  async (surface) => {
    vi.stubGlobal("innerWidth", 390);
    vi.stubGlobal("innerHeight", 840);
    const account = mount(true, true, { directoryPermissions: ownPostRights });
    const post = (await screen.findByText(root.message)).closest("article");
    if (!post) throw Error("Missing root row");
    if (surface === "thread") {
      fireEvent.click(
        within(post).getByRole("button", { name: /Open thread/ }),
      );
      await screen.findByText(reply.message);
    }
    const { panel } = await enterSearch();
    fireEvent.click(
      within(panel).getByRole("button", { name: "Collapse results" }),
    );
    const composer = screen.getByRole("textbox", {
      name: surface === "thread" ? "Reply in thread…" : "Message #General…",
    });
    composer.focus();
    fireEvent.keyDown(composer, { key: "ArrowUp" });
    const edit = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
    fireEvent.change(edit, { target: { value: "Keep my unsaved edit" } });
    fireEvent.click(screen.getByRole("button", { name: /^Back to results,/ }));
    const open = await screen.findByRole("complementary", {
      name: "Search results",
    });
    const heading = within(open).getByRole("heading", {
      name: "Search results",
    });
    const fold = within(open).getByRole("button", { name: "Collapse results" });
    expect(
      fold.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    if (isAndroid) {
      expect(androidBack).toBeTypeOf("function");
      await act(async () => androidBack?.());
    } else fireEvent.keyDown(heading, { key: "Escape" });
    expect(
      screen.queryByRole("complementary", { name: "Search results" }),
    ).toBeNull();
    expect(await screen.findByRole("textbox", { name: "Edit message" })).toBe(
      edit,
    );
    expect(edit.value).toBe("Keep my unsaved edit");
    expect(account.editPublishedPostMessage).not.toHaveBeenCalled();
  },
);
