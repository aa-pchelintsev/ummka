import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, type Mock, vi } from "vitest";
import { CommandResponseFromJSON } from "../../vendor/mattermost/models/CommandResponse.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { takePersonalActions } from "../mattermost/personal-card-actions.ts";
import type { privateMessages } from "./PrivateSystemMessages.tsx";
import { design, general, root } from "./workspace-thread.test-utils.ts";

type Connection = TeamWorkspace["connection"];
type Answer = Awaited<ReturnType<Connection["submitDraftCommand"]>>;
export async function checkClosedThreadReply(
  account: {
    accountConnection: Connection;
    roster(teams: { id: string }[], seed?: boolean): void;
    notifySourceChanged(channel: string, change: { kind: "left" }): void;
    readDraft: Mock<Connection["readDraft"]>;
    deliverAccountNotice(notice: ChannelEventNotice): Promise<void>;
  },
  personal: ReturnType<typeof privateMessages>,
  settlement: "saved" | "storageUnavailable",
  response: { promise: Promise<Answer>; resolve(value: Answer): void },
) {
  const execute = vi
    .fn<Connection["submitDraftCommand"]>()
    .mockReturnValue(response.promise);
  account.accountConnection.submitDraftCommand = execute;
  const roster = (...teams: string[]) =>
    act(() => account.roster(teams.map((id) => ({ id }))));
  account.roster([{ id: "original" }], true);
  const open = () =>
    fireEvent.click(
      screen.getByRole("button", { name: /Open thread, 1 reply/ }),
    );
  await screen.findByRole("button", { name: /Open thread, 1 reply/ });
  open();
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "/deploy" } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() => expect(execute).toHaveBeenCalledOnce());
  fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
  expect(field.isConnected).toBe(false);
  if (settlement === "storageUnavailable")
    account.readDraft.mockResolvedValue({
      message: "/deploy",
      revision: "sent",
      commandPending: true,
    });
  await act(async () =>
    response.resolve({
      kind: "answered",
      attemptRevision: "sent",
      ...(settlement === "saved"
        ? { settlement, draft: { message: "", revision: "cleared" } }
        : { settlement }),
      result: {
        kind: "executed",
        response: CommandResponseFromJSON({
          response_type: "ephemeral",
          text: "Deployment receipt",
        }),
      },
    }),
  );
  expect(personal.read({ channelId: general, rootId: root.id })).toHaveLength(
    0,
  );
  await act(async () =>
    account.deliverAccountNotice({
      kind: "personalPost",
      change: "created",
      postId: "personal",
      channelId: general,
      rootId: root.id,
      userId: null,
      username: "Builder",
      at: Date.now(),
      message: "Deployment receipt",
      attachments: [
        {
          title: "Build details",
          fields: [{ title: "Build number", value: 42 }],
        },
      ],
    }),
  );
  expect(personal.read({ channelId: general })).toHaveLength(0);
  open();
  expect(
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText("Deployment receipt"),
  ).toBeTruthy();
  expect(screen.getAllByText("Deployment receipt")).toHaveLength(1);
  expect(screen.getByText("Build details")).toBeTruthy();
  expect(screen.getByText("42")).toBeTruthy();
  if (settlement === "storageUnavailable") {
    await screen.findByText(
      "The server responded. Your saved draft could not be updated.",
    );
    expect(
      screen.queryByText(/No response was saved before the app closed/),
    ).toBeNull();
  }
  expect(execute).toHaveBeenCalledTimes(1);
  // A replay of an earlier departure must preserve the newer reply.
  await act(async () =>
    account.deliverAccountNotice({
      kind: "ownChannelMembership",
      change: "left",
      channelId: general,
      replayedMembership: true,
    }),
  );
  expect(screen.getByText("Deployment receipt")).toBeTruthy();
  if (settlement === "saved")
    act(() => account.notifySourceChanged(general, { kind: "left" }));
  else {
    expect(screen.getByText("Deployment receipt")).toBeTruthy();
    roster("another");
    roster("original", "another");
  }
  expect(
    personal
      .read({ channelId: general, rootId: root.id })
      .some((row) => row.personal),
  ).toBe(false);
}

export const mentionedPerson = channelProfile({
  id: "x".repeat(26),
  username: "maria",
});
export const secondPerson = channelProfile({
  id: "y".repeat(26),
  username: "ilya",
});
export async function checkOutsideMention(
  account: {
    accountConnection: Connection;
    readChannelMemberCount: Mock<Connection["readChannelMemberCount"]>;
    submitDraft: Connection["submitDraft"];
    deliverAccountNotice(notice: ChannelEventNotice): Promise<void>;
  },
  threadOpen: boolean,
) {
  const person = mentionedPerson;
  const changeChannelMember = vi
    .fn<Connection["changeChannelMember"]>()
    .mockResolvedValue({ kind: "applied" });
  const readChannelMemberDirectory =
    vi.fn<Connection["readChannelMemberDirectory"]>();
  Object.assign(account.accountConnection, {
    changeChannelMember,
    readChannelMemberDirectory,
    readChannelIdentity: vi.fn().mockResolvedValue({ kind: "O", deleteAt: 0 }),
    readChannelMemberState: vi
      .fn<Connection["readChannelMemberState"]>()
      .mockResolvedValue({ kind: "absent" }),
  });
  async function deliver(rootId: string | null) {
    const people = rootId ? [person] : [person, secondPerson];
    await act(async () => {
      await account.deliverAccountNotice({
        kind: "personalPost",
        change: "created",
        channelId: general,
        rootId,
        postId: "z".repeat(26),
        userId: null,
        username: null,
        at: Date.now(),
        message: "Warning",
        attachments: [],
        outsideMentions: {
          userIds: people.map((p) => p.id),
          usernames: people.map((p) => p.username),
          restrictedUsernames: [],
        },
      });
    });
  }
  if (threadOpen) {
    fireEvent.click(
      await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
    );
    const thread = within(
      await screen.findByRole("complementary", { name: "Thread" }),
    );
    await thread.findByRole("textbox", { name: "Reply in thread…" });
    expect(thread.queryByText("Add to channel")).toBeNull();
    await deliver(root.id);
    fireEvent.click(
      await thread.findByRole("button", { name: "Add to channel" }),
    );
    await thread.findByText(/now in the channel/);
    expect(changeChannelMember).toHaveBeenCalledExactlyOnceWith(
      { channelId: general, userId: person.id },
      { kind: "add", postRootId: root.id },
      account.accountConnection.lifetime,
    );
    expect(account.submitDraft).not.toHaveBeenCalled();

    return;
  }
  const member = (profile: typeof person) => ({
    profile,
    schemeGuest: false,
    schemeAdmin: false,
    roles: "channel_user",
  });
  const original = Array.from({ length: 101 }, (_, index) =>
    member(
      channelProfile({
        id: String(index).padStart(26, "b"),
        username: "other" + index,
      }),
    ),
  );
  const after = [member(person), ...original];
  account.readChannelMemberCount.mockResolvedValue(101);
  readChannelMemberDirectory
    .mockResolvedValueOnce({ members: original.slice(0, 100), nextPage: 1 })
    .mockResolvedValueOnce({ members: after.slice(0, 100), nextPage: 1 })
    .mockResolvedValueOnce({ members: after.slice(100), nextPage: null });
  const header = await screen.findByRole("button", { name: /^Members · / });
  fireEvent.click(header);
  const roster = within(
    await screen.findByRole("complementary", { name: "Members" }),
  );
  await roster.findByText("other99");
  account.readChannelMemberCount.mockResolvedValue(102);
  await deliver(null);
  let refuse!: () => void;
  changeChannelMember
    .mockResolvedValueOnce({ kind: "applied" })
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          refuse = () => resolve({ kind: "ineligible" });
        }),
    );
  fireEvent.click(await screen.findByText("Choose people"));
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Add"));
  await roster.findByText("maria");
  await screen.findByRole("button", { name: "Members · 102" });
  fireEvent.click(roster.getByRole("button", { name: "Show more members" }));
  await roster.findByText("other100");
  expect(changeChannelMember).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Applying…")).toBeTruthy();
  await act(async () => refuse());
  await screen.findByText("Try again");
  expect(
    readChannelMemberDirectory.mock.calls.map(([, query]) => query),
  ).toEqual([0, 0, 1].map((page) => ({ kind: "page", page })));
}

export async function startPrivateCommand(
  account: Connection,
  personal: ReturnType<typeof privateMessages>,
  rootId: string | null,
  result: ReturnType<Connection["executeCardAction"]>,
) {
  const send = vi.fn(() => result);
  account.executeCardAction = send;
  const postId = "k".repeat(26);
  const attachments = [
    {
      actions: [{ type: "button", id: "ship", name: "Ship", cookie: "opaque" }],
    },
  ];
  const commands = takePersonalActions(postId, attachments, send);
  act(() =>
    personal.receive({
      kind: "personalPost",
      postId,
      channelId: general,
      rootId,
      at: Date.now(),
      userId: null,
      username: "Bot",
      message: "Release",
      change: "created",
      commands,
      attachments,
    }),
  );
  act(() =>
    personal.receive({
      kind: "personalPost",
      change: "created",
      userId: null,
      username: "Bot",
      at: Date.now(),
      postId: "l".repeat(26),
      channelId: rootId ? general : design,
      rootId: null,
      attachments: [],
      message: "Other receipt",
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Ship" }));
  expect(send).toHaveBeenCalledOnce();

  return { commands, send };
}
