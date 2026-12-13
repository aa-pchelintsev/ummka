import { invoke } from "@tauri-apps/api/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  DesktopStatus,
  DesktopStatusSettings,
  WorkspaceStatus,
} from "./DesktopStatus";
import { desktopStatus } from "./status";

const handlers = vi.hoisted(
  () => new Map<string, (event: { payload: unknown }) => void>(),
);
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => true),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name, handler) => {
    handlers.set(name, handler);
    return () => handlers.delete(name);
  }),
}));
const current = "https://team.example.org";
const other = "https://chat.example.org";
const installations = [current, other];
afterEach(() => {
  cleanup();
  handlers.clear();
  localStorage.clear();
  vi.clearAllMocks();
});

test("one status summarizes every account independently of the Dock permission", () => {
  const unread = new Map([
    [current, { unread: true, mentions: 0 }],
    [other, { unread: false, mentions: 2 }],
  ]);
  expect(desktopStatus("ru", unread, { current, installations })).toEqual({
    mark: "mention",
    title: "Ummka — 2 упоминания",
    menu: [
      { label: "Открыть Ummka", action: "open" },
      null,
      { label: "✓ team.example.org •", action: "open" },
      { label: "　chat.example.org · 2", action: "server:" + other },
      null,
      { label: "Настройки…", action: "settings" },
      null,
      { label: "Завершить Ummka", action: "quit" },
    ],
  });
  unread.delete(other);
  const single = desktopStatus("en", unread, {
    current,
    installations: [current],
  });
  expect(single.mark).toBe("unread");
  expect(single.menu.map((item) => item?.action)).toEqual([
    "open",
    undefined,
    "settings",
    undefined,
    "quit",
  ]);
  expect(desktopStatus("en", new Map())).toMatchObject({
    mark: "read",
    menu: [{ action: "open" }, null, { action: "quit" }],
  });
});

function mount() {
  const settings = vi.fn();
  const select = vi.fn(async () => {});
  const saveDrafts = vi.fn<() => Promise<"editing" | "files" | "ready">>(
    async () => "ready",
  );
  const host = render(
    <DesktopStatus
      notifications={{ observeUnread: () => () => {} }}
      language="ru"
    >
      <DesktopStatusSettings language="ru" />
      <WorkspaceStatus
        access={{ installations, select }}
        current={current}
        settings={settings}
        saveDrafts={saveDrafts}
        language="ru"
      />
    </DesktopStatus>,
  );
  return { settings, select, saveDrafts, ...host };
}
async function send(payload: string) {
  await act(async () => handlers.get("ummka-status-action")?.({ payload }));
}

test("only offered destinations can be selected and only after drafts are safe", async () => {
  const { settings, select, saveDrafts, unmount } = mount();
  await waitFor(() =>
    expect(invoke).toHaveBeenCalledWith(
      "sync_desktop_status",
      expect.objectContaining({
        status: desktopStatus("ru", new Map(), { current, installations }),
      }),
    ),
  );
  await send("settings");
  expect(settings).toHaveBeenCalledOnce();
  await send("server:https://retired.example.org");
  await send("server:" + current);
  expect(saveDrafts).not.toHaveBeenCalled();
  let finish!: () => void;
  saveDrafts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve("ready");
      }),
  );
  await send("server:" + other);
  unmount();
  finish();
  await act(async () => {});
  expect(select).not.toHaveBeenCalled();
  expect(document.body.inert).toBe(false);
});

test("turning off the icon is local to this profile and survives a restart", async () => {
  const host = mount();
  fireEvent.click(screen.getByRole("checkbox", { name: /Значок/ }));
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith(
      "sync_desktop_status",
      expect.objectContaining({ status: null }),
    ),
  );
  host.unmount();
  mount();
  expect(
    (screen.getByRole("checkbox", { name: /Значок/ }) as HTMLInputElement)
      .checked,
  ).toBe(false);
});

test("the background preference is independent of the icon on Mac and needs a usable panel on Linux", async () => {
  mount();
  const background = screen.getByRole("checkbox", {
    name: /Оставлять/,
  }) as HTMLInputElement;
  const icon = screen.getByRole("checkbox", { name: /Значок/ });
  await waitFor(() => expect(background.checked).toBe(true));
  fireEvent.click(background);
  await waitFor(() =>
    expect(invoke).toHaveBeenLastCalledWith(
      "sync_desktop_status",
      expect.objectContaining({ background: false }),
    ),
  );
  fireEvent.click(background);
  fireEvent.click(icon);
  const mac = import.meta.env.UMMKA_PLATFORM === "darwin";
  expect(background.disabled).toBe(!mac);
  expect(background.checked).toBe(mac);
  fireEvent.click(icon);
  await waitFor(() => expect(background.checked).toBe(true));
  if (import.meta.env.UMMKA_PLATFORM === "linux") {
    act(() => handlers.get("ummka-status-available")?.({ payload: false }));
    expect(background.disabled).toBe(true);
    expect(background.checked).toBe(false);
    act(() => handlers.get("ummka-status-available")?.({ payload: true }));
    expect(background.checked).toBe(true);
  }
});

function quickSwitchShortcut() {
  return fireEvent.keyDown(document, {
    code: "KeyK",
    ctrlKey: import.meta.env.UMMKA_PLATFORM === "linux",
    metaKey: import.meta.env.UMMKA_PLATFORM === "darwin",
  });
}

test("a server switch blocks new edits from the draft flush until selection completes", async () => {
  const { select, saveDrafts, unmount } = mount();
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  let saved!: () => void;
  let selected!: () => void;
  saveDrafts.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        saved = () => resolve("ready");
      }),
  );
  select.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        selected = resolve;
      }),
  );
  await send("server:" + other);
  expect(saveDrafts).toHaveBeenCalledOnce();
  expect(document.body.inert).toBe(true);
  expect(quickSwitchShortcut()).toBe(false);
  await act(async () => saved());
  expect(select).toHaveBeenCalledWith(other);
  expect(document.body.inert).toBe(true);
  expect(quickSwitchShortcut()).toBe(false);
  await send("server:" + other);
  expect(select).toHaveBeenCalledOnce();
  await act(async () => selected());
  expect(document.body.inert).toBe(true);
  expect(quickSwitchShortcut()).toBe(false);
  unmount();
  expect(document.body.inert).toBe(false);
});

test("a failed server selection restores workspace input", async () => {
  let returnTo: Element | null;
  HTMLDialogElement.prototype.showModal = function () {
    returnTo = document.activeElement;
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    if (returnTo instanceof HTMLElement) returnTo.focus();
  };
  const { select } = mount();
  const draft = document.createElement("textarea");
  document.body.append(draft);
  draft.focus();
  select.mockImplementationOnce(async () => {
    draft.blur();
    throw new Error("not available");
  });
  await waitFor(() => expect(invoke).toHaveBeenCalled());
  await send("server:" + other);
  expect(select).toHaveBeenCalledOnce();
  expect(document.body.inert).toBe(false);
  expect(quickSwitchShortcut()).toBe(true);
  expect(screen.getByText("Не удалось сменить сервер")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Понятно" }));
  expect(document.activeElement).toBe(draft);
  draft.remove();
});

test.runIf(import.meta.env.UMMKA_PLATFORM === "linux")(
  "a late status reply cannot undo a newer panel event",
  async () => {
    let finish!: (shown: boolean) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <DesktopStatus
        notifications={{ observeUnread: () => () => {} }}
        language="ru"
      >
        <DesktopStatusSettings language="ru" />
      </DesktopStatus>,
    );
    await waitFor(() => expect(invoke).toHaveBeenCalled());
    await act(async () => {
      handlers.get("ummka-status-available")?.({ payload: true });
      finish(false);
    });
    expect(invoke).toHaveBeenCalledOnce();
    expect(
      (screen.getByRole("checkbox", { name: /Оставлять/ }) as HTMLInputElement)
        .disabled,
    ).toBe(false);
  },
);
