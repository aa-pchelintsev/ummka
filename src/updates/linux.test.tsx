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
  AppUpdates,
  EntryUpdateNotice,
  type SaveUpdateDrafts,
  UpdateNotice,
  UpdateSettings,
} from "./AppUpdates";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../build-platform", () => ({
  targetPlatform: "linux",
  isAndroid: false,
  usesMacOSOverlay: false,
  updatesFromGitHub: true,
}));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
function mount(save?: SaveUpdateDrafts, settings = false) {
  render(
    <AppUpdates language="ru">
      {settings ? (
        <UpdateSettings language="ru" saveDrafts={save} />
      ) : (
        <UpdateNotice saveDrafts={save} />
      )}
    </AppUpdates>,
  );
}
async function click(name: string) {
  fireEvent.click(await screen.findByRole("button", { name }));
}
const calls = (name: string) =>
  vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === name);
test("Linux keeps verified bytes across installer cancellation and guards drafts only at restart", async () => {
  let installed: string | null = null;
  let opens = 0;
  const version = "1.0.0";
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    switch (cmd) {
      case "installed_app_update":
        return installed;
      case "check_app_update":
        return { version, downloaded: false };
      case "download_app_update":
        return;
      case "install_app_update":
        if (++opens === 1) throw Error("no installer");
        return;
      case "restart_app_update":
        return;
      default:
        throw Error(cmd);
    }
  });
  const save = vi
    .fn<SaveUpdateDrafts>()
    .mockResolvedValueOnce("editing")
    .mockResolvedValue("ready");
  mount(save);
  await click("Скачать");
  await click("Установить");
  await click("Повторить");
  await waitFor(() => expect(opens).toBe(2));
  fireEvent.focus(window);
  await click("Установить");
  await waitFor(() => expect(opens).toBe(3));
  expect(calls("download_app_update")).toHaveLength(1);
  expect(save).not.toHaveBeenCalled();
  expect(screen.queryByText("Перезапустить")).toBeNull();
  installed = version;
  fireEvent.focus(window);
  await click("Перезапустить");
  await screen.findByText("Завершите правку сообщения");
  expect(calls("restart_app_update")).toHaveLength(0);
  await click("Повторить");
  await waitFor(() =>
    expect(calls("restart_app_update")).toEqual([
      ["restart_app_update", { version }],
    ]),
  );
});
test("a package installed externally can be restarted without network or a new download", async () => {
  vi.mocked(invoke).mockResolvedValue("1.2.0");
  mount(undefined, true);
  await screen.findByText("Ummka 1.2.0 установлена");
  await click("Проверить сейчас");
  await click("Перезапустить");
  await waitFor(() => expect(calls("restart_app_update")).toHaveLength(1));
  expect(calls("check_app_update")).toHaveLength(0);
  expect(calls("install_app_update")).toHaveLength(0);
});
test("Linux checks silently offline and allows a manual retry in settings", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    throw Error("offline");
  });
  mount(undefined, true);
  await waitFor(() => expect(calls("check_app_update")).toHaveLength(1));
  expect(screen.queryByText("Не удалось проверить обновления")).toBeNull();
  await click("Проверить сейчас");
  await screen.findByText("Не удалось проверить обновления");
  expect(calls("check_app_update")).toHaveLength(2);
});

test("after cancellation Check now preserves a verified deb offline and finds newer releases", async () => {
  let version = "1.0.0";
  let downloaded = "";
  let offline = false;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update") {
      if (offline) throw Error("offline");
      return { version, downloaded: downloaded === version };
    }
    if (cmd === "download_app_update") downloaded = version;
  });
  mount(undefined, true);
  await click("Скачать");
  await click("Установить");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
  await click("Проверить сейчас");
  await screen.findByText("Ummka 1.0.0 загружена");
  expect(calls("check_app_update")).toHaveLength(2);
  offline = true;
  await click("Проверить сейчас");
  await screen.findByText(/Не удалось проверить обновления.*1.0.0 загружена/);
  await click("Установить");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(2));
  expect(calls("download_app_update")).toHaveLength(1);
  offline = false;
  version = "2.0.0";
  await click("Проверить сейчас");
  await screen.findByText("Доступна Ummka 2.0.0");
  expect(screen.queryByText("Установить")).toBeNull();
});

test("Check now joins an AppImage download without losing progress", async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version: "1.2.0", downloaded: false, appImage: true };
    if (cmd === "download_app_update")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  render(
    <AppUpdates language="en">
      <UpdateSettings language="en" />
    </AppUpdates>,
  );
  const progress = "Downloading Ummka 1.2.0…";
  await screen.findByText(progress);
  const download = screen.getByRole("button", { name: "Download" });
  await click("Check now");
  expect(screen.getByRole("status").textContent).toBe(progress);
  expect(screen.getByRole("button", { name: "Download" })).toBe(download);
  expect(download.getAttribute("aria-disabled")).toBe("true");
  finish();
  await screen.findByRole("button", { name: "Restart" });
  expect(calls("check_app_update")).toHaveLength(1);
  expect(calls("download_app_update")).toHaveLength(1);
  expect(calls("install_app_update")).toHaveLength(1);
});

test.each(["Settings", "search"])(
  "the workspace announces AppImage installation after %s closes",
  async (cover) => {
    let finish!: () => void;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "check_app_update")
        return { version: "1.2.0", downloaded: false, appImage: true };
      if (cmd === "install_app_update")
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      return null;
    });
    const app = (section?: "Appearance" | "Application" | "search") => (
      <AppUpdates language="en">
        <UpdateNotice
          searchLayout={section === "search" ? "screen" : undefined}
        />
        {section && section !== "search" && (
          <dialog open>
            {section === "Application" ? (
              <UpdateSettings language="en" />
            ) : (
              section
            )}
          </dialog>
        )}
      </AppUpdates>
    );
    const view = render(app(cover === "search" ? "search" : "Appearance"));
    const status = screen.getByRole("status", { hidden: true });
    await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
    await act(async () => finish());
    expect(status.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Restart" })).toBeNull();

    if (cover === "Settings") {
      view.rerender(app("Application"));
      expect(
        screen.getByText("Ummka 1.2.0 installed").closest("dialog"),
      ).toBeTruthy();
      view.rerender(app("Appearance"));
      expect(status.textContent).toBe("");
    }
    view.rerender(app());
    expect(status.textContent).toBe("");
    await screen.findByRole("button", { name: "Restart" });
    expect(status.textContent).toBe("Ummka 1.2.0 installed");
  },
);

test("closing Application during replacement hands Restart to the workspace", async () => {
  const version = "1.2.0";
  let available = false;
  let finish!: () => void;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update" && available)
      return { version, downloaded: false, appImage: true };
    if (cmd === "install_app_update")
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    return null;
  });
  const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("files");
  const app = (show: boolean) => (
    <AppUpdates language="en">
      <UpdateNotice saveDrafts={save} />
      {show && <UpdateSettings language="en" saveDrafts={save} />}
    </AppUpdates>
  );
  const view = render(app(true));
  await screen.findByText(/is up to date/);
  available = true;
  await click("Check now");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(1));
  view.rerender(app(false));
  finish();
  await screen.findByText("Ummka 1.2.0 installed");
  view.rerender(app(true));
  expect(screen.getAllByRole("button", { name: "Restart" })).toHaveLength(1);
  view.rerender(app(false));
  await click("Restart");
  await screen.findByText("Send or remove the attachments in your drafts");
  expect(save).toHaveBeenCalledOnce();
  expect(calls("restart_app_update")).toHaveLength(0);
  expect(calls("install_app_update")).toHaveLength(1);
});

test("the entry restart prompt carries into the workspace and checks drafts there", async () => {
  const version = "1.2.0";
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version, downloaded: false, appImage: true };
    return null;
  });
  const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("files");
  const { rerender } = render(
    <AppUpdates language="en">
      <EntryUpdateNotice />
    </AppUpdates>,
  );
  await screen.findByRole("button", { name: "Restart" });
  rerender(
    <AppUpdates language="en">
      <UpdateNotice saveDrafts={save} />
    </AppUpdates>,
  );
  await click("Restart");
  await screen.findByText("Send or remove the attachments in your drafts");
  expect(save).toHaveBeenCalledOnce();
  expect(calls("check_app_update")).toHaveLength(1);
  expect(calls("restart_app_update")).toHaveLength(0);
});

test("retrying a rejected AppImage restart checks workspace drafts again", async () => {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "check_app_update")
      return { version: "1.2.0", downloaded: false, appImage: true };
    if (cmd === "restart_app_update") throw Error("AppImage moved");
    return null;
  });
  const save = vi
    .fn<SaveUpdateDrafts>()
    .mockResolvedValueOnce("ready")
    .mockResolvedValue("editing");
  mount(save, true);
  await click("Перезапустить");
  await screen.findByText("Не удалось перезапустить Ummka");
  await click("Перезапустить ещё раз");
  await screen.findByText("Завершите правку сообщения");
  expect(save).toHaveBeenCalledTimes(2);
  expect(calls("restart_app_update")).toHaveLength(1);
  expect(calls("install_app_update")).toHaveLength(1);
});

test.each([false, true])(
  "AppImage retries verified replacement offline (failed manual check %s)",
  async (checkAgain) => {
    let downloaded = false;
    let attempts = 0;
    const version = "1.2.0";
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return attempts > 1 ? version : null;
      if (cmd === "check_app_update") {
        if (attempts) throw Error("offline");
        return { version, downloaded, appImage: true };
      }
      if (cmd === "download_app_update") downloaded = true;
      if (cmd === "install_app_update" && ++attempts === 1)
        throw Error("read only");
    });
    const save = vi.fn<SaveUpdateDrafts>().mockResolvedValue("ready");
    mount(save, true);
    await screen.findByText("Не удалось установить обновление");
    if (checkAgain) {
      await click("Проверить сейчас");
      await screen.findByText(
        "Не удалось проверить обновления. Ummka 1.2.0 загружена",
      );
    }
    await click("Повторить");
    await screen.findByText("Ummka 1.2.0 установлена");
    expect(calls("check_app_update")).toHaveLength(checkAgain ? 2 : 1);
    expect(calls("install_app_update")).toEqual([
      ["install_app_update", { version }],
      ["install_app_update", { version }],
    ]);
    expect(calls("download_app_update")).toHaveLength(1);
    expect(calls("restart_app_update")).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    await click("Перезапустить");
    await waitFor(() => expect(calls("restart_app_update")).toHaveLength(1));
    expect(save).toHaveBeenCalledOnce();
  },
);

test.each(["retry", "offline check", "new offer"])(
  "AppImage recovers from an interrupted download with %s",
  async (action) => {
    let downloads = 0;
    let installed = false;
    const initial = "1.3.0";
    const version = action === "new offer" ? "1.4.0" : initial;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return installed ? version : null;
      if (cmd === "check_app_update") {
        if (downloads && action !== "new offer")
          throw Error("manifest offline");
        return {
          version: downloads ? version : initial,
          downloaded: false,
          appImage: true,
        };
      }
      if (cmd === "download_app_update" && ++downloads === 1) {
        throw Error("interrupted");
      }
      if (cmd === "install_app_update") installed = true;
    });
    mount(undefined, true);
    await screen.findByText("Не удалось скачать обновление");
    expect(calls("install_app_update")).toHaveLength(0);
    if (action !== "retry") await click("Проверить сейчас");
    if (action === "offline check")
      await screen.findByText("Не удалось проверить обновления");
    if (action !== "new offer") await click("Повторить");
    await screen.findByText(`Ummka ${version} установлена`);
    expect(calls("check_app_update")).toHaveLength(action === "retry" ? 1 : 2);
    expect(calls("download_app_update")).toEqual([
      ["download_app_update", { version: initial }],
      ["download_app_update", { version }],
    ]);
    expect(calls("install_app_update")).toEqual([
      ["install_app_update", { version }],
    ]);
    expect(calls("restart_app_update")).toHaveLength(0);
  },
);
