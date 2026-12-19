import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import {
  type ComposerEmojiAccount,
  ComposerEmojiPicker,
  ServerEmojiFace,
} from "./ComposerEmojiPicker.tsx";
import "./workspace-dom.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

test("only retries a mounted face when the native queue timed out before transfer", async () => {
  const result = vi
    .fn()
    .mockResolvedValueOnce({ status: 503 })
    .mockResolvedValueOnce({ status: 503 })
    .mockResolvedValue({ status: 404 });
  const address = { url: "ummka-image://localhost/tile", result };
  const account = {
    lifetime: new AbortController().signal,
    imageSources: { peek: () => address, acquire: async () => address },
  };
  const { container } = render(
    <ServerEmojiFace account={account} id={"a".repeat(26)} tile />,
  );
  for (const status of [503, 503, 404]) {
    const current = container.querySelector("img");
    if (!current) throw Error("missing emoji tile");
    await act(async () => {
      fireEvent.error(current);
    });
    expect(container.querySelector("img")).not.toBe(current);
    expect(Boolean(container.querySelector("img"))).toBe(status === 503);
  }
  expect(result).toHaveBeenCalledTimes(3);
});

test("preserves the browse position and selection while a late page arrives during IME search", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  type Catalog = Awaited<
    ReturnType<ComposerEmojiAccount["readCustomEmojiPage"]>
  >;
  function emoji(index: number, name = `server_emoji_${index}`) {
    return {
      id: String(index).padStart(26, "0"),
      name,
      creatorId: "u".repeat(26),
      createAt: 1,
      updateAt: 1,
      deleteAt: 0,
    };
  }
  let finishPage!: (answer: Catalog) => void;
  const secondPage = new Promise<Catalog>((resolve) => {
    finishPage = resolve;
  });
  const account = {
    refreshComposerPreferences: vi
      .fn<ComposerEmojiAccount["refreshComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    readSavedComposerPreferences: vi
      .fn<ComposerEmojiAccount["readSavedComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    updateEmojiTonePreference: vi
      .fn<ComposerEmojiAccount["updateEmojiTonePreference"]>()
      .mockResolvedValue("confirmed"),
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValueOnce({
        kind: "ready",
        emoji: Array.from({ length: 200 }, (_, i) => emoji(i)),
      })
      .mockReturnValueOnce(secondPage),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [emoji(49, "late_match")] }),
    lifetime: new AbortController().signal,
    imageSources: {
      peek: () => undefined,
      acquire: vi
        .fn<ComposerEmojiAccount["imageSources"]["acquire"]>()
        .mockRejectedValue(new Error("missing")),
    },
  };
  const close = vi.fn();
  const anchor = document.createElement("button");
  render(
    <ComposerEmojiPicker
      account={account}
      anchor={anchor}
      keyboard
      language="en"
      online
      close={close}
    />,
  );
  const combobox = screen.getByRole<HTMLInputElement>("combobox");
  const scroll = screen
    .getByRole("grid")
    .closest<HTMLElement>(".composer-emoji-scroll");
  if (!scroll) throw Error("Picker scroller not mounted");
  Object.defineProperties(scroll, {
    clientWidth: { value: 346 },
    clientHeight: { value: 230 },
  });
  await waitFor(() =>
    expect(account.readCustomEmojiPage).toHaveBeenCalledTimes(2),
  );
  act(() => window.dispatchEvent(new Event("resize")));
  scroll.scrollTop = 260;
  fireEvent.scroll(scroll);
  const selection = await screen.findByRole("gridcell", {
    name: "server_emoji_40",
  });
  fireEvent.pointerMove(selection, { clientX: 15, clientY: 25 });
  scroll.scrollTop = 260;
  fireEvent.scroll(scroll);
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  expect(
    account.readCustomEmojiPage.mock.calls.map(([page]) => page.page),
  ).toEqual([0, 1]);
  expect(account.imageSources.acquire).toHaveBeenCalled();

  fireEvent.compositionStart(combobox);
  fireEvent.change(combobox, { target: { value: "LATE" } });
  fireEvent.keyDown(combobox, { key: "Enter", isComposing: true });
  expect(account.searchCustomEmoji).not.toHaveBeenCalled();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(close).not.toHaveBeenCalled();
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  fireEvent.compositionEnd(combobox, { data: "LATE" });
  await screen.findByRole("gridcell", { name: "late_match" });
  expect(account.searchCustomEmoji).toHaveBeenCalledExactlyOnceWith(
    "late",
    expect.any(AbortSignal),
  );
  expect(scroll.scrollTop).toBe(0);
  await act(async () =>
    finishPage({ kind: "ready", emoji: [emoji(199), emoji(200)] }),
  );
  expect(
    screen.queryByRole("gridcell", { name: "server_emoji_200" }),
  ).toBeNull();
  expect(screen.getByRole("gridcell", { name: "late_match" })).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  const added = await screen.findByRole("gridcell", {
    name: "server_emoji_48",
  });
  expect(screen.queryByRole("gridcell", { name: "late_match" })).toBeNull();
  expect(scroll.scrollTop).toBe(260);
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  expect(document.activeElement).toBe(combobox);
  fireEvent.pointerMove(added, { clientX: 15, clientY: 25 });
  expect(combobox.getAttribute("aria-activedescendant")).toBe(selection.id);
  fireEvent.pointerMove(added, { clientX: 16, clientY: 25 });
  expect(combobox.getAttribute("aria-activedescendant")).toBe(added.id);
  expect(account.readCustomEmojiPage).toHaveBeenCalledTimes(2);
  expect(account.imageSources.acquire).toHaveBeenCalled();
});

test("reads account history as recorded and applies the preferred tone without replacing explicit search matches", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const account = {
    refreshComposerPreferences: vi
      .fn<ComposerEmojiAccount["refreshComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    readSavedComposerPreferences: vi
      .fn<ComposerEmojiAccount["readSavedComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "1F3FF",
      }),
    updateEmojiTonePreference: vi
      .fn<ComposerEmojiAccount["updateEmojiTonePreference"]>()
      .mockResolvedValue("confirmed"),
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([
        { kind: "standard", name: "thumbsup" },
        { kind: "custom", id: "c".repeat(26), name: "from_history" },
      ]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    lifetime: new AbortController().signal,
    imageSources: {
      confirmMissingEmoji: vi.fn().mockResolvedValue(true),
      peek: () => undefined,
      acquire: vi
        .fn<ComposerEmojiAccount["imageSources"]["acquire"]>()
        .mockRejectedValue(new Error("missing")),
    },
  };
  const close = vi.fn(() => true);
  const open = () =>
    render(
      <ComposerEmojiPicker
        account={account}
        anchor={document.createElement("button")}
        keyboard
        language="en"
        online
        close={close}
      />,
    );
  const first = open();
  const history = within(screen.getByRole("rowgroup", { name: "Recent" }));
  expect(
    (await history.findByRole("gridcell", { name: "+1" })).textContent,
  ).toBe("👍");
  expect(history.queryByRole("gridcell", { name: "from_history" })).toBeNull();
  expect(account.imageSources.confirmMissingEmoji).toHaveBeenCalledWith(
    "c".repeat(26),
  );
  expect(history.queryByText("Emoji you use will appear here.")).toBeNull();
  first.unmount();
  let reject!: (error: Error) => void;
  account.readCustomEmojiPage.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  open();
  expect(screen.queryByRole("gridcell", { name: "from_history" })).toBeNull();
  await act(async () => reject(new Error("offline")));
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByRole("gridcell", { name: "from_history" })).toBeNull();
  const search = screen.getByRole("combobox");
  fireEvent.change(search, { target: { value: "thumbsup" } });
  const preferred = await screen.findByRole("gridcell", {
    name: "+1_dark_skin_tone",
  });
  expect(preferred.textContent).toContain("👍🏿");
  expect(search.getAttribute("aria-activedescendant")).toBe(preferred.id);
  fireEvent.change(search, { target: { value: "thumbsup_light_skin_tone" } });
  const exact = await screen.findByRole("gridcell", {
    name: "+1_light_skin_tone",
  });
  expect(exact.textContent).toContain("👍🏻");
  fireEvent.keyDown(search, { key: "Enter" });
  const reference = { kind: "standard", name: "+1_light_skin_tone" };
  expect(close).toHaveBeenCalledExactlyOnceWith({ text: "👍🏻", reference });
  await waitFor(() =>
    expect(account.rememberRecentEmoji).toHaveBeenCalledExactlyOnceWith(
      reference,
    ),
  );
});

test("tone selection preserves the active glyph, query and draft until native confirmation", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({ matches: false })),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  let confirm!: (answer: "confirmed") => void;
  const owner = {
    refreshComposerPreferences: vi
      .fn<ComposerEmojiAccount["refreshComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    readSavedComposerPreferences: vi
      .fn<ComposerEmojiAccount["readSavedComposerPreferences"]>()
      .mockResolvedValue({
        formattingBarHidden: { post: null, comment: null, edit: null },
        emojiTone: "default",
      }),
    updateEmojiTonePreference: vi
      .fn<ComposerEmojiAccount["updateEmojiTonePreference"]>()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            confirm = resolve;
          }),
      ),
    readCustomEmojiPage: vi
      .fn<ComposerEmojiAccount["readCustomEmojiPage"]>()
      .mockResolvedValue({ kind: "ready", emoji: [] }),
    searchCustomEmoji: vi
      .fn<ComposerEmojiAccount["searchCustomEmoji"]>()
      .mockImplementation(async (term) => ({
        kind: "ready",
        emoji:
          term === "fixture_wave"
            ? [
                {
                  id: "f".repeat(26),
                  name: "fixture_wave",
                  creatorId: "u".repeat(26),
                  createAt: 1,
                  updateAt: 1,
                  deleteAt: 0,
                },
              ]
            : [],
      })),
    lifetime: new AbortController().signal,
    imageSources: {
      peek: () => undefined,
      acquire: vi
        .fn<ComposerEmojiAccount["imageSources"]["acquire"]>()
        .mockRejectedValue(new Error("missing")),
    },
    readRecentEmoji: vi
      .fn<ComposerEmojiAccount["readRecentEmoji"]>()
      .mockResolvedValue([]),
    rememberRecentEmoji: vi
      .fn<ComposerEmojiAccount["rememberRecentEmoji"]>()
      .mockResolvedValue(),
  };
  const close = vi.fn();
  render(
    <ComposerEmojiPicker
      account={owner}
      anchor={document.createElement("button")}
      keyboard
      language="en"
      online
      close={close}
    />,
  );
  const search = screen.getByRole("combobox");
  fireEvent.change(search, { target: { value: "thumbsup" } });
  const base = await screen.findByRole("gridcell", { name: "+1" });
  const optionId = base.id;
  const toggle = await screen.findByRole("button", {
    name: "Skin tone: default",
  });
  fireEvent.click(toggle);
  expect(screen.queryByRole("combobox")).toBeNull();
  const start = screen.getByRole("radio", { name: "Default" });
  expect(document.activeElement).toBe(start);
  fireEvent.keyDown(start, { key: "ArrowRight" });
  const light = screen.getByRole("radio", { name: "Light" });
  expect(document.activeElement).toBe(light);
  expect(owner.updateEmojiTonePreference).not.toHaveBeenCalled();
  fireEvent.keyDown(light, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Skin tone: default" }),
  );
  expect(screen.getByRole("combobox")).toBe(search);
  expect((search as HTMLInputElement).value).toBe("thumbsup");

  fireEvent.click(screen.getByRole("button", { name: "Skin tone: default" }));
  const dark = screen.getByRole("radio", { name: "Dark" });
  fireEvent.click(dark);
  expect(dark.getAttribute("aria-busy")).toBe("true");
  expect(
    screen.getByRole("radio", { name: "Default" }).getAttribute("aria-checked"),
  ).toBe("true");
  expect(base.textContent).toContain("👍");
  expect(base.id).toBe(optionId);
  fireEvent.click(dark);
  expect(owner.updateEmojiTonePreference).toHaveBeenCalledOnce();

  await act(async () => confirm("confirmed"));
  const tone = screen.getByRole("button", { name: "Skin tone: dark" });
  expect(document.activeElement).toBe(tone);
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe(
    "thumbsup",
  );
  const changed = screen.getByRole("gridcell", { name: "+1_dark_skin_tone" });
  expect(changed.textContent).toContain("👍🏿");
  expect(changed.id).toBe(optionId);
  expect(screen.getByRole("grid").getAttribute("aria-activedescendant")).toBe(
    optionId,
  );
  fireEvent.change(search, { target: { value: "grinning" } });
  expect(
    (await screen.findByRole("gridcell", { name: "grinning" })).textContent,
  ).toContain("😀");
  fireEvent.change(search, { target: { value: "fixture_wave" } });
  const custom = await screen.findByRole("gridcell", { name: "fixture_wave" });
  expect(custom.id).toMatch(/custom-f{26}$/u);
  expect(custom.textContent).toContain(":fixture_wave:");
  expect(owner.rememberRecentEmoji).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Skin tone: dark" }));
  const lightChoice = screen.getByRole("radio", { name: "Light" });
  for (const [status, text] of [
    [400, "The server rejected the skin tone change."],
    [401, "Sign in required."],
    [403, "Skin tone wasn’t saved: no permission."],
  ] as const) {
    owner.updateEmojiTonePreference.mockRejectedValueOnce(
      new ResponseError(
        Response.json(
          {
            id: "fixture.private.error",
            message: "Raw diagnostic",
            status_code: status,
          },
          { status },
        ),
      ),
    );
    fireEvent.click(lightChoice);
    const footer = lightChoice
      .closest("dialog")
      ?.querySelector(".composer-emoji-preview");
    await waitFor(() => expect(footer?.textContent).toBe(text));
    expect(lightChoice.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(lightChoice);
    expect(
      screen.getByRole("radio", { name: "Dark" }).getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Check" })).toBeNull();
    expect(screen.queryByText(/Raw diagnostic|fixture\.private/)).toBeNull();
  }
  expect(owner.updateEmojiTonePreference).toHaveBeenCalledTimes(4);
  expect(owner.refreshComposerPreferences).not.toHaveBeenCalled();

  owner.updateEmojiTonePreference.mockRejectedValueOnce(
    new TypeError("Lost response"),
  );
  fireEvent.click(lightChoice);
  const check = await screen.findByRole("button", { name: "Check" });
  expect(document.activeElement).toBe(check);
  expect(lightChoice.getAttribute("aria-disabled")).toBe("true");
  fireEvent.keyDown(check, { key: "Escape" });
  const described = screen.getByRole("button", { name: "Skin tone: dark" });
  const description = described.getAttribute("aria-describedby");
  expect(document.getElementById(description ?? "")?.textContent).toMatch(
    /unclear/,
  );
  fireEvent.click(described);
  const retry = screen.getByRole("button", { name: "Check" });
  expect(document.activeElement).toBe(retry);
  owner.refreshComposerPreferences.mockResolvedValueOnce({
    formattingBarHidden: { post: false, comment: false, edit: false },
    emojiTone: "1F3FB",
  });
  fireEvent.click(retry);
  const confirmed = await screen.findByRole("button", {
    name: "Skin tone: light",
  });
  expect(document.activeElement).toBe(confirmed);
  expect(owner.updateEmojiTonePreference).toHaveBeenCalledTimes(5);
  expect(owner.refreshComposerPreferences).toHaveBeenCalledOnce();
  expect(owner.rememberRecentEmoji).not.toHaveBeenCalled();
});
