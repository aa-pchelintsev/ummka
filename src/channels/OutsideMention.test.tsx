import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  privateMessages,
  usePrivateMessages,
} from "./PrivateSystemMessages.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import "./workspace-dom.test-utils.ts";

afterEach(cleanup);

const maria = channelProfile({
  id: "m".repeat(26),
  username: "maria",
  firstName: "Maria",
});
const ilya = channelProfile({
  id: "i".repeat(26),
  username: "ilya",
  firstName: "Ilya",
});
const group = channelProfile({ id: "g".repeat(26), username: "group-only" });
const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const postId = "p".repeat(26);
const add = () => screen.getByRole("button", { name: "Add to channel" });
function Feed({ thread, root = rootId }: { thread: boolean; root?: string }) {
  const rows = usePrivateMessages({
    channelId,
    rootId: thread ? root : undefined,
  });
  return <HistoricalPrivateMessage notices={rows} locale="en" />;
}
async function setup({
  thread = false,
  closed = false,
  multiple = false,
  restricted = false,
  governed = false,
  converted = false,
  readOnly = false,
} = {}) {
  const store = privateMessages();
  const account = {
    lifetime: new AbortController().signal,
    readChannelIdentity: vi.fn().mockResolvedValue({
      kind: closed || converted ? "P" : "O",
      deleteAt: 0,
      ...(governed && { membershipGoverned: true }),
    }),
    changeChannelMember: vi
      .fn<MentionProfiles["account"]["changeChannelMember"]>()
      .mockResolvedValue({ kind: "applied" }),
    readChannelMemberState: vi
      .fn<MentionProfiles["account"]["readChannelMemberState"]>()
      .mockResolvedValue({ kind: "absent" }),
  };
  const room = {
    name: "Releases",
    private: closed,
    permission: "allowed" as "allowed" | "denied" | "unknown",
    changed: vi.fn(),
  };
  const scope: MentionProfiles = {
    account: account as unknown as MentionProfiles["account"],
    userId: "a".repeat(26),
    online: true,
    route: "releases",
    invitationChannel: (id) => (id === channelId ? room : undefined),
    person: (name) => [maria, ilya, group].find((p) => p.username === name),
    register: vi.fn(),
    unmatched: () => false,
    groupChannel: channelId,
    group: () => undefined,
    destination: {
      format: "full_name",
      directory: { status: "loading", value: null },
      refresh: vi.fn(),
      choose: vi.fn(),
      sessionIssue: vi.fn(),
    },
    dialog: vi.fn(),
  };
  const event = {
    kind: "personalPost" as const,
    change: "created" as const,
    postId,
    channelId,
    rootId: thread ? rootId : null,
    at: 1234,
    userId: null,
    username: null,
    attachments: [],
    message: "Original warning",
    outsideMentions: {
      usernames: multiple ? ["ilya", "maria"] : ["maria"],
      userIds: multiple ? [maria.id, ilya.id] : [maria.id],
      restrictedUsernames: restricted ? ["group-only"] : [],
    },
  };
  const feed = () => (
    <PrivateMessages value={store}>
      <PublishedMentionProfiles value={{ ...scope }}>
        <section
          className={thread ? "channels-thread" : "channels-conversation"}
        >
          <div className="channels-pane-head">
            <h2 tabIndex={-1}>Conversation</h2>
          </div>
          <Feed thread={thread} />
          <div className="draft-box">
            <textarea readOnly={readOnly} />
          </div>
        </section>
      </PublishedMentionProfiles>
    </PrivateMessages>
  );
  const view = render(feed());
  expect(screen.queryByRole("article")).toBeNull();
  await act(async () => store.receive(event));
  return {
    account,
    store,
    event,
    room,
    scope,
    refresh: () => view.rerender(feed()),
    hide: () => view.rerender(<div />),
  };
}

test("a private warning in the channel updates in place and survives a revisit", async () => {
  const { account, room, store, event, hide, refresh } = await setup();
  const row = screen.getByRole("article");
  expect(within(row).getByText("Only visible to you")).toBeTruthy();
  expect(
    within(row)
      .getByRole("button", { name: "@Maria" })
      .classList.contains("published-mention"),
  ).toBe(true);
  add().focus();
  fireEvent.click(add());
  await screen.findByText(/now in the channel/);
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  expect(screen.getByRole("article")).toBe(row);
  expect(account.changeChannelMember).toHaveBeenCalledWith(
    { channelId, userId: maria.id },
    { kind: "add" },
    account.lifetime,
  );
  expect(room.changed).toHaveBeenCalledTimes(1);
  hide();
  refresh();
  act(() => store.receive(event));
  expect(screen.queryByText("Add to channel")).toBeNull();
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  expect(screen.queryByRole("article")).toBeNull();
});

test("profile identities win over array order and restricted members stay out of the selection", async () => {
  const { account } = await setup({
    thread: true,
    multiple: true,
    restricted: true,
  });
  fireEvent.click(screen.getByText("Choose people"));
  const dialog = within(screen.getByRole("dialog"));
  expect(dialog.getAllByRole("checkbox")).toHaveLength(2);
  fireEvent.click(dialog.getByRole("checkbox", { name: /Ilya/ }));
  fireEvent.click(dialog.getByText("Add"));
  await screen.findByText(/only add/);
  expect(account.changeChannelMember).toHaveBeenCalledExactlyOnceWith(
    { channelId, userId: maria.id },
    { kind: "add", postRootId: rootId },
    account.lifetime,
  );
  expect(screen.getByRole("status").textContent).toContain(
    "@Maria now in the channel.",
  );
  fireEvent.click(add());
  await screen.findByText(/restricted by group/);
  expect(screen.getByRole("status").textContent).toContain(
    "@Maria, @Ilya now in the channel.",
  );
  expect(account.changeChannelMember.mock.calls.map(([a]) => a.userId)).toEqual(
    [maria.id, ilya.id],
  );
  expect(screen.queryByText("Add to channel")).toBeNull();
});

test("a private channel requires an explicit confirmation with Cancel focused", async () => {
  const { account } = await setup({ closed: true });
  fireEvent.click(add());
  const dialog = screen.getByRole("dialog", {
    name: /@maria.*private channel Releases/,
  });
  expect(dialog.textContent).toContain("read the channel history");
  expect(document.activeElement).toBe(within(dialog).getByText("Cancel"));
  fireEvent.click(within(dialog).getByText("Cancel"));
  expect(account.changeChannelMember).not.toHaveBeenCalled();
  fireEvent.click(add());
  fireEvent.click(within(screen.getByRole("dialog")).getByText("Add"));
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
});

test("missing rights, stale profiles, lost membership and offline mode cannot grant access", async () => {
  const { scope, room, account, refresh } = await setup({ closed: true });
  add().focus();
  fireEvent.click(add());
  expect(document.activeElement).toBe(screen.getByText("Cancel"));
  room.permission = "denied";
  refresh();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(/permission to add/)).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  expect(screen.queryByText("Add to channel")).toBeNull();
  room.permission = "unknown";
  refresh();
  expect(screen.queryByText("Add to channel")).toBeNull();
  room.permission = "allowed";
  scope.online = false;
  refresh();
  fireEvent.click(add());
  expect(screen.queryByRole("dialog")).toBeNull();
  scope.online = true;
  scope.person = () => ({ ...maria, id: ilya.id });
  refresh();
  expect(screen.queryByText("Add to channel")).toBeNull();
  scope.invitationChannel = () => undefined;
  refresh();
  expect(screen.getByRole("status").textContent).toContain(
    "@maria outside the channel",
  );
  expect(screen.queryByRole("button", { name: /^@/ })).toBeNull();
  expect(account.changeChannelMember).not.toHaveBeenCalled();
});

test("a partial refusal only retries the outstanding person", async () => {
  const { account } = await setup({ thread: true, multiple: true });
  account.changeChannelMember
    .mockResolvedValueOnce({ kind: "applied" })
    .mockResolvedValueOnce({ kind: "ineligible" });
  fireEvent.click(screen.getByText("Choose people"));
  fireEvent.click(screen.getByText("Add"));
  const again = await screen.findByText("Try again");
  expect(screen.getByRole("status").textContent).toContain(
    "@Ilya now in the channel.",
  );
  await act(async () => fireEvent.click(again));
  expect(screen.queryByText(/outside the channel/)).toBeNull();
  expect(account.changeChannelMember.mock.calls.map(([a]) => a.userId)).toEqual(
    [ilya.id, maria.id, maria.id],
  );
});

test("a lost response triggers a membership read before another write", async () => {
  const { account, refresh, hide, scope, store, event } = await setup();
  account.changeChannelMember.mockResolvedValueOnce({ kind: "unconfirmed" });
  account.readChannelMemberState
    .mockResolvedValueOnce({ kind: "absent" })
    .mockResolvedValueOnce({
      kind: "member",
      admin: false,
    });
  fireEvent.click(add());
  await screen.findByText("Check");
  hide();
  act(() =>
    store.receive({
      ...event,
      change: "edited",
      at: event.at + 1,
      outsideMentions: structuredClone(event.outsideMentions),
    }),
  );
  scope.person = () => undefined;
  refresh();
  expect(screen.queryByText("Add to channel")).toBeNull();
  fireEvent.click(screen.getByText("Check"));
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
  expect(account.readChannelMemberState).toHaveBeenCalledTimes(2);
});

test("dismissal during a batch prevents subsequent requests and late resurrection", async () => {
  const { account, store } = await setup({ multiple: true });
  let finish!: () => void;
  account.changeChannelMember.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "applied" });
      }),
  );
  fireEvent.click(screen.getByText("Choose people"));
  fireEvent.click(screen.getByText("Add"));
  await act(async () => fireEvent.click(screen.getByText("Applying…")));
  act(() => store.discardPersonal(channelId));
  await act(async () => finish());
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("article")).toBeNull();
});

test("two thread warnings check the current membership and never claim an unread marker", async () => {
  const { account, store, event, scope } = await setup({ thread: true });
  await act(async () =>
    store.receive({ ...event, postId: "s".repeat(26), rootId: "t".repeat(26) }),
  );
  account.readChannelMemberState
    .mockResolvedValueOnce({ kind: "absent" })
    .mockResolvedValue({ kind: "member", admin: false });
  fireEvent.click(add());
  await screen.findByText(/now in the channel/);
  cleanup();
  render(
    <PrivateMessages value={store}>
      <PublishedMentionProfiles value={scope}>
        <Feed thread root={"t".repeat(26)} />
      </PublishedMentionProfiles>
    </PrivateMessages>,
  );
  fireEvent.click(await screen.findByText("Add to channel"));
  await screen.findByText(/now in the channel/);
  expect(screen.queryByText(/unread/)).toBeNull();
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
});

test("another manager already added the mentioned person", async () => {
  const { account } = await setup();
  account.readChannelMemberState.mockResolvedValue({
    kind: "member",
    admin: false,
  });
  fireEvent.click(add());
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember).not.toHaveBeenCalled();
});

test("membership policy suppresses the invitation in a private channel", async () => {
  const { account } = await setup({ closed: true, governed: true });
  expect(screen.getByText(/managed by server policy/)).toBeTruthy();
  expect(screen.queryByText("Add to channel")).toBeNull();
  expect(account.changeChannelMember).not.toHaveBeenCalled();
});

test("a conversion arriving before the sidebar requires private channel consent", async () => {
  const { account, room, refresh } = await setup({ converted: true });
  expect(screen.queryByText("Add to channel")).toBeNull();
  room.private = true;
  refresh();
  fireEvent.click(await screen.findByText("Add to channel"));
  expect(screen.getByRole("dialog").textContent).toContain(
    "read the channel history",
  );
  expect(account.changeChannelMember).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Add"));
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
});

test("a signed conversion during the membership check invalidates a public invitation", async () => {
  const { account, room, refresh } = await setup();
  account.readChannelIdentity.mockResolvedValue({ kind: "P", deleteAt: 0 });
  await act(async () => fireEvent.click(add()));
  expect(account.changeChannelMember).not.toHaveBeenCalled();
  expect(screen.queryByText("Add to channel")).toBeNull();
  room.private = true;
  refresh();
  fireEvent.click(await screen.findByText("Add to channel"));
  expect(screen.getByRole("dialog")).toBeTruthy();
});

test("editing only the private reply text keeps the open invitee selection", async () => {
  const { store, event } = await setup({ closed: true, multiple: true });
  fireEvent.click(screen.getByText("Choose people"));
  fireEvent.click(screen.getAllByRole("checkbox")[1]);
  act(() =>
    store.receive({ ...event, change: "edited", message: "Updated warning" }),
  );
  expect(
    screen.getAllByRole<HTMLInputElement>("checkbox").map((box) => box.checked),
  ).toEqual([true, false]);
});

test("editing only the private reply text keeps a confirmed invitation during the membership read", async () => {
  const { store, account, event } = await setup({ closed: true });
  let finish!: () => void;
  account.readChannelMemberState.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ kind: "absent" });
      }),
  );
  fireEvent.click(add());
  await act(async () => fireEvent.click(screen.getByText("Add")));
  expect(account.readChannelMemberState).toHaveBeenCalledOnce();
  act(() =>
    store.receive({ ...event, change: "edited", message: "Updated warning" }),
  );
  await act(async () => finish());
  expect(account.changeChannelMember).toHaveBeenCalledOnce();
});

test("a private invitation retry keeps an explicitly excluded person unchecked", async () => {
  const { account, store, event, hide, refresh } = await setup({
    closed: true,
    multiple: true,
  });
  await act(async () =>
    store.receive({
      ...event,
      change: "edited",
      at: event.at + 1,
      outsideMentions: {
        usernames: ["ilya", "maria", group.username],
        userIds: [group.id, maria.id, ilya.id],
        restrictedUsernames: [],
      },
    }),
  );
  account.changeChannelMember
    .mockResolvedValueOnce({ kind: "applied" })
    .mockResolvedValueOnce({ kind: "ineligible" });
  fireEvent.click(screen.getByText("Choose people"));
  fireEvent.click(screen.getAllByRole("checkbox")[2]);
  fireEvent.click(screen.getByText("Add"));
  await screen.findByText("Choose people");
  hide();
  refresh();
  fireEvent.click(await screen.findByText("Choose people"));
  const [failed, excluded] = screen.getAllByRole<HTMLInputElement>("checkbox");
  expect(failed.checked).toBe(true);
  expect(excluded.checked).toBe(false);
  fireEvent.click(screen.getByText("Add"));
  await screen.findByText("Add to channel");
  expect(account.changeChannelMember.mock.calls.map(([a]) => a.userId)).toEqual(
    [ilya.id, maria.id, maria.id],
  );
});

test("readback after losing the first profile leaves the next person available", async () => {
  const { account, scope, refresh } = await setup({ multiple: true });
  account.changeChannelMember.mockResolvedValueOnce({ kind: "unconfirmed" });
  fireEvent.click(screen.getByText("Choose people"));
  fireEvent.click(screen.getByText("Add"));
  await screen.findByText("Check");
  scope.person = (name) => (name === "maria" ? maria : undefined);
  refresh();
  account.readChannelMemberState.mockResolvedValueOnce({
    kind: "member",
    admin: false,
  });
  fireEvent.click(screen.getByText("Check"));
  const next = await screen.findByText("Add to channel");
  await act(async () => fireEvent.click(next));
  expect(screen.queryByText(/outside the channel/)).toBeNull();
  expect(account.changeChannelMember.mock.calls.map(([a]) => a.userId)).toEqual(
    [ilya.id, maria.id],
  );
  expect(
    account.readChannelMemberState.mock.calls.map(([a]) => a.userId),
  ).toEqual([ilya.id, ilya.id, maria.id]);
});

test.each([true, false])(
  "losing the failed profile cannot select the excluded person, private %s",
  async (closed) => {
    const { account, scope, refresh } = await setup({ multiple: true, closed });
    account.changeChannelMember.mockResolvedValueOnce({ kind: "ineligible" });
    fireEvent.click(screen.getByText("Choose people"));
    fireEvent.click(screen.getByRole("checkbox", { name: /Maria/ }));
    fireEvent.click(screen.getByText("Add"));
    await screen.findByText("Choose people");
    scope.person = (name) => (name === "maria" ? maria : undefined);
    refresh();
    fireEvent.click(screen.getByText("Choose people"));
    const remaining = screen.getByRole<HTMLInputElement>("checkbox", {
      name: /Maria/,
    });
    expect(remaining.checked).toBe(false);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Add" }).disabled,
    ).toBe(true);
    expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
    fireEvent.click(remaining);
    fireEvent.click(screen.getByText("Add"));
    await screen.findByText(/now in the channel/);
    expect(
      account.changeChannelMember.mock.calls.map(([a]) => a.userId),
    ).toEqual([ilya.id, maria.id]);
  },
);

test("withdrawal moves focus only if the action owned it", async () => {
  const { room, refresh } = await setup();
  add().focus();
  room.permission = "denied";
  refresh();
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  room.permission = "allowed";
  await act(async () => refresh());
  const profile = screen.getByRole("button", { name: "@Maria" });
  profile.focus();
  room.permission = "denied";
  refresh();
  expect(document.activeElement).toBe(profile);
});

test.each(["applied", "unconfirmed"] as const)(
  "overlapping thread invitations share the first %s response",
  async (kind) => {
    const { account, store, event, scope, hide } = await setup({
      thread: true,
    });
    let finish!: () => void;
    account.changeChannelMember.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ kind });
        }),
    );
    await act(async () => fireEvent.click(add()));
    expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
    hide();
    act(() =>
      store.receive({
        ...event,
        postId: "s".repeat(26),
        rootId: "t".repeat(26),
      }),
    );
    render(
      <PrivateMessages value={store}>
        <PublishedMentionProfiles value={scope}>
          <Feed thread root={"t".repeat(26)} />
        </PublishedMentionProfiles>
      </PrivateMessages>,
    );
    const again = await screen.findByText("Add to channel");
    await act(async () => fireEvent.click(again));
    expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
    expect(account.readChannelMemberState).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    if (kind === "unconfirmed") {
      account.readChannelMemberState.mockResolvedValue({
        kind: "member",
        admin: false,
      });
      fireEvent.click(await screen.findByText("Check"));
    }
    await screen.findByText(/now in the channel/);
    expect(account.changeChannelMember).toHaveBeenCalledExactlyOnceWith(
      { channelId, userId: maria.id },
      { kind: "add", postRootId: rootId },
      account.lifetime,
    );
  },
);

test("a later warning only checks an uncertain add until absence is confirmed", async () => {
  const { account, store, event } = await setup();
  account.changeChannelMember.mockResolvedValueOnce({ kind: "unconfirmed" });
  fireEvent.click(add());
  await screen.findByText("Check");
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss private response" }),
  );
  await act(async () => store.receive({ ...event, postId: "s".repeat(26) }));
  fireEvent.click(add());
  const again = await screen.findByText("Try again");
  expect(account.readChannelMemberState).toHaveBeenCalledTimes(2);
  expect(account.changeChannelMember).toHaveBeenCalledTimes(1);
  fireEvent.click(again);
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember).toHaveBeenCalledTimes(2);
});

test.each([
  "absent",
  "membership error",
  "policy error",
  "membership 403",
  "policy 403",
  "membership 401",
  "policy 401",
])(
  "overlapping warnings retry only when a withdrawn preflight leaves the session valid (%s)",
  async (outcome) => {
    const { account, store, event, scope, hide } = await setup({
      thread: true,
    });
    let finish!: () => void;
    const failure = outcome.endsWith("error")
      ? new Error("network")
      : new ResponseError(
          new Response(null, { status: outcome.endsWith("401") ? 401 : 403 }),
        );
    if (outcome.startsWith("policy"))
      account.readChannelIdentity.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            finish = () => reject(failure);
          }),
      );
    else
      account.readChannelMemberState.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = () =>
              outcome === "absent"
                ? resolve({ kind: "absent" })
                : reject(failure);
          }),
      );
    await act(async () => fireEvent.click(add()));
    hide();
    const nextRoot = "t".repeat(26);
    act(() =>
      store.receive({ ...event, postId: "s".repeat(26), rootId: nextRoot }),
    );
    render(
      <PrivateMessages value={store}>
        <PublishedMentionProfiles value={scope}>
          <Feed thread root={nextRoot} />
        </PublishedMentionProfiles>
      </PrivateMessages>,
    );
    fireEvent.click(await screen.findByText("Add to channel"));
    expect(account.changeChannelMember).not.toHaveBeenCalled();
    await act(async () => finish());
    if (outcome.endsWith("401")) {
      expect(scope.destination.sessionIssue).toHaveBeenCalledWith(
        "unauthorized",
      );
      expect(account.changeChannelMember).not.toHaveBeenCalled();
      expect(account.readChannelMemberState).toHaveBeenCalledTimes(1);
      return;
    }
    await screen.findByText(/now in the channel/);
    expect(account.readChannelMemberState).toHaveBeenCalledTimes(2);
    expect(account.changeChannelMember).toHaveBeenCalledExactlyOnceWith(
      { channelId, userId: maria.id },
      { kind: "add", postRootId: nextRoot },
      account.lifetime,
    );
  },
);

test("a reassigned username cannot move the confirmation to a different person", async () => {
  const { scope, refresh } = await setup();
  fireEvent.click(add());
  await screen.findByText(/now in the channel/);
  expect(screen.getByRole("button", { name: "@Maria" })).toBeTruthy();
  scope.person = () =>
    channelProfile({ id: ilya.id, username: "maria", firstName: "Different" });
  refresh();
  expect(screen.getByRole("status").textContent).toContain(
    "@Maria now in the channel.",
  );
  expect(screen.queryByText("@Different")).toBeNull();
  expect(screen.queryByRole("button", { name: /^@/ })).toBeNull();
});

test("an outstanding warning cannot link a reassigned or unverified handle", async () => {
  const { account, scope, refresh } = await setup({
    multiple: true,
    restricted: true,
  });
  expect(screen.getAllByRole("button", { name: "@Maria" })).toHaveLength(2);
  const person = scope.person;
  scope.person = (name) =>
    name === "maria"
      ? channelProfile({
          id: "d".repeat(26),
          username: name,
          firstName: "Different",
        })
      : person(name);
  refresh();
  expect(screen.getByRole("status").textContent).toContain(
    "@Ilya, @maria, @group-only outside",
  );
  expect(screen.queryByText("@Different")).toBeNull();
  expect(screen.queryByRole("button", { name: "@maria" })).toBeNull();
  expect(screen.queryByRole("button", { name: "@group-only" })).toBeNull();
  fireEvent.click(add());
  await screen.findByText(/now in the channel/);
  expect(account.changeChannelMember.mock.calls.map(([a]) => a.userId)).toEqual(
    [ilya.id],
  );
});

test("a retained warning in an archived channel never links a new owner of the handle", async () => {
  const { account, scope, refresh } = await setup();
  scope.invitationChannel = () => undefined;
  scope.person = () =>
    channelProfile({ id: ilya.id, username: "maria", firstName: "Different" });
  refresh();
  expect(screen.getByRole("status").textContent).toContain(
    "@maria outside the channel",
  );
  expect(screen.queryByText("@Different")).toBeNull();
  expect(screen.queryByRole("button", { name: /^@/ })).toBeNull();
  expect(screen.queryByText("Add to channel")).toBeNull();
  expect(account.changeChannelMember).not.toHaveBeenCalled();
});

test.each([false, true])(
  "deleting the warning closes its dialog and returns focus to the thread, read-only %s",
  async (readOnly) => {
    const { store, account } = await setup({
      thread: true,
      closed: true,
      readOnly,
    });
    add().focus();
    fireEvent.click(add());
    expect(document.activeElement).toBe(screen.getByText("Cancel"));
    await act(async () =>
      store.receive({ kind: "personalPost", change: "deleted", postId }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("article")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole(readOnly ? "heading" : "textbox"),
    );
    expect(account.changeChannelMember).not.toHaveBeenCalled();
  },
);
