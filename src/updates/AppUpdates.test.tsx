import * as core from "@tauri-apps/api/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ChannelsFrame } from "../channels/ChannelsFrame";
import { CollectionScroll } from "../channels/CollectionScroll";
import {
  flushVisibleDrafts,
  openVisibleDraft,
} from "../channels/open-visible-draft";
import {
  AppUpdates,
  type SaveUpdateDrafts,
  UpdateNotice,
  UpdateSettings,
} from "./AppUpdates";
import {
  checkUpdate,
  downloadUpdate,
  installUpdate,
  nativeUpdateMenu,
  type Offer,
  openInstallSettings,
} from "./client";
import * as telemetry from "./telemetry";

vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  invoke: vi.fn(),
}));
vi.mock("../build-platform", async (original) => ({
  ...(await original<typeof import("../build-platform")>()),
  targetPlatform: "android",
  isAndroid: true,
  isMobile: true,
  usesMacOSOverlay: true,
  updatesFromGitHub: true,
}));
vi.mock("./client", () => ({
  nativeUpdateMenu: vi.fn(() => () => {}),
  checkUpdate: vi.fn(),
  downloadUpdate: vi.fn(),
  installUpdate: vi.fn(),
  openInstallSettings: vi.fn(),
}));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);
function mount(saveDrafts?: SaveUpdateDrafts) {
  render(
    <AppUpdates language="ru">
      <UpdateNotice saveDrafts={saveDrafts} />
      <textarea aria-label="Черновик" />
      <button type="button" data-window-focus-target>
        Профиль
      </button>
      <button
        type="button"
        onClick={() => vi.mocked(nativeUpdateMenu).mock.calls.at(-1)?.[1]()}
      >
        Проверить сейчас
      </button>
    </AppUpdates>,
  );
}
function click(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}
const available: Offer = { version: "0.1.8", downloaded: false };
test("updates mount on Android WebViews without Object.hasOwn", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(available);
  const hasOwn = Object.hasOwn;
  try {
    Object.hasOwn = undefined as unknown as typeof Object.hasOwn;
    render(
      <AppUpdates language="ru">
        <UpdateSettings language="ru" />
      </AppUpdates>,
    );
  } finally {
    Object.hasOwn = hasOwn;
  }
  await screen.findByText("Скачать");
});

test("an arriving release leaves focus in the editor and stays dismissed until the next check", async () => {
  let found!: (offer: Offer) => void;
  vi.mocked(checkUpdate)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          found = resolve;
        }),
    )
    .mockResolvedValue(available);
  mount();
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.change(editor, { target: { value: "Черновик" } });
  await act(async () => found(available));
  await screen.findByText("Ummka 0.1.8");
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("Доступна Ummka 0.1.8");
  expect(document.activeElement).toBe(editor);
  expect(screen.queryByRole("dialog")).toBeNull();
  click("Скрыть до следующей проверки");
  expect(screen.queryByText("Ummka 0.1.8")).toBeNull();
  click("Проверить сейчас");
  await screen.findByText("Ummka 0.1.8");
  expect(checkUpdate).toHaveBeenNthCalledWith(1, "automatic");
  expect(checkUpdate).toHaveBeenNthCalledWith(2, "manual");
  expect((editor as HTMLTextAreaElement).value).toBe("Черновик");
});
test("a daily refresh keeps keyboard focus on the existing offer", async () => {
  let finish!: (offer: Offer) => void;
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce(available)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
  mount();
  const button = await screen.findByRole("button", { name: "Скачать" });
  button.focus();
  const tomorrow = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
  try {
    fireEvent(document, new Event("visibilitychange"));
    expect(checkUpdate).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    await act(async () => finish(available));
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(button);
  } finally {
    tomorrow.mockRestore();
  }
});

test("a failed daily check clears the previous manual up-to-date result", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(null);
  await act(async () => mount());
  click("Проверить сейчас");
  await screen.findByText(/Установлена Ummka/);
  const editor = screen.getByRole("textbox");
  editor.focus();
  vi.mocked(checkUpdate).mockRejectedValueOnce(new Error("offline"));
  const tomorrow = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
  try {
    await act(async () =>
      document.dispatchEvent(new Event("visibilitychange")),
    );
    expect(checkUpdate).toHaveBeenCalledTimes(3);
    expect(
      screen.queryByRole("region", { name: "Обновления Ummka" }),
    ).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.activeElement).toBe(editor);
  } finally {
    tomorrow.mockRestore();
  }
});

test("a read-only installation shows the Finder move instruction before downloading", async () => {
  vi.mocked(checkUpdate).mockResolvedValue({
    ...available,
    readOnlyVolume: true,
  });
  mount();
  await screen.findByText(/перенесите её в «Программы»/);
  expect(screen.queryByRole("button", { name: "Скачать" })).toBeNull();
  expect(downloadUpdate).not.toHaveBeenCalled();
  click("Скрыть до следующей проверки");
  expect(screen.getByRole("status").textContent).toBe("");
});

test("downloading alone does not install, Android can resume after source settings and retry after cancel", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(available);
  vi.mocked(installUpdate)
    .mockResolvedValueOnce("permission")
    .mockResolvedValueOnce("installer");
  vi.mocked(openInstallSettings)
    .mockResolvedValueOnce({ allowed: false })
    .mockResolvedValueOnce({ allowed: true });
  mount();
  await screen.findByText("Ummka 0.1.8");
  click("Скачать");
  await screen.findByText("Ummka 0.1.8 загружена");
  expect(installUpdate).not.toHaveBeenCalled();
  click("Установить");
  await screen.findByText("Разрешите установку из Ummka");
  click("Открыть настройки");
  await screen.findByRole("button", { name: "Открыть настройки" });
  click("Открыть настройки");
  await screen.findByRole("button", { name: "Установить" });
  click("Установить");
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(2));
  expect(downloadUpdate).toHaveBeenCalledTimes(1);
  expect(openInstallSettings).toHaveBeenCalledTimes(2);
});
test("closing the strip during a request keeps its late result hidden", async () => {
  let fail!: () => void;
  vi.mocked(checkUpdate)
    .mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValue(null);
  mount();
  click("Проверить сейчас");
  expect(checkUpdate).toHaveBeenCalledTimes(1);
  click("Скрыть до следующей проверки");
  await act(async () => fail());
  expect(screen.getByRole("status").textContent).toBe("");
  click("Проверить сейчас");
  await screen.findByText(/Установлена Ummka/);
});

test("retries the pinned installation offline and offers a new download when the cache is missing", async () => {
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce({ ...available, downloaded: true })
    .mockRejectedValue(new Error("offline"));
  vi.mocked(installUpdate)
    .mockRejectedValueOnce(new Error("installer unavailable"))
    .mockResolvedValueOnce("missingDownload");
  mount();
  await screen.findByText("Ummka 0.1.8 загружена");
  click("Установить");
  await screen.findByText("Не удалось установить обновление");
  click("Повторить");
  await screen.findByText("Скачайте обновление ещё раз");
  click("Скачать");
  await screen.findByText("Ummka 0.1.8 загружена");
  expect(checkUpdate).toHaveBeenCalledTimes(1);
  expect(installUpdate).toHaveBeenNthCalledWith(2, "0.1.8");
  expect(downloadUpdate).toHaveBeenCalledWith("0.1.8");
});

test.each(["card", "settings"])(
  "keeps keyboard focus on the same %s action throughout download",
  async (surface) => {
    vi.mocked(checkUpdate).mockResolvedValue(available);
    let finish!: () => void;
    vi.mocked(downloadUpdate).mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    if (surface === "settings")
      render(
        <AppUpdates language="ru">
          <UpdateSettings language="ru" />
        </AppUpdates>,
      );
    else mount();
    const button = await screen.findByRole("button", { name: "Скачать" });
    button.focus();
    fireEvent.click(button);
    await screen.findByText("Загружаем Ummka 0.1.8…");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(downloadUpdate).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(await screen.findByRole("button", { name: "Установить" })).toBe(
      button,
    );
    expect(document.activeElement).toBe(button);
  },
);

test("installation waits for channel and thread drafts, keeping a failed write available for retry", async () => {
  const store = {
    readDraft: vi.fn().mockResolvedValue({ message: "", revision: null }),
    saveDraft: vi.fn(),
    submitDraft: vi.fn(),
  };
  const channel = openVisibleDraft(store, { channelId: "channel" });
  const thread = openVisibleDraft(store, {
    channelId: "channel",
    rootId: "thread",
  });
  const [composer, reply] = await Promise.all([channel.opened, thread.opened]);
  vi.mocked(checkUpdate).mockResolvedValue({ ...available, downloaded: true });
  vi.mocked(installUpdate).mockResolvedValue("installer");
  mount(async () => {
    await flushVisibleDrafts(store);
    return "ready";
  });
  await screen.findByText("Ummka 0.1.8 загружена");
  let ack!: () => void;
  let reject!: () => void;
  store.saveDraft.mockImplementation(
    ({ message, rootId }) =>
      new Promise((resolve, fail) => {
        if (rootId) reject = () => fail(new Error("storage"));
        else
          ack = () =>
            resolve({ kind: "saved", draft: { message, revision: "c1" } });
      }),
  );
  composer.edit("channel draft");
  reply.edit("thread draft");
  const pendingWrite = composer.flush();
  click("Установить");
  await waitFor(() => expect(store.saveDraft).toHaveBeenCalledTimes(2));
  click("Скрыть до следующей проверки");
  expect(screen.getByText("Идёт установка…")).toBeTruthy();
  expect(installUpdate).not.toHaveBeenCalled();
  await act(async () => {
    ack();
    await pendingWrite;
  });
  expect(installUpdate).not.toHaveBeenCalled();
  await act(async () => reject());
  await screen.findByText("Не удалось сохранить черновик");
  expect(reply.getSnapshot().message).toBe("thread draft");
  expect(installUpdate).not.toHaveBeenCalled();
  store.saveDraft.mockResolvedValueOnce({
    kind: "conflict",
    draft: { message: "other draft", revision: "t1" },
  });
  click("Повторить");
  await waitFor(() => expect(reply.getSnapshot().conflict).toBe(true));
  expect(installUpdate).not.toHaveBeenCalled();
  store.saveDraft.mockResolvedValueOnce({
    kind: "saved",
    draft: { message: "thread draft", revision: "t2" },
  });
  await reply.keepLocal("t1");
  click("Повторить");
  await waitFor(() =>
    expect(installUpdate).toHaveBeenCalledExactlyOnceWith("0.1.8"),
  );
  channel.close();
  thread.close();
});

test("a daily offline check and a manual check keep the downloaded candidate available", async () => {
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce(available)
    .mockRejectedValue(new Error("offline"));
  vi.mocked(installUpdate).mockResolvedValue("installer");
  mount();
  await screen.findByText("Ummka 0.1.8");
  click("Скачать");
  await screen.findByText("Ummka 0.1.8 загружена");
  click("Скрыть до следующей проверки");
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 86400001);
  try {
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await screen.findByRole("button", { name: "Установить" });
    click("Скрыть до следующей проверки");
    click("Проверить сейчас");
    click("Установить");
    await waitFor(() =>
      expect(installUpdate).toHaveBeenCalledExactlyOnceWith("0.1.8"),
    );
    expect(checkUpdate).toHaveBeenCalledTimes(1);
  } finally {
    now.mockRestore();
  }
});

test("focus moves to Dismiss when a manual retry removes its action", async () => {
  let finish!: () => void;
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce(null)
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(null);
        }),
    );
  await act(async () => mount());
  click("Проверить сейчас");
  const retry = await screen.findByRole("button", { name: "Повторить" });
  const card = retry.closest(".update-card-body");
  expect(card?.hasAttribute("data-action")).toBe(true);
  retry.focus();
  fireEvent.click(retry);
  expect(card?.hasAttribute("data-action")).toBe(false);
  const close = screen.getByRole("button", {
    name: "Скрыть до следующей проверки",
  });
  expect(document.activeElement).toBe(close);
  await act(async () => finish());
  await screen.findByText(/Установлена Ummka/);
  expect(card?.hasAttribute("data-action")).toBe(false);
  expect(document.activeElement).toBe(close);
});

test("keyboard dismissal restores the editor or the visible manual check control", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(available);
  mount();
  const closeLabel = "Скрыть до следующей проверки";
  const close = await screen.findByRole("button", { name: closeLabel });
  const manual = screen.getByRole("button", { name: "Проверить сейчас" });
  close.focus();
  fireEvent.click(close);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Профиль" }),
  );
  fireEvent.click(manual);
  const action = await screen.findByRole("button", { name: "Скачать" });
  const editor = screen.getByRole("textbox");
  editor.focus();
  action.focus();
  const nextClose = screen.getByRole("button", { name: closeLabel });
  nextClose.focus();
  fireEvent.click(nextClose);
  expect(document.activeElement).toBe(editor);
});

test("the compact card follows the reading surface past fixed controls and a late-loading panel", async () => {
  vi.mocked(checkUpdate).mockResolvedValue(available);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      const top = this.matches("[data-update-content]")
        ? 180
        : this.matches(".channels-conversation-body")
          ? 142
          : 0;
      return DOMRect.fromRect({ y: top, height: 800 });
    });
  const pane = createRef<HTMLElement>();
  function frame(details?: "loading" | "ready") {
    return (
      <AppUpdates language="ru">
        <ChannelsFrame
          compact
          language="ru"
          teamName="Север"
          accountName="Ирина"
          labels={{
            account: "Профиль",
            navigation: "Каналы",
            chooseTeam: "Команда",
            closeThread: "Закрыть тред",
          }}
          channel={{ id: "c", title: "Релизы" }}
          emptyTitle="Каналы"
          page="conversation"
          onAccount={() => {}}
          onNavigation={() => {}}
          onTeam={() => {}}
          navigation={null}
          resultReturn={<button type="button">Назад к файлам канала</button>}
          sidePanel={
            details && (
              <aside>
                {details === "ready" && (
                  <>
                    <header>Упоминания</header>
                    <CollectionScroll pane={pane} label="Результаты">
                      Отчёт
                    </CollectionScroll>
                  </>
                )}
              </aside>
            )
          }
        >
          Переписка
        </ChannelsFrame>
      </AppUpdates>
    );
  }
  try {
    const view = render(frame());
    const card = await screen.findByRole("region", {
      name: "Обновления Ummka",
    });
    const anchor = () => card.style.getPropertyValue("--update-anchor");
    await waitFor(() => expect(anchor()).toBe("150px"));
    view.rerender(frame("loading"));
    expect(anchor()).toBe("");
    view.rerender(frame("ready"));
    await waitFor(() => expect(anchor()).toBe("188px"));
  } finally {
    cleanup();
    bounds.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("settings keeps a dismissed update available and reports a manual failure and retry inline", async () => {
  let complete!: (result: null) => void;
  vi.mocked(checkUpdate)
    .mockResolvedValueOnce(available)
    .mockRejectedValueOnce(new Error("offline"))
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );
  render(
    <AppUpdates language="en">
      <UpdateNotice />
      <UpdateSettings language="en" />
    </AppUpdates>,
  );
  const panel = screen
    .getByRole("heading", { name: "Version and updates" })
    .closest("section");
  if (!panel) throw Error("Missing update settings panel");
  const settings = within(panel);
  const card = await screen.findByRole("region", { name: "Ummka updates" });
  await within(card).findByRole("button", { name: "Download" });
  fireEvent.click(within(card).getByRole("button", { name: /Dismiss|Hide/ }));
  expect(settings.getByRole("button", { name: "Download" })).toBeTruthy();
  fireEvent.click(settings.getByRole("button", { name: "Check now" }));
  const retry = await settings.findByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(document.activeElement).toBe(
      settings.getByRole("button", { name: "Check now" }),
    ),
  );
  await act(async () => complete(null));
  await settings.findByText(/up to date/);
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  expect(checkUpdate).toHaveBeenCalledTimes(3);
});

test("the last manual entry point owns an in-flight automatic check", async () => {
  let finish!: (offer: Offer) => void;
  vi.mocked(checkUpdate).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(
    <AppUpdates language="en">
      <UpdateNotice />
      <UpdateSettings language="en" />
    </AppUpdates>,
  );
  const panel = screen
    .getByRole("heading", { name: "Version and updates" })
    .closest("section");
  if (!panel) throw Error("Missing update settings panel");
  const settings = within(panel);
  const native = vi.mocked(nativeUpdateMenu).mock.calls.at(-1)?.[1];
  if (!native) throw Error("Missing native menu");
  act(native);
  expect(
    await screen.findByRole("region", { name: "Ummka updates" }),
  ).toBeTruthy();
  fireEvent.click(settings.getByRole("button", { name: "Check now" }));
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  expect(settings.getByRole("status").textContent).toBe(
    "Checking for updates…",
  );
  await act(async () => finish(available));
  await settings.findByRole("button", { name: "Download" });
  expect(checkUpdate).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
});

test("starting installation in Settings keeps progress, failure and retry inline across reopening", async () => {
  vi.mocked(checkUpdate).mockResolvedValue({ ...available, downloaded: true });
  let fail!: (error: Error) => void;
  vi.mocked(installUpdate)
    .mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    )
    .mockResolvedValueOnce("installer");
  const app = (showSettings: boolean) => (
    <AppUpdates language="en">
      <UpdateNotice />
      {showSettings && <UpdateSettings language="en" />}
    </AppUpdates>
  );
  const view = render(app(true));
  const card = await screen.findByRole("region", { name: "Ummka updates" });
  fireEvent.click(within(card).getByRole("button", { name: /Dismiss|Hide/ }));
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Install" }));
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Installing update…")).toBeTruthy();
  view.rerender(app(false));
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  await act(async () => fail(Error("installation failed")));
  view.rerender(app(true));
  expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  await waitFor(() => expect(installUpdate).toHaveBeenCalledTimes(2));
});

test("reopening App settings during opt-out shows the pending save and its result", async () => {
  const configured = vi
    .spyOn(telemetry, "statisticsConfigured", "get")
    .mockReturnValue(true);
  let finish!: () => void;
  vi.mocked(core.invoke).mockReturnValue(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  vi.mocked(checkUpdate).mockResolvedValue(null);
  const app = (show: boolean) => (
    <AppUpdates language="en">
      {show && <UpdateSettings language="en" />}
    </AppUpdates>
  );
  try {
    const view = render(app(true));
    fireEvent.click(screen.getByRole("checkbox"));
    view.rerender(app(false));
    view.rerender(app(true));
    const box = screen.getByRole<HTMLInputElement>("checkbox");
    expect(box.getAttribute("aria-disabled")).toBe("true");
    expect(box.checked).toBe(true);
    await act(async () => finish());
    expect(box.hasAttribute("aria-disabled")).toBe(false);
    expect(box.checked).toBe(false);
    expect(telemetry.sharesUpdateStatistics()).toBe(false);
  } finally {
    localStorage.clear();
    configured.mockRestore();
  }
});

test("the app usage setting persists opt-out and manual updates remain available", async () => {
  const user = userEvent.setup();
  let rejectSave!: (error: Error) => void;
  vi.mocked(core.invoke)
    .mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => {
        rejectSave = reject;
      }),
    )
    .mockResolvedValue(null);
  const configured = vi
    .spyOn(telemetry, "statisticsConfigured", "get")
    .mockReturnValue(true);
  vi.mocked(checkUpdate).mockResolvedValue(null);
  try {
    render(
      <AppUpdates language="en">
        <UpdateSettings language="en" />
      </AppUpdates>,
    );
    const box = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Share app usage analytics",
    });
    expect(box.checked).toBe(true);
    box.focus();
    await user.keyboard(" ");
    expect(box.disabled).toBe(false);
    expect(box.getAttribute("aria-disabled")).toBe("true");
    await user.keyboard(" ");
    expect(core.invoke).toHaveBeenCalledTimes(1);
    await act(async () => rejectSave(Error("Cannot remove identity")));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Could not save this setting.",
    );
    expect(box.checked).toBe(true);
    expect(box.hasAttribute("aria-disabled")).toBe(false);
    expect(document.activeElement).toBe(box);
    await user.keyboard(" ");
    await waitFor(() => expect(box.checked).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(telemetry.sharesUpdateStatistics()).toBe(false);
    await waitFor(() => expect(checkUpdate).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Check now" }));
    await waitFor(() => expect(checkUpdate).toHaveBeenCalledWith("manual"));
    cleanup();
    render(
      <AppUpdates language="en">
        <UpdateSettings language="en" />
      </AppUpdates>,
    );
    expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
  } finally {
    localStorage.clear();
    configured.mockRestore();
  }
});
