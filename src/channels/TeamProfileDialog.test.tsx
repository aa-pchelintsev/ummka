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
import { hasDocumentPicker, isMobile } from "../build-platform.ts";
import type { TeamAccessAccount } from "./TeamAccessSettings.tsx";
import type { TeamIconEditorAccount } from "./TeamIconEditor.tsx";
import type { TeamInviteRotationAccount } from "./TeamInviteRotation.tsx";
import { TeamProfileDialog } from "./TeamProfileDialog.tsx";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import "./workspace-dom.test-utils.ts";

const teamId = "t".repeat(26);
const original = { displayName: "Winter", description: "Current description" };
afterEach(cleanup);

function show({
  icon,
  version,
  inviteRotation,
  access,
  compact = false,
}: {
  icon?: TeamIconEditorAccount;
  version?: number;
  inviteRotation?: TeamInviteRotationAccount;
  access?: TeamAccessAccount;
  compact?: boolean;
} = {}) {
  const account = {
    readTeamProfile: vi.fn<WorkspaceConnection["readTeamProfile"]>(),
    patchTeamProfile: vi.fn<WorkspaceConnection["patchTeamProfile"]>(),
  };
  const refresh = vi
    .fn<(signal: AbortSignal) => Promise<boolean>>()
    .mockResolvedValue(true);
  const verifications = new Map();
  const invitationVerifications = new Map();
  const invalidatedLinks = new Map();
  const accessVerifications = new Map();
  render(<button type="button">Team menu</button>);
  const opener = screen.getByRole<HTMLButtonElement>("button", {
    name: "Team menu",
  });
  return {
    account,
    opener,
    refresh,
    invalidatedLinks,
    open(menuName = original.displayName) {
      const dialog = (online: boolean, narrow = compact) => (
        <TeamProfileDialog
          account={account}
          teamId={teamId}
          menuName={menuName}
          allowed
          compact={narrow}
          online={online}
          language="en"
          icon={
            icon && {
              account: icon,
              name: original.displayName,
              version,
              verifications,
            }
          }
          inviteRotation={
            inviteRotation && {
              account: inviteRotation,
              verifications: invitationVerifications,
              invalidatedLinks,
            }
          }
          access={
            access && {
              account: access,
              verifications: accessVerifications,
              invalidatedLinks,
            }
          }
          opener={opener}
          refresh={refresh}
          close={() => view.unmount()}
          sessionIssue={vi.fn()}
        />
      );
      const view = render(dialog(true));
      const window = screen.getByRole("dialog", { name: "Team settings" });
      const queries = within(window);
      return {
        ...queries,
        window,
        section(name: "Info" | "Access") {
          fireEvent.click(
            queries.getByRole(compact ? "button" : "tab", { name }),
          );
          return within(
            compact ? window : queries.getByRole("tabpanel", { name }),
          );
        },
        setOnline: (online: boolean) => view.rerender(dialog(online)),
        setCompact: (narrow: boolean) => view.rerender(dialog(true, narrow)),
        unmount: view.unmount,
      };
    },
  };
}

function discard(dialog: ReturnType<ReturnType<typeof show>["open"]>) {
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Unsaved changes" })).getByRole(
      "button",
      { name: "Discard" },
    ),
  );
}

const openAccess = {
  allowOpenInvite: true,
  allowedDomains: "example.test",
  groupConstrained: false,
  policyEnforced: false,
};

test("saves each section separately and returns to a draft on Keep editing", async () => {
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn().mockResolvedValue({ kind: "applied" }),
  };
  const { account, open, opener } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  account.patchTeamProfile.mockResolvedValue({
    kind: "applied",
    profile: { ...original, description: "New description" },
  });
  const dialog = open();
  const infoTab = dialog.getByRole("tab", { name: "Info" });
  fireEvent.keyDown(infoTab, { key: "ArrowDown" });
  expect(document.activeElement).toBe(
    dialog.getByRole("tab", { name: "Access" }),
  );
  const checkbox = await dialog.findByRole<HTMLInputElement>("checkbox", {
    name: "Allow open membership",
  });
  fireEvent.click(checkbox);
  const info = dialog.section("Info");
  expect(dialog.queryByRole("checkbox")).toBeNull();
  fireEvent.click(infoTab);
  const description = info.getByRole("textbox", { name: "Description" });
  description.focus();
  fireEvent.change(description, { target: { value: "New description" } });
  expect(document.activeElement).toBe(description);
  fireEvent.click(info.getByRole("button", { name: "Save" }));
  await info.findByText("Team details saved.");
  expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
    teamId,
    { description: "New description" },
    expect.any(AbortSignal),
  );
  expect(access.patchTeamAccess).not.toHaveBeenCalled();

  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  const confirm = within(
    screen.getByRole("dialog", { name: "Unsaved changes" }),
  );
  expect(confirm.getByText(/changes in “Access”/)).toBeTruthy();
  const body = checkbox.closest<HTMLElement>(".window-form-fields");
  if (!body) throw new Error("Missing access scroll area");
  body.getBoundingClientRect = () => new DOMRect(0, 68, 400, 90);
  checkbox.getBoundingClientRect = () =>
    new DOMRect(0, 250 - body.scrollTop, 13, 13);
  fireEvent.click(confirm.getByRole("button", { name: "Keep editing" }));
  expect(checkbox.getBoundingClientRect().bottom).toBeLessThanOrEqual(158);
  expect(
    dialog.getByRole("tab", { name: "Access", selected: true }),
  ).toBeTruthy();
  expect(checkbox.checked).toBe(false);
  expect(document.activeElement).toBe(checkbox);
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await dialog.findByText("Access saved.");
  expect(access.patchTeamAccess).toHaveBeenCalledOnce();
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(dialog.window.isConnected).toBe(false);
  expect(document.activeElement).toBe(opener);
});

test("uses a compact section list and keeps both drafts until explicitly discarded", async () => {
  vi.stubGlobal(
    "Intl",
    Object.create(Intl, { ListFormat: { value: undefined } }),
  );
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn(),
  };
  const { account, open, opener } = show({ access, compact: true });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  expect(dialog.queryByRole("button", { name: "Save" })).toBeNull();
  expect(
    dialog.getByRole("button", {
      name: "Info",
      description: "Name, description, and icon",
    }),
  ).toBeTruthy();
  expect(
    dialog.getByRole("button", {
      name: "Access",
      description: "Membership and invitation link",
    }),
  ).toBeTruthy();
  const info = dialog.section("Info");
  const description = await info.findByDisplayValue(original.description);
  fireEvent.change(description, { target: { value: "New draft" } });
  fireEvent.click(info.getByRole("button", { name: "Back to team settings" }));
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Info" }),
  );
  const settings = dialog.section("Access");
  const membership = await settings.findByRole("checkbox", {
    name: "Allow open membership",
  });
  fireEvent.click(membership);
  const backdrop = { clientX: 900, clientY: 900, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(dialog.window, backdrop);
  fireEvent.pointerUp(dialog.window, backdrop);
  fireEvent.click(dialog.window, backdrop);
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Access" }),
  );
  expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  expect(
    dialog.section("Info").getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    }).value,
  ).toBe("New draft");
  fireEvent.click(
    dialog.getByRole("button", { name: "Back to team settings" }),
  );
  fireEvent(dialog.window, new Event("cancel", { cancelable: true }));
  const confirm = within(
    screen.getByRole("dialog", { name: "Unsaved changes" }),
  );
  expect(confirm.getByText(/changes in “Info” and “Access”/)).toBeTruthy();
  fireEvent.click(confirm.getByRole("button", { name: "Keep editing" }));
  const close = dialog.getByRole("button", { name: "Close" });
  close.focus();
  expect(fireEvent.keyDown(close, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(close, { key: "Enter" })).toBe(true);
  fireEvent.click(close);
  const reopened = within(
    screen.getByRole("dialog", { name: "Unsaved changes" }),
  );
  fireEvent.click(reopened.getByRole("button", { name: "Discard" }));
  expect(dialog.window.isConnected).toBe(false);
  expect(document.activeElement).toBe(opener);
  expect(account.patchTeamProfile).not.toHaveBeenCalled();
  expect(access.patchTeamAccess).not.toHaveBeenCalled();
});

test("preserves the focused Info draft when the desktop window narrows", async () => {
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn(),
  };
  const { account, open } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const description = await dialog.findByDisplayValue<HTMLTextAreaElement>(
    original.description,
  );
  description.focus();
  fireEvent.change(description, { target: { value: "My draft" } });
  dialog.setCompact(true);
  expect(dialog.getByRole("textbox", { name: "Description" })).toBe(
    description,
  );
  expect(document.activeElement).toBe(description);
  expect(description.value).toBe("My draft");

  dialog.setCompact(false);
  dialog.section("Access");
  expect(document.activeElement).toBe(
    dialog.getByRole("tab", { name: "Access" }),
  );
  dialog.setCompact(true);
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Back to team settings" }),
  );
  dialog.setCompact(false);
  expect(document.activeElement).toBe(
    dialog.getByRole("tab", { name: "Access" }),
  );
});

test("restores compact navigation focus after dismissing a prompt opened at desktop width", async () => {
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn(),
  };
  const { account, open } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  const checkbox = await settings.findByRole<HTMLInputElement>("checkbox");
  fireEvent.click(checkbox);
  const tab = dialog.getByRole("tab", { name: "Access" });
  tab.focus();
  fireEvent(dialog.window, new Event("cancel", { cancelable: true }));
  const confirm = screen.getByRole("dialog", { name: "Unsaved changes" });
  dialog.setCompact(true);
  expect(tab.isConnected).toBe(false);
  fireEvent(confirm, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  expect(dialog.getByRole("checkbox")).toBe(checkbox);
  expect(checkbox.checked).toBe(false);
  expect(document.activeElement).toBe(
    dialog.getByRole("button", { name: "Back to team settings" }),
  );
});

test("restores focus to the selected tab when the list widens under the discard prompt", async () => {
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn(),
  };
  const { account, open } = show({ access, compact: true });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  const checkbox = await settings.findByRole<HTMLInputElement>("checkbox");
  fireEvent.click(checkbox);
  fireEvent.click(
    settings.getByRole("button", { name: "Back to team settings" }),
  );
  const origin = dialog.getByRole("button", { name: "Access" });
  expect(document.activeElement).toBe(origin);
  fireEvent(dialog.window, new Event("cancel", { cancelable: true }));
  const confirm = screen.getByRole("dialog", { name: "Unsaved changes" });
  dialog.setCompact(false);
  expect(origin.isConnected).toBe(true);
  expect(origin.getAttribute("aria-selected")).toBe("false");
  fireEvent(confirm, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  expect(document.activeElement).toBe(
    dialog.getByRole("tab", { name: "Info", selected: true }),
  );
  expect(checkbox.checked).toBe(false);
});

test("consumes held navigation keys and lets Back dismiss only the discard prompt", async () => {
  const access = {
    readTeamAccess: vi.fn().mockResolvedValue(openAccess),
    patchTeamAccess: vi.fn(),
  };
  const { account, open } = show({ access, compact: true });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const accessLink = dialog.getByRole("button", { name: "Access" });
  accessLink.focus();
  expect(fireEvent.keyDown(accessLink, { key: "Enter" })).toBe(true);
  const settings = dialog.section("Access");
  const back = settings.getByRole("button", { name: "Back to team settings" });
  expect(document.activeElement).toBe(back);
  expect(fireEvent.keyDown(back, { key: "Enter", repeat: true })).toBe(false);
  fireEvent.click(await settings.findByRole("checkbox"));
  const bounds = HTMLElement.prototype.getBoundingClientRect;
  const geometry = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  geometry.mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("settings-navigation"))
      return new DOMRect(0, 68, 400, 72);
    if (this.dataset.section === "access")
      return new DOMRect(
        0,
        120 - (this.parentElement?.scrollTop ?? 0),
        400,
        44,
      );
    return bounds.call(this);
  });
  fireEvent.click(back);
  const returned = dialog.getByRole("button", { name: "Access" });
  expect(document.activeElement).toBe(returned);
  expect(returned.getBoundingClientRect().bottom).toBeLessThanOrEqual(140);
  geometry.mockRestore();
  expect(fireEvent.keyDown(returned, { key: " ", repeat: true })).toBe(false);

  fireEvent(dialog.window, new Event("cancel", { cancelable: true }));
  const confirm = screen.getByRole("dialog", { name: "Unsaved changes" });
  fireEvent(confirm, new Event("cancel", { cancelable: true }));
  expect(screen.queryByRole("dialog", { name: "Unsaved changes" })).toBeNull();
  expect(dialog.getByRole("button", { name: "Access" })).toBe(returned);
  const checkbox = dialog
    .section("Access")
    .getByRole<HTMLInputElement>("checkbox");
  expect(checkbox.checked).toBe(false);
  expect(access.patchTeamAccess).not.toHaveBeenCalled();
});

test.each([
  "same dialog",
  "reopened",
  "reopened with an Info read failure",
  "reopened during the write",
  "stale reads",
] as const)(
  "checks an uncertain access change and refreshes the link (%s)",
  async (scenario) => {
    const reopen = scenario.startsWith("reopened");
    const stale = scenario === "stale reads";
    const before = "https://chat.example.test/invite/before";
    const after = "https://chat.example.test/invite/after";
    const links = vi
      .fn<WorkspaceConnection["readTeamInviteLink"]>()
      .mockResolvedValueOnce(before);
    if (stale) links.mockResolvedValueOnce(before);
    const invite = {
      readTeamInviteLink: links.mockResolvedValue(after),
      regenerateTeamInviteLink:
        vi.fn<WorkspaceConnection["regenerateTeamInviteLink"]>(),
    };
    const reads = vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValueOnce(openAccess)
      .mockResolvedValueOnce(openAccess);
    if (stale) reads.mockResolvedValueOnce(openAccess);
    const access = {
      readTeamAccess: reads.mockResolvedValueOnce({
        ...openAccess,
        allowOpenInvite: false,
      }),
      patchTeamAccess: vi
        .fn<WorkspaceConnection["patchTeamAccess"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
    };
    if (scenario === "reopened during the write") {
      access.patchTeamAccess.mockImplementationOnce(
        async (_team, _original, _draft, signal) => {
          await new Promise<void>((resolve) =>
            signal?.addEventListener("abort", () => resolve(), { once: true }),
          );
          signal?.throwIfAborted();
          return { kind: "unconfirmed" };
        },
      );
    }
    const { account, open } = show({ inviteRotation: invite, access });
    account.readTeamProfile.mockResolvedValue(original);
    if (scenario === "reopened with an Info read failure") {
      account.readTeamProfile
        .mockResolvedValueOnce(original)
        .mockRejectedValueOnce(new Error("Cannot read Info"));
    }
    const dialog = open();
    const name = await dialog.findByDisplayValue<HTMLInputElement>(
      original.displayName,
    );
    fireEvent.change(name, { target: { value: "Snow" } });
    const settings = dialog.section("Access");
    const checkbox = await settings.findByRole("checkbox", {
      name: "Allow open membership",
    });
    await dialog.findByText(before);
    fireEvent.click(checkbox);
    expect(settings.getByText(/invalidates the previous link/).hidden).toBe(
      false,
    );

    const save = settings.getByRole("button", { name: "Save" });
    fireEvent.click(save);
    if (scenario !== "reopened during the write") {
      const check = await settings.findByRole("button", { name: "Check" });
      expect(check).toBe(save);
      expect(document.activeElement).toBe(save);
      expect(dialog.queryByText(before)).toBeNull();
    }
    let verifying = settings;
    let openDialog = dialog;
    if (reopen) {
      if (scenario === "reopened during the write") {
        await waitFor(() =>
          expect(access.patchTeamAccess).toHaveBeenCalledOnce(),
        );
        dialog.unmount();
        expect(access.patchTeamAccess.mock.calls[0][3]?.aborted).toBe(true);
      } else discard(dialog);
      openDialog = open();
      verifying = within(openDialog.getByRole("tabpanel", { name: "Access" }));
      expect(access.readTeamAccess).toHaveBeenCalledTimes(2);
      expect(verifying.queryByRole("textbox")).toBeNull();
    }
    const check = await verifying.findByRole("button", { name: "Check" });
    expect(check.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(check);
    if (stale) {
      await verifying.findByText(
        "The server still shows open membership. Check again.",
      );
      expect(openDialog.queryByText(before)).toBeNull();
      expect(verifying.queryByRole("button", { name: "Save" })).toBeNull();
      fireEvent.click(verifying.getByRole("button", { name: "Check" }));
    }
    await verifying.findByText("Access saved.");
    if (stale) {
      await openDialog.findByText(/Mattermost returned the previous link/);
      expect(openDialog.queryByText(before)).toBeNull();
      fireEvent.click(openDialog.getByRole("button", { name: "Retry" }));
    }
    await openDialog.findByText(after);
    if (!reopen) expect(name.value).toBe("Snow");
    expect(account.patchTeamProfile).not.toHaveBeenCalled();
    expect(invite.regenerateTeamInviteLink).not.toHaveBeenCalled();
    expect(access.patchTeamAccess).toHaveBeenCalledExactlyOnceWith(
      teamId,
      openAccess,
      { allowOpenInvite: false, allowedDomains: openAccess.allowedDomains },
      expect.any(AbortSignal),
    );
    expect(access.readTeamAccess).toHaveBeenCalledTimes(stale ? 4 : 3);
  },
);

test("keeps the invitation in view when the background membership read fails", async () => {
  let failRead!: (error: Error) => void;
  const reading = new Promise<never>((_, reject) => {
    failRead = reject;
  });
  const access = {
    readTeamAccess: vi.fn().mockReturnValue(reading),
    patchTeamAccess: vi.fn(),
  };
  const url = "https://chat.example.test/invite/before";
  const inviteRotation = {
    readTeamInviteLink: vi.fn().mockResolvedValue(url),
    regenerateTeamInviteLink: vi.fn(),
  };
  const { account, open } = show({ access, inviteRotation, compact: true });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  const invitation = await settings.findByText(url);
  const body = invitation.closest<HTMLElement>(".window-form-fields");
  if (!body) throw new Error("Missing access scroll area");
  body.getBoundingClientRect = () => new DOMRect(0, 68, 400, 90);
  const feedback = within(body).getByText("Reading access settings…");
  feedback.getBoundingClientRect = () =>
    new DOMRect(0, 240 - body.scrollTop, 400, 44);
  failRead(new Error("Cannot read membership"));
  await settings.findByText("Couldn’t read access settings.");
  expect(body.scrollTop).toBe(0);
});

test("reports an unconfirmed closure when a new team policy keeps membership open", async () => {
  const access = {
    readTeamAccess: vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValueOnce(openAccess)
      .mockResolvedValueOnce(openAccess)
      .mockResolvedValueOnce({ ...openAccess, policyEnforced: true }),
    patchTeamAccess: vi
      .fn<WorkspaceConnection["patchTeamAccess"]>()
      .mockResolvedValue({ kind: "unconfirmed" }),
  };
  const { account, open } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  fireEvent.click(
    await settings.findByRole("checkbox", { name: "Allow open membership" }),
  );
  fireEvent.click(settings.getByRole("button", { name: "Save" }));
  fireEvent.click(await settings.findByRole("button", { name: "Check" }));
  await settings.findByText(/The server has different access settings/);
  expect(settings.getByText(/in Mattermost Web/)).toBeTruthy();
  expect(settings.queryByRole("checkbox")).toBeNull();
  expect(settings.queryByText("Access saved.")).toBeNull();
  expect(access.patchTeamAccess).toHaveBeenCalledOnce();
});

test("checks newly attached policy before submitting a closure and keeps the domain draft", async () => {
  const governed = { ...openAccess, policyEnforced: true };
  const access = {
    readTeamAccess: vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValueOnce(openAccess)
      .mockResolvedValue(governed),
    patchTeamAccess: vi
      .fn<WorkspaceConnection["patchTeamAccess"]>()
      .mockResolvedValue({ kind: "applied" }),
  };
  const { account, open } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  const domains = await settings.findByRole<HTMLInputElement>("textbox", {
    name: "Allowed email domains",
  });
  fireEvent.change(domains, { target: { value: "company.test" } });
  fireEvent.click(
    settings.getByRole("checkbox", { name: "Allow open membership" }),
  );
  const save = settings.getByRole("button", { name: "Save" });
  fireEvent.click(save);
  await settings.findByText("Access not saved.");
  expect(settings.getByText(/in Mattermost Web/)).toBeTruthy();
  expect(settings.queryByRole("checkbox")).toBeNull();
  expect(domains.value).toBe("company.test");
  expect(access.patchTeamAccess).not.toHaveBeenCalled();
  fireEvent.click(save);
  await settings.findByText("Access saved.");
  expect(access.patchTeamAccess).toHaveBeenCalledExactlyOnceWith(
    teamId,
    governed,
    { allowOpenInvite: true, allowedDomains: "company.test" },
    expect.any(AbortSignal),
  );
  expect(access.readTeamAccess).toHaveBeenCalledTimes(2);
});

test("refreshes the invitation when the preflight confirms an external closure", async () => {
  const before = "https://chat.example.test/invite/before";
  const after = "https://chat.example.test/invite/after";
  const closed = {
    ...openAccess,
    allowOpenInvite: false,
    invitationUrl: after,
  };
  const access = {
    readTeamAccess: vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValueOnce({ ...openAccess, invitationUrl: before })
      .mockResolvedValueOnce(closed),
    patchTeamAccess: vi
      .fn<WorkspaceConnection["patchTeamAccess"]>()
      .mockResolvedValue({ kind: "unchanged" }),
  };
  const invite = {
    readTeamInviteLink: vi
      .fn<WorkspaceConnection["readTeamInviteLink"]>()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue(after),
    regenerateTeamInviteLink:
      vi.fn<WorkspaceConnection["regenerateTeamInviteLink"]>(),
  };
  const { account, open, invalidatedLinks } = show({
    access,
    inviteRotation: invite,
  });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  await dialog.findByText(before);
  fireEvent.click(
    await settings.findByRole("checkbox", { name: "Allow open membership" }),
  );
  fireEvent.click(settings.getByRole("button", { name: "Save" }));
  await settings.findByText("Access saved.");
  await dialog.findByText(/Mattermost returned the previous link/);
  expect(dialog.queryByText(before)).toBeNull();
  expect(invalidatedLinks.get(teamId)).toEqual(new Set([before]));
  expect(access.patchTeamAccess).toHaveBeenCalledExactlyOnceWith(
    teamId,
    closed,
    { allowOpenInvite: false, allowedDomains: closed.allowedDomains },
    expect.any(AbortSignal),
  );
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  await dialog.findByText(after);
});

test.each([
  "unanswered",
  "older link",
  "replacement link",
  "older link then reopened",
  "link from concurrent regeneration",
] as const)(
  "uses the access receipt to invalidate previous invitations when the independent read is %s",
  async (initial) => {
    const before = "https://chat.example.test/invite/before";
    const later = "https://chat.example.test/invite/later";
    const after = "https://chat.example.test/invite/after";
    const reopen = initial === "older link then reopened";
    const observedOlder = initial === "older link" || reopen;
    const regenerated = initial === "link from concurrent regeneration";
    const stale = observedOlder ? later : before;
    let resolveLink!: (link: string) => void;
    const initialRead = new Promise<string>((resolve) => {
      resolveLink = resolve;
    });
    type AccessReceipt = Awaited<
      ReturnType<WorkspaceConnection["patchTeamAccess"]>
    >;
    let resolveWrite!: (receipt: AccessReceipt) => void;
    const write = new Promise<AccessReceipt>((resolve) => {
      resolveWrite = resolve;
    });
    const links = vi
      .fn<WorkspaceConnection["readTeamInviteLink"]>()
      .mockReturnValueOnce(initialRead);
    if (reopen) links.mockResolvedValueOnce(before);
    const invite = {
      readTeamInviteLink: links
        .mockResolvedValueOnce(regenerated ? later : stale)
        .mockResolvedValue(after),
      regenerateTeamInviteLink:
        vi.fn<WorkspaceConnection["regenerateTeamInviteLink"]>(),
    };
    const access = {
      readTeamAccess: vi
        .fn<WorkspaceConnection["readTeamAccess"]>()
        .mockResolvedValueOnce({ ...openAccess, invitationUrl: before })
        .mockResolvedValueOnce({ ...openAccess, invitationUrl: before })
        .mockResolvedValue({
          ...openAccess,
          allowOpenInvite: false,
          invitationUrl: after,
        }),
      patchTeamAccess: vi
        .fn<WorkspaceConnection["patchTeamAccess"]>()
        .mockReturnValueOnce(write),
    };
    const { account, open, invalidatedLinks } = show({
      inviteRotation: invite,
      access,
    });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const settings = dialog.section("Access");
    fireEvent.click(
      await settings.findByRole("checkbox", { name: "Allow open membership" }),
    );
    expect(invite.readTeamInviteLink).toHaveBeenCalledOnce();
    if (observedOlder) {
      resolveLink(later);
      await dialog.findByText(later);
    }
    fireEvent.click(settings.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(access.patchTeamAccess).toHaveBeenCalledOnce());
    if (initial === "replacement link" || regenerated) {
      const observed = regenerated ? later : after;
      await act(async () => resolveLink(observed));
      expect(dialog.queryByText(observed)).toBeNull();
    }
    resolveWrite(
      reopen
        ? { kind: "unconfirmed" }
        : { kind: "applied", invitationUrl: after },
    );
    let settled = dialog;
    if (reopen) {
      await settings.findByRole("button", { name: "Check" });
      fireEvent.click(dialog.getByRole("button", { name: "Close" }));
      settled = open();
      const checking = within(
        settled.getByRole("tabpanel", { name: "Access" }),
      );
      fireEvent.click(await checking.findByRole("button", { name: "Check" }));
    }
    await settled.findByText("Access saved.");
    expect(invalidatedLinks.get(teamId)).toEqual(
      new Set(observedOlder ? [before, stale] : [before]),
    );
    if (regenerated) {
      await settled.findByText(later);
      expect(
        settled.getByRole<HTMLButtonElement>("button", {
          name: "Regenerate link",
        }).disabled,
      ).toBe(false);
    } else {
      await settled.findByText(/Mattermost returned the previous link/);
      expect(settled.queryByText(stale)).toBeNull();
      fireEvent.click(settled.getByRole("button", { name: "Retry" }));
      await settled.findByText(after);
    }
    expect(access.patchTeamAccess).toHaveBeenCalledOnce();
  },
);

test("reveals the focused field after resizing and keeps Check separate from its feedback", async () => {
  const resizeCallbacks = new Map<Element, () => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: Element) {
        resizeCallbacks.set(node, this.callback);
      }
      disconnect() {}
    },
  );
  const access = {
    readTeamAccess: vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValue(openAccess),
    patchTeamAccess: vi
      .fn<WorkspaceConnection["patchTeamAccess"]>()
      .mockResolvedValue({ kind: "unconfirmed" }),
  };
  const { account, open } = show({ access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const settings = dialog.section("Access");
  const domains = await settings.findByRole("textbox", {
    name: "Allowed email domains",
  });
  const body = domains.closest<HTMLDivElement>(".window-form-fields");
  if (!body) throw new Error("Missing access scroll area");
  const action = settings.getByRole("button", { name: "Save" });
  let height = 190;
  body.getBoundingClientRect = () => new DOMRect(0, 100, 540, height);
  domains.getBoundingClientRect = () =>
    new DOMRect(0, 210 - body.scrollTop, 400, 44);
  const feedback = settings.getByRole("status");
  feedback.getBoundingClientRect = () =>
    new DOMRect(0, 270 - body.scrollTop, 300, 48);
  expect(action.closest("footer")?.parentElement).toBe(body.parentElement);
  expect(body.contains(feedback)).toBe(true);
  domains.focus();
  height = 90;
  const resized = resizeCallbacks.get(body);
  if (!resized) throw new Error("Missing access resize observer");
  resized();
  expect(domains.getBoundingClientRect().bottom).toBeLessThanOrEqual(190);
  expect(document.activeElement).toBe(domains);
  fireEvent.change(domains, { target: { value: "" } });
  fireEvent.keyDown(domains, { key: "Enter" });
  const check = await settings.findByRole("button", { name: "Check" });
  expect(document.activeElement).toBe(check);
  expect(feedback.getBoundingClientRect().bottom).toBeLessThanOrEqual(190);
});

test("keeps team access editable when the server rejects an existing domain", async () => {
  const before = "https://chat.example.test/invite/before";
  const after = "https://chat.example.test/invite/after";
  const invite = {
    readTeamInviteLink: vi
      .fn<WorkspaceConnection["readTeamInviteLink"]>()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(before)
      .mockResolvedValue(after),
    regenerateTeamInviteLink:
      vi.fn<WorkspaceConnection["regenerateTeamInviteLink"]>(),
  };
  const access = {
    readTeamAccess: vi
      .fn<WorkspaceConnection["readTeamAccess"]>()
      .mockResolvedValue(openAccess),
    patchTeamAccess: vi
      .fn<WorkspaceConnection["patchTeamAccess"]>()
      .mockResolvedValueOnce({ kind: "invalid-domains" })
      .mockResolvedValue({ kind: "applied" }),
  };
  const { account, open } = show({ inviteRotation: invite, access });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const name = await dialog.findByDisplayValue<HTMLInputElement>(
    original.displayName,
  );
  fireEvent.change(name, { target: { value: "Snow" } });
  const settings = dialog.section("Access");
  const domains = await settings.findByRole<HTMLInputElement>("textbox", {
    name: "Allowed email domains",
  });
  const checkbox = settings.getByRole<HTMLInputElement>("checkbox", {
    name: "Allow open membership",
  });
  await dialog.findByText(before);
  fireEvent.click(checkbox);
  fireEvent.click(settings.getByRole("button", { name: "Save" }));

  await settings.findByText("Access not saved.");
  expect(document.activeElement).toBe(domains);
  expect(domains.getAttribute("aria-invalid")).toBe("true");
  expect(
    document.getElementById(domains.getAttribute("aria-describedby") ?? "")
      ?.textContent,
  ).toMatch(/isn't allowed by server settings/);
  expect(domains.value).toBe(openAccess.allowedDomains);
  expect(checkbox.checked).toBe(false);
  expect(dialog.getByText(before)).toBeTruthy();
  expect(settings.queryByRole("button", { name: "Check" })).toBeNull();
  expect(invite.readTeamInviteLink).toHaveBeenCalledOnce();
  expect(access.patchTeamAccess).toHaveBeenCalledExactlyOnceWith(
    teamId,
    openAccess,
    { allowOpenInvite: false, allowedDomains: openAccess.allowedDomains },
    expect.any(AbortSignal),
  );

  fireEvent.click(checkbox);
  fireEvent.click(checkbox);
  expect(domains.getAttribute("aria-invalid")).toBe("true");
  fireEvent.change(domains, { target: { value: "company.test" } });
  expect(domains.hasAttribute("aria-invalid")).toBe(false);
  fireEvent.keyDown(domains, { key: "Enter" });
  await settings.findByText("Access saved.");
  await dialog.findByText(/Mattermost returned the previous link/);
  expect(dialog.queryByText(before)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "Retry" }));
  await dialog.findByText(after);
  expect(name.value).toBe("Snow");
  expect(access.patchTeamAccess).toHaveBeenNthCalledWith(
    2,
    teamId,
    openAccess,
    { allowOpenInvite: false, allowedDomains: "company.test" },
    expect.any(AbortSignal),
  );
  expect(access.readTeamAccess).toHaveBeenCalledTimes(3);
  expect(account.patchTeamProfile).not.toHaveBeenCalled();
});

test.each(["policy", "group"] as const)(
  "keeps the openness control out of %s-managed settings",
  async (management) => {
    const server = {
      ...openAccess,
      policyEnforced: management === "policy",
      groupConstrained: management === "group",
    };
    const access = {
      readTeamAccess: vi
        .fn<WorkspaceConnection["readTeamAccess"]>()
        .mockResolvedValue(server),
      patchTeamAccess: vi
        .fn<WorkspaceConnection["patchTeamAccess"]>()
        .mockResolvedValue({ kind: "applied" }),
    };
    const { account, open } = show({ access });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const settings = dialog.section("Access");
    if (management === "group") {
      await settings.findByText(/synced with linked groups/);
      expect(settings.queryByRole("textbox")).toBeNull();
      expect(access.patchTeamAccess).not.toHaveBeenCalled();
    } else {
      const domains = await settings.findByRole<HTMLInputElement>("textbox", {
        name: "Allowed email domains",
      });
      fireEvent.change(domains, { target: { value: "" } });
      fireEvent.keyDown(domains, { key: "Enter" });
      await settings.findByText("Access saved.");
      expect(access.patchTeamAccess).toHaveBeenCalledExactlyOnceWith(
        teamId,
        server,
        { allowOpenInvite: true, allowedDomains: "" },
        expect.any(AbortSignal),
      );
      expect(account.patchTeamProfile).not.toHaveBeenCalled();
    }
    expect(settings.queryByRole("checkbox")).toBeNull();
  },
);

test.each([false, true])(
  "verifies a lost invite rotation without another write (reopen: %s)",
  async (reopen) => {
    const before =
      "https://chat.example.test/install/signup_user_complete/?id=" +
      "i".repeat(26);
    const after =
      "https://chat.example.test/install/signup_user_complete/?id=" +
      "j".repeat(26);
    const invite = {
      readTeamInviteLink: vi
        .fn<WorkspaceConnection["readTeamInviteLink"]>()
        .mockResolvedValueOnce(before)
        .mockResolvedValueOnce(after),
      regenerateTeamInviteLink: vi
        .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
    };
    const { account, open, refresh } = show({ inviteRotation: invite });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const name = await dialog.findByDisplayValue<HTMLInputElement>(
      original.displayName,
    );
    fireEvent.change(name, { target: { value: "Snow" } });
    const region = within(
      dialog.section("Access").getByRole("region", { name: "Invitation link" }),
    );
    await region.findByText(before);
    const rotate = region.getByRole("button", { name: "Regenerate link" });
    fireEvent.click(rotate);
    const confirmation = within(
      screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
    );
    const cancel = confirmation.getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.click(cancel);
    expect(document.activeElement).toBe(rotate);
    expect(invite.regenerateTeamInviteLink).not.toHaveBeenCalled();
    fireEvent.click(rotate);
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
      ).getByRole("button", { name: "Regenerate" }),
    );
    const check = await region.findByRole("button", { name: "Check" });
    expect(check).toBe(rotate);
    expect(document.activeElement).toBe(check);
    expect(region.queryByText(before)).toBeNull();
    let verifying = region;
    if (reopen) {
      discard(dialog);
      const reopened = open();
      verifying = within(
        reopened.getByRole("region", { name: "Invitation link" }),
      );
      expect(invite.readTeamInviteLink).toHaveBeenCalledOnce();
      expect(verifying.queryByText(before)).toBeNull();
    }
    const action = await verifying.findByRole("button", { name: "Check" });
    fireEvent.click(action);
    await verifying.findByText(after);
    expect(document.activeElement).toBe(action);
    if (!reopen) expect(name.value).toBe("Snow");
    expect(invite.regenerateTeamInviteLink).toHaveBeenCalledExactlyOnceWith(
      teamId,
      expect.any(AbortSignal),
    );
    expect(invite.readTeamInviteLink).toHaveBeenCalledTimes(2);
    expect(account.patchTeamProfile).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  },
);

test.each([
  { outcome: "read failed", message: "Couldn’t check the invitation link." },
  {
    outcome: "no visible code",
    message: "Couldn’t check the invitation link.",
  },
  {
    outcome: "pre-write link",
    message: "Mattermost returned the previous link. Check the link again.",
  },
  {
    outcome: "read forbidden",
    message: "You don’t have permission to change this team’s invitation link.",
  },
])(
  "keeps Check after an uncertain rotation and an unsuccessful read ($outcome)",
  async ({ outcome, message }) => {
    const before = `https://chat.example.test/signup_user_complete/?id=${"a".repeat(26)}`;
    const after = `https://chat.example.test/signup_user_complete/?id=${"b".repeat(26)}`;
    const readTeamInviteLink = vi
      .fn<WorkspaceConnection["readTeamInviteLink"]>()
      .mockResolvedValueOnce(before);
    if (outcome === "read forbidden") {
      readTeamInviteLink.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      );
    } else if (outcome === "read failed") {
      readTeamInviteLink.mockRejectedValueOnce(new Error("Offline"));
    } else if (outcome === "pre-write link") {
      readTeamInviteLink.mockResolvedValueOnce(before);
    } else readTeamInviteLink.mockResolvedValueOnce(null);
    readTeamInviteLink.mockResolvedValueOnce(after);
    const regenerateTeamInviteLink = vi
      .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
      .mockResolvedValue({ kind: "unconfirmed" });
    const { account, open } = show({
      inviteRotation: { readTeamInviteLink, regenerateTeamInviteLink },
    });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const name = await dialog.findByDisplayValue<HTMLInputElement>(
      original.displayName,
    );
    fireEvent.change(name, { target: { value: "Snow" } });
    const invitation = within(
      dialog.section("Access").getByRole("region", { name: "Invitation link" }),
    );
    await invitation.findByText(before);
    fireEvent.click(
      invitation.getByRole("button", { name: "Regenerate link" }),
    );
    fireEvent.click(
      within(
        screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
      ).getByRole("button", { name: "Regenerate" }),
    );
    await invitation.findByText(
      "No reply. Check whether the invitation link changed.",
    );
    const check = invitation.getByRole("button", { name: "Check" });
    fireEvent.click(check);
    await invitation.findByText(message);
    expect(invitation.queryByText(before)).toBeNull();
    expect(
      invitation.queryByRole("button", { name: "Regenerate link" }),
    ).toBeNull();
    fireEvent.click(invitation.getByRole("button", { name: "Check" }));
    await invitation.findByText(after);
    expect(name.value).toBe("Snow");
    expect(regenerateTeamInviteLink).toHaveBeenCalledOnce();
    expect(readTeamInviteLink).toHaveBeenCalledTimes(3);
  },
);

test("reveals the invitation result while keeping Check visible in a short dialog", async () => {
  const before = `https://chat.example.test/signup_user_complete/?id=${"a".repeat(26)}`;
  const readTeamInviteLink = vi
    .fn<WorkspaceConnection["readTeamInviteLink"]>()
    .mockResolvedValue(before);
  const regenerateTeamInviteLink = vi
    .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
    .mockResolvedValue({ kind: "unconfirmed" });
  const { account, open } = show({
    inviteRotation: { readTeamInviteLink, regenerateTeamInviteLink },
  });
  account.readTeamProfile.mockResolvedValue(original);
  const region = open()
    .section("Access")
    .getByRole("region", { name: "Invitation link" });
  const invitation = within(region);
  await invitation.findByText(before);
  const rotate = invitation.getByRole("button", { name: "Regenerate link" });
  const feedback = region.querySelector<HTMLElement>(
    ':scope > [role="status"]',
  );
  if (!feedback) throw new Error("Missing invitation status");
  const fields = rotate.closest<HTMLElement>(".window-form-fields");
  if (!fields) throw new Error("Missing team profile scroll area");
  fields.getBoundingClientRect = () => new DOMRect(0, 70, 500, 94);
  rotate.getBoundingClientRect = () =>
    new DOMRect(0, 118 - fields.scrollTop, 60, 30);
  feedback.getBoundingClientRect = () =>
    new DOMRect(0, 180 - fields.scrollTop, 400, 27);
  fireEvent.click(rotate);
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
    ).getByRole("button", { name: "Regenerate" }),
  );
  await invitation.findByText(
    "No reply. Check whether the invitation link changed.",
  );
  const check = invitation.getByRole("button", { name: "Check" });
  expect(document.activeElement).toBe(check);
  expect(check.getBoundingClientRect().top).toBeGreaterThanOrEqual(70);
  expect(feedback.getBoundingClientRect().bottom).toBeLessThanOrEqual(164);
});

test("displays the confirmed invitation without reading a lagging replica", async () => {
  const before = `https://chat.example.test/signup_user_complete/?id=${"a".repeat(26)}`;
  const stale = `https://chat.example.test/signup_user_complete/?id=${"b".repeat(26)}`;
  const after = `https://chat.example.test/signup_user_complete/?id=${"c".repeat(26)}`;
  const readTeamInviteLink = vi
    .fn<WorkspaceConnection["readTeamInviteLink"]>()
    .mockResolvedValueOnce(before)
    .mockResolvedValue(stale);
  const regenerateTeamInviteLink = vi
    .fn<WorkspaceConnection["regenerateTeamInviteLink"]>()
    .mockResolvedValue({ kind: "applied", url: after });
  const { account, open } = show({
    inviteRotation: { readTeamInviteLink, regenerateTeamInviteLink },
  });
  account.readTeamProfile.mockResolvedValue(original);
  const invitation = within(
    open().section("Access").getByRole("region", { name: "Invitation link" }),
  );
  await invitation.findByText(before);
  fireEvent.click(invitation.getByRole("button", { name: "Regenerate link" }));
  fireEvent.click(
    within(
      screen.getByRole("dialog", { name: "Regenerate the invitation link?" }),
    ).getByRole("button", { name: "Regenerate" }),
  );
  await invitation.findByText(after);
  expect(invitation.queryByText(stale)).toBeNull();
  expect(invitation.queryByRole("button", { name: "Check" })).toBeNull();
  expect(readTeamInviteLink).toHaveBeenCalledOnce();
  expect(regenerateTeamInviteLink).toHaveBeenCalledOnce();
});

test.skipIf(!hasDocumentPicker)(
  "checks an unconfirmed icon upload without deleting the unsaved team name or sending again",
  async () => {
    const icon = {
      lifetime: new AbortController().signal,
      imageSources: { peek: vi.fn(), acquire: vi.fn() },
      readTeamIconVersion: vi
        .fn<WorkspaceConnection["readTeamIconVersion"]>()
        .mockResolvedValue(0),
      chooseTeamIcon: vi
        .fn<WorkspaceConnection["chooseTeamIcon"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
      removeTeamIcon: vi.fn<WorkspaceConnection["removeTeamIcon"]>(),
    };
    const { account, open, refresh } = show({ icon });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const name = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Team name",
    });
    await waitFor(() => expect(name.readOnly).toBe(false));
    fireEvent.change(name, { target: { value: "Snow" } });
    const region = within(dialog.getByRole("region", { name: "Team icon" }));
    const choose = region.getByRole("button", { name: "Choose image" });
    choose.focus();
    fireEvent.click(choose);
    const check = await region.findByRole("button", { name: "Check" });
    expect(document.activeElement).toBe(check);
    expect(name.value).toBe("Snow");
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(check);
    await region.findByText("This team has no icon.");
    expect(name.value).toBe("Snow");
    expect(icon.chooseTeamIcon).toHaveBeenCalledExactlyOnceWith(
      teamId,
      expect.any(AbortSignal),
    );
    expect(icon.readTeamIconVersion).toHaveBeenCalledExactlyOnceWith(
      teamId,
      expect.any(AbortSignal),
    );
    expect(refresh).toHaveBeenCalledOnce();
    expect(account.patchTeamProfile).not.toHaveBeenCalled();
  },
);

test.skipIf(!hasDocumentPicker)(
  "keeps Check available until the current icon image loads",
  async () => {
    const version = 1577934245000;
    const decode = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Image response failed"))
      .mockResolvedValueOnce(undefined);
    vi.stubGlobal(
      "Image",
      class {
        decode = decode;
      },
    );
    const image = {
      url: "blob:team-icon",
      result: vi.fn().mockResolvedValue(null),
    };
    const icon = {
      lifetime: new AbortController().signal,
      imageSources: {
        peek: vi.fn(),
        acquire: vi.fn().mockResolvedValue(image),
      },
      readTeamIconVersion: vi
        .fn<WorkspaceConnection["readTeamIconVersion"]>()
        .mockResolvedValue(version),
      chooseTeamIcon: vi
        .fn<WorkspaceConnection["chooseTeamIcon"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
      removeTeamIcon: vi.fn<WorkspaceConnection["removeTeamIcon"]>(),
    };
    try {
      const { account, open, refresh } = show({ icon });
      account.readTeamProfile.mockResolvedValue(original);
      const dialog = open();
      await dialog.findByRole("button", { name: "Save" });
      fireEvent.click(dialog.getByRole("button", { name: "Choose image" }));
      const check = await dialog.findByRole("button", { name: "Check" });
      fireEvent.click(check);
      await dialog.findByText(
        "Couldn’t load the current team icon. Select Check to try again.",
      );
      expect(check.getAttribute("aria-disabled")).toBe("false");
      expect(refresh).not.toHaveBeenCalled();

      fireEvent.click(check);
      await dialog.findByText("Showing the current team icon.");
      expect(icon.chooseTeamIcon).toHaveBeenCalledOnce();
      expect(icon.readTeamIconVersion).toHaveBeenCalledTimes(2);
      expect(icon.imageSources.acquire).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          kind: "team",
          id: teamId,
          version,
          revision: expect.any(Number),
        }),
        expect.any(AbortSignal),
      );
      expect(refresh).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  },
);

test.skipIf(!hasDocumentPicker)(
  "keeps the active description and restores the pending icon check after closing settings",
  async () => {
    let finishUpload!: (result: { kind: "unconfirmed" }) => void;
    const icon = {
      lifetime: new AbortController().signal,
      imageSources: { peek: vi.fn(), acquire: vi.fn() },
      readTeamIconVersion: vi
        .fn<WorkspaceConnection["readTeamIconVersion"]>()
        .mockResolvedValue(0),
      chooseTeamIcon: vi
        .fn<WorkspaceConnection["chooseTeamIcon"]>()
        .mockReturnValue(
          new Promise((resolve) => {
            finishUpload = resolve;
          }),
        ),
      removeTeamIcon: vi.fn<WorkspaceConnection["removeTeamIcon"]>(),
    };
    const { account, open, refresh } = show({ icon });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    await dialog.findByRole("button", { name: "Save" });
    const choose = dialog.getByRole("button", { name: "Choose image" });
    const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    choose.focus();
    fireEvent.click(choose);
    description.focus();
    fireEvent.change(description, { target: { value: "Keep typing here" } });
    finishUpload({ kind: "unconfirmed" });
    await dialog.findByRole("button", { name: "Check" });
    expect(document.activeElement).toBe(description);
    expect(description.value).toBe("Keep typing here");
    discard(dialog);

    const reopened = open();
    const check = await reopened.findByRole("button", { name: "Check" });
    expect(refresh).not.toHaveBeenCalled();
    fireEvent.click(check);
    await reopened.findByText("This team has no icon.");
    expect(icon.chooseTeamIcon).toHaveBeenCalledOnce();
    expect(icon.readTeamIconVersion).toHaveBeenCalledOnce();
    expect(refresh).toHaveBeenCalledOnce();
    fireEvent.click(reopened.getByRole("button", { name: "Close" }));
    const verified = open();
    await verified.findByRole("button", { name: "Choose image" });
    expect(verified.queryByRole("button", { name: "Check" })).toBeNull();
  },
);

test.skipIf(!hasDocumentPicker).each(["keyboard", "pointer"])(
  "reveals the warning beside Check after %s activation in a short dialog",
  async (input) => {
    const icon = {
      lifetime: new AbortController().signal,
      imageSources: { peek: vi.fn(), acquire: vi.fn() },
      readTeamIconVersion: vi.fn<WorkspaceConnection["readTeamIconVersion"]>(),
      chooseTeamIcon: vi
        .fn<WorkspaceConnection["chooseTeamIcon"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
      removeTeamIcon: vi.fn<WorkspaceConnection["removeTeamIcon"]>(),
    };
    const { account, open } = show({ icon });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    await dialog.findByRole("button", { name: "Save" });
    const section = within(dialog.getByRole("region", { name: "Team icon" }));
    const choose = section.getByRole("button", { name: "Choose image" });
    const status = section.getByRole("status");
    const fields = choose.closest<HTMLElement>(".window-form-fields");
    if (!fields) throw new Error("Missing team profile scroll area");
    fields.getBoundingClientRect = () => new DOMRect(0, 70, 500, 86);
    choose.getBoundingClientRect = () =>
      new DOMRect(0, 110 - fields.scrollTop, 60, 30);
    status.getBoundingClientRect = () =>
      new DOMRect(0, 172 - fields.scrollTop, 400, 19);
    if (input === "keyboard") choose.focus({ preventScroll: true });
    else if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    fireEvent.click(choose);
    const check = await section.findByRole("button", { name: "Check" });
    expect(document.activeElement).toBe(
      input === "keyboard" ? check : document.body,
    );
    expect(check.getBoundingClientRect().top).toBeGreaterThanOrEqual(70);
    expect(status.getBoundingClientRect().bottom).toBeLessThanOrEqual(156);
  },
);

test.skipIf(!hasDocumentPicker).each(["keyboard", "pointer"])(
  "keeps the icon result in view on resize and reconnect after %s activation with a profile error",
  async (input) => {
    const icon = {
      lifetime: new AbortController().signal,
      imageSources: { peek: vi.fn(), acquire: vi.fn() },
      readTeamIconVersion: vi.fn<WorkspaceConnection["readTeamIconVersion"]>(),
      chooseTeamIcon: vi
        .fn<WorkspaceConnection["chooseTeamIcon"]>()
        .mockResolvedValue({ kind: "unconfirmed" }),
      removeTeamIcon: vi.fn<WorkspaceConnection["removeTeamIcon"]>(),
    };
    const { account, open } = show({ icon });
    account.readTeamProfile.mockResolvedValue(original);
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    const description = dialog.getByRole("textbox", { name: "Description" });
    const fields = description.closest<HTMLElement>(".window-form-fields");
    if (!fields) throw new Error("Missing team profile scroll area");
    let viewportHeight = 130;
    Object.defineProperty(fields, "clientHeight", {
      get: () => viewportHeight,
    });
    fields.getBoundingClientRect = () => new DOMRect(0, 0, 500, viewportHeight);
    description.getBoundingClientRect = () =>
      new DOMRect(0, 200 - fields.scrollTop, 400, 80);
    const observers = new Map<Element, () => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly notify: () => void) {}
        observe(node: Element) {
          observers.set(node, this.notify);
        }
        disconnect() {}
      },
    );
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    bounds.mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("window-form-hint")
        ? new DOMRect(0, 284 - fields.scrollTop, 400, 18)
        : new DOMRect();
    });
    try {
      fireEvent.change(description, { target: { value: "é".repeat(128) } });
      fireEvent.click(save);
      expect(fields.scrollTop).toBeGreaterThan(0);
      fields.scrollTop = 0;
      const choose = dialog.getByRole("button", { name: "Choose image" });
      if (input === "keyboard") choose.focus({ preventScroll: true });
      else if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      fireEvent.click(choose);
      const notifySize = observers.get(fields);
      if (!notifySize) throw new Error("Missing scroll area resize observer");
      notifySize();
      const check = await dialog.findByRole("button", { name: "Check" });
      expect(document.activeElement).toBe(
        input === "keyboard" ? check : document.body,
      );
      expect(fields.scrollTop).toBe(0);

      const section = within(dialog.getByRole("region", { name: "Team icon" }));
      check.getBoundingClientRect = () =>
        new DOMRect(50, 20 - fields.scrollTop, 60, 30);
      section.getByRole("status").getBoundingClientRect = () =>
        new DOMRect(0, 58 - fields.scrollTop, 400, 40);
      viewportHeight = 120;
      notifySize();
      expect(fields.scrollTop).toBe(0);
      expect(document.activeElement).toBe(
        input === "keyboard" ? check : document.body,
      );
      dialog.setOnline(false);
      expect(check.getAttribute("aria-disabled")).toBe("true");
      dialog.setOnline(true);
      expect(check.getAttribute("aria-disabled")).toBe("false");
      expect(fields.scrollTop).toBe(0);
      expect(document.activeElement).toBe(
        input === "keyboard" ? check : document.body,
      );
      expect(description.getAttribute("aria-invalid")).toBe("true");
      expect(account.patchTeamProfile).not.toHaveBeenCalled();
    } finally {
      bounds.mockRestore();
      vi.unstubAllGlobals();
    }
  },
);

test("a held key cannot repeat a refused icon removal", async () => {
  const image = { url: "blob:team-icon", result: async () => null };
  const icon = {
    lifetime: new AbortController().signal,
    imageSources: { peek: () => image, acquire: async () => image },
    readTeamIconVersion: vi.fn<WorkspaceConnection["readTeamIconVersion"]>(),
    chooseTeamIcon: vi.fn<WorkspaceConnection["chooseTeamIcon"]>(),
    removeTeamIcon: vi
      .fn<WorkspaceConnection["removeTeamIcon"]>()
      .mockResolvedValue({
        kind: "refused",
        refusal: { status: 403, code: "fixture.forbidden", message: "Refused" },
      }),
  };
  const { account, open } = show({ icon, version: 1577934245000 });
  account.readTeamProfile.mockResolvedValue(original);
  const dialog = open();
  const remove = await dialog.findByRole<HTMLButtonElement>("button", {
    name: "Remove icon",
  });
  expect(remove.disabled).toBe(false);
  remove.focus();
  fireEvent.click(remove);
  await dialog.findByText("Mattermost refused the change.");
  expect(fireEvent.keyDown(remove, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(remove, { key: " ", repeat: true })).toBe(false);
  expect(icon.removeTeamIcon).toHaveBeenCalledOnce();
});

test("checks an uncertain save without repeating it and refreshes the team menu", async () => {
  const { account, open, opener, refresh } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      ...original,
      displayName: "Snow",
    });
  account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  fireEvent.change(name, { target: { value: "Snow" } });
  fireEvent.click(save);
  const check = await dialog.findByRole("button", { name: "Check" });
  expect(name.readOnly).toBe(true);
  expect(document.activeElement).toBe(check);
  fireEvent.click(check);
  await dialog.findByText("Team details saved.");
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(refresh).toHaveBeenCalledOnce();
  expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
    teamId,
    { displayName: "Snow" },
    expect.any(AbortSignal),
  );
  expect(account.readTeamProfile).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(opener);
});

test("accepts a signed multiline description without repeating an uncertain write", async () => {
  const { account, open, opener } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      ...original,
      description: "First line\r\nSecond line\rThird line",
    });
  account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });

  const dialog = open();
  const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Description",
  });
  await dialog.findByRole("button", { name: "Save" });
  fireEvent.change(description, { target: { value: "My draft" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await dialog.findByRole("button", { name: "Save" });
  expect(description.value).toBe("My draft");

  fireEvent.change(description, {
    target: { value: "First line\nSecond line\nThird line" },
  });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
    teamId,
    { description: "My draft" },
    expect.any(AbortSignal),
  );
  expect(
    dialog.getByRole("button", { name: "Save" }).getAttribute("aria-disabled"),
  ).toBe("true");
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(opener);
});

test("keeps the selected control focused when the team profile loads", async () => {
  const { account, open } = show();
  let resolveProfile!: (profile: typeof original) => void;
  account.readTeamProfile.mockReturnValueOnce(
    new Promise((resolve) => {
      resolveProfile = resolve;
    }),
  );
  const dialog = open();
  const loading = dialog.getByRole("button", { name: "Loading…" });
  expect(loading.getAttribute("aria-disabled")).toBe("true");
  const description = dialog.getByRole("textbox", { name: "Description" });
  description.focus();
  resolveProfile(original);
  await dialog.findByRole("button", { name: "Save" });
  expect(document.activeElement).toBe(description);
});

test.skipIf(isMobile).each([true, false])(
  "focuses the loaded team name only if it fits in the scroll area (%s)",
  async (fits) => {
    const { account, open } = show();
    let resolveProfile!: (profile: typeof original) => void;
    account.readTeamProfile.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProfile = resolve;
      }),
    );
    const dialog = open();
    const heading = dialog.getByRole("heading", { name: "Team settings" });
    const name = dialog.getByRole("textbox", { name: "Team name" });
    const fields = name.closest(".window-form-fields");
    if (!fields) throw new Error("Missing team profile scroll area");
    fields.getBoundingClientRect = () => new DOMRect(0, 60, 500, 140);
    name.getBoundingClientRect = () =>
      new DOMRect(0, fits ? 145 : 190, 400, 35);
    expect(document.activeElement).toBe(heading);
    resolveProfile(original);
    await dialog.findByRole("button", { name: "Save" });
    expect(document.activeElement).toBe(fits ? name : heading);
  },
);

test.each(["save", "check"])(
  "shows the confirmed profile and retries only the menu refresh after %s",
  async (confirmation) => {
    const { account, open, refresh } = show();
    const draft = "New\ndescription";
    const confirmed = {
      displayName: "Spring",
      description:
        confirmation === "save"
          ? "Sanitized description"
          : "New\r\ndescription",
    };
    account.readTeamProfile
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce(confirmed);
    account.patchTeamProfile.mockResolvedValueOnce(
      confirmation === "save"
        ? { kind: "applied", profile: confirmed }
        : { kind: "unconfirmed" },
    );
    refresh.mockResolvedValueOnce(false);

    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    const name = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Team name",
    });
    const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    fireEvent.change(description, { target: { value: draft } });
    fireEvent.click(save);
    if (confirmation === "check")
      fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    await dialog.findByText(
      "Settings were saved. The team menu could not be refreshed.",
    );
    expect(name.value).toBe(confirmed.displayName);
    expect(description.value).toBe(
      confirmation === "save" ? confirmed.description : draft,
    );
    expect(name.readOnly && description.readOnly).toBe(true);

    fireEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    await dialog.findByText("Team details saved.");
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(account.readTeamProfile).toHaveBeenCalledTimes(
      confirmation === "save" ? 1 : 2,
    );
    expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
      teamId,
      { description: draft },
      expect.any(AbortSignal),
    );
  },
);

test("keeps the edited field when the server reports other values", async () => {
  const { account, open, refresh } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      displayName: "Spring",
      description: "Updated elsewhere",
    });
  account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  fireEvent.change(name, { target: { value: "Snow" } });
  fireEvent.click(save);
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await dialog.findByText("The server value is “Spring”.");
  expect(name.value).toBe("Snow");
  expect(name.readOnly).toBe(false);
  expect(
    dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Description" })
      .value,
  ).toBe("Updated elsewhere");
  expect(account.patchTeamProfile).toHaveBeenCalledOnce();
  expect(refresh).toHaveBeenCalledOnce();
});

test.each(["Winter", "Snow"])(
  "refreshes a stale menu name %s when Check observes a normalized rename",
  async (menuName) => {
    const { account, open, refresh, opener } = show();
    account.readTeamProfile
      .mockResolvedValueOnce(original)
      .mockResolvedValueOnce({ ...original, displayName: "Snow" });
    account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
    const dialog = open(menuName);
    const save = await dialog.findByRole("button", { name: "Save" });
    const name = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Team name",
    });
    const draft = "Sn\u202aow";
    fireEvent.change(name, { target: { value: draft } });
    fireEvent.click(save);
    fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    await dialog.findByText("The server value is “Snow”.");
    expect(refresh).toHaveBeenCalledTimes(menuName === "Winter" ? 1 : 0);
    expect(name.value).toBe(draft);
    fireEvent.change(name, { target: { value: "Snow" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));
    expect(
      dialog
        .getByRole("button", { name: "Save" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(opener);
    expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
      teamId,
      { displayName: draft },
      expect.any(AbortSignal),
    );
  },
);

test.each([" Winter ", "   "])(
  "keeps the original name %j in a description-only edit",
  async (displayName) => {
    const { account, open } = show();
    account.readTeamProfile.mockResolvedValueOnce({ ...original, displayName });
    account.patchTeamProfile.mockResolvedValueOnce({
      kind: "applied",
      profile: { displayName, description: "Updated" },
    });
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    fireEvent.change(dialog.getByRole("textbox", { name: "Description" }), {
      target: { value: "Updated" },
    });
    fireEvent.click(save);
    expect(account.patchTeamProfile).toHaveBeenCalledExactlyOnceWith(
      teamId,
      { description: "Updated" },
      expect.any(AbortSignal),
    );
  },
);

test.each(["succeeded", "refused", "rejected"] as const)(
  "refreshes the confirmed name while keeping a conflicted description open, first refresh %s",
  async (firstRefresh) => {
    const { account, open, opener, refresh } = show();
    account.readTeamProfile.mockResolvedValueOnce(original).mockResolvedValue({
      displayName: "Snow",
      description: "Updated elsewhere",
    });
    if (firstRefresh === "rejected")
      refresh.mockRejectedValueOnce(new TypeError("Network error"));
    else refresh.mockResolvedValueOnce(firstRefresh === "succeeded");
    account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    const name = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Team name",
    });
    const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    fireEvent.change(description, { target: { value: "My draft" } });
    fireEvent.click(save);
    fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    if (firstRefresh !== "succeeded") {
      await dialog.findByText("Couldn’t update the team menu. Try again.");
      expect(name.value).toBe("Snow");
      expect(description.value).toBe("My draft");
      expect(
        dialog.getByText("The server value is “Updated elsewhere”."),
      ).toBeTruthy();
      expect(description.readOnly).toBe(true);
      fireEvent.click(dialog.getByRole("button", { name: "Refresh" }));
    }
    await dialog.findByText("The server value is “Updated elsewhere”.");
    expect(refresh).toHaveBeenCalledTimes(firstRefresh === "succeeded" ? 1 : 2);
    expect(account.readTeamProfile).toHaveBeenCalledTimes(2);
    expect(description.value).toBe("My draft");
    discard(dialog);
    expect(document.activeElement).toBe(opener);
    expect(account.patchTeamProfile).toHaveBeenCalledOnce();
  },
);

test("saves only the remaining draft after a refresh-only retry", async () => {
  const { account, open, refresh } = show();
  account.readTeamProfile
    .mockResolvedValueOnce(original)
    .mockResolvedValueOnce({
      displayName: "Snow",
      description: "Updated elsewhere",
    })
    .mockResolvedValueOnce({
      displayName: "Spring",
      description: "Updated elsewhere",
    });
  refresh.mockResolvedValueOnce(false);
  account.patchTeamProfile
    .mockResolvedValueOnce({ kind: "unconfirmed" })
    .mockResolvedValueOnce({
      kind: "applied",
      profile: { displayName: "Spring", description: "My draft" },
    });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Description",
  });
  fireEvent.change(name, { target: { value: "Snow" } });
  fireEvent.change(description, { target: { value: "My draft" } });
  fireEvent.click(save);
  fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
  await dialog.findByText("Couldn’t update the team menu. Try again.");
  fireEvent.click(dialog.getByRole("button", { name: "Refresh" }));
  const saveDescription = await dialog.findByRole("button", { name: "Save" });
  expect(name.value).toBe("Snow");
  expect(description.value).toBe("My draft");
  expect(account.readTeamProfile).toHaveBeenCalledTimes(2);
  fireEvent.click(saveDescription);
  expect(account.patchTeamProfile).toHaveBeenNthCalledWith(
    2,
    teamId,
    { description: "My draft" },
    expect.any(AbortSignal),
  );
});

test("reveals a refused save from the name field and suppresses a held Enter", async () => {
  const { account, open } = show();
  account.readTeamProfile.mockResolvedValueOnce(original);
  account.patchTeamProfile.mockResolvedValueOnce({
    kind: "refused",
    refusal: { status: 400, code: "fixture.bad_request", message: "Refused" },
  });
  const dialog = open();
  await dialog.findByRole("button", { name: "Save" });
  const name = dialog.getByRole<HTMLInputElement>("textbox", {
    name: "Team name",
  });
  const fields = name.closest<HTMLElement>(".window-form-fields");
  if (!fields) throw new Error("Missing team profile scroll area");
  const feedback = dialog.getByRole("status");
  fields.getBoundingClientRect = () => new DOMRect(0, 60, 500, 130);
  feedback.getBoundingClientRect = () =>
    new DOMRect(0, 260 - fields.scrollTop, 400, 40);
  name.focus();
  fireEvent.change(name, { target: { value: "Snow" } });
  expect(fireEvent.keyDown(name, { key: "Enter" })).toBe(true);
  fireEvent.submit(name.form as HTMLFormElement);
  await dialog.findByText("Mattermost refused the change.");
  expect(fields.contains(feedback)).toBe(true);
  expect(feedback.getBoundingClientRect().bottom).toBeLessThanOrEqual(190);
  expect(document.activeElement).toBe(name);
  expect(fireEvent.keyDown(name, { key: "Enter", repeat: true })).toBe(false);
  expect(fireEvent.keyDown(name, { key: " ", repeat: true })).toBe(true);
  expect(account.patchTeamProfile).toHaveBeenCalledOnce();
});

test.each([null, 403, 404])(
  "clears the previous team profile after a check loses read access (%s)",
  async (status) => {
    const { account, open, refresh } = show();
    account.readTeamProfile
      .mockResolvedValueOnce(original)
      .mockImplementationOnce(async () => {
        if (status === null) return null;
        throw new ResponseError(new Response(null, { status }));
      });
    account.patchTeamProfile.mockResolvedValueOnce({ kind: "unconfirmed" });
    const dialog = open();
    const save = await dialog.findByRole("button", { name: "Save" });
    const name = dialog.getByRole<HTMLInputElement>("textbox", {
      name: "Team name",
    });
    const description = dialog.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Description",
    });
    fireEvent.change(name, { target: { value: "Snow" } });
    fireEvent.click(save);
    fireEvent.click(await dialog.findByRole("button", { name: "Check" }));
    await dialog.findByText("Team settings are unavailable.");
    expect(name.value).toBe("");
    expect(description.value).toBe("");
    expect(name.readOnly).toBe(true);
    expect(dialog.queryByRole("button", { name: "Check" })).toBeNull();
    expect(account.patchTeamProfile).toHaveBeenCalledOnce();
    expect(refresh).not.toHaveBeenCalled();
  },
);

test("keeps the readable profile after a write permission refusal", async () => {
  const { account, open } = show();
  account.readTeamProfile.mockResolvedValueOnce(original);
  account.patchTeamProfile.mockResolvedValueOnce({
    kind: "refused",
    refusal: { status: 403, code: "fixture.forbidden", message: "Refused" },
  });
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  fireEvent.change(dialog.getByRole("textbox", { name: "Team name" }), {
    target: { value: "Snow" },
  });
  fireEvent.click(save);
  await dialog.findByText("Team settings are unavailable.");
  expect(
    dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "Description" })
      .value,
  ).toBe(original.description);
});

test("focuses the invalid description and attaches its hint before sending a write", async () => {
  const { account, open } = show();
  account.readTeamProfile.mockResolvedValueOnce(original);
  const dialog = open();
  const save = await dialog.findByRole("button", { name: "Save" });
  const description = dialog.getByRole("textbox", { name: "Description" });
  fireEvent.change(description, { target: { value: "é".repeat(128) } });
  fireEvent.click(save);
  expect(document.activeElement).toBe(description);
  expect(description.getAttribute("aria-invalid")).toBe("true");
  const hint = document.getElementById(
    description.getAttribute("aria-describedby") ?? "",
  );
  expect(hint?.textContent).toBe("The description is too long.");
  expect(account.patchTeamProfile).not.toHaveBeenCalled();
});
