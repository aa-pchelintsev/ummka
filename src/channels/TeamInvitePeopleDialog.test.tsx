import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { installAbortSignalMethods } from "../device/abort-signal.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { TeamCandidatePolicyUnavailable } from "../mattermost/team-member-addition.ts";
import { TeamInvitePeopleDialog } from "./TeamInvitePeopleDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26);
const otherTeam = "s".repeat(26);
const anna = channelProfile({
  id: "a".repeat(26),
  username: "anna",
  firstName: "Anna",
});
const mark = channelProfile({
  id: "m".repeat(26),
  username: "mark",
  firstName: "Mark",
});

function show() {
  const lifetime = new AbortController();
  const initialPolicy = {};
  const account = {
    rid: 1,
    lifetime: lifetime.signal,
    readTeamInviteLink: vi.fn<WorkspaceConnection["readTeamInviteLink"]>(),
    searchTeamMemberCandidates: vi
      .fn<WorkspaceConnection["searchTeamMemberCandidates"]>()
      .mockResolvedValue([anna, mark]),
    addTeamMembers: vi.fn<WorkspaceConnection["addTeamMembers"]>(),
    inviteTeamEmails: vi.fn<WorkspaceConnection["inviteTeamEmails"]>(),
    inviteTeamGuests: vi.fn<WorkspaceConnection["inviteTeamGuests"]>(),
    readGuestInviteChannelPolicies:
      vi.fn<WorkspaceConnection["readGuestInviteChannelPolicies"]>(),
    readGuestInvitePublicChannelEligibility: vi
      .fn<WorkspaceConnection["readGuestInvitePublicChannelEligibility"]>()
      .mockResolvedValue(true),
    searchGuestInviteChannels: vi
      .fn<WorkspaceConnection["searchGuestInviteChannels"]>()
      .mockResolvedValue([]),
    readTeamInviteMemberships:
      vi.fn<WorkspaceConnection["readTeamInviteMemberships"]>(),
  };
  const report = vi.fn();
  const sessionIssue = vi.fn();
  render(<button type="button">Team menu</button>);
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Team menu",
  });
  return {
    account,
    lifetime,
    report,
    sessionIssue,
    opener,
    open(
      team = teamId,
      showLink = false,
      mail = false,
      guest?: {
        only?: boolean;
        channels: { id: string; name: string; displayName: string }[];
        currentChannel: string | null;
        status: "ready" | "network" | "loading" | "refreshing";
        retry: () => void;
      },
    ) {
      let online = true;
      let accessClosure = false;
      let emailAllowed = mail;
      let confirmedEmailPolicy: object | undefined = initialPolicy;
      let guestState = guest;
      account.readGuestInviteChannelPolicies.mockImplementation(
        async () => new Map(guestState?.channels.map(({ id }) => [id, false])),
      );
      const picker = () => (
        <TeamInvitePeopleDialog
          account={account}
          teamId={team}
          name="Winter"
          nameFormat="full_name"
          language="en"
          allowed={!guest?.only}
          showLink={showLink}
          linkAllowed={showLink}
          accessClosure={accessClosure}
          emailAllowed={emailAllowed}
          confirmedEmailPolicy={confirmedEmailPolicy}
          showMembers={!guest?.only}
          guest={guestState && { ...guestState, allowed: true }}
          online={online}
          opener={opener}
          close={() => view.unmount()}
          report={report}
          sessionIssue={sessionIssue}
        />
      );
      const view = render(picker());
      return {
        ...within(screen.getByRole("dialog", { name: "Invite people" })),
        unmount: view.unmount,
        setOnline(next: boolean) {
          online = next;
          view.rerender(picker());
        },
        setAccessClosure(next: boolean) {
          accessClosure = next;
          view.rerender(picker());
        },
        setEmailPolicy(allowed: boolean, confirmation?: object) {
          emailAllowed = allowed;
          confirmedEmailPolicy = confirmation;
          view.rerender(picker());
        },
        setGuestChannels(
          channels: { id: string; name: string; displayName: string }[],
          status: "ready" | "network" = "ready",
        ) {
          if (!guestState)
            throw new Error("This dialog has no guest invitation mode");
          guestState = { ...guestState, channels, status };
          view.rerender(picker());
        },
      };
    },
  };
}

afterEach(cleanup);

test("withholds the invitation link from the people picker while checking access", async () => {
  const { account, open } = show();
  const url = "https://chat.example.test/invite/before";
  account.readTeamInviteLink.mockResolvedValue(url);
  const dialog = open(teamId, true);
  await dialog.findByText(url);
  dialog.setAccessClosure(true);
  await dialog.findByText("Check team access to see the invitation link.");
  expect(dialog.queryByText(url)).toBeNull();
  expect(dialog.queryByRole("button", { name: "Copy link" })).toBeNull();
  expect(account.readTeamInviteLink).toHaveBeenCalledOnce();
});

test("keeps focus in the picker while the invitation link reconnects", async () => {
  const { account, open } = show();
  const url = "https://chat.example.test/invite/reconnected";
  account.readTeamInviteLink.mockResolvedValue(url);
  const dialog = open(teamId, true);
  const heading = dialog.getByRole("heading", { level: 2 });
  const address = await dialog.findByRole("region", { name: "Invite link" });
  address.focus();
  dialog.setOnline(false);
  expect(dialog.queryByText(url)).toBeNull();
  expect(document.activeElement).toBe(heading);
  dialog.setOnline(true);
  await dialog.findByText(url);
  expect(document.activeElement).toBe(heading);
});

test("keeps keyboard focus in the people picker when retrying the invite link", async () => {
  const { account, open } = show();
  const url = "https://chat.example.test/invite/retried";
  account.readTeamInviteLink
    .mockRejectedValueOnce(new TypeError("Offline fixture"))
    .mockResolvedValueOnce(url);
  const dialog = open(teamId, true);
  const retry = await dialog.findByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  await dialog.findByText(url);
  expect(document.activeElement).toBe(
    dialog.getByRole("heading", { name: /^Invite people/ }),
  );
});

test("keeps displayed results without restarting the same signed search", async () => {
  vi.useFakeTimers();
  try {
    const { open, account } = show();
    const dialog = open();
    fireEvent.change(dialog.getByRole("searchbox"), {
      target: { value: "anna" },
    });
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(dialog.getByRole("checkbox", { name: /Anna/ })).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(400));
    expect(account.searchTeamMemberCandidates).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("keeps fetched matches visible and disabled while offline", async () => {
  const { open, account } = show();
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  dialog.setOnline(false);
  const annaMatch = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /Anna/,
  });
  const markMatch = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /Mark/,
  });
  expect(annaMatch.checked).toBe(true);
  expect(annaMatch.disabled && markMatch.disabled).toBe(true);
  expect(account.searchTeamMemberCandidates).toHaveBeenCalledOnce();
});

test("retries a failed refresh with the original query after reconnecting", async () => {
  const { open, account } = show();
  account.searchTeamMemberCandidates
    .mockResolvedValueOnce([anna, mark])
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce([anna]);
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  await dialog.findByRole("checkbox", { name: /Mark/ });
  dialog.setOnline(false);
  dialog.setOnline(true);
  const retry = await dialog.findByRole("button", { name: "Try again" });
  expect(dialog.getByRole("checkbox", { name: /Mark/ })).toBeTruthy();
  fireEvent.click(retry);
  await waitFor(() =>
    expect(dialog.queryByRole("checkbox", { name: /Mark/ })).toBeNull(),
  );
  expect(
    account.searchTeamMemberCandidates.mock.calls.map(([, term]) => term),
  ).toEqual(["a", "a", "a"]);
});

test("the picker preserves partial outcomes and retries only the reselected member", async () => {
  const { open, account, report, opener } = show();
  account.searchTeamMemberCandidates.mockImplementation(async (_team, term) =>
    [anna, mark].filter((profile) => profile.username === term),
  );
  account.addTeamMembers
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([
        [anna.id, { kind: "added" }],
        [
          mark.id,
          {
            kind: "refused",
            refusal: { status: 400, code: "fixture.refused", message: null },
          },
        ],
      ]),
    })
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([[mark.id, { kind: "added" }]]),
    });
  const dialog = open();
  expect(account.searchTeamMemberCandidates).not.toHaveBeenCalled();
  expect(account.readTeamInviteLink).not.toHaveBeenCalled();
  const search = dialog.getByRole("searchbox", { name: "Find people" });
  fireEvent.change(search, { target: { value: "mark" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Mark/ }));
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  const action = dialog.getByRole("button", { name: "Add" });
  fireEvent.click(action);
  await dialog.findByText("Added: 1. Couldn’t add: 1.");
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: /Anna/ }).disabled,
  ).toBe(true);
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: /Mark/ }).checked,
  ).toBe(false);
  expect(report).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(action);
  await screen.findByRole("button", { name: "Team menu" });
  expect(document.activeElement).toBe(opener);
  expect(report).toHaveBeenCalledExactlyOnceWith("Added to the team: 2", true);
  expect(
    account.addTeamMembers.mock.calls.map(([team, users]) => [team, users]),
  ).toEqual([
    [teamId, [mark.id, anna.id]],
    [teamId, [mark.id]],
  ]);
});

test("checks only the original team's pending batch after reopening", async () => {
  const { open, account } = show();
  account.addTeamMembers.mockResolvedValue({ kind: "unconfirmed" });
  account.readTeamInviteMemberships
    .mockResolvedValueOnce(new Set())
    .mockResolvedValueOnce(new Set([anna.id]));
  const first = open();
  fireEvent.change(first.getByRole("searchbox"), { target: { value: "anna" } });
  fireEvent.click(await first.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(first.getByRole("button", { name: "Add" }));
  fireEvent.click(await first.findByRole("button", { name: "Check" }));
  await first.findByText("Unconfirmed: 1");
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  const other = open(otherTeam);
  expect(other.queryByRole("button", { name: "Check" })).toBeNull();
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  const reopened = open();
  fireEvent.click(reopened.getByRole("button", { name: "Check" }));
  expect(account.addTeamMembers).toHaveBeenCalledOnce();
  expect(
    account.readTeamInviteMemberships.mock.calls.map(([team, ids]) => [
      team,
      ids,
    ]),
  ).toEqual([
    [teamId, [anna.id]],
    [teamId, [anna.id]],
  ]);
});

test("checks only the uncertain recipient after a partial result", async () => {
  const { open, account, report } = show();
  account.addTeamMembers.mockResolvedValue({
    kind: "results",
    results: new Map([
      [anna.id, { kind: "added" }],
      [mark.id, { kind: "unconfirmed" }],
    ]),
  });
  account.readTeamInviteMemberships.mockResolvedValue(new Set([mark.id]));
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.addTeamMembers).toHaveBeenCalledOnce();
  expect(account.readTeamInviteMemberships).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [mark.id],
    expect.any(AbortSignal),
  );
  expect(report).toHaveBeenCalledExactlyOnceWith("Added to the team: 2", true);
});

test("Back during the membership check keeps every pending recipient for reopening", async () => {
  const { open, account } = show();
  let release!: () => void;
  account.addTeamMembers.mockResolvedValue({ kind: "unconfirmed" });
  account.readTeamInviteMemberships
    .mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return new Set([anna.id]);
    })
    .mockResolvedValueOnce(new Set([mark.id]));
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await waitFor(() =>
    expect(account.readTeamInviteMemberships).toHaveBeenCalledOnce(),
  );
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  await act(async () => release());
  const reopened = open();
  fireEvent.click(reopened.getByRole("button", { name: "Check" }));
  await reopened.findByText("In the team");
  const pending = reopened.getByRole<HTMLInputElement>("checkbox", {
    name: /Anna/,
  });
  expect(pending.checked && pending.disabled).toBe(true);
  expect(account.addTeamMembers).toHaveBeenCalledOnce();
  expect(
    account.readTeamInviteMemberships.mock.calls.map(([, ids]) => ids),
  ).toEqual([
    [anna.id, mark.id],
    [anna.id, mark.id],
  ]);
});

test("a failed membership read keeps the batch pending and a partial read confirms only returned members", async () => {
  const { open, account, report } = show();
  account.addTeamMembers.mockResolvedValue({ kind: "unconfirmed" });
  account.readTeamInviteMemberships
    .mockRejectedValueOnce(new Error("read disconnected"))
    .mockResolvedValueOnce(new Set([mark.id]))
    .mockResolvedValueOnce(new Set([anna.id]));
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  const error = await dialog.findByText(
    "Couldn’t check membership. Try again.",
  );
  expect(error.closest('[role="status"]')?.textContent).toBe(
    "Couldn’t check membership. Try again. Unconfirmed: 2",
  );
  fireEvent.click(dialog.getByRole("button", { name: "Check" }));
  await dialog.findByText("Unconfirmed: 1");
  expect(
    dialog.queryByText("Couldn’t check membership. Try again."),
  ).toBeNull();
  expect(
    dialog.getByRole("checkbox", { name: /Mark.*In the team/ }),
  ).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Check" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    account.readTeamInviteMemberships.mock.calls.map(([, ids]) => ids),
  ).toEqual([[anna.id, mark.id], [anna.id, mark.id], [anna.id]]);
  expect(report).toHaveBeenCalledExactlyOnceWith("Added to the team: 2", true);
});

test("a missing membership stays pending while another user is added", async () => {
  const { open, account } = show();
  account.addTeamMembers
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([[mark.id, { kind: "added" }]]),
    });
  account.readTeamInviteMemberships.mockResolvedValue(new Set());
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  await dialog.findByText("Unconfirmed: 1");
  const markRow = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /Mark/,
  });
  fireEvent.click(markRow);
  fireEvent.click(dialog.getByRole("button", { name: "Check" }));
  await dialog.findByText("Unconfirmed: 1");
  expect(markRow.checked && !markRow.disabled).toBe(true);
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  await dialog.findByRole("checkbox", { name: /Mark.*In the team/ });
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: /Anna/ }).disabled,
  ).toBe(true);
  expect(
    dialog.getByText("Unconfirmed: 1").closest('[role="status"]')?.textContent,
  ).toBe("Added to the team: 1. Unconfirmed: 1");
  expect(account.addTeamMembers.mock.calls.map(([, ids]) => ids)).toEqual([
    [anna.id],
    [mark.id],
  ]);
});

test("the live result announces a later refusal with the unresolved count", async () => {
  const { open, account } = show();
  account.addTeamMembers
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([
        [
          mark.id,
          {
            kind: "refused",
            refusal: { status: 400, code: "fixture.refused", message: null },
          },
        ],
      ]),
    });
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  const add = dialog.getByRole("button", { name: "Add" });
  fireEvent.click(add);
  await dialog.findByText("Unconfirmed: 1");
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  add.focus();
  fireEvent.click(add);
  await dialog.findByRole("checkbox", { name: /Mark.*Couldn’t add/ });
  const liveResult = dialog
    .getByText("Unconfirmed: 1")
    .closest('[role="status"]');
  expect(liveResult?.textContent).toBe(
    "Added: 0. Couldn’t add: 1. Unconfirmed: 1",
  );
  expect(liveResult?.getAttribute("aria-atomic")).toBe("true");
  expect(document.activeElement).toBe(add);
});

test("an abandoned guest permission refusal cannot clear an unrelated unresolved invitation", async () => {
  const { open, account } = show();
  let refuse!: () => void;
  account.addTeamMembers
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () =>
            resolve({
              kind: "refused",
              refusal: {
                status: 403,
                code: "api.context.permissions.app_error",
                message: null,
              },
            });
        }),
    );
  account.readTeamInviteMemberships.mockResolvedValue(new Set());
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  await dialog.findByText("Unconfirmed: 1");
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  const reopened = open();
  fireEvent.click(reopened.getByRole("button", { name: "Check" }));
  await act(async () => refuse());
  await reopened.findByRole("checkbox", { name: /Mark.*Couldn’t add/ });
  await reopened.findByRole("checkbox", { name: /Anna.*Result unconfirmed/ });
  expect(reopened.getByRole<HTMLInputElement>("searchbox").readOnly).toBe(
    false,
  );
  expect(account.readTeamInviteMemberships).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [anna.id],
    expect.any(AbortSignal),
  );
});

test("announces the final confirmation and moves focus to Add for the retained selection", async () => {
  const { open, account } = show();
  account.addTeamMembers.mockResolvedValue({ kind: "unconfirmed" });
  account.readTeamInviteMemberships.mockResolvedValue(new Set([anna.id]));
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  const add = dialog.getByRole("button", { name: "Add" });
  fireEvent.click(add);
  await dialog.findByText("Unconfirmed: 1");
  const markRow = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /Mark/,
  });
  fireEvent.click(markRow);
  const check = dialog.getByRole("button", { name: "Check" });
  check.focus();
  fireEvent.click(check);
  const receipt = await dialog.findByText("Added to the team: 1.");
  expect(receipt.closest('[role="status"]')?.textContent).toBe(
    "Added to the team: 1. Selected: 1",
  );
  expect(markRow.checked && !markRow.disabled).toBe(true);
  expect(dialog.queryByRole("button", { name: "Check" })).toBeNull();
  expect(document.activeElement).toBe(add);
});

test("a whole-batch permission refusal leaves a granted picker usable", async () => {
  const { open, account } = show();
  account.addTeamMembers
    .mockResolvedValueOnce({
      kind: "refused",
      refusal: {
        status: 403,
        code: "api.context.permissions.app_error",
        message: null,
      },
    })
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([[mark.id, { kind: "added" }]]),
    });
  const dialog = open();
  const search = dialog.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  const add = dialog.getByRole("button", { name: "Add" });
  fireEvent.click(add);
  await dialog.findByRole("checkbox", { name: /Anna.*Couldn’t add/ });
  expect(search.readOnly).toBe(false);
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(add);
  await dialog.findByRole("checkbox", { name: /Mark.*In the team/ });
  expect(account.addTeamMembers.mock.calls.map(([, ids]) => ids)).toEqual([
    [anna.id],
    [mark.id],
  ]);
});

test("closing the signed account during Check cannot report a partial result as success", async () => {
  const { open, account, lifetime, report } = show();
  account.addTeamMembers.mockResolvedValue({
    kind: "results",
    results: new Map([
      [anna.id, { kind: "added" }],
      [mark.id, { kind: "unconfirmed" }],
    ]),
  });
  let release!: () => void;
  account.readTeamInviteMemberships.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return new Set([mark.id]);
  });
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), { target: { value: "a" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  expect(account.readTeamInviteMemberships).toHaveBeenCalledOnce();
  await act(async () => {
    lifetime.abort();
    release();
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(report).not.toHaveBeenCalled();
});

test("Check after Back waits for the dispatched addition before reading membership", async () => {
  const { open, account, opener, report } = show();
  let release!: () => void;
  account.addTeamMembers.mockImplementation(async () => {
    await new Promise<void>((resolve) => {
      release = resolve;
    });
    return { kind: "unconfirmed" };
  });
  account.readTeamInviteMemberships.mockResolvedValue(new Set([anna.id]));
  const dialog = open();
  fireEvent.change(dialog.getByRole("searchbox"), {
    target: { value: "anna" },
  });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(account.addTeamMembers.mock.calls[0][2]).toBe(account.lifetime);
  expect(account.lifetime.aborted).toBe(false);
  expect(document.activeElement).toBe(opener);
  expect(report).toHaveBeenCalledExactlyOnceWith("Unconfirmed: 1", false);
  const reopened = open();
  fireEvent.click(reopened.getByRole("button", { name: "Check" }));
  expect(account.readTeamInviteMemberships).not.toHaveBeenCalled();
  await act(async () => release());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.readTeamInviteMemberships).toHaveBeenCalledOnce();
  expect(account.addTeamMembers).toHaveBeenCalledOnce();
});

test("completed additions release the account listener used by the abort polyfill", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(AbortSignal, "any");
  Object.defineProperty(AbortSignal, "any", {
    configurable: true,
    value: undefined,
  });
  installAbortSignalMethods();
  try {
    const { open, account } = show();
    const listen = vi.spyOn(account.lifetime, "addEventListener");
    const release = vi.spyOn(account.lifetime, "removeEventListener");
    account.addTeamMembers.mockResolvedValue({ kind: "unconfirmed" });
    const dialog = open();
    fireEvent.change(dialog.getByRole("searchbox"), {
      target: { value: "anna" },
    });
    fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
    const before = listen.mock.calls.length;
    fireEvent.click(dialog.getByRole("button", { name: "Add" }));
    await dialog.findByText("Unconfirmed: 1");
    const operationListeners = listen.mock.calls.slice(before);
    expect(operationListeners).toHaveLength(1);
    expect(release).toHaveBeenCalledWith("abort", operationListeners[0][1]);
    expect(account.lifetime.aborted).toBe(false);
  } finally {
    if (descriptor) Object.defineProperty(AbortSignal, "any", descriptor);
    else Reflect.deleteProperty(AbortSignal, "any");
  }
});

test("the picker keeps the signed URL after a clipboard refusal and retry", async () => {
  const { open, account } = show();
  const url =
    "https://mattermost.example.test/team/signup_user_complete/?id=invite";
  account.readTeamInviteLink.mockResolvedValue(url);
  const writeText = vi
    .fn<(value: string) => Promise<void>>()
    .mockRejectedValueOnce(new Error("Fixture clipboard refused"))
    .mockResolvedValueOnce(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const clipboardAllowed = vi
    .spyOn(clipboardPolicy, "readClipboardAllowed")
    .mockResolvedValue(true);
  try {
    const dialog = open(teamId, true);
    const address = await dialog.findByText(url);
    expect(address.tagName).toBe("CODE");
    const copy = dialog.getByRole("button", { name: "Copy link" });
    fireEvent.click(copy);
    const error = await dialog.findByText("Couldn’t copy the link.");
    expect(error.closest('[role="status"]')).not.toBe(address);
    expect(dialog.getByText(url)).toBe(address);
    fireEvent.click(copy);
    await dialog.findByText("Link copied");
    expect(dialog.getByText(url)).toBe(address);
    for (const key of ["Enter", " "]) {
      const repeat = createEvent.keyDown(copy, { key, repeat: true });
      fireEvent(copy, repeat);
      expect(repeat.defaultPrevented).toBe(true);
    }
    expect(writeText.mock.calls).toEqual([[url], [url]]);
  } finally {
    clipboardAllowed.mockRestore();
    if (previous) Object.defineProperty(navigator, "clipboard", previous);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
});

test("policy-managed teams keep the permitted invite link available", async () => {
  const { open, account } = show();
  const link =
    "https://mattermost.example.test/signup_user_complete/?id=invite";
  account.readTeamInviteLink.mockResolvedValue(link);
  account.searchTeamMemberCandidates.mockRejectedValue(
    new TeamCandidatePolicyUnavailable(),
  );
  const dialog = open(teamId, true);
  const search = dialog.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  await dialog.findByText("Use Mattermost Web to find people for this team.");
  expect(search.readOnly).toBe(true);
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(dialog.getByText(link)).toBeTruthy();
  expect(
    dialog.getByRole<HTMLButtonElement>("button", { name: "Copy link" })
      .disabled,
  ).toBe(false);
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  expect(account.addTeamMembers).not.toHaveBeenCalled();
  expect(account.searchTeamMemberCandidates).toHaveBeenCalledOnce();
});

test("correlates mixed member and email outcomes without looking up membership for addresses", async () => {
  const { open, account } = show();
  const target = "anna@example.test";
  const denied = "mark@blocked.example.test";
  account.inviteTeamEmails.mockResolvedValueOnce({
    kind: "results",
    results: new Map([
      [target, "accepted"],
      [denied, "refused"],
    ]),
  });
  account.addTeamMembers.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[anna.id, { kind: "added" }]]),
  });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /@anna/ }));
  for (const address of [target, denied]) {
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
  }
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  await dialog.findByText("Accepted by server");
  expect(dialog.getByText("Couldn’t send")).toBeTruthy();
  expect(dialog.getByText("In the team")).toBeTruthy();
  expect(account.inviteTeamEmails).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [target, denied],
    expect.any(AbortSignal),
  );
  expect(account.addTeamMembers).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [anna.id],
    expect.any(AbortSignal),
  );
  expect(account.readTeamInviteMemberships).not.toHaveBeenCalled();
});

test("keeps enabled email invitations available when member search is policy-managed", async () => {
  const { open, account } = show();
  const address = "lin@example.test";
  account.searchTeamMemberCandidates.mockRejectedValue(
    new TeamCandidatePolicyUnavailable(),
  );
  account.inviteTeamEmails.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[address, "accepted"]]),
  });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole<HTMLInputElement>("searchbox");
  fireEvent.change(search, { target: { value: "lin" } });
  await dialog.findByText("Use Mattermost Web to find people for this team.");
  expect(search.readOnly).toBe(false);
  fireEvent.change(search, { target: { value: "lin,mark@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(dialog.queryByRole("checkbox")).toBeNull();
  expect(account.inviteTeamEmails).not.toHaveBeenCalled();
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  expect(account.inviteTeamEmails).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [address],
    expect.any(AbortSignal),
  );
  expect(account.addTeamMembers).not.toHaveBeenCalled();
  expect(account.searchTeamMemberCandidates).toHaveBeenCalledOnce();
});

test("checks only pending members and preserves a selected email", async () => {
  const { open, account } = show();
  account.addTeamMembers.mockResolvedValueOnce({ kind: "unconfirmed" });
  account.readTeamInviteMemberships.mockResolvedValueOnce(new Set([anna.id]));
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  const invite = dialog.getByRole("button", { name: "Invite" });
  fireEvent.click(invite);
  const check = await dialog.findByRole("button", { name: "Check" });
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  check.focus();
  fireEvent.click(check);
  await dialog.findByRole("checkbox", { name: /Anna.*In the team/ });
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: /lin@example/ })
      .checked,
  ).toBe(true);
  expect(account.readTeamInviteMemberships).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [anna.id],
    expect.any(AbortSignal),
  );
  expect(account.inviteTeamEmails).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(invite);
});

test.each([
  [413, "app.email.rate_limit_exceeded.app_error"],
  [403, "api.context.permissions.app_error"],
])(
  "allows a manual retry after a confirmed email refusal (%s)",
  async (status, code) => {
    const { open, account, report } = show();
    const address = "lin@example.test";
    account.inviteTeamEmails
      .mockResolvedValueOnce({
        kind: "refused",
        refusal: { status, code, message: null },
      })
      .mockResolvedValueOnce({
        kind: "results",
        results: new Map([[address, "accepted"]]),
      });
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await dialog.findByText("Couldn’t send");
    expect(account.inviteTeamEmails).toHaveBeenCalledOnce();

    fireEvent.click(dialog.getByRole("checkbox", { name: /lin@example/ }));
    fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await waitFor(() =>
      expect(report).toHaveBeenCalledWith(
        "Added to the team: 0. Invitations accepted: 1.",
        true,
      ),
    );
    expect(account.inviteTeamEmails).toHaveBeenCalledTimes(2);
    expect(account.inviteTeamEmails).toHaveBeenLastCalledWith(
      teamId,
      [address],
      expect.any(AbortSignal),
    );
  },
);

test.each(["before", "after"])(
  "a confirmed email policy refresh supersedes a disabled response arriving %s it",
  async (timing) => {
    const { open, account } = show();
    let finish!: (result: { kind: "disabled" }) => void;
    account.inviteTeamEmails.mockReturnValueOnce(
      new Promise((resolve) => (finish = resolve)),
    );
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    const invite = dialog.getByRole("button", { name: "Invite" });
    fireEvent.change(search, { target: { value: "lin@example.test" } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(invite);

    if (timing === "before") {
      finish({ kind: "disabled" });
      await dialog.findByText("Couldn’t send");
      dialog.setEmailPolicy(true);
      expect(
        dialog.getByRole<HTMLInputElement>("checkbox", { name: /lin@example/ })
          .disabled,
      ).toBe(true);
    }
    if (timing === "after") dialog.setEmailPolicy(false, {});
    dialog.setEmailPolicy(true, {});
    if (timing === "after") finish({ kind: "disabled" });
    await dialog.findByText("Couldn’t send");
    expect(
      dialog.getByRole<HTMLInputElement>("checkbox", { name: /lin@example/ })
        .disabled,
    ).toBe(false);
    fireEvent.change(search, { target: { value: "new@example.test" } });
    expect(
      dialog.getByRole("checkbox", { name: /new@example.*Email invitation/ }),
    ).toBeTruthy();
    expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
  },
);

test("a disabled email setting stays blocked when the picker is reopened", async () => {
  const { open, account } = show();
  account.inviteTeamEmails.mockResolvedValueOnce({ kind: "disabled" });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  await dialog.findByText("Couldn’t send");
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));

  const reopened = open(otherTeam, false, true);
  expect(reopened.getByRole("button", { name: "Add" })).toBeTruthy();
  expect(reopened.getByPlaceholderText("Name or @username")).toBeTruthy();
  expect(
    reopened.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();
  fireEvent.change(reopened.getByRole("searchbox"), {
    target: { value: "lin@example.test" },
  });
  expect(reopened.queryByRole("checkbox", { name: /lin@example/ })).toBeNull();
  reopened.setEmailPolicy(true, {});
  expect(
    reopened.getByRole("checkbox", { name: /lin@example.*Email invitation/ }),
  ).toBeTruthy();
  expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
});

test("turning off email keeps the member selection and previous email receipts", async () => {
  const { open, account } = show();
  const address = "lin@example.test";
  account.inviteTeamEmails.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[address, "refused"]]),
  });
  account.addTeamMembers.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[anna.id, { kind: "added" }]]),
  });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  await dialog.findByText("Couldn’t send");

  const email = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /lin@example/,
  });
  fireEvent.click(email);
  fireEvent.change(search, { target: { value: "anna" } });
  const member = await dialog.findByRole<HTMLInputElement>("checkbox", {
    name: /Anna/,
  });
  fireEvent.click(member);
  expect(email.checked && member.checked).toBe(true);

  dialog.setEmailPolicy(false, {});
  expect(email.checked).toBe(false);
  expect(email.disabled).toBe(true);
  expect(member.checked).toBe(true);
  expect(dialog.getByText("Couldn’t send")).toBeTruthy();
  expect(
    dialog.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();

  const add = dialog.getByRole("button", { name: "Add" });
  expect(add.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(add);
  await dialog.findByRole("checkbox", { name: /Anna.*In the team/ });
  expect(account.addTeamMembers).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [anna.id],
    account.lifetime,
  );
  expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
});

test("turning off email closes an open resend confirmation without dispatching it", async () => {
  const { open, account } = show();
  account.inviteTeamEmails.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  const invite = dialog.getByRole("button", { name: "Invite" });
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(invite);
  fireEvent.click(
    await dialog.findByRole("checkbox", {
      name: /lin@example.*Result unconfirmed/,
    }),
  );
  fireEvent.click(invite);
  expect(
    screen.getByRole("dialog", { name: "Send another invitation?" }),
  ).toBeTruthy();

  dialog.setEmailPolicy(false, {});
  expect(
    screen.queryByRole("dialog", { name: "Send another invitation?" }),
  ).toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(invite));
  expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
});

test("a disabled email result survives a team switch during a mixed submission", async () => {
  const { open, account } = show();
  let finishMember!: (result: { kind: "unconfirmed" }) => void;
  account.addTeamMembers.mockReturnValueOnce(
    new Promise((resolve) => (finishMember = resolve)),
  );
  account.inviteTeamEmails.mockResolvedValueOnce({ kind: "disabled" });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  await act(async () =>
    fireEvent.click(dialog.getByRole("button", { name: "Invite" })),
  );
  expect(account.addTeamMembers).toHaveBeenCalledOnce();
  expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
  expect(dialog.getByText("Adding…")).toBeTruthy();
  expect(
    dialog.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();
  expect(dialog.queryByText("Sending…")).toBeNull();
  dialog.unmount();

  const switched = open(otherTeam, false, true);
  expect(
    switched.getByText("Email invitations are turned off on this server."),
  ).toBeTruthy();
  fireEvent.change(switched.getByRole("searchbox"), {
    target: { value: "new@example.test" },
  });
  expect(switched.queryByRole("checkbox", { name: /new@example/ })).toBeNull();
  await act(async () => finishMember({ kind: "unconfirmed" }));
});

test("announces the email receipt before and after closing during member addition", async () => {
  const { open, account, report, opener } = show();
  let finishMember!: (result: { kind: "unconfirmed" }) => void;
  account.addTeamMembers.mockReturnValueOnce(
    new Promise((resolve) => (finishMember = resolve)),
  );
  account.inviteTeamEmails.mockResolvedValueOnce({
    kind: "results",
    results: new Map([
      ["lin@example.test", "accepted"],
      ["mark@example.test", "refused"],
      ["anna@example.test", "unconfirmed"],
    ]),
  });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  for (const address of [
    "lin@example.test",
    "mark@example.test",
    "anna@example.test",
  ]) {
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
  }
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  const receipt = "Accepted: 1. Failed: 1. Unconfirmed: 1.";
  const liveReceipt = await dialog.findByText(receipt);
  expect(liveReceipt.closest('[role="status"]')?.textContent).toBe(
    `Adding… ${receipt}`,
  );

  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog", { name: "Invite people" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "Unconfirmed: 1. Email invitations accepted: 1. Failed: 1. Unconfirmed invitations: 1. Emails may have been sent.",
    false,
  );
  await act(async () => finishMember({ kind: "unconfirmed" }));
  expect(report).toHaveBeenCalledTimes(1);
});

test.each([false, true])(
  "announces the membership receipt while email is still pending (partial: %s)",
  async (partial) => {
    const { open, account, report } = show();
    const address = "lin@example.test";
    let finishEmail!: (result: {
      kind: "results";
      results: Map<string, "accepted">;
    }) => void;
    const memberResults = new Map<string, { kind: "added" | "unconfirmed" }>([
      [anna.id, { kind: "added" }],
    ]);
    if (partial) memberResults.set(mark.id, { kind: "unconfirmed" });
    account.addTeamMembers.mockResolvedValueOnce({
      kind: "results",
      results: memberResults,
    });
    account.inviteTeamEmails.mockReturnValueOnce(
      new Promise((resolve) => (finishEmail = resolve)),
    );
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "anna" } });
    fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
    if (partial)
      fireEvent.click(dialog.getByRole("checkbox", { name: /Mark/ }));
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await dialog.findByRole("checkbox", { name: /Anna.*In the team/ });
    const receipt = dialog.getByText("Added to the team: 1.");
    expect(receipt.closest('[role="status"]')?.textContent).toBe(
      partial
        ? "Sending… Added to the team: 1. Unconfirmed: 1"
        : "Sending… Added to the team: 1.",
    );
    expect(report).not.toHaveBeenCalled();
    await act(async () =>
      finishEmail({
        kind: "results",
        results: new Map([[address, "accepted"]]),
      }),
    );
    if (partial) {
      expect(dialog.getByRole("button", { name: "Check" })).toBeTruthy();
      expect(report).not.toHaveBeenCalled();
      return;
    }
    expect(report).toHaveBeenCalledExactlyOnceWith(
      "Added to the team: 1. Invitations accepted: 1.",
      true,
    );
    expect(screen.queryByRole("dialog", { name: "Invite people" })).toBeNull();
  },
);

test.each(["unauthorized", "session"] as const)(
  "reports an email %s independently of a pending member request",
  async (issue) => {
    const { open, account, sessionIssue } = show();
    let finishMember!: (result: { kind: "unconfirmed" }) => void;
    account.addTeamMembers.mockReturnValueOnce(
      new Promise((resolve) => (finishMember = resolve)),
    );
    if (issue === "unauthorized")
      account.inviteTeamEmails.mockResolvedValueOnce({ kind: "unauthorized" });
    else account.inviteTeamEmails.mockRejectedValueOnce("session_unavailable");
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "anna" } });
    fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
    fireEvent.change(search, { target: { value: "lin@example.test" } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
    await dialog.findByText("Adding…");
    expect(sessionIssue).toHaveBeenCalledExactlyOnceWith(issue);

    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog", { name: "Invite people" })).toBeNull();
    await act(async () => finishMember({ kind: "unconfirmed" }));
    expect(sessionIssue).toHaveBeenCalledExactlyOnceWith(issue);
  },
);

test("reports an unauthorized member request while email is still pending", async () => {
  const { open, account, sessionIssue } = show();
  let finishEmail!: (result: { kind: "unconfirmed" }) => void;
  account.addTeamMembers.mockResolvedValueOnce({ kind: "unauthorized" });
  account.inviteTeamEmails.mockReturnValueOnce(
    new Promise((resolve) => (finishEmail = resolve)),
  );
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  await waitFor(() =>
    expect(sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized"),
  );
  expect(dialog.getByText("Sending…")).toBeTruthy();
  await act(async () => finishEmail({ kind: "unconfirmed" }));
  expect(sessionIssue).toHaveBeenCalledExactlyOnceWith("unauthorized");
});

test("switching teams does not report a cancelled email request as a session failure", async () => {
  const { open, account, sessionIssue } = show();
  let failEmail!: (reason: unknown) => void;
  account.inviteTeamEmails.mockReturnValueOnce(
    new Promise((_, reject) => (failEmail = reject)),
  );
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "lin@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(dialog.getByRole("button", { name: "Invite" }));
  dialog.unmount();
  const switched = open(otherTeam, false, true);
  await act(async () => failEmail("cancelled"));
  expect(sessionIssue).not.toHaveBeenCalled();
  expect(switched.getByRole("searchbox")).toBeTruthy();
});

test.each([true, false])(
  "checking membership respects the current selection after team policy changes (email selected: %s)",
  async (mailSelected) => {
    const { open, account } = show();
    const address = "lin@example.test";
    account.addTeamMembers.mockResolvedValueOnce({ kind: "unconfirmed" });
    account.inviteTeamEmails.mockResolvedValueOnce({
      kind: "results",
      results: new Map([[address, "accepted"]]),
    });
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    const invite = dialog.getByRole("button", { name: "Invite" });
    fireEvent.change(search, { target: { value: "anna" } });
    fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
    fireEvent.click(invite);
    const check = await dialog.findByRole("button", { name: "Check" });
    fireEvent.change(search, { target: { value: "mark" } });
    fireEvent.click(await dialog.findByRole("checkbox", { name: /Mark/ }));
    if (mailSelected) {
      fireEvent.change(search, { target: { value: address } });
      fireEvent.keyDown(search, { key: "Enter" });
    }

    let denySearch!: (error: Error) => void;
    account.searchTeamMemberCandidates.mockReturnValueOnce(
      new Promise((_, reject) => (denySearch = reject)),
    );
    let finishCheck!: (members: Set<string>) => void;
    account.readTeamInviteMemberships.mockReturnValueOnce(
      new Promise((resolve) => (finishCheck = resolve)),
    );
    fireEvent.change(search, { target: { value: "restricted" } });
    await waitFor(() =>
      expect(account.searchTeamMemberCandidates).toHaveBeenLastCalledWith(
        teamId,
        "restricted",
        expect.any(AbortSignal),
      ),
    );
    check.focus();
    fireEvent.click(check);
    await waitFor(() =>
      expect(account.readTeamInviteMemberships).toHaveBeenCalledOnce(),
    );
    denySearch(new TeamCandidatePolicyUnavailable());
    await dialog.findByText("Use Mattermost Web to find people for this team.");
    finishCheck(new Set([anna.id]));
    await dialog.findByRole("checkbox", { name: /Anna.*In the team/ });
    expect(dialog.queryByRole("checkbox", { name: /Mark/ })).toBeNull();
    if (!mailSelected) {
      expect(document.activeElement).toBe(
        dialog.getByRole("heading", { level: 2 }),
      );
      expect(invite.getAttribute("aria-disabled")).toBe("true");
      expect(account.inviteTeamEmails).not.toHaveBeenCalled();
      return;
    }
    expect(document.activeElement).toBe(invite);
    fireEvent.click(invite);
    expect(account.inviteTeamEmails).toHaveBeenCalledExactlyOnceWith(
      teamId,
      [address],
      expect.any(AbortSignal),
    );
  },
);

test.each(["batch", "address"] as const)(
  "keeps the first email attempt unresolved after a refused resend (%s)",
  async (scope) => {
    const { open, account, report } = show();
    const address = "lin@example.test";
    account.inviteTeamEmails
      .mockResolvedValueOnce({ kind: "unconfirmed" })
      .mockResolvedValueOnce(
        scope === "batch"
          ? {
              kind: "refused",
              refusal: {
                status: 413,
                code: "app.email.rate_limit_exceeded.app_error",
                message: null,
              },
            }
          : { kind: "results", results: new Map([[address, "refused"]]) },
      );
    const dialog = open(teamId, false, true);
    const search = dialog.getByRole("searchbox");
    const invite = dialog.getByRole("button", { name: "Invite" });
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.click(invite);
    const row = await dialog.findByRole("checkbox", {
      name: /lin@example.*Result unconfirmed/,
    });
    fireEvent.click(row);
    fireEvent.click(invite);
    const alert = () =>
      within(screen.getByRole("dialog", { name: "Send another invitation?" }));
    fireEvent.click(alert().getByRole("button", { name: "Send again" }));
    await dialog.findByText(
      "Resend refused. An earlier attempt is still unconfirmed",
    );
    fireEvent.click(row);
    fireEvent.click(invite);
    fireEvent.click(alert().getByRole("button", { name: "Don’t send" }));
    expect(account.inviteTeamEmails).toHaveBeenCalledTimes(2);
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(report).toHaveBeenCalledWith(
      "Refused resends: 1. Unconfirmed invitations: 1. Emails may have been sent.",
      false,
    );
  },
);

test("announces a refused resend and the earlier uncertainty during member addition", async () => {
  const { open, account, report } = show();
  const address = "lin@example.test";
  let finishMember!: (result: { kind: "unconfirmed" }) => void;
  account.addTeamMembers.mockReturnValueOnce(
    new Promise((resolve) => (finishMember = resolve)),
  );
  account.inviteTeamEmails
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({
      kind: "results",
      results: new Map([[address, "refused"]]),
    });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  const invite = dialog.getByRole("button", { name: "Invite" });
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(invite);
  const pendingEmail = await dialog.findByRole("checkbox", {
    name: /lin@example.*Result unconfirmed/,
  });
  fireEvent.click(pendingEmail);
  fireEvent.change(search, { target: { value: "anna" } });
  fireEvent.click(await dialog.findByRole("checkbox", { name: /Anna/ }));
  fireEvent.click(invite);
  const confirmation = within(
    screen.getByRole("dialog", { name: "Send another invitation?" }),
  );
  fireEvent.click(confirmation.getByRole("button", { name: "Send again" }));

  const refused = await dialog.findByText("Refused resends: 1.");
  expect(refused.closest('[role="status"]')?.textContent).toBe(
    "Adding… Accepted: 0. Failed: 0. Unconfirmed: 1. Refused resends: 1.",
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(report).toHaveBeenCalledExactlyOnceWith(
    "Unconfirmed: 1. Refused resends: 1. Unconfirmed invitations: 1. Emails may have been sent.",
    false,
  );
  await act(async () => finishMember({ kind: "unconfirmed" }));
});

test("warns before resending an unconfirmed email and clears it on a fresh opening", async () => {
  const { open, account, report } = show();
  const address = "lin@example.test";
  account.inviteTeamEmails.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open(teamId, false, true);
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  const invite = dialog.getByRole("button", { name: "Invite" });
  fireEvent.click(invite);
  await dialog.findByText("Result unconfirmed");
  fireEvent.click(dialog.getByRole("checkbox", { name: /lin@example.test/ }));
  fireEvent.click(invite);
  const confirm = screen.getByRole("dialog", {
    name: "Send another invitation?",
    description:
      "The server may have sent the first email. Sending again can create a duplicate.",
  });
  const cancel = within(confirm).getByRole("button", { name: "Don’t send" });
  expect(document.activeElement).toBe(cancel);
  expect(fireEvent.keyDown(cancel, { key: "Enter", repeat: true })).toBe(false);
  expect(screen.getByRole("dialog", { name: "Send another invitation?" })).toBe(
    confirm,
  );
  fireEvent.click(cancel);
  expect(account.inviteTeamEmails).toHaveBeenCalledOnce();
  expect(account.readTeamInviteMemberships).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(report).toHaveBeenCalledWith(
    "Unconfirmed invitations: 1. Emails may have been sent.",
    false,
  );
  const reopened = open(teamId, false, true);
  expect(
    reopened.queryByRole("checkbox", { name: /lin@example.test/ }),
  ).toBeNull();
});

test("typing a guest address leaves the channel list alone until the picker opens", async () => {
  const { open } = show();
  const channel = "p".repeat(26);
  const id = vi.fn(() => "q".repeat(26));
  const name = vi.fn(() => "support-team");
  const other = {
    get id() {
      return id();
    },
    get name() {
      return name();
    },
    displayName: "Support",
  };
  const dialog = open(teamId, false, false, {
    only: true,
    channels: [
      { id: channel, name: "town-square", displayName: "Town Square" },
      other,
    ],
    currentChannel: channel,
    status: "ready",
    retry: vi.fn(),
  });
  const change = await dialog.findByRole("button", { name: "Change" });
  const input = dialog.getByRole("searchbox", { name: "Guest email address" });
  id.mockClear();
  name.mockClear();
  fireEvent.change(input, { target: { value: "guest@example.test" } });
  expect(id).not.toHaveBeenCalled();
  expect(name).not.toHaveBeenCalled();
  fireEvent.click(change);
  expect(dialog.getByRole("checkbox", { name: "Support" })).toBeTruthy();
  expect(name).not.toHaveBeenCalled();
  fireEvent.change(dialog.getByRole("searchbox"), {
    target: { value: "SuPPoRt-" },
  });
  expect(name).toHaveBeenCalled();
  expect(dialog.queryByRole("checkbox", { name: "Town Square" })).toBeNull();
  expect(dialog.getByRole("checkbox", { name: "Support" })).toBeTruthy();
});

test("sends a guest invitation only to the selected channels and restores focus from the channel picker", async () => {
  const { open, account, opener, report } = show();
  const channel = "p".repeat(26);
  const other = "q".repeat(26);
  const address = "guest@example.test";
  account.inviteTeamGuests.mockResolvedValue({
    kind: "results",
    results: new Map([[address, "accepted"]]),
  });
  const dialog = open(teamId, false, false, {
    only: true,
    channels: [
      { id: channel, name: "town-square", displayName: "Town Square" },
      { id: other, name: "support", displayName: "Support" },
    ],
    currentChannel: channel,
    status: "ready",
    retry: vi.fn(),
  });
  expect(dialog.queryByRole("tablist")).toBeNull();
  const change = await dialog.findByRole("button", { name: "Change" });
  fireEvent.click(change);
  const initial = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: "Town Square",
  });
  expect(initial.checked).toBe(true);
  fireEvent.click(initial);
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await Promise.resolve();
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Choose" }),
  );
  const search = dialog.getByRole("searchbox", { name: "Guest email address" });
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  const submit = dialog.getByRole("button", { name: "Invite" });
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(submit);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Choose" }));
  fireEvent.click(dialog.getByRole("checkbox", { name: "Support" }));
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await waitFor(() =>
    expect(submit.getAttribute("aria-disabled")).toBe("false"),
  );
  fireEvent.click(submit);
  await screen.findByRole("button", { name: "Team menu" });
  expect(account.inviteTeamGuests).toHaveBeenCalledExactlyOnceWith(
    teamId,
    [other],
    [address],
    expect.any(AbortSignal),
  );
  expect(account.searchTeamMemberCandidates).not.toHaveBeenCalled();
  expect(account.inviteTeamEmails).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledWith("Guest invitations accepted: 1.", true);
  expect(document.activeElement).toBe(opener);
});

test("keeps the typed address and selected guests separate from member invitations", async () => {
  const { open, account } = show();
  const channel = "p".repeat(26);
  const dialog = open(teamId, false, true, {
    channels: [
      { id: channel, name: "town-square", displayName: "Town Square" },
    ],
    currentChannel: channel,
    status: "ready",
    retry: vi.fn(),
  });
  const guests = dialog.getByRole("tab", { name: "Guests" });
  const members = dialog.getByRole("tab", { name: "Members" });
  fireEvent.click(guests);
  const search = dialog.getByRole("searchbox", { name: "Guest email address" });
  fireEvent.change(search, { target: { value: "guest@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  fireEvent.click(members);
  expect(
    dialog.queryByRole("checkbox", { name: /guest@example.test/ }),
  ).toBeNull();
  fireEvent.click(guests);
  const guest = dialog.getByRole<HTMLInputElement>("checkbox", {
    name: /guest@example.test/,
  });
  expect(guest.checked).toBe(true);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
});

test("asks before sending a guest invitation to an address already invited as a member", async () => {
  const { open, account } = show();
  const channel = "p".repeat(26);
  const address = "guest@example.test";
  account.inviteTeamEmails.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[address, "accepted"]]),
  });
  const dialog = open(teamId, false, true, {
    channels: [
      { id: channel, name: "town-square", displayName: "Town Square" },
    ],
    currentChannel: channel,
    status: "ready",
    retry: vi.fn(),
  });
  const guests = dialog.getByRole("tab", { name: "Guests" });
  const members = dialog.getByRole("tab", { name: "Members" });
  const submit = dialog.getByRole("button", { name: "Invite" });
  for (const tab of [guests, members]) {
    fireEvent.click(tab);
    const search = dialog.getByRole("searchbox");
    fireEvent.change(search, { target: { value: address } });
    fireEvent.keyDown(search, { key: "Enter" });
  }
  fireEvent.click(submit);
  await dialog.findByText("Accepted by server");
  fireEvent.click(guests);
  await dialog.findByRole("button", { name: "Change" });
  fireEvent.click(submit);
  const confirmation = within(
    screen.getByRole("dialog", { name: "Send another invitation?" }),
  );
  const cancel = confirmation.getByRole("button", { name: "Don’t send" });
  expect(document.activeElement).toBe(cancel);
  fireEvent.click(cancel);
  await waitFor(() => expect(document.activeElement).toBe(submit));
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", {
      name: /guest@example.test/,
    }).checked,
  ).toBe(true);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
});

test("keeps member invitations available after the guest license is refused", async () => {
  const { open, account } = show();
  const channel = "p".repeat(26);
  const retry = vi.fn();
  account.inviteTeamGuests.mockResolvedValueOnce({ kind: "disabled" });
  const dialog = open(teamId, false, true, {
    channels: [
      { id: channel, name: "town-square", displayName: "Town Square" },
    ],
    currentChannel: channel,
    status: "ready",
    retry,
  });
  fireEvent.click(dialog.getByRole("tab", { name: "Guests" }));
  await dialog.findByRole("button", { name: "Change" });
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "guest@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  const submit = dialog.getByRole("button", { name: "Invite" });
  fireEvent.click(submit);
  await dialog.findByText("Guest invitations are unavailable for this team.");
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  expect(retry).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("tab", { name: "Members" }));
  const memberSearch = dialog.getByRole("searchbox");
  fireEvent.change(memberSearch, { target: { value: "member@example.test" } });
  fireEvent.keyDown(memberSearch, { key: "Enter" });
  expect(submit.getAttribute("aria-disabled")).toBe("false");
});

test("waits for the initial guest channel and asks for a new selection if eligibility later changes", async () => {
  const { open, account } = show();
  const retry = vi.fn();
  const channel = {
    id: "p".repeat(26),
    name: "town-square",
    displayName: "Town Square",
  };
  const other = { id: "q".repeat(26), name: "support", displayName: "Support" };
  const dialog = open(teamId, false, false, {
    only: true,
    channels: [],
    currentChannel: channel.id,
    status: "loading",
    retry,
  });
  const search = dialog.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "guest@example.test" } });
  fireEvent.keyDown(search, { key: "Enter" });
  const submit = dialog.getByRole("button", { name: "Invite" });
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  dialog.setGuestChannels([channel, other]);
  await dialog.findByText("Town Square", { exact: true });
  expect(submit.getAttribute("aria-disabled")).toBe("false");
  dialog.setGuestChannels([channel, other], "network");
  fireEvent.click(dialog.getByRole("button", { name: "Change" }));
  expect(dialog.getByText("Couldn’t load channels.")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledOnce();
  expect(
    dialog.getByRole<HTMLInputElement>("checkbox", { name: "Town Square" })
      .checked,
  ).toBe(true);
  fireEvent.click(dialog.getByRole("checkbox", { name: "Support" }));
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  dialog.setGuestChannels([channel]);
  await dialog.findByText(
    "A selected channel is no longer available. Review your selection.",
  );
  expect(submit.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(submit);
  expect(account.inviteTeamGuests).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "Change" }));
  fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await waitFor(() =>
    expect(submit.getAttribute("aria-disabled")).toBe("false"),
  );
});

test("shows the currently selected channel count before resending a guest invitation", async () => {
  const { open, account } = show();
  const channel = {
    id: "p".repeat(26),
    name: "town-square",
    displayName: "Town Square",
  };
  const other = { id: "q".repeat(26), name: "support", displayName: "Support" };
  const address = "guest@example.test";
  account.inviteTeamGuests.mockResolvedValueOnce({
    kind: "results",
    results: new Map([[address, "unconfirmed"]]),
  });
  const dialog = open(teamId, false, false, {
    only: true,
    channels: [channel, other],
    currentChannel: channel.id,
    status: "ready",
    retry: vi.fn(),
  });
  const change = () =>
    fireEvent.click(dialog.getByRole("button", { name: "Change" }));
  const back = () =>
    fireEvent.click(dialog.getByRole("button", { name: "Back" }));
  await dialog.findByRole("button", { name: "Change" });
  change();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Support" }));
  back();
  const search = dialog.getByRole("searchbox", { name: "Guest email address" });
  fireEvent.change(search, { target: { value: address } });
  fireEvent.keyDown(search, { key: "Enter" });
  const invite = dialog.getByRole("button", { name: "Invite" });
  await waitFor(() =>
    expect(invite.getAttribute("aria-disabled")).toBe("false"),
  );
  fireEvent.click(invite);
  const previousName = /guest@example.*channels: 2.*Result unconfirmed/;
  await dialog.findByRole("checkbox", { name: previousName });
  change();
  fireEvent.click(dialog.getByRole("checkbox", { name: "Support" }));
  back();
  fireEvent.click(dialog.getByRole("checkbox", { name: previousName }));
  expect(
    dialog.getByRole("checkbox", { name: /guest@example.*channels: 1/ }),
  ).toBeTruthy();
  await waitFor(() =>
    expect(invite.getAttribute("aria-disabled")).toBe("false"),
  );
  fireEvent.click(invite);
  const confirm = screen.getByRole("dialog", {
    name: "Send another invitation?",
  });
  dialog.setGuestChannels([other]);
  fireEvent.click(within(confirm).getByRole("button", { name: "Send again" }));
  expect(account.inviteTeamGuests).toHaveBeenCalledOnce();
  expect(invite.getAttribute("aria-disabled")).toBe("true");
});
