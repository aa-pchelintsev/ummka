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

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
  Channel: class {
    onmessage = () => {};
  },
}));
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
type Progress = { onmessage: (stage: string) => void };
function debOffer(
  install: (progress: Progress) => Promise<string> = async () => "1.0.0",
  lock?: () => boolean | null,
) {
  const mock = {
    version: "1.0.0",
    error: "",
    installed: null as string | null,
    browserError: false,
  };
  vi.mocked(invoke).mockImplementation(async (cmd, args) => {
    switch (cmd) {
      case "installed_app_update":
        return mock.installed;
      case "check_app_update":
        if (mock.error) throw mock.error;
        return { version: mock.version, downloaded: false, apt: true };
      case "install_apt_update":
        return install((args as { progress: Progress }).progress);
      case "deb_installer_busy":
        return lock?.();
      case "open_external_post_link":
        if (mock.browserError) throw Error("offline");
        return;
      case "restart_app_update":
        return;
      default:
        throw Error(cmd);
    }
  });
  return mock;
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

test.each([true, false])(
  "APT joins both surfaces and reports only confirmed installation (settings %s)",
  async (settings) => {
    let channel!: Progress;
    let done!: (version: string) => void;
    debOffer(
      (progress) =>
        new Promise((resolve) => {
          channel = progress;
          done = resolve;
        }),
    );
    const { rerender } = render(workspace(settings));
    const update = await screen.findByRole("button", { name: "Обновить" });
    update.focus();
    fireEvent.click(update);
    expect(document.activeElement).toBe(update);
    expect(
      screen.getByText("Подтвердите обновление в системном окне"),
    ).toBeTruthy();
    fireEvent.click(update);
    expect(calls("install_apt_update")).toEqual([
      ["install_apt_update", { version: "1.0.0", progress: channel }],
    ]);
    rerender(workspace(!settings));
    for (const [phase, label] of [
      ["checking", "Проверяем пакеты…"],
      ["downloading", "Загружаем Ummka 1.0.0…"],
      ["installing", "Устанавливаем обновление…"],
      ["verifying", "Проверяем установку…"],
    ]) {
      act(() => channel.onmessage(phase));
      expect(screen.getByText(label)).toBeTruthy();
      expect(screen.queryByText("Перезапустить")).toBeNull();
      expect(
        screen
          .getByRole("button", { name: "Обновить" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      if (!settings)
        expect(
          screen.getByRole<HTMLButtonElement>("button", {
            name: "Проверить сейчас",
          }).disabled,
        ).toBe(true);
      fireEvent.click(screen.getByText("Обновить"));
    }
    expect(calls("install_apt_update")).toHaveLength(1);
    await act(async () => done("1.0.1"));
    act(() => channel.onmessage("downloading"));
    await screen.findByText("Ummka 1.0.1 установлена");
    await click("Перезапустить");
    expect(calls("restart_app_update")).toEqual([
      ["restart_app_update", { version: "1.0.1" }],
    ]);
    expect(calls("download_app_update")).toHaveLength(0);
    expect(calls("install_app_update")).toHaveLength(0);
  },
);

test.each([true, false])(
  "APT cancellation, focus, guide errors and explicit retry (settings %s)",
  async (settings) => {
    const install = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce("deb-cancelled")
      .mockRejectedValueOnce("deb-authorization")
      .mockResolvedValue("1.0.0");
    const mock = debOffer(install);
    render(workspace(settings, "en"));
    await click("Update");
    await screen.findByText("Update cancelled");
    await click("Update");
    const guide = await screen.findByRole("link", {
      name: "Update instructions",
    });
    const retry = screen.getByRole("button", { name: "Retry" });
    for (const button of [guide, retry]) {
      for (const key of ["Enter", " "])
        expect(fireEvent.keyDown(button, { key, repeat: true })).toBe(false);
    }
    mock.browserError = true;
    fireEvent.click(guide);
    await screen.findByText("Couldn’t open the browser. Try again.");
    mock.browserError = false;
    fireEvent.click(guide);
    expect(calls("open_external_post_link")).toHaveLength(2);
    expect(guide.getAttribute("href")).toMatch(/#troubleshoot-apt$/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(install).toHaveBeenCalledTimes(2);
    fireEvent.click(retry);
    await screen.findByText("Ummka 1.0.0 installed");
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test.each(["deb-unconfigured", "deb-held"])(
  "%s offers help without an installer or a fabricated version",
  async (error) => {
    const mock = debOffer();
    mock.error = error;
    const { rerender } = render(workspace(false));
    const link = await screen.findByRole("link");
    expect(link.getAttribute("href")).toContain(
      error === "deb-held" ? "#troubleshoot-apt" : "#get-updates",
    );
    expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull();
    expect(screen.queryByText(/1\.0\.0/)).toBeNull();
    rerender(workspace(true));
    mock.error = "";
    await click("Проверить сейчас");
    await screen.findByRole("button", { name: "Обновить" });
    expect(calls("install_apt_update")).toHaveLength(0);
  },
);
test.each([
  "deb-network",
  "deb-space",
  "deb-missing",
  "deb-dependencies",
  "deb-conflict",
  "deb-interrupted",
  "deb-apt",
  "deb-busy",
])(
  "%s retains recovery for the same version but replaces it for a new offer",
  async (error) => {
    const mock = debOffer(
      () => Promise.reject(error),
      () => null,
    );
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      mount();
      await click("Обновить");
      await screen.findByRole("link", { name: "Инструкция по обновлению" });
      const message = screen.getByRole("status").textContent;
      clock.mockReturnValue(now + 86400000);
      await act(async () => {
        fireEvent(document, new Event("visibilitychange"));
      });
      expect(calls("check_app_update")).toHaveLength(2);
      expect(screen.getByRole("status").textContent).toBe(message);
      mock.version = "1.0.1";
      clock.mockReturnValue(now + 2 * 86400000);
      await act(async () => {
        fireEvent(document, new Event("visibilitychange"));
      });
      await screen.findByText("Ummka 1.0.1");
      expect(calls("install_apt_update")).toHaveLength(1);
    } finally {
      clock.mockRestore();
    }
  },
);

test.each([
  ["ru", "права доступа", "Обновить"],
  ["en", "permissions", "Update"],
] as const)(
  "unsafe APT permissions explain the problem on both surfaces in %s",
  async (language, reason, update) => {
    const mock = debOffer();
    mock.error = "deb-permissions";
    const { rerender } = render(workspace(false, language));
    for (const settings of [false, true]) {
      rerender(workspace(settings, language));
      await screen.findByText(new RegExp(reason));
      const link = screen.getByRole("link");
      expect(link.getAttribute("href")).toContain("#troubleshoot-apt");
      expect(screen.queryByRole("button", { name: update })).toBeNull();
    }
    expect(calls("install_apt_update")).toHaveLength(0);
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test.each([
  "deb-invalid",
  "deb-identity",
  "deb-permissions",
  "deb-unknown",
  "unexpected",
])(
  "%s requires verification and cannot retry stale approval",
  async (error) => {
    const mock = debOffer(() => Promise.reject(error));
    const { rerender } = render(workspace(false));
    await click("Обновить");
    await screen.findByRole("button", { name: "Проверить сейчас" });
    expect(screen.queryByText("Перезапустить")).toBeNull();
    expect(screen.queryByText("Повторить")).toBeNull();
    rerender(workspace(true));
    mock.installed = "1.0.1";
    await click("Проверить сейчас");
    await screen.findByText("Ummka 1.0.1 установлена");
    expect(calls("check_app_update")).toHaveLength(1);
    expect(calls("install_apt_update")).toHaveLength(1);
  },
);

test("a daily check cannot displace an authorization prompt or retry on its own", async () => {
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    let finish!: (reason: string) => void;
    debOffer(
      () =>
        new Promise((_, reject) => {
          finish = reject;
        }),
    );
    const { rerender } = render(workspace(false));
    await click("Обновить");
    clock.mockReturnValue(now + 86400000);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(calls("check_app_update")).toHaveLength(1);
    expect(
      screen.getByText("Подтвердите обновление в системном окне"),
    ).toBeTruthy();
    rerender(workspace(true, "en"));
    expect(
      screen.getByText("Confirm the update in the system dialog"),
    ).toBeTruthy();
    await act(async () => finish("deb-cancelled"));
    await screen.findByText("Update cancelled");
    await waitFor(() => expect(calls("check_app_update")).toHaveLength(2));
    expect(screen.getByText("Update cancelled")).toBeTruthy();
    expect(calls("install_apt_update")).toHaveLength(1);
  } finally {
    clock.mockRestore();
  }
});

test("dismissing the card while the offer changes keeps the new decision in Settings", async () => {
  let finish!: (reason: string) => void;
  const mock = debOffer(
    () =>
      new Promise((_, reject) => {
        finish = reject;
      }),
  );
  const { rerender } = render(workspace(false));
  await click("Обновить");
  await click("Скрыть до следующей проверки");
  mock.version = "1.0.1";
  await act(async () => finish("deb-changed"));
  expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull();
  rerender(workspace(true));
  await screen.findByText("Доступна Ummka 1.0.1");
  expect(calls("install_apt_update")).toHaveLength(1);
});

test("a replacement offer requires a new click", async () => {
  const mock = debOffer(() => Promise.reject("deb-changed"));
  mount();
  await screen.findByText("Ummka 1.0.0");
  mock.version = "1.0.1";
  await click("Обновить");
  await screen.findByText("Ummka 1.0.1");
  expect(calls("install_apt_update")).toHaveLength(1);
  expect(calls("check_app_update")).toHaveLength(2);
});
test("an external upgrade and rollback are noticed on focus, drafts only block restart", async () => {
  const mock = debOffer();
  const save = vi
    .fn<SaveUpdateDrafts>()
    .mockResolvedValueOnce("editing")
    .mockResolvedValue("ready");
  mount(save);
  await screen.findByRole("button", { name: "Обновить" });
  mock.installed = "1.0.1";
  fireEvent.focus(window);
  await screen.findByText("Ummka 1.0.1 установлена");
  expect(save).not.toHaveBeenCalled();
  mock.installed = null;
  await act(async () => {
    fireEvent.focus(window);
  });
  expect(screen.queryByText("Перезапустить")).toBeNull();
  mock.installed = "1.0.2";
  fireEvent.focus(window);
  await click("Перезапустить");
  await screen.findByText("Завершите правку сообщения");
  expect(calls("restart_app_update")).toHaveLength(0);
  await click("Повторить");
  await waitFor(() =>
    expect(calls("restart_app_update")).toEqual([
      ["restart_app_update", { version: "1.0.2" }],
    ]),
  );
  expect(calls("install_apt_update")).toHaveLength(0);
});

test("DEB waits for the lock, then enables a user-initiated retry and stops polling", async () => {
  let locked = true;
  debOffer(
    () => Promise.reject("deb-busy"),
    () => locked,
  );
  mount(undefined, true);
  const install = await screen.findByText("Обновить");
  vi.useFakeTimers();
  try {
    await act(async () => {
      fireEvent.click(install);
    });
    const retry = screen.getByText("Повторить");
    expect(screen.getByRole("status").textContent).toContain(
      "Другая программа",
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
    expect(screen.getByRole("status").textContent).toContain("Теперь можно");
    expect(retry.getAttribute("aria-disabled")).toBeNull();
    expect(calls("install_apt_update")).toHaveLength(1);
    await act(async () => {
      fireEvent.click(retry);
    });
    expect(calls("install_apt_update")).toHaveLength(2);
    expect(calls("download_app_update")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

test.each(["download_app_update", "install_app_update"])(
  "connecting APT before %s requires a fresh decision even for the same version",
  async (operation) => {
    let apt = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update")
        return { version: "1.0.0", downloaded: false, apt };
      if (cmd === operation) {
        apt = true;
        throw "deb-changed";
      }
      if (cmd !== "download_app_update") throw Error(cmd);
    });
    mount(undefined, operation === "install_app_update");
    await click("Скачать");
    if (operation === "install_app_update") await click("Установить");
    await screen.findByRole("button", { name: "Обновить" });
    expect(calls("check_app_update")).toHaveLength(2);
    expect(calls("install_apt_update")).toHaveLength(0);
    expect(screen.queryByText("Установить")).toBeNull();
    expect(screen.queryByText("Скачать")).toBeNull();
  },
);

test("disconnecting APT cannot download a replacement without a click", async () => {
  let apt = true;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return null;
    if (cmd === "check_app_update")
      return { version: "1.0.0", downloaded: false, apt };
    if (cmd === "install_apt_update") {
      apt = false;
      throw "deb-changed";
    }
    throw Error(cmd);
  });
  mount();
  await click("Обновить");
  await screen.findByRole("button", { name: "Скачать" });
  expect(calls("check_app_update")).toHaveLength(2);
  expect(calls("download_app_update")).toHaveLength(0);
  expect(calls("install_app_update")).toHaveLength(0);
});

test.each([false, true])(
  "an incomplete APT setup invalidates the open offer before authorization (settings %s)",
  async (settings) => {
    let incomplete = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") {
        if (incomplete) throw "deb-unconfigured";
        return { version: "1.0.0", downloaded: false, apt: true };
      }
      if (cmd === "install_apt_update") {
        incomplete = true;
        throw "deb-changed";
      }
      throw Error(cmd);
    });
    mount(undefined, settings);
    await click("Обновить");
    await screen.findByText(/Настройка APT для Ummka не завершена/);
    expect(screen.queryByText("Обновить")).toBeNull();
    expect(screen.queryByText("Повторить")).toBeNull();
    expect(calls("check_app_update")).toHaveLength(2);
    expect(calls("install_apt_update")).toHaveLength(1);
    expect(calls("download_app_update")).toHaveLength(0);
    expect(calls("install_app_update")).toHaveLength(0);
  },
);

test.each([
  "deb-unconfigured",
  "deb-network",
  "deb-invalid",
  "deb-apt",
  "deb-permissions",
  "deb-identity",
  "deb-install",
])(
  "an APT check reporting %s revokes the downloaded GitHub offer",
  async (error) => {
    let apt = false;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update") {
        if (apt) throw error;
        return { version: "1.0.0", downloaded: false };
      }
      if (cmd === "download_app_update") apt = true;
    });
    mount(undefined, true);
    await click("Скачать");
    await screen.findByRole("button", { name: "Установить" });
    await click("Проверить сейчас");
    await screen.findByRole("link");
    expect(screen.queryByText("Установить")).toBeNull();
    expect(screen.queryByText("Скачать")).toBeNull();
    if (screen.queryByText("Повторить")) {
      await click("Повторить");
      await waitFor(() => expect(calls("check_app_update")).toHaveLength(3));
    }
    expect(calls("download_app_update")).toHaveLength(1);
    expect(calls("install_app_update")).toHaveLength(0);
    expect(calls("install_apt_update")).toHaveLength(0);
  },
);

test.each(["deb-held", "deb-busy", "deb-changed"])(
  "a %s result after preparing the GitHub DEB stops the handoff",
  async (reason) => {
    let installed: string | null = null;
    vi.mocked(invoke).mockImplementation(async (cmd) => {
      if (cmd === "installed_app_update") return installed;
      if (cmd === "check_app_update")
        return { version: "1.0.0", downloaded: true };
      if (cmd === "install_app_update") {
        if (reason === "deb-changed") installed = "1.0.0";
        throw reason;
      }
      if (cmd === "deb_installer_busy") return true;
      throw Error(cmd);
    });
    mount();
    await click("Установить");
    if (reason === "deb-held") await screen.findByText(/заблокированы/);
    if (reason === "deb-busy") await screen.findByText(/Другая программа/);
    if (reason === "deb-changed") await screen.findByText("Перезапустить");
    expect(screen.queryByText("Установить")).toBeNull();
    expect(calls("install_app_update")).toHaveLength(1);
    expect(calls("install_apt_update")).toHaveLength(0);
    expect(calls("download_app_update")).toHaveLength(0);
  },
);

test("a system upgrade during a GitHub download preflight offers restart when APT finishes", async () => {
  let installed: string | null = null;
  vi.mocked(invoke).mockImplementation(async (cmd) => {
    if (cmd === "installed_app_update") return installed;
    if (cmd === "check_app_update")
      return { version: "1.0.0", downloaded: false };
    if (cmd === "download_app_update") throw "deb-busy";
    if (cmd === "deb_installer_busy") return !installed;
    throw Error(cmd);
  });
  mount();
  const download = await screen.findByText("Скачать");
  vi.useFakeTimers();
  try {
    await act(async () => fireEvent.click(download));
    expect(screen.getByText(/Другая программа/)).toBeTruthy();
    installed = "1.0.0";
    await act(() => vi.advanceTimersByTimeAsync(2500));
    expect(screen.getByText("Перезапустить")).toBeTruthy();
    expect(calls("download_app_update")).toHaveLength(1);
    expect(calls("install_app_update")).toHaveLength(0);
    expect(calls("install_apt_update")).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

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
  expect(calls("install_apt_update")).toHaveLength(0);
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

for (const settings of [false, true]) {
  test.each(["deb-index-offline", "deb-archive-offline"])(
    `explicit GitHub transport with the APT installer for %s (settings=${settings})`,
    async (failure) => {
      vi.mocked(invoke).mockImplementation(async (cmd, args) => {
        if (cmd === "installed_app_update") return null;
        const github = (args as { github?: boolean })?.github;
        if (cmd === "check_app_update") {
          if (!github && failure === "deb-index-offline") throw failure;
          return { version: "1.0.0", downloaded: false, apt: true };
        }
        if (cmd === "install_apt_update") {
          if (!github) throw failure;
          return "1.0.0";
        }
        throw Error(cmd);
      });
      mount(undefined, settings);
      if (failure === "deb-index-offline") {
        await screen.findByText("Сервер APT недоступен.");
        expect(calls("check_app_update")).toHaveLength(1);
        await click("Проверить на GitHub");
        await screen.findByText("На GitHub доступна Ummka 1.0.0");
        expect(calls("check_app_update")[1][1]).toEqual({ github: true });
        expect(calls("install_apt_update")).toHaveLength(0);
      } else {
        await click("Обновить");
        await screen.findByText("APT не смог скачать Ummka 1.0.0.");
        expect(calls("check_app_update")).toHaveLength(1);
        expect(calls("install_apt_update")).toHaveLength(1);
      }
      await click("Обновить с GitHub");
      await screen.findByRole("button", { name: "Перезапустить" });
      expect(calls("install_apt_update").at(-1)?.[1]).toMatchObject({
        github: true,
        version: "1.0.0",
      });
      expect(calls("download_app_update")).toHaveLength(0);
      expect(calls("install_app_update")).toHaveLength(0);
    },
  );
}

test.each([
  "deb-network",
  "deb-invalid",
  "deb-permissions",
  "deb-held",
  "deb-cancelled",
  "deb-dependencies",
])("does not suggest an alternate download for %s", async (reason) => {
  debOffer(async () => {
    throw reason;
  });
  mount();
  await click("Обновить");
  await waitFor(() => expect(calls("install_apt_update")).toHaveLength(1));
  expect(screen.queryByText(/GitHub/)).toBeNull();
  expect(calls("check_app_update")).toHaveLength(1);
});

test.each([true, false])(
  "cancelling GitHub leaves one regular APT check (settings=%s)",
  async (settings) => {
    vi.mocked(invoke).mockImplementation(async (cmd, args) => {
      if (cmd === "installed_app_update") return null;
      if (cmd === "check_app_update")
        return { version: "1.0.0", downloaded: false, apt: true };
      if (cmd === "install_apt_update")
        throw (args as { github?: boolean }).github
          ? "deb-cancelled"
          : "deb-archive-offline";
      throw Error(cmd);
    });
    mount(undefined, settings);
    await click("Обновить");
    await click("Обновить с GitHub");
    await screen.findByText("Обновление отменено");
    expect(
      screen.getAllByRole("button", { name: "Проверить сейчас" }),
    ).toHaveLength(1);
    await click("Проверить сейчас");
    await screen.findByRole("button", { name: "Обновить" });
    expect(calls("check_app_update")).toEqual([
      ["check_app_update"],
      ["check_app_update"],
    ]);
    expect(calls("install_apt_update")).toHaveLength(2);
  },
);
