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
import * as platform from "../build-platform";
import { AppUpdates, UpdateNotice } from "../updates/AppUpdates";
import * as updates from "../updates/client";
import { EntryWindow } from "./EntryWindow";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));

afterEach(cleanup);

test("keeps content in one main landmark and Back outside the drag target", () => {
  const goBack = vi.fn();
  const { rerender } = render(
    <EntryWindow>
      <h1>Connect a server</h1>
    </EntryWindow>,
  );
  expect(
    within(screen.getByRole("main")).getByRole("heading").textContent,
  ).toBe("Connect a server");
  const mobile = ["android", "ios"].includes(
    process.env.TAURI_ENV_PLATFORM ?? "",
  );
  expect(screen.getByRole("main").closest("[data-mobile]") !== null).toBe(
    mobile,
  );
  expect(screen.queryByRole("button")).toBeNull();
  rerender(
    <EntryWindow back={{ label: "Go back", activate: goBack }}>
      <input aria-label="Server address" />
    </EntryWindow>,
  );
  const back = screen.getByRole("button", { name: "Go back" });
  expect(back.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(
    screen.getByRole("textbox").closest("[data-tauri-drag-region]"),
  ).toBeNull();
  fireEvent.click(back);
  expect(goBack).toHaveBeenCalledOnce();
});

test("the background offer is retained through sign-in without putting updater controls on the connection screen", async () => {
  const check = vi
    .spyOn(updates, "checkUpdate")
    .mockResolvedValue({ version: "0.1.8", downloaded: false });
  let finish!: () => void;
  const transfer = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const download = vi
    .spyOn(updates, "downloadUpdate")
    .mockReturnValue(transfer);
  const removeMenu = vi.fn();
  const native = vi
    .spyOn(updates, "nativeUpdateMenu")
    .mockReturnValue(removeMenu);
  const release = vi
    .spyOn(platform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const mac = vi
    .spyOn(platform, "usesMacOSOverlay", "get")
    .mockReturnValue(true);
  try {
    const { rerender } = render(
      <AppUpdates language="en">
        <EntryWindow>Connect</EntryWindow>
      </AppUpdates>,
    );
    await waitFor(() => expect(check).toHaveBeenCalledOnce());
    expect(native).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /updates/i })).toBeNull();
    expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
    rerender(
      <AppUpdates language="en">
        <UpdateNotice />
      </AppUpdates>,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    await waitFor(() =>
      expect(status.textContent).toBe("Ummka 0.1.8 is available"),
    );
    expect(screen.getByRole("status")).toBe(status);
    fireEvent.click(await screen.findByRole("button", { name: "Download" }));
    expect(check).toHaveBeenCalledOnce();
    rerender(
      <AppUpdates language="en">
        <EntryWindow>Connect</EntryWindow>
      </AppUpdates>,
    );
    expect(
      screen.queryByRole("button", { name: /download|updates/i }),
    ).toBeNull();
    expect(removeMenu).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(screen.queryByRole("region", { name: "Ummka updates" })).toBeNull();
    rerender(
      <AppUpdates language="en">
        <UpdateNotice />
      </AppUpdates>,
    );
    await screen.findByText("Ummka 0.1.8 downloaded");
    expect(download).toHaveBeenCalledExactlyOnceWith("0.1.8");
    expect(check).toHaveBeenCalledOnce();
  } finally {
    download.mockRestore();
    check.mockRestore();
    native.mockRestore();
    release.mockRestore();
    mac.mockRestore();
  }
});

test("an updater build without a native check command starts no check", () => {
  const available = vi
    .spyOn(platform, "updatesFromGitHub", "get")
    .mockReturnValue(true);
  const mac = vi
    .spyOn(platform, "usesMacOSOverlay", "get")
    .mockReturnValue(false);
  const target = vi
    .spyOn(platform, "targetPlatform", "get")
    .mockReturnValue("windows");
  const android = vi.spyOn(platform, "isAndroid", "get").mockReturnValue(false);
  const check = vi.spyOn(updates, "checkUpdate").mockResolvedValue(null);
  try {
    render(
      <AppUpdates language="en">
        <EntryWindow>Connect</EntryWindow>
      </AppUpdates>,
    );
    expect(screen.getByText("Connect")).toBeTruthy();
    expect(check).not.toHaveBeenCalled();
  } finally {
    check.mockRestore();
    target.mockRestore();
    android.mockRestore();
    mac.mockRestore();
    available.mockRestore();
  }
});
