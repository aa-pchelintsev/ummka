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
function debOffer(
  install: () => Promise<void>,
  lock?: () => boolean | null,
  download?: () => Promise<void>,
) {
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    switch (cmd) {
      case "installed_app_update":
        return null;
      case "check_app_update":
        return { version: "1.0.0", downloaded: false };
      case "download_app_update":
        return download?.();
      case "install_app_update":
        return install();
      case "deb_installer_busy":
        return lock?.();
      case "open_external_post_link":
        return;
      default:
        throw Error(cmd);
    }
  });
}

function workspace(settings: boolean, language: "ru" | "en" = "ru") {
  return (
    <AppUpdates language={language}>
      <UpdateNotice />
      {settings && (
        <dialog open>
          <UpdateSettings language={language} />
        </dialog>
      )}
    </AppUpdates>
  );
}

test.each(["card", "settings"])(
  "DEB from %s waits for authorization and installation, then retries a cancellation without downloading again",
  async (source) => {
    let cancel!: (reason: string) => void;
    debOffer(
      () =>
        new Promise<void>((_, reject) => {
          cancel = reject;
        }),
    );
    const settings = source === "settings";
    const { rerender } = render(workspace(settings));
    await click("Скачать");
    const install = await screen.findByRole("button", { name: "Установить" });
    install.focus();
    fireEvent.click(install);
    expect(screen.getByText("Идёт установка…")).toBeTruthy();
    expect(install.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(install);
    fireEvent.click(install);
    if (!settings) rerender(workspace(true));
    const check = screen.getByRole<HTMLButtonElement>("button", {
      name: "Проверить сейчас",
    });
    expect(check.disabled).toBe(true);
    fireEvent.click(check);
    expect(calls("check_app_update")).toHaveLength(1);
    expect(calls("install_app_update")).toHaveLength(1);
    await act(async () => cancel("deb-cancelled"));
    expect(check.disabled).toBe(false);
    expect(screen.getByText("Установка отменена")).toBeTruthy();
    expect(screen.queryByText("Сохранить .deb…")).toBeNull();
    expect(screen.queryByText("Инструкция по ручной установке")).toBeNull();
    if (settings) expect(install.isConnected).toBe(true);
    rerender(workspace(false));
    await screen.findByText("Установка отменена");
    await click("Установить");
    expect(calls("install_app_update")).toHaveLength(2);
    expect(calls("download_app_update")).toHaveLength(1);
    await act(async () => cancel("deb-cancelled"));
  },
);

test("closing Settings keeps the DEB progress and result until the card is dismissed", async () => {
  let fail!: (reason: string) => void;
  debOffer(
    () =>
      new Promise<void>((_, reject) => {
        fail = reject;
      }),
  );
  const { rerender } = render(workspace(true));
  await click("Скачать");
  await click("Установить");
  rerender(workspace(false));
  await screen.findByText("Идёт установка…");
  await act(async () => fail("deb-authorization"));
  await screen.findByText(/получить права/);
  await click("Скрыть до следующей проверки");
  rerender(workspace(true));
  await screen.findByText(/получить права/);
  rerender(workspace(false));
  expect(screen.queryByText(/получить права/)).toBeNull();
  expect(calls("install_app_update")).toHaveLength(1);
});

test.each([
  { reason: "deb-authorization", settings: false, message: /получить права/ },
  { reason: "deb-apt", settings: true, message: /APT не смог/ },
])(
  "a daily check due during installation preserves $reason recovery",
  async ({ reason, settings, message }) => {
    let offer = { version: "1.0.0", downloaded: false };
    let fail!: (reason: string) => void;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") return offer;
      if (cmd === "download_app_update") {
        offer = { ...offer, downloaded: true };
        return;
      }
      if (cmd === "install_app_update")
        return new Promise<void>((_, reject) => {
          fail = reject;
        });
      if (cmd === "save_deb_update") return true;
      throw Error(cmd);
    });
    const start = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(start);
    async function wakeAfterDays(days: number) {
      clock.mockReturnValue(start + days * day);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
    }
    try {
      const { rerender } = render(workspace(settings));
      await click("Скачать");
      clock.mockReturnValue(start + day - 1000);
      await click("Установить");
      await wakeAfterDays(1);
      expect(calls("check_app_update")).toHaveLength(1);
      await act(async () => fail(reason));
      expect(calls("check_app_update")).toHaveLength(2);
      for (const showSettings of [settings, !settings]) {
        rerender(workspace(showSettings));
        expect(screen.getByText(message)).toBeTruthy();
        expect(screen.getByText("Повторить установку")).toBeTruthy();
        expect(screen.getByText("Сохранить .deb…")).toBeTruthy();
        expect(screen.getByText("Инструкция по ручной установке")).toBeTruthy();
      }
      await click("Сохранить .deb…");
      await screen.findByText(/Пакет сохранён/);
      await wakeAfterDays(2);
      expect(calls("check_app_update")).toHaveLength(3);
      expect(screen.getByText(/Пакет сохранён/)).toBeTruthy();
      expect(screen.queryByText("Сохранить .deb…")).toBeNull();
      offer = { version: "1.1.0", downloaded: false };
      await wakeAfterDays(3);
      expect(screen.getByText(/Ummka 1\.1\.0/)).toBeTruthy();
      expect(screen.getByText("Скачать")).toBeTruthy();
      expect(screen.queryByText("Повторить установку")).toBeNull();
      expect(calls("download_app_update")).toHaveLength(1);
      expect(calls("install_app_update")).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  },
);

test.each([
  ["deb-authorization", "получить права", "authorize installation"],
  ["deb-apt", "в терминале", "in the terminal"],
  ["deb-network", "подключение к интернету", "internet connection"],
  ["deb-missing", "Обновите список пакетов", "Refresh the package list"],
  [
    "deb-interrupted",
    "Завершите настройку пакетов",
    "finish configuring packages",
  ],
  ["deb-space", "Освободите место", "Free up space"],
  [
    "deb-dependencies",
    "версий системных пакетов",
    "versions of system packages",
  ],
  ["deb-conflict", "удаления пакетов", "remove or downgrade"],
])(
  "DEB %s explains recovery, opens the guide and reuses the download",
  async (reason, ru, en) => {
    debOffer(() => Promise.reject(reason));
    const app = (language: "ru" | "en") => (
      <AppUpdates language={language}>
        <UpdateNotice />
      </AppUpdates>
    );
    const { rerender } = render(app("ru"));
    await click("Скачать");
    await click("Установить");
    await screen.findByText("Повторить установку");
    expect(screen.getByRole("status").textContent).toContain(ru);
    rerender(app("en"));
    expect(screen.getByRole("status").textContent).toContain(en);
    expect(screen.getByRole("button", { name: "Save .deb…" })).toBeTruthy();
    fireEvent.click(
      screen.getByRole("link", { name: "Manual installation instructions" }),
    );
    expect(calls("open_external_post_link")).toEqual([
      [
        "open_external_post_link",
        {
          href: "https://github.com/muxx/ummka/blob/master/docs/linux.md#install-or-update",
        },
      ],
    ]);
    await click("Retry installation");
    await screen.findByText("Retry installation");
    expect(calls("install_app_update")).toHaveLength(2);
    expect(calls("download_app_update")).toHaveLength(1);
  },
);

test.each([false, true])(
  "saving a DEB can be cancelled or retried without a new download (settings %s)",
  async (settings) => {
    debOffer(() => Promise.reject("deb-apt"));
    const { rerender } = render(workspace(settings));
    await click("Скачать");
    await click("Установить");
    const save = await screen.findByRole("button", { name: "Сохранить .deb…" });
    const retry = screen.getByRole("button", { name: "Повторить установку" });
    const message = () => screen.getByText(/APT не смог/).textContent;
    const before = message();
    let cancel!: () => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          cancel = () => resolve(false);
        }),
    );
    save.focus();
    fireEvent.click(save);
    fireEvent.click(save);
    fireEvent.click(retry);
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    if (settings)
      expect(
        screen.getByRole<HTMLButtonElement>("button", {
          name: "Проверить сейчас",
        }).disabled,
      ).toBe(true);
    expect(calls("save_deb_update")).toEqual([
      ["save_deb_update", { version: "1.0.0" }],
    ]);
    expect(calls("install_app_update")).toHaveLength(1);
    await act(async () => cancel());
    expect(message()).toBe(before);
    expect(document.activeElement).toBe(save);
    vi.mocked(invoke).mockRejectedValueOnce("private path");
    fireEvent.click(save);
    await screen.findByText(/Не удалось сохранить пакет/);
    expect(message()).not.toContain("private path");
    vi.mocked(invoke).mockResolvedValueOnce(true);
    fireEvent.click(save);
    await screen.findByText(/Пакет сохранён/);
    const checkSaved = () => {
      expect(
        screen.getByText(
          "Пакет сохранён. Теперь обновление можно установить вручную.",
        ),
      ).toBeTruthy();
      expect(screen.queryByText(/APT не смог/)).toBeNull();
      expect(screen.queryByText(/Не удалось сохранить/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Сохранить .deb…" }),
      ).toBeNull();
      expect(
        screen.getByRole("link", { name: "Инструкция по ручной установке" }),
      ).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "Повторить установку" }),
      ).toBeTruthy();
    };
    checkSaved();
    expect(document.activeElement).toBe(
      screen.getByRole("button", {
        name: settings ? "Проверить сейчас" : "Скрыть до следующей проверки",
      }),
    );
    rerender(workspace(!settings, "en"));
    expect(
      screen.getByText(
        "Package saved. You can now install the update manually.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Manual installation instructions" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save .deb…" })).toBeNull();
    rerender(workspace(!settings));
    checkSaved();
    expect(calls("open_external_post_link")).toHaveLength(0);
    await click("Повторить установку");
    await screen.findByText("Повторить установку");
    expect(message()).toBe(before);
    expect(
      screen.getByRole("button", { name: "Сохранить .deb…" }),
    ).toBeTruthy();
    expect(calls("download_app_update")).toHaveLength(1);
    expect(calls("install_app_update")).toHaveLength(2);
  },
);

test("the instructions link can be retried after a browser error without saving", async () => {
  debOffer(() => Promise.reject("deb-authorization"));
  mount(undefined, true);
  await click("Скачать");
  await click("Установить");
  const guide = await screen.findByRole("link", {
    name: "Инструкция по ручной установке",
  });
  vi.mocked(invoke).mockRejectedValueOnce("no browser");
  fireEvent.click(guide);
  await screen.findByText(/Не удалось открыть браузер/);
  fireEvent.click(guide);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls("open_external_post_link")).toHaveLength(2);
  expect(calls("save_deb_update")).toHaveLength(0);
});

test("DEB waits for the lock, then enables a user-initiated retry and stops polling", async () => {
  let locked = true;
  debOffer(
    () => Promise.reject("deb-busy"),
    () => locked,
  );
  mount(undefined, true);
  await click("Скачать");
  const install = await screen.findByText("Установить");
  vi.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.click(install);
    });
    const retry = screen.getByText("Повторить");
    expect(screen.getByRole("status").textContent).toContain(
      "другая программа",
    );
    expect(retry.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByRole<HTMLButtonElement>("button", {
        name: "Проверить сейчас",
      }).disabled,
    ).toBe(true);
    fireEvent.click(retry);
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(calls("deb_installer_busy")).toHaveLength(2);
    locked = false;
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(calls("deb_installer_busy")).toHaveLength(3);
    expect(screen.getByRole("status").textContent).toContain("освободился");
    expect(retry.getAttribute("aria-disabled")).toBeNull();
    expect(calls("install_app_update")).toHaveLength(1);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(calls("install_app_update")).toHaveLength(2);
    expect(calls("download_app_update")).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("DEB offers a manual retry when lock tracking is unavailable", async () => {
  debOffer(
    () => Promise.reject("deb-busy"),
    () => null,
  );
  mount();
  await click("Скачать");
  await click("Установить");
  await screen.findByText(/Дождитесь завершения/);
  await click("Повторить");
  await waitFor(() => expect(calls("install_app_update")).toHaveLength(2));
});

test.each([true, false])(
  "holding a key cannot repeat an installation or open multiple guides (settings %s)",
  async (settings) => {
    debOffer(() => Promise.reject("deb-authorization"));
    mount(undefined, settings);
    await click("Скачать");
    await click("Установить");
    for (const name of [
      "Сохранить .deb…",
      "Повторить установку",
      "Инструкция по ручной установке",
    ]) {
      const button = await screen.findByRole(
        name === "Инструкция по ручной установке" ? "link" : "button",
        { name },
      );
      for (const key of ["Enter", " "]) {
        expect(fireEvent.keyDown(button, { key, repeat: true })).toBe(false);
      }
    }
  },
);

test.each(["download", "install"])(
  "DEB discards a signature failure during %s",
  async (stage) => {
    const invalid = () => Promise.reject("deb-invalid");
    debOffer(invalid, undefined, stage === "download" ? invalid : undefined);
    mount(undefined, true);
    await click("Скачать");
    if (stage === "install") await click("Установить");
    await screen.findByText(/Подпись файла не прошла проверку ключом Ummka/);
    expect(screen.queryByText("Сохранить .deb…")).toBeNull();
    expect(screen.queryByText("Инструкция по ручной установке")).toBeNull();
    await click("Скачать");
    expect(calls("download_app_update")).toHaveLength(2);
    await screen.findByText(stage === "install" ? "Установить" : "Скачать");
  },
);

test.each([true, false])(
  "DEB release mismatch requires a new check (settings %s)",
  async (settings) => {
    debOffer(() => Promise.reject("deb-identity"));
    const { rerender } = render(workspace(settings));
    await click("Скачать");
    await click("Установить");
    await screen.findByText(/Пакет не соответствует выпуску/);
    expect(screen.queryByText("Сохранить .deb…")).toBeNull();
    expect(screen.queryByText("Инструкция по ручной установке")).toBeNull();
    expect(screen.queryByText("Установить")).toBeNull();
    expect(screen.queryByText("Скачать")).toBeNull();
    await click("Проверить сейчас");
    await screen.findByText("Скачать");
    expect(calls("check_app_update")).toHaveLength(2);
    await click("Скачать");
    await screen.findByText("Установить");
    rerender(workspace(true));
    expect(
      screen.getByRole("dialog").contains(screen.getByText("Установить")),
    ).toBe(true);
  },
);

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
  await click("Повторить установку");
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
