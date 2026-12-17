import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { stubPlayback } from "../device/notification-playback.test-utils.ts";
import { ChannelNotificationsDialog } from "./ChannelNotificationsDialog.tsx";
import "./workspace-dom.test-utils.ts";

type Props = ComponentProps<typeof ChannelNotificationsDialog>;
const initial = {
  account: {
    desktop: "mention",
    push: "mention",
    desktopNotificationSound: "Bing",
  },
  channel: { desktop: "all" },
};
function setup(overrides: Partial<Props> = {}) {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue(initial);
  const write = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  const props: Props = {
    channelId: "c".repeat(26),
    kind: "O",
    name: "Release runway",
    account: {
      readChannelNotifications: read,
      updateChannelNotifications: write,
    },
    online: true,
    collapsed: true,
    language: "en",
    saved: vi.fn(),
    back: vi.fn(),
    dismiss: vi.fn(),
    sessionIssue: vi.fn(),
    ...overrides,
  };
  const view = render(<ChannelNotificationsDialog {...props} />);
  return { props, read, write, view };
}
afterEach(cleanup);
const button = (name: string) => screen.getByRole("button", { name });
const group = (name: string) => within(screen.getByRole("group", { name }));
test("loads scoped settings and focuses mute; a rejected save keeps edits for manual retry", async () => {
  const { read, write, props } = setup();
  let refuse: (reason: Error) => void = (reason) => {
    throw reason;
  };
  write.mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        refuse = reject;
      }),
  );
  const mute = await screen.findByRole("checkbox", { name: /Mute channel/ });
  expect(document.activeElement).toBe(mute);
  expect(read.mock.calls[0][0]).toBe(props.channelId);
  fireEvent.click(group("On mobile").getByRole("radio", { name: /Nothing/ }));
  const save = button("Save");
  fireEvent.click(save);
  expect(document.activeElement).toBe(save);
  expect(save.getAttribute("aria-disabled")).toBe("true");
  expect(save.matches(":disabled")).toBe(false);
  expect(fireEvent.pointerDown(save)).toBe(false);
  fireEvent.click(save);
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => refuse(new TypeError("connection lost")));
  await screen.findByRole("alert");
  expect(document.activeElement).toBe(save);
  expect(save.hasAttribute("aria-disabled")).toBe(false);
  expect(props.dismiss).not.toHaveBeenCalled();
  expect(
    group("On mobile").getByRole<HTMLInputElement>("radio", { name: /Nothing/ })
      .checked,
  ).toBe(true);
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(props.dismiss).toHaveBeenCalledOnce();
  expect(props.saved).toHaveBeenCalledOnce();
  expect(write.mock.calls.map((call) => call.slice(0, 2))).toEqual([
    [props.channelId, { push: "none" }],
    [props.channelId, { push: "none" }],
  ]);
});
test("no changes and cancellation never submit; grouped mentions, mute and reset retain choices", async () => {
  const { write, props } = setup({ kind: "G" });
  const mute = await screen.findByRole("checkbox", {
    name: /Mute conversation/,
  });
  expect(
    group("On mobile").getByRole<HTMLInputElement>("radio", {
      name: /All new messages/,
    }).checked,
  ).toBe(true);
  fireEvent.click(button("Save"));
  expect(props.dismiss).toHaveBeenCalledOnce();
  fireEvent.click(mute);
  expect(
    group("On mobile").getByRole("radio", { name: /Nothing/ }),
  ).toBeTruthy();
  expect(screen.getByText("Conversation muted")).toBeTruthy();
  fireEvent.click(mute);
  fireEvent.click(button("Reset · On desktop"));
  fireEvent.click(button("Cancel"));
  expect(write).not.toHaveBeenCalled();
  expect(props.back).toHaveBeenCalledOnce();
  expect(props.dismiss).toHaveBeenCalledOnce();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(props.back).toHaveBeenCalledTimes(2);
  fireEvent.click(button("Close"));
  expect(props.dismiss).toHaveBeenCalledTimes(2);
  expect(write).not.toHaveBeenCalled();
});
test("ignores duplicate saves and late completions after leaving the account", async () => {
  const { props, write, view } = setup();
  let finish: () => void = () => {};
  write.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Mute channel/ }),
  );
  const form = button("Save").closest("form");
  if (!form) throw Error("Missing notification form");
  fireEvent.submit(form);
  fireEvent.submit(form);
  expect(write).toHaveBeenCalledOnce();
  const account = { ...props.account };
  view.rerender(<ChannelNotificationsDialog {...props} account={account} />);
  expect(write.mock.calls[0][2]?.aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => finish());
  expect(props.dismiss).toHaveBeenCalledOnce();
});
test("retries a failed read and preserves edits while offline", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue(initial);
  const write = vi.fn<Props["account"]["updateChannelNotifications"]>();
  setup({
    online: false,
    account: {
      readChannelNotifications: read,
      updateChannelNotifications: write,
    },
  });
  await screen.findByRole("alert");
  fireEvent.click(button("Try again"));
  fireEvent.click(
    await screen.findByRole("checkbox", { name: /Mute channel/ }),
  );
  fireEvent.click(button("Save"));
  expect(screen.getByRole("alert").textContent).toContain("offline");
  expect(write).not.toHaveBeenCalled();
});
test("account-wide suppression stays accessible; muted settings can be edited ahead of unmuting", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: { channel: "false", push: "all" },
      channel: { markUnread: "mention" },
    });
  const write = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  setup({
    account: {
      readChannelNotifications: read,
      updateChannelNotifications: write,
    },
  });
  const ignore = await screen.findByRole<HTMLInputElement>("checkbox", {
    name: /Ignore mentions/,
  });
  expect(ignore.getAttribute("aria-disabled")).toBe("true");
  ignore.focus();
  expect(document.activeElement).toBe(ignore);
  fireEvent.click(ignore);
  expect(ignore.checked).toBe(true);
  fireEvent.click(group("On mobile").getByRole("radio", { name: /Nothing/ }));
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(write.mock.calls[0][1]).toEqual({ push: "none" });
});
test("a level change or reset keeps hidden channel reply preferences when collapsed threads are off", async () => {
  const account = {
    readChannelNotifications: vi.fn().mockResolvedValue({
      account: { push: "all" },
      channel: { push: "mention", pushThreads: "mention" },
    }),
    updateChannelNotifications: vi.fn().mockResolvedValue(undefined),
  };
  for (const reset of [false, true]) {
    const { props } = setup({ collapsed: false, account });
    await screen.findByRole("group", { name: "On mobile" });
    const mobile = group("On mobile");
    expect(
      mobile.queryByRole("checkbox", { name: /^Replies in threads I follow/u }),
    ).toBeNull();
    fireEvent.click(
      reset
        ? mobile.getByRole("button", { name: /reset/iu })
        : mobile.getByRole("radio", { name: /All new messages/u }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(account.updateChannelNotifications).toHaveBeenLastCalledWith(
      props.channelId,
      { push: "default" },
      expect.any(AbortSignal),
    );
    cleanup();
  }
});

test("reply checkboxes show delivery, explain ignored flags and pin the level on mobile", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: {
        desktop: "mention",
        push: "mention",
        desktopThreads: "mention",
        pushThreads: "mention",
      },
      channel: { desktopThreads: "all", pushThreads: "all" },
    });
  const write = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  const { props } = setup({
    account: {
      readChannelNotifications: read,
      updateChannelNotifications: write,
    },
  });
  const replies = (device: string) =>
    group(device).getByRole<HTMLInputElement>("checkbox", {
      name: /^Replies in threads I follow/u,
    });
  await screen.findByRole("checkbox", { name: /Mute channel/u });
  const desktop = replies("On desktop");
  expect(desktop.checked).toBe(false);
  expect(desktop.getAttribute("aria-disabled")).toBe("true");
  expect(desktop.closest(".notify-check")?.className).toContain("attention");
  const lockedNote = /^This channel saved “notify”, but on desktop/u;
  expect(group("On desktop").getByText(lockedNote)).toBeTruthy();
  fireEvent.click(desktop);
  expect(replies("On desktop").checked).toBe(false);
  const mobile = replies("On mobile");
  expect(mobile.checked).toBe(false);
  expect(
    group("On mobile").getByText(
      "This channel saved “notify”, but while the level is default, your account setting applies: only when mentioned.",
    ),
  ).toBeTruthy();
  const follows = "Follows your account settings.";
  expect(group("On mobile").getByText(follows)).toBeTruthy();
  expect(button("Reset · On mobile")).toBeTruthy();
  fireEvent.click(mobile);
  expect(replies("On mobile").checked).toBe(true);
  expect(
    group("On mobile").getByText(
      "Custom channel setting: level and thread replies no longer follow your account.",
    ),
  ).toBeTruthy();
  expect(
    group("On mobile").getByText(
      "On mobile: Mentions and keywords is now a custom channel setting. Save to apply.",
    ),
  ).toBeTruthy();
  fireEvent.click(
    group("On mobile").getByRole("radio", { name: /All new messages/u }),
  );
  expect(
    group("On mobile").queryByText(/is now a custom channel setting/u),
  ).toBeNull();
  fireEvent.click(button("Reset · On desktop"));
  expect(
    group("On desktop").getByText(
      "On desktop, your account only allows replies that mention you. This channel can’t change that.",
    ),
  ).toBeTruthy();
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(write).toHaveBeenCalledExactlyOnceWith(
    props.channelId,
    { push: "all", desktopThreads: "default" },
    expect.any(AbortSignal),
  );
});
test("group conversations hide reply flags that the server ignores", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: { desktop: "all", push: "all", pushThreads: "all" },
      channel: { push: "mention" },
    });
  setup({
    kind: "G",
    account: {
      readChannelNotifications: read,
      updateChannelNotifications: vi.fn(),
    },
  });
  await screen.findByRole("checkbox", { name: /Mute conversation/u });
  expect(
    screen.queryByRole("checkbox", { name: /^Replies in threads I follow/u }),
  ).toBeNull();
});
test("sound plays only on a user choice, closes on unmount, and saving another setting does not play", async () => {
  const { play, pause } = stubPlayback();
  const { write, view } = setup();
  const sound = await screen.findByRole("button", {
    name: "Sound Bing (default)",
  });
  expect(play).not.toHaveBeenCalled();
  fireEvent.keyDown(sound, { key: "ArrowDown" });
  const options = screen.getByRole("listbox", { name: "Sound" });
  fireEvent.keyDown(options, { key: "End" });
  fireEvent.keyDown(options, { key: "Escape" });
  expect(document.activeElement).toBe(sound);
  expect(play).not.toHaveBeenCalled();

  fireEvent.click(sound);
  const choices = screen.getByRole("dialog", { name: "Sound" });
  const backdrop = { clientX: 900, clientY: 900, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(choices, backdrop);
  fireEvent.pointerUp(choices, backdrop);
  fireEvent.click(choices, backdrop);
  expect(screen.queryByRole("dialog", { name: "Sound" })).toBeNull();
  expect(sound.closest("dialog")?.open).toBe(true);
  expect(document.activeElement).toBe(sound);
  expect(play).not.toHaveBeenCalled();

  fireEvent.click(sound);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  expect(button("Sound Ripple")).toBe(sound);
  expect(document.activeElement).toBe(sound);
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  fireEvent.click(sound);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(write).not.toHaveBeenCalled();
  fireEvent.click(group("On mobile").getByRole("radio", { name: /Nothing/ }));
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  view.unmount();
  expect(pause).toHaveBeenCalledOnce();
  expect(write).not.toHaveBeenCalled();
});

test("an unavailable stored sound remains selected and is untouched by another setting", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: { desktop: "mention", desktopNotificationSound: "Bing" },
      channel: {
        desktop: "all",
        desktopSound: "on",
        desktopNotificationSound: "Starling",
      },
    });
  const updateChannelNotifications = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  const { props } = setup({
    account: { readChannelNotifications: read, updateChannelNotifications },
  });
  const desktop = () => group("On desktop");
  const trigger = await screen.findByRole("button", {
    name: "Sound Starling",
    description: /Custom channel setting/u,
  });
  fireEvent.click(trigger);
  const list = screen.getByRole("listbox", { name: "Sound" });
  const stored = within(list).getByRole("option", {
    name: "Starling",
    selected: true,
    description: "This sound is unavailable",
  });
  expect(stored.getAttribute("aria-disabled")).toBe("true");
  expect(
    within(list).getByRole("option", { name: "Bing (default)" }),
  ).toBeTruthy();
  fireEvent.keyDown(list, { key: "Enter" });
  fireEvent.click(stored);
  expect(list.closest("dialog")?.open).toBe(true);
  const sheet = screen.getByRole("dialog", { name: "Sound" });
  fireEvent(sheet, new Event("cancel", { cancelable: true }));
  expect(document.activeElement).toBe(trigger);
  expect(props.back).not.toHaveBeenCalled();
  expect(updateChannelNotifications).not.toHaveBeenCalled();

  fireEvent.click(desktop().getByRole("radio", { name: /Nothing/u }));
  expect(screen.queryByRole("button", { name: /^Sound/u })).toBeNull();
  fireEvent.click(desktop().getByRole("radio", { name: /All new messages/u }));
  expect(button("Sound Starling")).toBeTruthy();
  fireEvent.click(group("On mobile").getByRole("radio", { name: /Nothing/u }));
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(updateChannelNotifications).toHaveBeenCalledExactlyOnceWith(
    props.channelId,
    { push: "none" },
    expect.any(AbortSignal),
  );
});

test("a saved custom sound equal to the account's stays custom until reset", async () => {
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: { desktop: "all", desktopNotificationSound: "Bing" },
      channel: { desktopSound: "on", desktopNotificationSound: "Bing" },
    });
  const updateChannelNotifications = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  const { props } = setup({
    account: { readChannelNotifications: read, updateChannelNotifications },
  });
  const trigger = await screen.findByRole("button", {
    name: "Sound Bing (default)",
    description: /Custom channel setting, currently matches/u,
  });
  expect(
    trigger.closest(".notify-sound")?.querySelector("em")?.textContent,
  ).toBe("custom");
  fireEvent.click(button("Reset · On desktop"));
  expect(
    trigger.closest(".notify-sound")?.querySelector("b")?.textContent,
  ).toBe("default");
  expect(updateChannelNotifications).not.toHaveBeenCalled();
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(updateChannelNotifications).toHaveBeenCalledExactlyOnceWith(
    props.channelId,
    { desktopSound: "default", desktopNotificationSound: "default" },
    expect.any(AbortSignal),
  );
});

test("empty sound fields inherit and only choosing a sound writes an override", async () => {
  const { play } = stubPlayback();
  const read = vi
    .fn<Props["account"]["readChannelNotifications"]>()
    .mockResolvedValue({
      account: { desktopSound: "true", desktopNotificationSound: "Hello" },
      channel: { desktopSound: "", desktopNotificationSound: "" },
    });
  const updateChannelNotifications = vi
    .fn<Props["account"]["updateChannelNotifications"]>()
    .mockResolvedValue(undefined);
  const { props } = setup({
    account: { readChannelNotifications: read, updateChannelNotifications },
  });
  const sound = await screen.findByRole("button", {
    name: "Sound Hello (default)",
  });
  expect(sound.closest(".notify-sound")?.querySelector("b")?.textContent).toBe(
    "default",
  );
  expect(updateChannelNotifications).not.toHaveBeenCalled();
  expect(play).not.toHaveBeenCalled();
  fireEvent.click(sound);
  fireEvent.click(screen.getByRole("option", { name: "Ripple" }));
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  expect(updateChannelNotifications).not.toHaveBeenCalled();
  fireEvent.click(button("Save"));
  await act(async () => {});
  expect(updateChannelNotifications).toHaveBeenCalledExactlyOnceWith(
    props.channelId,
    { desktopSound: "on", desktopNotificationSound: "Ripple" },
    expect.any(AbortSignal),
  );
});
