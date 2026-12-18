import {
  deferred,
  inboxRow,
  mount,
} from "./workspace-thread-mount.test-utils.tsx";

// Import the workspace fixture first so its native mocks are installed before Tauri loads.

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { isMobile } from "../build-platform.ts";
import { accountProfilesFor } from "../mattermost/account-profile-observations.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { workspaceServerPolicy } from "../mattermost/workspace-preferences.ts";
import {
  design,
  foreign,
  general,
  team,
} from "./workspace-thread.test-utils.ts";

test.each(["channel", "inbox"])(
  "narrowing an open team invite over a %s thread keeps the menu reachable",
  async (source) => {
    let width = 1180;
    vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
      () => width,
    );
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: () => void) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        unobserve(element: Element) {
          observers.delete(element);
        }
        disconnect() {}
      },
    );
    const account = mount(true, true, {
      directoryPermissions: ["invite_user"],
    });
    const inviteUrl =
      "https://chat.example.test/signup_user_complete/?id=invite";
    account.readTeamInviteLink.mockResolvedValue(inviteUrl);
    if (source === "inbox") {
      inboxRow(account);
      fireEvent.click(await screen.findByRole("button", { name: /^Threads/ }));
      fireEvent.click(
        await screen.findByRole("button", { name: /Review this build/ }),
      );
    } else {
      fireEvent.click(
        await screen.findByRole("button", { name: /Open thread/ }),
      );
    }
    const thread = await screen.findByRole("complementary", { name: "Thread" });
    const menu = screen.getByRole("button", { name: /^Team menu,/ });
    const workspace = menu.closest(".workspace-window");
    if (!workspace) throw Error("Missing measured workspace");
    const resize = observers.get(workspace);
    if (!resize) throw Error("Missing workspace resize observer");

    fireEvent.click(menu);
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const invite = await screen.findByRole("dialog", { name: "Invite people" });
    await within(invite).findByText(inviteUrl);
    width = 700;
    act(resize);
    const navigation = workspace.querySelector("[data-drawer-open]");
    expect(navigation?.getAttribute("data-drawer-open")).toBe("true");
    expect(thread.isConnected).toBe(true);

    fireEvent(invite, new Event("cancel", { cancelable: true }));
    expect(invite.isConnected).toBe(false);
    expect(navigation?.getAttribute("data-drawer-open")).toBe("true");
    expect(document.activeElement).toBe(menu);
    fireEvent.click(screen.getByRole("button", { name: "Close channels" }));
    expect(thread.isConnected).toBe(true);
    expect(workspace.querySelector("[data-drawer-open]")).toBeNull();
  },
);

test("the open team invite follows the confirmed email invitation setting", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["invite_user", "add_user_to_team"],
  });
  account.readTeamInviteLink.mockResolvedValue(
    "https://chat.example.test/join",
  );
  account.setServerPolicy({ status: "loading", value: null });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const invite = await screen.findByRole("dialog", { name: "Invite people" });
  const picker = within(invite);
  const search = picker.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  expect(picker.queryByRole("checkbox", { name: /lin@example/ })).toBeNull();

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableEmailInvitations: "true" }, {}),
  });
  const address = await picker.findByRole("checkbox", {
    name: /lin@example.*Email invitation/,
  });
  expect(address).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(invite);

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableEmailInvitations: "false" }, {}),
  });
  expect(picker.queryByRole("checkbox", { name: /lin@example/ })).toBeNull();
  expect(
    picker.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();
});

test("the open team invite follows the confirmed guest invitation setting", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["add_user_to_team", "invite_guest"],
  });
  account.setServerPolicy({ status: "loading", value: null });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const dialog = await screen.findByRole("dialog", { name: "Invite people" });
  const picker = within(dialog);
  expect(picker.queryByRole("tab", { name: "Guests" })).toBeNull();
  const memberSearch = picker.getByRole("searchbox");
  memberSearch.focus();

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  const guestTab = await picker.findByRole("tab", { name: "Guests" });
  expect(document.activeElement).toBe(memberSearch);
  fireEvent.click(guestTab);
  const search = picker.getByRole("searchbox", { name: "Guest email address" });
  fireEvent.change(search, { target: { value: "guest@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });

  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy({ EnableGuestAccounts: "false" }, {}),
  });
  expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(dialog);
  expect(
    picker.getByRole<HTMLInputElement>("checkbox", { name: /guest@example/ })
      .checked,
  ).toBe(true);
  expect(
    picker.getByText("Guest invitations are unavailable for this team."),
  ).toBeTruthy();
  const invite = picker.getByRole("button", { name: "Invite" });
  expect(invite.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(invite);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
  guestTab.focus();
  fireEvent.keyDown(guestTab, { key: "ArrowLeft" });
  const memberTab = picker.getByRole("tab", { name: "Members" });
  expect(document.activeElement).toBe(memberTab);
  expect(memberTab.getAttribute("aria-selected")).toBe("true");
  fireEvent.keyDown(memberTab, { key: "ArrowRight" });
  expect(document.activeElement).toBe(guestTab);
  expect(
    picker.getByRole<HTMLInputElement>("checkbox", { name: /guest@example/ })
      .checked,
  ).toBe(true);
});

test.each(["cold", "cached"] as const)(
  "the team menu picker offers the link and guests without member-add permission (%s)",
  async (start) => {
    const account = mount(true, true, {
      directoryPermissions: ["invite_user", "invite_guest"],
    });
    const link = "https://chat.example.test/join";
    account.readTeamInviteLink.mockResolvedValue(link);
    account.setServerPolicy(
      start === "cold"
        ? { status: "loading", value: null }
        : {
            status: "refreshing",
            value: workspaceServerPolicy(
              { EnableEmailInvitations: "true" },
              {},
            ),
          },
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Invite people" });
    const picker = within(dialog);
    expect(await picker.findByText(link)).toBeTruthy();
    expect(picker.queryByRole("tab", { name: "Guests" })).toBeNull();
    expect(picker.queryByRole("searchbox")).toBeNull();
    expect(picker.queryByRole("button", { name: "Add" })).toBeNull();
    const copy = picker.getByRole("button", { name: "Copy link" });
    copy.focus();
    account.setServerPolicy({
      status: "ready",
      value: workspaceServerPolicy(
        { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
        { IsLicensed: "true", GuestAccounts: "true" },
      ),
    });
    const guests = await picker.findByRole("tab", { name: "Guests" });
    expect(screen.getByRole("dialog", { name: "Invite people" })).toBe(dialog);
    expect(document.activeElement).toBe(copy);
    fireEvent.click(guests);
    expect(
      picker.getByRole("searchbox", { name: "Guest email address" }),
    ).toBeTruthy();
    expect(picker.queryByText(link)).toBeNull();
  },
);

test("the guest chooser keeps the current default when opened during a policy read", async () => {
  const account = mount(true, true, {
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  const policies = deferred<ReadonlyMap<string, boolean>>();
  account.readGuestInviteChannelPolicies.mockReturnValue(policies.promise);
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  await picker.findByText("Loading channels…");
  await act(async () => policies.resolve(new Map([[general, false]])));
  const current = await picker.findByRole<HTMLInputElement>("checkbox", {
    name: "General",
  });
  expect(current.checked).toBe(true);
  fireEvent.click(current);
  fireEvent.click(picker.getByRole("button", { name: "Back" }));
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  expect(
    (await picker.findByRole<HTMLInputElement>("checkbox", { name: "General" }))
      .checked,
  ).toBe(false);
});

test("the guest chooser adds the current channel after a policy retry without replacing a public selection", async () => {
  const support = "s".repeat(26);
  const account = mount(true, true, {
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  let policyAvailable = false;
  account.readGuestInviteChannelPolicies.mockImplementation(async () => {
    if (!policyAvailable) throw new Error("network");
    return new Map([[general, false]]);
  });
  account.searchGuestInviteChannels.mockResolvedValue([
    {
      id: support,
      kind: "O",
      name: "support",
      displayName: "Support",
      purpose: "",
      deleteAt: 0,
      membershipGoverned: false,
    },
  ]);
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(picker.getByRole("button", { name: "Choose" }));
  const retry = await picker.findByRole("button", { name: "Retry" });
  const search = picker.getByRole("searchbox", { name: "Find a channel" });
  fireEvent.change(search, { target: { value: "Support" } });
  fireEvent.click(await picker.findByRole("checkbox", { name: "Support" }));
  policyAvailable = true;
  fireEvent.click(retry);
  fireEvent.change(search, { target: { value: "" } });
  expect(
    (await picker.findByRole<HTMLInputElement>("checkbox", { name: "General" }))
      .checked,
  ).toBe(true);
  fireEvent.click(picker.getByRole("button", { name: "Back" }));
  await picker.findByText("General, Support", { exact: true });
});

test.each([
  "joined policies",
  "public search",
  "search after joined denial",
  "reconnect after joined denial",
  "joined read started before search denial",
  "search denied after joined read",
  "search started before joined denial",
] as const)(
  "the guest chooser applies a denial for a joined public channel from %s",
  async (deniedBy) => {
    const account = mount(true, true, {
      leaveRule: "town-square",
      directoryPermissions: ["invite_guest", "manage_public_channel_members"],
      serverPolicy: {
        status: "ready",
        value: workspaceServerPolicy(
          { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
          { IsLicensed: "true", GuestAccounts: "true" },
        ),
      },
    });
    const eligible = new Map([
      [general, false],
      [design, false],
    ]);
    const policies = account.readGuestInviteChannelPolicies;
    policies.mockResolvedValue(eligible);
    const email = "guest@example.test";
    account.inviteTeamGuests.mockResolvedValue({
      kind: "results",
      results: new Map([[email, "accepted"]]),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    await picker.findByRole("button", { name: "Change" });
    const openChannels = () =>
      fireEvent.click(picker.getByRole("button", { name: "Change" }));
    openChannels();
    fireEvent.click(await picker.findByRole("checkbox", { name: "Design" }));
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    const address = picker.getByRole("searchbox", {
      name: "Guest email address",
    });
    fireEvent.change(address, { target: { value: email } });
    fireEvent.keyDown(address, { key: "Enter" });
    const invite = picker.getByRole("button", { name: "Invite" });
    await waitFor(() =>
      expect(invite.getAttribute("aria-disabled")).toBe("false"),
    );

    const governed = new Map([
      [general, false],
      [design, true],
    ]);
    const pending = deferred<typeof governed>();
    policies.mockReturnValueOnce(pending.promise).mockResolvedValue(governed);
    const reads = policies.mock.calls.length;
    openChannels();
    await waitFor(() => expect(policies).toHaveBeenCalledTimes(reads + 1));
    const restoredBySearch = deniedBy === "search after joined denial";
    if (
      deniedBy !== "joined policies" &&
      deniedBy !== "reconnect after joined denial"
    ) {
      const governedDesign = {
        id: design,
        kind: "O" as const,
        name: "design",
        displayName: "Design",
        purpose: "",
        deleteAt: 0,
        membershipGoverned: true,
      };
      const eligibleDesign = { ...governedDesign, membershipGoverned: false };
      const searchResult = deferred<(typeof governedDesign)[]>();
      account.searchGuestInviteChannels.mockReturnValueOnce(
        searchResult.promise,
      );
      const search = picker.getByRole("searchbox", { name: "Find a channel" });
      fireEvent.change(search, { target: { value: "Design" } });
      await waitFor(() =>
        expect(
          account.searchGuestInviteChannels,
        ).toHaveBeenCalledExactlyOnceWith(
          team.id,
          "Design",
          expect.any(AbortSignal),
        ),
      );
      if (deniedBy === "search denied after joined read") {
        await act(async () => pending.resolve(eligible));
        await act(async () => searchResult.resolve([governedDesign]));
      } else if (deniedBy === "search started before joined denial") {
        await act(async () => pending.resolve(governed));
        await act(async () => searchResult.resolve([eligibleDesign]));
      } else {
        await act(async () => searchResult.resolve([governedDesign]));
        if (restoredBySearch) await act(async () => pending.resolve(governed));
        else if (deniedBy === "joined read started before search denial")
          await act(async () => pending.resolve(eligible));
        else {
          await act(async () => pending.reject(new Error("network")));
          await picker.findByText("Couldn’t load channels.");
        }
      }
      fireEvent.change(search, { target: { value: "" } });
      expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", { name: "General" })
          .checked,
      ).toBe(true);
      account.searchGuestInviteChannels.mockResolvedValueOnce([eligibleDesign]);
      fireEvent.change(search, { target: { value: "design" } });
      const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
        name: "Design",
      });
      expect(restored.checked).toBe(false);
      if (restoredBySearch) {
        fireEvent.click(restored);
        fireEvent.change(search, { target: { value: "" } });
        expect(
          picker.getByRole<HTMLInputElement>("checkbox", { name: "Design" })
            .checked,
        ).toBe(true);
      }
    } else {
      fireEvent.click(picker.getByRole("button", { name: "Back" }));
      expect(invite.getAttribute("aria-disabled")).toBe("true");
      fireEvent.click(invite);
      expect(account.inviteTeamGuests).not.toHaveBeenCalled();

      await act(async () => pending.resolve(governed));
      await picker.findByText(
        "A selected channel is no longer available. Review your selection.",
      );
      expect(invite.getAttribute("aria-disabled")).toBe("true");
      const reconnected = deniedBy === "reconnect after joined denial";
      if (reconnected) {
        const recovery = deferred<typeof eligible>();
        policies
          .mockReturnValueOnce(recovery.promise)
          .mockResolvedValue(eligible);
        await act(async () => account.setOnline(false));
        await act(async () => account.setOnline(true));
        await waitFor(() => expect(policies).toHaveBeenCalledTimes(reads + 2));
        await act(async () => recovery.resolve(eligible));
        await picker.findByText(
          "A selected channel is no longer available. Review your selection.",
        );
        expect(invite.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(invite);
        expect(account.inviteTeamGuests).not.toHaveBeenCalled();
      }
      openChannels();
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", { name: "General" })
          .checked,
      ).toBe(true);
      if (reconnected) {
        const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Design",
        });
        expect(restored.checked).toBe(false);
      } else {
        expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
      }
    }
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    expect(
      picker.getByRole<HTMLInputElement>("checkbox", {
        name: /guest@example.test/,
      }).checked,
    ).toBe(true);
    await waitFor(() =>
      expect(invite.getAttribute("aria-disabled")).toBe("false"),
    );
    fireEvent.click(invite);
    await waitFor(() =>
      expect(account.inviteTeamGuests).toHaveBeenCalledExactlyOnceWith(
        team.id,
        restoredBySearch ? [general, design] : [general],
        [email],
        expect.any(AbortSignal),
      ),
    );
  },
);

test("the guest chooser blocks held Enter between Back and Change", async () => {
  const account = mount(true, true, {
    leaveRule: "town-square",
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  account.readGuestInviteChannelPolicies.mockResolvedValue(
    new Map([[general, false]]),
  );
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  await picker.findByRole("button", { name: "Change" });
  const openChannels = () =>
    fireEvent.click(picker.getByRole("button", { name: "Change" }));
  openChannels();
  const back = picker.getByRole("button", { name: "Back" });
  back.focus();
  expect(fireEvent.keyDown(back, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(back, { key: "Enter" })).toBe(true);
  fireEvent.click(back);
  const change = picker.getByRole("button", { name: "Change" });
  await waitFor(() => expect(document.activeElement).toBe(change));
  expect(fireEvent.keyDown(change, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(change, { key: "Enter" })).toBe(true);
  openChannels();
  expect(picker.getByRole("button", { name: "Back" })).toBeTruthy();
});

test("the guest chooser finds joined channels by their Mattermost names", async () => {
  const account = mount(true, true, {
    leaveRule: "town-square",
    directoryPermissions: ["invite_guest", "manage_public_channel_members"],
  });
  account.readGuestInviteChannelPolicies.mockResolvedValue(
    new Map([
      [general, false],
      [design, false],
    ]),
  );
  account.setServerPolicy({
    status: "ready",
    value: workspaceServerPolicy(
      { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
      { IsLicensed: "true", GuestAccounts: "true" },
    ),
  });
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Invite people" }));
  const picker = within(
    await screen.findByRole("dialog", { name: "Invite people" }),
  );
  fireEvent.click(await picker.findByRole("button", { name: "Change" }));
  await picker.findByRole("checkbox", { name: "Design" });
  fireEvent.change(picker.getByRole("searchbox", { name: "Find a channel" }), {
    target: { value: "TOWN-SQUARE" },
  });
  expect(picker.getByRole("checkbox", { name: "General" })).toBeTruthy();
  expect(picker.queryByRole("checkbox", { name: "Design" })).toBeNull();
});

test.each([
  "selected",
  "unavailable",
  "network",
  "removed",
  "reselected",
  "restored",
  "restored-in-chooser",
  "focused",
  "focus-moved",
] as const)(
  "the guest chooser keeps eligible selections after public search (%s)",
  async (publicResult) => {
    const support = "s".repeat(26);
    const account = mount(true, true, {
      directoryPermissions: ["invite_guest", "manage_public_channel_members"],
    });
    account.readGuestInviteChannelPolicies.mockResolvedValue(
      new Map([
        [general, true],
        [design, false],
      ]),
    );
    const foundSupport = [
      {
        id: support,
        kind: "O" as const,
        name: "support",
        displayName: "Support",
        purpose: "",
        deleteAt: 0,
        membershipGoverned: false,
      },
    ];
    const searchPublic = account.searchGuestInviteChannels;
    searchPublic.mockResolvedValueOnce(foundSupport).mockResolvedValueOnce([]);
    account.inviteTeamGuests.mockResolvedValue({
      kind: "results",
      results: new Map([["guest@example.test", "accepted"]]),
    });
    account.setServerPolicy({
      status: "ready",
      value: workspaceServerPolicy(
        { EnableEmailInvitations: "true", EnableGuestAccounts: "true" },
        { IsLicensed: "true", GuestAccounts: "true" },
      ),
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    fireEvent.click(picker.getByRole("button", { name: "Choose" }));
    const joined = await picker.findByRole("checkbox", { name: "Design" });
    expect(picker.queryByRole("checkbox", { name: "General" })).toBeNull();
    expect((joined as HTMLInputElement).checked).toBe(false);
    fireEvent.click(joined);
    fireEvent.change(
      picker.getByRole("searchbox", { name: "Find a channel" }),
      {
        target: { value: "Support" },
      },
    );
    const publicChannel = await picker.findByRole("checkbox", {
      name: "Support",
    });
    expect(account.searchGuestInviteChannels).toHaveBeenCalledExactlyOnceWith(
      team.id,
      "Support",
      expect.any(AbortSignal),
    );
    fireEvent.click(publicChannel);
    fireEvent.change(
      picker.getByRole("searchbox", { name: "Find a channel" }),
      {
        target: { value: "No match" },
      },
    );
    await picker.findByText("No matching channels.");
    fireEvent.click(picker.getByRole("button", { name: "Back" }));
    await Promise.resolve();
    const address = picker.getByRole("searchbox", {
      name: "Guest email address",
    });
    fireEvent.change(address, { target: { value: "guest@example.test" } });
    fireEvent.keyDown(address, { key: "Enter" });
    const invite = picker.getByRole("button", { name: "Invite" });
    if (publicResult !== "selected") {
      const eligibility = deferred<boolean>();
      const recheck = account.readGuestInvitePublicChannelEligibility;
      recheck.mockReturnValueOnce(eligibility.promise);
      fireEvent.click(picker.getByRole("button", { name: "Change" }));
      expect(recheck).toHaveBeenCalledExactlyOnceWith(
        team.id,
        support,
        expect.any(AbortSignal),
      );
      expect(searchPublic).toHaveBeenCalledTimes(2);
      if (publicResult === "reselected") {
        searchPublic.mockResolvedValueOnce(foundSupport);
        fireEvent.change(
          picker.getByRole("searchbox", { name: "Find a channel" }),
          { target: { value: "Support" } },
        );
        await waitFor(() => expect(searchPublic).toHaveBeenCalledTimes(3));
        const selected = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(selected.checked).toBe(true);
        expect(
          picker.getAllByRole("checkbox", { name: "Support" }),
        ).toHaveLength(1);
        fireEvent.click(selected);
        fireEvent.click(selected);
        expect(selected.checked).toBe(true);
      }
      const restoringChannel =
        publicResult === "restored" || publicResult === "restored-in-chooser";
      if (restoringChannel) {
        const channelSearch = picker.getByRole("searchbox", {
          name: "Find a channel",
        });
        const staleSearch = deferred<typeof foundSupport>();
        searchPublic.mockReturnValueOnce(staleSearch.promise);
        fireEvent.change(channelSearch, { target: { value: "Support" } });
        await waitFor(() => expect(searchPublic).toHaveBeenCalledTimes(3));
        const retained = picker.getByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(retained.checked).toBe(true);
        if (publicResult === "restored") fireEvent.click(retained);
        await act(async () => eligibility.resolve(false));
        await act(async () => staleSearch.resolve(foundSupport));
        await picker.findByText("No matching channels.");
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();

        searchPublic.mockResolvedValueOnce(foundSupport);
        fireEvent.change(channelSearch, { target: { value: "support" } });
        const restored = await picker.findByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(restored.checked).toBe(false);
        fireEvent.click(restored);
        expect(restored.checked).toBe(true);
      }
      if (publicResult === "removed") {
        await act(async () => eligibility.resolve(true));
        searchPublic.mockRejectedValueOnce(new Error("network"));
        fireEvent.change(
          picker.getByRole("searchbox", { name: "Find a channel" }),
          { target: { value: "Renamed" } },
        );
        await picker.findByText("Couldn’t search public channels.");
        const selected = picker.getByRole<HTMLInputElement>("checkbox", {
          name: "Support",
        });
        expect(selected.checked).toBe(true);
        selected.focus();
        fireEvent.click(selected);
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();
        await waitFor(() =>
          expect(document.activeElement).toBe(
            picker.getByRole("heading", { name: "Channels for the guest" }),
          ),
        );
        const searchRetry = deferred<typeof foundSupport>();
        searchPublic.mockReturnValueOnce(searchRetry.promise);
        const retry = picker.getByRole("button", { name: "Retry" });
        retry.focus();
        fireEvent.click(retry);
        await waitFor(() => expect(retry.isConnected).toBe(false));
        expect(document.activeElement).toBe(
          picker.getByRole("heading", { name: "Channels for the guest" }),
        );
        await act(async () => searchRetry.resolve([]));
      }
      const recheckInChooser =
        publicResult === "focused" || publicResult === "focus-moved";
      if (recheckInChooser) {
        const selected = picker.getByRole("checkbox", { name: "Support" });
        selected.focus();
        expect(document.activeElement).toBe(selected);
        const search = picker.getByRole("searchbox", {
          name: "Find a channel",
        });
        if (publicResult === "focus-moved") {
          search.focus();
          expect(document.activeElement).toBe(search);
        }
        await act(async () => eligibility.resolve(false));
        expect(picker.queryByRole("checkbox", { name: "Support" })).toBeNull();
        await waitFor(() =>
          expect(document.activeElement).toBe(
            publicResult === "focused"
              ? picker.getByRole("heading", { name: "Channels for the guest" })
              : search,
          ),
        );
      }
      fireEvent.click(picker.getByRole("button", { name: "Back" }));
      if (
        publicResult !== "removed" &&
        !restoringChannel &&
        !recheckInChooser
      ) {
        expect(invite.getAttribute("aria-disabled")).toBe("true");
        fireEvent.click(invite);
        expect(account.inviteTeamGuests).not.toHaveBeenCalled();
        fireEvent.click(picker.getByRole("button", { name: "Change" }));
        expect(recheck).toHaveBeenCalledTimes(1);
        fireEvent.click(picker.getByRole("button", { name: "Back" }));
        if (publicResult === "unavailable" || publicResult === "reselected") {
          await act(async () => eligibility.resolve(false));
          await picker.findByText(
            "A selected channel is no longer available. Review your selection.",
            { exact: false },
          );
          expect(invite.getAttribute("aria-disabled")).toBe("true");
          fireEvent.click(picker.getByRole("button", { name: "Change" }));
          const available = picker.getByRole<HTMLInputElement>("checkbox", {
            name: "Design",
          });
          expect(available.checked).toBe(true);
          fireEvent.click(picker.getByRole("button", { name: "Back" }));
        } else {
          await act(async () => eligibility.reject(new Error("network")));
          await picker.findByText("Couldn’t recheck the selected channels.", {
            exact: false,
          });
        }
      }
      expect(
        picker.getByRole<HTMLInputElement>("checkbox", {
          name: /guest@example.test/,
        }).checked,
      ).toBe(true);
      await waitFor(() =>
        expect(invite.getAttribute("aria-disabled")).toBe("false"),
      );
    }
    fireEvent.click(invite);
    await waitFor(() =>
      expect(account.inviteTeamGuests).toHaveBeenCalledExactlyOnceWith(
        team.id,
        [
          "unavailable",
          "reselected",
          "removed",
          "focused",
          "focus-moved",
        ].includes(publicResult)
          ? [design]
          : [design, support],
        ["guest@example.test"],
        expect.any(AbortSignal),
      ),
    );
  },
);

test.each(["open", "reopened"])(
  "the team menu picker receives a fresh confirmation of the same email setting (%s)",
  async (pickerState) => {
    const account = mount(true, true, {
      directoryPermissions: ["invite_user", "add_user_to_team"],
    });
    account.readTeamInviteLink.mockResolvedValue(
      "https://chat.example.test/join",
    );
    account.inviteTeamEmails.mockResolvedValueOnce({ kind: "disabled" });
    const server = {
      status: "ready",
      value: workspaceServerPolicy({ EnableEmailInvitations: "true" }, {}),
    } as const;
    account.setServerPolicy(server, {});
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const picker = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    const search = picker.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "lin@example.test" } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(picker.getByRole("button", { name: "Invite" }));
    await picker.findByText("Couldn’t send");
    const address = picker.getByRole<HTMLInputElement>("checkbox", {
      name: /lin@example/,
    });
    expect(address.disabled).toBe(true);

    const confirmation = {};
    if (pickerState === "open") {
      account.setServerPolicy(server, confirmation);
      expect(address.disabled).toBe(false);
      return;
    }
    fireEvent.click(picker.getByRole("button", { name: "Close" }));
    account.setServerPolicy(server, confirmation);
    account.setServerPolicy({ ...server, status: "refreshing" }, confirmation);
    fireEvent.click(screen.getByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Invite people" }),
    );
    const reopened = within(
      await screen.findByRole("dialog", { name: "Invite people" }),
    );
    fireEvent.change(reopened.getByRole("searchbox"), {
      target: { value: "new@example.test" },
    });
    expect(
      reopened.getByRole("checkbox", { name: /new@example.*Email invitation/ }),
    ).toBeTruthy();
    expect(
      reopened.queryByText("Email invitations are turned off on this server."),
    ).toBeNull();
  },
);

test("the team menu gives a guest the signed roster and returns focus to the updated profile row", async () => {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(914);
  const member = channelProfile({
    id: "v".repeat(26),
    username: "vera",
    updateAt: 100,
  });
  const account = mount(true, true, {
    additionalProfiles: [member],
    leaveRule: "guest",
  });
  account.readTeamMemberDirectory.mockResolvedValue({
    members: [{ profile: member, role: { kind: "hidden" } }],
    nextPage: null,
  });
  account.refreshVisiblePerson.mockResolvedValue({
    ...member,
    username: "vera-updated",
    updateAt: 101,
  });
  const menu = await screen.findByRole("button", { name: /^Team menu,/ });
  fireEvent.click(menu);
  fireEvent.click(await screen.findByRole("button", { name: "Team members" }));
  const dialog = await screen.findByRole("dialog", { name: "Team members" });
  expect(dialog.dataset.presentation).toBe(isMobile ? "screen" : undefined);
  const roster = within(dialog);
  const row = await roster.findByRole("button", { name: /@vera/ });
  row.focus();
  expect(fireEvent.keyDown(row, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(row);
  const profile = await screen.findByRole("dialog", { name: "Profile" });
  await within(profile).findByText("@vera-updated");
  const closeProfile = within(profile).getByRole("button", { name: "Close" });
  expect(fireEvent.keyDown(closeProfile, { key: "Enter", repeat: true })).toBe(
    false,
  );
  fireEvent.click(closeProfile);
  await waitFor(() => expect(document.activeElement).toBe(row));
  expect(roster.getByRole("button", { name: /@vera-updated/ })).toBe(row);
  expect(roster.queryByText("@vera")).toBeNull();
  expect(account.readTeamMemberDirectory).toHaveBeenCalledExactlyOnceWith(
    team.id,
    { kind: "page", page: 0 },
    expect.any(AbortSignal),
  );
  fireEvent.click(roster.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(menu);
  expect(fireEvent.keyDown(menu, { key: "Enter", repeat: true })).toBe(false);
  expect(screen.queryByRole("button", { name: "Team members" })).toBeNull();
});

test("sending a message from a team member profile closes the roster and focuses the conversation", async () => {
  const person = channelProfile({
    id: foreign,
    username: "vera",
    firstName: "Vera",
  });
  const account = mount(true, true, {
    directDesign: true,
    directProfile: person,
  });
  account.readTeamMemberDirectory.mockResolvedValue({
    members: [
      {
        profile: person,
        role: { kind: "known", schemeAdmin: false, schemeGuest: false },
      },
    ],
    nextPage: null,
  });
  account.refreshVisiblePerson.mockResolvedValue(person);
  fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Team members" }));
  const roster = within(
    await screen.findByRole("dialog", { name: "Team members" }),
  );
  fireEvent.click(await roster.findByRole("button", { name: /@vera/ }));
  const profile = within(
    await screen.findByRole("dialog", { name: "Profile" }),
  );
  fireEvent.click(await profile.findByRole("button", { name: "Send message" }));
  await waitFor(() => {
    expect(account.selectSidebarChannel).toHaveBeenCalledWith(team.id, design);
    expect(screen.queryByRole("dialog", { name: "Team members" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(
      document.activeElement?.closest(".channels-conversation"),
    ).toBeTruthy();
  });
  expect(account.openRecipientConversation).not.toHaveBeenCalled();
});

test.each(["profile", "background"] as const)(
  "a confirmed %s refusal clears the team roster row and preserves focus",
  async (source) => {
    const person = channelProfile({
      id: foreign,
      username: "vera",
      firstName: "Vera",
    });
    const account = mount(true, true, { additionalProfiles: [person] });
    account.readTeamMemberDirectory.mockResolvedValue({
      members: [
        {
          profile: person,
          role: { kind: "known", schemeAdmin: true, schemeGuest: false },
        },
      ],
      nextPage: null,
    });
    account.refreshVisiblePerson.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 403 })),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Team menu,/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Team members" }),
    );
    const roster = within(
      await screen.findByRole("dialog", { name: "Team members" }),
    );
    const row = await roster.findByRole("button", { name: /@vera/ });
    row.focus();
    if (source === "profile") {
      fireEvent.click(row);
      const profile = within(
        await screen.findByRole("dialog", { name: "Profile" }),
      );
      await profile.findByRole("heading", { name: "Profile unavailable" });
      fireEvent.click(profile.getByRole("button", { name: "Close" }));
    } else {
      const read = accountProfilesFor(account.lifetime).begin([person.id]);
      act(() => read.publish([person.id], () => undefined, "exact"));
      read.stop();
    }
    const unavailable = roster.getByRole("button", {
      name: "Profile unavailable",
    });
    expect(unavailable).toBe(row);
    expect(document.activeElement).toBe(row);
    expect(unavailable.getAttribute("aria-disabled")).toBe("true");
    expect(unavailable.tabIndex).toBe(-1);
    expect(unavailable.querySelector("img")).toBeNull();
    expect(fireEvent.keyDown(unavailable, { key: "Enter" })).toBe(false);
    fireEvent.click(unavailable);
    expect(screen.queryByRole("dialog", { name: "Profile" })).toBeNull();
    expect(account.refreshVisiblePerson).toHaveBeenCalledTimes(
      source === "profile" ? 1 : 0,
    );
  },
);

test("reopening the team roster after a renewed signed grant shows the confirmed profile", async () => {
  const listed = channelProfile({
    id: foreign,
    username: "old-name",
    updateAt: 100,
  });
  const confirmed = {
    ...channelProfile({ id: foreign, username: "new-name", updateAt: 101 }),
    nameObservation: "3",
  };
  const account = mount(true, true, { additionalProfiles: [listed] });
  const authors = accountProfilesFor(account.lifetime);
  const result = {
    members: [{ profile: listed, role: { kind: "hidden" } as const }],
    nextPage: null,
  };
  account.readTeamMemberDirectory.mockResolvedValueOnce(result);
  account.readTeamMemberDirectory.mockImplementationOnce(async () => {
    const read = authors.begin([foreign]);
    read.observeVisibility({
      [foreign]: { deniedThrough: "2", grantedThrough: "3" },
    });
    read.publish([foreign], () => confirmed, "exact");
    read.stop();
    return result;
  });
  account.refreshVisiblePerson.mockResolvedValue(confirmed);
  const menu = await screen.findByRole("button", { name: /^Team menu,/ });
  const open = async () => {
    fireEvent.click(menu);
    fireEvent.click(
      await screen.findByRole("button", { name: "Team members" }),
    );
    return within(await screen.findByRole("dialog", { name: "Team members" }));
  };
  const first = await open();
  const button = await first.findByRole("button", { name: /@old-name/ });
  const refusal = authors.begin([foreign]);
  act(() => {
    refusal.observeVisibility({
      [foreign]: { deniedThrough: "2", grantedThrough: "0" },
    });
    refusal.publish([foreign], () => undefined, "exact");
  });
  refusal.stop();
  expect(first.getByRole("button", { name: "Profile unavailable" })).toBe(
    button,
  );
  fireEvent.click(first.getByRole("button", { name: "Close" }));
  const reopened = await open();
  fireEvent.click(await reopened.findByRole("button", { name: /@new-name/ }));
  expect(reopened.queryByText("@old-name")).toBeNull();
  expect(reopened.queryByText("Profile unavailable")).toBeNull();
  expect(
    within(await screen.findByRole("dialog", { name: "Profile" })).getByText(
      "@new-name",
    ),
  ).toBeTruthy();
});
