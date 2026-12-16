import { act, render, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { createChannelHistoryChanges } from "../mattermost/channel-history-changes.ts";
import { takePersonalActions } from "../mattermost/personal-card-actions.ts";
import { readThreadPage } from "../mattermost/thread-page.ts";
import {
  HistoricalPrivateMessage,
  PrivateMessages,
  type PrivateNotice,
  privateMessages,
  usePrivateMessages,
  usePrivateMessageWindow,
} from "./PrivateSystemMessages.tsx";
import { TimelineDays } from "./TimelineDays.tsx";
import "./workspace-dom.test-utils.ts";

function History({
  place,
  liveFeed,
}: {
  place: { channelId: string; rootId?: string };
  liveFeed?: Parameters<typeof usePrivateMessageWindow>[1];
}) {
  const personal = usePrivateMessageWindow(place, liveFeed);
  return (
    <>
      {liveFeed && <Days place={place} notices={personal.feed} />}
      <HistoricalPrivateMessage notices={personal.nearby} locale="en" />
    </>
  );
}
function Days({
  place,
  notices,
}: {
  place: { channelId: string; rootId?: string };
  notices?: readonly PrivateNotice[];
}) {
  const all = usePrivateMessages(place);
  return (
    <TimelineDays
      notices={notices ?? all}
      locale="en"
      timeZone="UTC"
      author={() => undefined}
      messages={[]}
      unknownDate="Unknown"
    >
      {() => null}
    </TimelineDays>
  );
}

test("private answers appear in the originating conversation and retire with the signed account", () => {
  const account = privateMessages();
  const channel = { channelId: "room" };
  const thread = { ...channel, rootId: "root" };
  const timeline = (store: typeof account, place: typeof channel) => (
    <PrivateMessages value={store}>
      <Days place={place} />
    </PrivateMessages>
  );
  const view = render(timeline(account, thread));
  act(() => {
    account.add(channel, "Channel answer");
    account.add(thread, "Thread answer");
  });
  const result = within(view.container);
  expect(
    result.getByText("Thread answer").closest("article")?.querySelector("time"),
  ).toBeTruthy();
  expect(result.getByText("Only visible to you")).toBeTruthy();
  expect(result.queryByText("Channel answer")).toBeNull();
  view.rerender(timeline(account, channel));
  expect(result.getByText("Channel answer")).toBeTruthy();
  expect(result.queryByText("Thread answer")).toBeNull();
  view.rerender(timeline(privateMessages(), channel));
  expect(result.queryByText("Channel answer")).toBeNull();
});

test.each([undefined, "thread"])(
  "commands stay visible in a historical window (%s)",
  (rootId) => {
    const account = privateMessages();
    const place = { channelId: "room", rootId };
    account.add(place, "Previous answer");
    const view = render(
      <PrivateMessages value={account}>
        <History place={place} />
      </PrivateMessages>,
    );
    const result = within(view.container);
    expect(result.queryByText("Previous answer")).toBeNull();
    act(() => account.add(place, "Images expanded"));
    expect(result.getByRole("article").textContent).toContain(
      "Images expanded",
    );
    act(() => account.add({ channelId: "other" }, "Different channel"));
    expect(result.queryByText("Different channel")).toBeNull();
    act(() => account.add(place, "Images collapsed"));
    expect(result.getByRole("article").textContent).toContain(
      "Images collapsed",
    );
    expect(result.queryByText("Images expanded")).toBeNull();
  },
);

test("an older thread shows the private receipt delivered after its editor closed", () => {
  const store = privateMessages(),
    place = { channelId: "room", rootId: "thread" };
  const show = (opened: boolean) => (
    <PrivateMessages value={store}>
      {opened && <History place={place} />}
    </PrivateMessages>
  );
  const view = render(show(true));
  view.rerender(show(false));
  store.add(place, "Deployment receipt", true);
  view.rerender(show(true));
  expect(within(view.container).getByText("Deployment receipt")).toBeTruthy();
  view.rerender(show(false));
  view.rerender(show(true));
  expect(within(view.container).queryByText("Deployment receipt")).toBeNull();
});
test("a private table stays readable without a published post address", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  account.add(place, "| Option | Value |\n| --- | --- |\n| Output | Quiet |");
  const view = render(
    <PrivateMessages value={account}>
      <Days place={place} />
    </PrivateMessages>,
  );
  const table = within(view.container).getByRole("table");
  expect(within(table).getByRole("cell", { name: "Quiet" })).toBeTruthy();
});

test("scrolling within the live timeline leaves a single copy of each action", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  const pane = document.createElement("div");
  Object.defineProperties(pane, {
    scrollHeight: { value: 300 },
    clientHeight: { value: 100 },
  });
  pane.scrollTop = 200;
  const liveFeed = { current: { getScrollPane: () => pane } };
  const view = render(
    <PrivateMessages value={account}>
      <History place={place} liveFeed={liveFeed} />
    </PrivateMessages>,
  );
  const result = within(view.container);
  act(() => {
    account
      .add(place, "", false, "pending")
      .update("Pending action", <button type="button">Confirm retry</button>);
  });
  const confirm = result.getByRole("button", { name: "Confirm retry" });
  confirm.focus();
  for (const top of [0, 200]) {
    act(() => {
      pane.scrollTop = top;
      pane.dispatchEvent(new Event("scroll"));
    });
    expect(result.getByRole("button", { name: "Confirm retry" })).toBe(
      document.activeElement,
    );
    expect(
      !!document.activeElement?.closest(".historical-private-message"),
    ).toBe(top === 0);
  }
});

test("dismissing a receipt beside a read-only draft returns focus to the conversation header", () => {
  const account = privateMessages();
  const place = { channelId: "room" };
  account.add(place, "Receipt", true);
  const view = render(
    <PrivateMessages value={account}>
      <section className="channels-conversation">
        <div className="channels-pane-head">
          <h2 tabIndex={-1}>Channel</h2>
        </div>
        <Days place={place} />
        <div className="draft-box">
          <textarea readOnly />
        </div>
      </section>
    </PrivateMessages>,
  );
  const result = within(view.container);
  act(() =>
    result.getByRole("button", { name: "Dismiss private response" }).click(),
  );
  expect(result.queryByText("Receipt")).toBeNull();
  expect(document.activeElement).toBe(
    result.getByRole("heading", { name: "Channel" }),
  );
});

test("personal integration events edit in place and cannot revive a dismissed or removed row", async () => {
  const store = privateMessages();
  const place = { channelId: "room" };
  const created = {
    kind: "personalPost" as const,
    change: "created" as const,
    postId: "one",
    ...place,
    rootId: null,
    username: "Builder",
    userId: null,
    message: "First",
    at: Date.now(),
    attachments: [{ title: "Build" }],
  };
  const view = render(
    <PrivateMessages value={store}>
      <div className="channels-conversation">
        <Days place={place} />
        <div className="draft-box">
          <textarea />
        </div>
      </div>
    </PrivateMessages>,
  );
  const page = within(view.container);
  act(() => {
    store.receive(created);
    store.receive(created);
  });
  expect(page.getAllByText("First")).toHaveLength(1);
  expect(page.getByText("Builder")).toBeTruthy();
  expect(page.getByText("Build")).toBeTruthy();
  const id = store.read(place)[0].id;
  act(() => {
    store.receive({
      ...created,
      change: "edited",
      message: "New",
      at: created.at + 5,
    });
    store.receive({ ...created, change: "edited", message: "Stale" });
  });
  expect(page.getByText("New")).toBeTruthy();
  expect(store.read(place)[0].id).toBe(id);
  act(() => {
    store.read(place)[0].dismiss?.();
    store.receive(created);
    store.receive({ ...created, change: "edited" });
  });
  expect(store.read(place)).toHaveLength(0);
  act(() => {
    store.receive({ ...created, postId: "two", username: null });
    store.add(place, "Local error", true);
  });
  const reply = page.getByText("First").closest("article");
  if (!reply) throw new Error("Missing personal reply");
  expect(reply.textContent).toContain("System");
  within(reply)
    .getByRole("button", { name: "Dismiss private response" })
    .focus();
  act(() => {
    store.receive({ kind: "personalPost", change: "deleted", postId: "two" });
    store.receive({ ...created, postId: "two" });
  });
  await Promise.resolve();
  expect(document.activeElement).toBe(page.getByRole("textbox"));
  expect(page.queryByText("First")).toBeNull();
  act(() => {
    store.receive({ ...created, postId: "three" });
    store.discardPersonal("room");
  });
  expect(page.queryByText("First")).toBeNull();
  expect(page.getByText("Local error")).toBeTruthy();
});

test("personal integration replies delivered before the first historical visit remain ordered at the live end", () => {
  const store = privateMessages();
  const place = { channelId: "room", rootId: "thread" };
  const event = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    postId: "later",
    username: null,
    userId: null,
    message: "Later",
    at: 500,
    attachments: [],
  };
  store.add(place, "Old local response");
  store.receive(event);
  store.receive({ ...event, postId: "early", message: "Earlier", at: 300 });
  store.receive({
    ...event,
    postId: "early",
    change: "edited",
    message: "Edited",
    at: 700,
  });
  store.receive({
    ...event,
    postId: "picture",
    message: "",
    attachments: [{ image_url: "https://example.test/a.png" }],
  });
  const show = (mode: "old" | "live" | "closed") => (
    <PrivateMessages value={store}>
      {mode === "old" ? (
        <History place={place} />
      ) : mode === "live" ? (
        <Days place={place} />
      ) : null}
    </PrivateMessages>
  );
  const view = render(show("old"));
  const rows = () =>
    within(view.container)
      .queryAllByRole("article")
      .map((row) => row.textContent);
  expect(rows()).toEqual([
    expect.stringContaining("Later"),
    expect.stringContaining("Edited"),
  ]);
  view.rerender(show("closed"));
  view.rerender(show("old"));
  expect(rows()).toEqual([]);
  view.rerender(show("live"));
  expect(rows()).toEqual([
    expect.stringContaining("Edited"),
    expect.stringContaining("Later"),
    expect.stringContaining("Old local response"),
  ]);
});

test("personal integration replies may gain supported text until dismissed or withdrawn", () => {
  const store = privateMessages();
  const place = { channelId: "room" };
  const hidden = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    rootId: null,
    postId: "picture",
    username: null,
    userId: null,
    message: "",
    at: 500,
    attachments: [
      {
        pretext: "[unused]: https://example.test",
        image_url: "https://site.test/a.png",
        fields: [{ value: "  " }, { value: "[unused]: https://example.test" }],
      },
    ],
  };
  store.receive(hidden);
  expect(store.read(place)).toHaveLength(0);
  const show = {
    ...hidden,
    change: "edited" as const,
    at: 600,
    message: "Caption",
  };
  store.receive(show);
  expect(store.read(place)[0]).toMatchObject({ at: 500, text: "Caption" });
  store.receive({ ...hidden, change: "edited", at: 700 });
  store.receive(show);
  expect(store.read(place)).toHaveLength(0);
  store.receive({ ...show, at: 800 });
  expect(store.read(place)[0]).toMatchObject({ at: 500, text: "Caption" });
  store.receive({ ...hidden, change: "edited", at: 900 });
  store.discardPersonal("room");
  store.receive({ ...show, at: 1000 });
  expect(store.read(place)).toHaveLength(0);
});

test("personal integration replies never hide a local refusal in history", () => {
  const store = privateMessages(),
    place = { channelId: "room" };
  const view = render(
    <PrivateMessages value={store}>
      <History place={place} />
    </PrivateMessages>,
  );
  const page = within(view.container);
  act(() => {
    store.add(place, "Refused");
  });
  const event = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    rootId: null,
    postId: "other",
    username: null,
    userId: null,
    message: "Status",
    at: 500,
    attachments: [],
  };
  act(() => store.receive(event));
  expect(page.getByText("Status")).toBeTruthy();
  expect(page.getByText("Refused")).toBeTruthy();
});

test("personal integration replies keep their order through hidden edits", () => {
  const store = privateMessages();
  const place = { channelId: "room" };
  const first = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    rootId: null,
    postId: "first",
    username: null,
    userId: null,
    message: "First",
    at: 500,
    attachments: [],
  };
  store.receive(first);
  store.receive({ ...first, postId: "second", message: "Second" });
  const view = render(
    <PrivateMessages value={store}>
      <Days place={place} />
    </PrivateMessages>,
  );
  const rows = () =>
    within(view.container)
      .queryAllByRole("article")
      .map((row) => row.textContent);
  const original = rows();
  expect(original).toHaveLength(2);
  act(() =>
    store.receive({
      ...first,
      change: "edited",
      at: 600,
      message: "",
      attachments: [{ image_url: "https://site.test/a.png" }],
    }),
  );
  expect(rows()).toEqual([original[1]]);
  act(() => store.receive({ ...first, change: "edited", at: 700 }));
  expect(rows()).toEqual(original);
});

test("personal integration replies with an invalid date leave the timeline readable", () => {
  const store = privateMessages();
  const place = { channelId: "room" };
  store.receive({
    kind: "personalPost",
    change: "created",
    ...place,
    rootId: null,
    postId: "bad-clock",
    username: null,
    userId: null,
    message: "Readable",
    at: 8640000000000001,
    attachments: [],
  });
  const view = render(
    <PrivateMessages value={store}>
      <Days place={place} />
    </PrivateMessages>,
  );
  expect(within(view.container).getByText("Readable")).toBeTruthy();
  expect(view.container.querySelector("time[datetime]")).toBeNull();
});
test.each(["message", "text", "pretext", "field"])(
  "personal integration replies omit an undescribed Markdown image in %s",
  (kind) => {
    const store = privateMessages(),
      place = { channelId: "room" },
      image = "![](https://example.test/only.png)";
    const hidden = {
      kind: "personalPost" as const,
      change: "created" as const,
      ...place,
      rootId: null,
      postId: "md",
      username: null,
      userId: null,
      message: kind === "message" ? image : "",
      at: 500,
      attachments:
        kind === "message"
          ? []
          : [
              kind === "field"
                ? { fields: [{ value: image }] }
                : { [kind]: image },
            ],
    };
    store.receive(hidden);
    expect(store.read(place)).toHaveLength(0);
    store.receive({
      ...hidden,
      change: "edited",
      message: "Description",
      at: 600,
    });
    expect(store.read(place)[0]).toMatchObject({
      at: 500,
      text: "Description",
    });
  },
);

test("personal integration edits use server edit time even when the supplied creation date is later", () => {
  const store = privateMessages(),
    place = { channelId: "room" };
  const first = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    rootId: null,
    postId: "future",
    username: null,
    userId: null,
    message: "Future",
    at: 900,
    attachments: [],
  };
  store.receive(first);
  store.receive({ ...first, change: "edited", at: 600, message: "Corrected" });
  store.receive({ ...first, change: "edited", at: 500, message: "Stale" });
  expect(store.read(place)[0]).toMatchObject({ text: "Corrected", at: 900 });
});

test("an action-only personal reply without rendered controls can gain text later", () => {
  const store = privateMessages(),
    place = { channelId: "room" };
  const first = {
    kind: "personalPost" as const,
    change: "created" as const,
    ...place,
    rootId: null,
    postId: "only",
    username: null,
    userId: null,
    message: "",
    at: 500,
    attachments: [{ actions: [{ id: "go", name: "Go", type: "button" }] }],
  };
  store.receive(first);
  expect(store.read(place)).toHaveLength(0);
  store.receive({
    ...first,
    change: "edited",
    message: "Description",
    at: 600,
  });
  expect(store.read(place)[0]).toMatchObject({ at: 500, text: "Description" });
});

test.each(["exact", "page", "limited"])(
  "a personal command is retired across views on a committed %s denial without a watched pane",
  async (mode) => {
    const channelId = "a".repeat(26);
    const rootId = "r".repeat(26);
    const writer = createChannelHistoryChanges("away");
    const view = createChannelHistoryChanges("away");
    const store = privateMessages();
    view.subscribeToDepartures(store.discardPersonal, store.hasPersonal);
    try {
      let finish!: () => void;
      const executeCardAction = vi.fn(
        () =>
          new Promise<{
            kind: "accepted";
            triggerId: string;
            gotoLocation: string;
          }>((resolve) => {
            finish = () =>
              resolve({
                kind: "accepted",
                triggerId: "t".repeat(26),
                gotoLocation: "https://ci.example.org/log",
              });
          }),
      );
      const attachments = [
        {
          actions: [
            { type: "button", id: "ship", name: "Ship", cookie: "opaque" },
          ],
        },
      ];
      const commands = takePersonalActions(
        "temporary",
        attachments,
        executeCardAction,
      );
      if (!commands) throw new Error("Missing command");
      const event = {
        kind: "personalPost" as const,
        change: "created" as const,
        postId: "temporary",
        channelId,
        rootId,
        at: 1,
        username: null,
        userId: null,
        message: "Release",
        attachments,
      };
      store.receive({ ...event, commands });
      store.receive({
        ...event,
        postId: "other",
        rootId: null,
        attachments: [],
      });
      const pending = commands.send({ executeCardAction }, "ship");
      expect(executeCardAction).toHaveBeenCalledOnce();
      const access = { kind: "unavailable" as const, postId: rootId };
      if (mode === "limited") {
        const page = await readThreadPage(
          {
            getPostThread: vi.fn().mockResolvedValue({
              order: [],
              posts: {},
              firstInaccessiblePostTime: 42,
            }),
          },
          { channelId, rootId, collapsedThreads: true, direction: "up" },
        );
        if (page.kind !== "inaccessible")
          throw Error("Expected a limited thread");
        const cutoff = {
          kind: "cutoff" as const,
          time: page.firstInaccessiblePostTime,
        };
        writer.notifyAccess(channelId, undefined, cutoff);
        writer.notifyAccess(channelId, undefined, {
          ...cutoff,
          rootId: "another",
        });
        expect(store.read({ channelId, rootId })).toHaveLength(1);
        writer.notify(channelId, undefined, undefined, undefined, undefined, [
          { ...cutoff, rootId },
        ]);
      } else if (mode === "exact")
        writer.notifyAccess(channelId, undefined, access);
      else
        writer.notify(channelId, undefined, [], undefined, undefined, [access]);
      finish();
      expect(await pending).toEqual({ kind: "unavailable" });
      expect(store.read({ channelId, rootId })).toHaveLength(0);
      expect(store.read({ channelId })).toHaveLength(1);
      expect(await commands.send({ executeCardAction }, "ship")).toEqual({
        kind: "unavailable",
      });
      expect(executeCardAction).toHaveBeenCalledOnce();
    } finally {
      writer.close();
      view.close();
    }
  },
);
