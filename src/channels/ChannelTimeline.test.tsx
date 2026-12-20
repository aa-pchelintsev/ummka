import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { afterEach, expect, test, vi } from "vitest";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalChannelWindow } from "../mattermost/local-history.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { DisplayPreferences, HideGuestTags } from "./display-preferences.ts";
import { createLiveUnread } from "./live-unread.ts";
import { PrivateMessages, privateMessages } from "./PrivateSystemMessages.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { PublishedReaderWindow } from "./PublishedReaderWindow.tsx";
import * as markdownDocument from "./published-post-document.ts";

import * as scrollRange from "./timeline-scroll-range.ts";
import {
  pendingTimelineMovement,
  setTimelineScrollTop,
  trackTimelineReader,
} from "./timeline-viewport.ts";
import "./workspace-dom.test-utils.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const base = {
  channelId: "general",
  locale: "en" as const,
  timeZone: "UTC",
  offline: false,
  author: (id: string) => (id === "ada" ? { name: "Ada Lovelace" } : undefined),
};
const end = { kind: "end" } as const;
function post(
  id: string,
  createAt: number,
  userId = "ada",
): LocalChannelWindow["posts"][number] {
  return {
    id,
    channelId: "general",
    userId,
    createAt,
    updateAt: createAt,
    editAt: 0,
    type: "",
    rootId: null,
    message: id,
    messageSource: null,
    hashtags: "",
    isPinned: false,
  };
}
function page(...posts: LocalChannelWindow["posts"]): LocalChannelWindow {
  return { posts, older: end, newer: end, firstInaccessiblePostTime: 0 };
}

test("moving a focused retry cancellation to older channel history keeps focus on cancel", () => {
  const personal = privateMessages();
  const live = page(post("visible", 1));
  const show = (history: LocalChannelWindow) => (
    <PrivateMessages value={personal}>
      <ChannelTimeline {...base} page={history} />
    </PrivateMessages>
  );
  const view = render(show(live));
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 300 },
    clientHeight: { value: 300 },
  });
  act(() => {
    personal.add({ channelId: base.channelId }, "", false, "attempt").update(
      "Retry?",
      <>
        <button type="button">Run anyway</button>
        <button type="button">Cancel</button>
      </>,
    );
  });
  within(pane).getByRole("button", { name: "Cancel" }).focus();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("historical-private-message"))
        return new DOMRect(0, 600, 390, 200);
      if (
        this.textContent === "Cancel" &&
        this.closest(".historical-private-message")
      )
        return new DOMRect(0, 1000, 90, 44);
      return new DOMRect();
    },
  );
  view.rerender(show({ ...live, newer: { kind: "more", postId: "newer" } }));
  const moved = screen.getByRole("button", { name: "Cancel" });
  expect(moved.closest(".historical-private-message")?.scrollTop).toBe(244);
  expect(document.activeElement).toBe(moved);
});

test("a focused Markdown link follows its private receipt to the live channel feed", () => {
  const personal = privateMessages();
  render(
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.org", open: vi.fn() }}
    >
      <PrivateMessages value={personal}>
        <ChannelTimeline {...base} page={page(post("visible", 1))} />
      </PrivateMessages>
    </PublishedLinkNavigation>,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 600 },
    clientHeight: { value: 300 },
  });
  act(() => {
    personal.add(
      { channelId: base.channelId },
      "[Details](https://example.org/details)",
      true,
    );
  });
  const link = screen.getByRole("link", { name: "Details" });
  expect(link.closest(".historical-private-message")).toBeTruthy();
  link.focus();
  pane.scrollTop = 300;
  fireEvent.scroll(pane);
  expect(document.activeElement).toBe(
    within(pane).getByRole("link", { name: "Details" }),
  );
});

test("a private response stays beside the channel composer until the reader returns to the end", () => {
  const personal = privateMessages();
  render(
    <PrivateMessages value={personal}>
      <ChannelTimeline {...base} page={page(post("visible", 1))} />
    </PrivateMessages>,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 1000 },
    clientHeight: { value: 500 },
  });
  pane.scrollTop = 100;
  fireEvent.scroll(pane);
  act(() => personal.add({ channelId: base.channelId }, "Images collapsed"));
  expect(screen.getAllByText("Images collapsed")).toHaveLength(2);
  expect(pane.scrollTop).toBe(100);
  pane.scrollTop = 500;
  fireEvent.scroll(pane);
  expect(screen.getByText("Images collapsed").closest("section")).toBe(pane);
});

test.each([
  "following",
  "near append",
  "near reflow",
  "reader moved",
  "historical",
  "hidden",
] as const)(
  "a card grows and a post arrives before resize delivery: %s",
  (scenario) => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        return this.classList.contains("timeline-frame")
          ? new DOMRect(0, 0, 500, 320)
          : new DOMRect();
      },
    );
    const first = post("original", 1);
    const window = (append: boolean) => ({
      ...page(...(append ? [post("arrival", 2), first] : [first])),
      newer:
        scenario === "historical"
          ? { kind: "more" as const, postId: first.id }
          : end,
    });
    const view = render(<ChannelTimeline {...base} page={window(false)} />);
    const pane = screen.getByRole("region", { name: "Channel messages" });
    let top = 480;
    let height = 800;
    Object.defineProperties(pane, {
      clientHeight: { value: 320 },
      scrollHeight: {
        get: () =>
          height + (pane.querySelector('[data-post-id="arrival"]') ? 48 : 0),
      },
      scrollTop: {
        get: () => top,
        set: (value: number) => {
          top = Math.min(value, pane.scrollHeight - 320);
        },
      },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 0, 500, 320),
    );
    const row = within(pane).getByRole("article");
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, -top, 500, height),
    );
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (el, requested) => Math.min(requested, el.scrollHeight - el.clientHeight),
    );
    const near = scenario === "near append" || scenario === "near reflow";
    if (near) top -= 9;
    fireEvent.scroll(pane);
    height += 120;
    if (scenario === "reader moved") top -= 80;
    if (scenario === "hidden")
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    view.rerender(
      <ChannelTimeline
        {...base}
        offline
        page={window(scenario !== "near reflow")}
      />,
    );
    expect(top).toBe(
      scenario === "following" || scenario === "near append"
        ? 648
        : scenario === "near reflow"
          ? 471
          : scenario === "reader moved"
            ? 400
            : 480,
    );
  },
);

function authorProfile() {
  const profile = channelProfile({ id: "v".repeat(26), username: "vera" });
  const account: Pick<
    MentionProfiles["account"],
    "lifetime" | "readSavedProfiles" | "refreshVisiblePerson"
  > = {
    lifetime: new AbortController().signal,
    readSavedProfiles: async () => ({
      profiles: { [profile.id]: profile },
      usernames: {},
    }),
    refreshVisiblePerson: async () => profile,
  };
  const scope: MentionProfiles = {
    account: account as MentionProfiles["account"],
    route: "channel",
    userId: "a".repeat(26),
    online: true,
    register: vi.fn(),
    unmatched: () => false,
    groupChannel: undefined,
    person: () => undefined,
    group: () => undefined,
    destination: {
      format: "username",
      directory: { value: null, status: "loading" },
      refresh: vi.fn(),
      choose: vi.fn(),
      sessionIssue: vi.fn(),
    },
    dialog: vi.fn(),
  };
  return { profile, scope };
}

test("an open author profile survives grouping after older posts load", async () => {
  const { profile, scope } = authorProfile();
  const author = () => ({ name: profile.username, profile, isBot: false });
  const known = {
    fromWebhook: false,
    displayPriority: "standard",
    aiAttribution: { kind: "none" },
  } as const;
  const first = { ...post("first", 1, profile.id), ...known };
  const second = { ...post("second", 2, profile.id), ...known };
  const timeline = (...posts: LocalChannelWindow["posts"]) => (
    <PublishedMentionProfiles value={scope}>
      <ChannelTimeline {...base} author={author} page={page(...posts)} />
    </PublishedMentionProfiles>
  );
  const view = render(timeline(second));
  const row = screen.getByText("second").closest("article");
  if (!row) throw Error("Missing post");
  fireEvent.click(within(row).getByRole("button", { name: "vera" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("@vera");
  view.rerender(timeline(second, first));
  expect(screen.getByText("second").closest("article")).toBe(row);
  expect(row.hasAttribute("data-continuation")).toBe(true);
  expect(screen.getByRole("dialog")).toBe(dialog);
  fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(row);
});

test.each([
  ["header", "Header"],
  ["purpose", "Description"],
])(
  "a channel %s edit opens the author's profile without changing the edited text",
  async (field, label) => {
    const { profile, scope } = authorProfile();
    const event = {
      ...post("edit", 1, profile.id),
      type: `system_${field}_change`,
      message: "opaque server text",
      channelEvent: {
        kind: "change" as const,
        actorName: "previous",
        before: "vera",
        after: "**Releases** 🐻",
      },
    };
    render(
      <PublishedMentionProfiles value={scope}>
        <ChannelTimeline
          {...base}
          author={(id) =>
            id === profile.id ? { name: profile.username, profile } : undefined
          }
          page={page(event)}
        />
      </PublishedMentionProfiles>,
    );
    const row = screen.getByRole("article", { name: "System event" });
    const person = within(row).getByRole("button", { name: "@vera" });
    expect(person.classList.contains("published-mention")).toBe(true);
    expect(row.textContent).toContain(
      `${label}: «vera» → «Releases 🐻» · @vera`,
    );
    expect(row.querySelector("strong")?.textContent).toBe("Releases");
    fireEvent.click(person);
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText("@vera")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(person);
  },
);

test.each(["system_header_change", "system_purpose_change"])(
  "%s keeps the disclosure and focus stable while formatting channel values",
  async (type) => {
    const before = "Ready :) and :tada: C:\\x-d";
    const expected = "Ready :) and 🎉 C:\\x-d";
    const view = (after: string) => (
      <ChannelTimeline
        {...base}
        locale="ru"
        page={page({
          ...post("edit", 1),
          type,
          channelEvent: { kind: "change", actorName: "ada", before, after },
        })}
      />
    );
    const prefix = "x".repeat(78);
    const ui = render(view(prefix + " :tada:"));
    const row = screen.getByRole("article");
    const toggle = within(row).getByRole("button", { expanded: false });
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Стало" }).textContent).toBe(
        "Стало" + prefix + " 🎉",
      ),
    );
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    ui.rerender(view(prefix + " :unknown_shortcode:"));
    expect(screen.getByRole("region", { name: "Было" }).textContent).toBe(
      "Было" + expected,
    );
    expect(screen.getByRole("region", { name: "Стало" }).textContent).toBe(
      "Стало" + prefix + " :unknown_shortcode:",
    );
    ui.rerender(view("x".repeat(69) + " **:TADA:**"));
    expect(row.textContent).toContain(`«${expected}» → «${"x".repeat(69)} 🎉»`);
  },
);

test.each(["system_header_change", "system_purpose_change"])(
  "%s keeps versions separate when either contains block Markdown, line breaks or long text",
  (type) => {
    const view = (before: string, after: string) => (
      <ChannelTimeline
        {...base}
        locale="ru"
        page={page({
          ...post("edit", 1),
          type,
          channelEvent: { kind: "change", actorName: "ada", before, after },
        })}
      />
    );
    const ui = render(
      view(
        "Сборки",
        "По тегам:\n- #demo — `preview`\n- #prod — `stable`\n\n> Примечание",
      ),
    );
    const row = screen.getByRole("article");
    const toggle = within(row).getByRole("button", {
      name:
        type === "system_header_change"
          ? "Заголовок изменён"
          : "Описание изменено",
    });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(row.textContent).toContain("@Ada Lovelace");
    expect(within(row).queryByRole("region")).toBeNull();
    expect(fireEvent.keyDown(toggle, { key: "Enter" })).toBe(true);
    fireEvent.click(toggle);
    for (const key of ["Enter", " "]) {
      expect(fireEvent.keyDown(toggle, { key, repeat: true })).toBe(false);
    }
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const previous = screen.getByRole("region", { name: "Было" });
    const current = screen.getByRole("region", { name: "Стало" });
    expect(previous.textContent).toBe("БылоСборки");
    expect(current.querySelectorAll("li")).toHaveLength(2);
    expect(current.querySelector("code")?.textContent).toBe("preview");
    expect(row.querySelectorAll("blockquote")).toHaveLength(1);
    expect(row.textContent).not.toContain("→");
    expect(row.querySelector("time")?.compareDocumentPosition(previous)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    fireEvent.click(toggle);
    expect(within(row).queryByRole("region")).toBeNull();
    expect(document.activeElement).toBe(toggle);
    fireEvent.click(toggle);
    for (const before of [
      "one\ntwo",
      "Preview&NewLine;Stable",
      "**one&#10;two**",
      "x".repeat(81),
      "- item",
    ]) {
      ui.rerender(view(before, "short"));
      if (before.includes("&")) {
        expect(
          screen.getByRole("region", { name: "Было" }).querySelector("br"),
        ).toBeTruthy();
      }
      expect(screen.getByRole("region", { name: "Стало" }).textContent).toBe(
        "Сталоshort",
      );
    }
    ui.rerender(view("x".repeat(80), "short"));
    expect(row.textContent).toContain("» → «short» · @Ada Lovelace");
  },
);

test("opens a known discussion without inventing a count for cached replies", () => {
  const event = { ...post("rename", 1), type: "system_displayname_change" };
  const open = vi.fn();
  const { rerender } = render(
    <ChannelTimeline
      {...base}
      collapsedThreads={false}
      page={page({ ...event, hasSavedEventReply: true })}
      onOpenThread={open}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
  expect(open).toHaveBeenCalledOnce();
  rerender(
    <ChannelTimeline
      {...base}
      collapsedThreads={false}
      page={page(event)}
      onOpenThread={open}
    />,
  );
  expect(screen.queryByRole("button", { name: /Open thread/ })).toBeNull();
});

test.each([true, false])(
  "groups adjacent additions, reveals the actual targets and keeps discussions reachable (collapsed %s)",
  (collapsedThreads) => {
    const at = Date.UTC(2026, 10, 19, 12, 30);
    const rows = ["first", "second", "third", "fourth", "fifth"].map(
      (id, i) => ({
        ...post(id, at + i),
        type: "system_add_to_channel",
        attachments: { fileIds: [] },
        channelEvent: {
          kind: "member" as const,
          memberId: id,
          memberName: id === "second" ? "@second" : id,
          actorName: "ada",
        },
        threadSummary: { replyCount: 0, participantIds: null, lastReplyAt: 0 },
      }),
    );
    const discussed = {
      ...rows[4],
      threadSummary: { replyCount: 1, participantIds: [], lastReplyAt: at + 6 },
    };
    const props = {
      ...base,
      collapsedThreads,
      onOpenThread: vi.fn(),
      page: page(discussed, ...rows.slice(0, 4).reverse()),
    };
    const { rerender } = render(<ChannelTimeline {...props} />);
    const toggle = screen.getByRole("button", { name: "and 3 others" });
    expect(
      screen.getAllByRole("article", { name: "System event" }),
    ).toHaveLength(2);
    const group = toggle.closest("article");
    expect(group?.textContent).toContain(
      "@Ada Lovelace added @first and 3 others to the channel.",
    );
    expect(
      screen.getByText("@fifth").closest("article")?.textContent,
    ).toContain("@Ada Lovelace added @fifth to the channel.");
    expect(screen.queryByText("@third")).toBeNull();
    fireEvent.click(toggle);
    expect(group?.textContent).toContain(
      "@Ada Lovelace added @first, @second, @third, and @fourth to the channel.",
    );
    expect(group?.querySelector("[aria-expanded]")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: /Open thread, 1 reply/ }),
    );
    expect(props.onOpenThread).toHaveBeenCalledWith(discussed);
    rerender(<ChannelTimeline {...props} openThreadPostId="second" />);
    expect(
      screen.getAllByRole("article", { name: "System event" }),
    ).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Open thread" })).toBeNull();
    const single = screen.getByText("@second");
    fireEvent.click(single);
    expect(props.onOpenThread).toHaveBeenCalledTimes(1);
    expect(screen.getByText("@second").closest("article")?.dataset.postId).toBe(
      "second",
    );
  },
);

function channelJoin(id: string, at: number) {
  return {
    ...post(id, at, id),
    type: "system_join_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: id,
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: [] },
  };
}

test("older pages join consecutive members across hours and keep the first timestamp", () => {
  const day = Date.UTC(2026, 9, 29);
  const joins = [121, 511, 539, 549, 566, 1079, 1132].map((minute, i) =>
    channelJoin("member" + i, day + minute * 60_000),
  );
  const previous = channelJoin("yesterday", day - 60_000);
  const next = channelJoin("tomorrow", day + 86_400_000);
  const timeline = (rows: typeof joins) => (
    <ChannelTimeline {...base} page={page(...[...rows].reverse())} />
  );
  const view = render(timeline([...joins.slice(3), next]));
  expect(screen.getByRole("button", { name: "and 3 others" })).toBeTruthy();
  view.rerender(timeline([previous, ...joins, next]));
  const rows = screen.getAllByRole("article", { name: "System event" });
  expect(rows).toHaveLength(3);
  const summary = rows[1];
  expect(summary.dataset.postId).toBe("member0");
  expect(summary.textContent).toContain(
    "@member0 and 6 others joined the channel.",
  );
  expect(summary.querySelector("time")?.dateTime).toBe(
    new Date(joins[0].createAt).toISOString(),
  );
  view.rerender(timeline([...joins.slice(3), next]));
  fireEvent.click(screen.getByRole("button", { name: "and 3 others" }));
  view.rerender(timeline([previous, ...joins, next]));
  const extended = screen.getByText("@member0").closest("article");
  expect(extended?.textContent).toContain(
    "@member0, @member1, @member2, @member3, @member4, @member5, and @member6 joined the channel.",
  );
  expect(screen.queryByRole("button", { name: /others/ })).toBeNull();
});

test("revealing regrouped joins remembers the current post IDs even if the names match", () => {
  const joins = Array.from({ length: 4 }, (_, i) =>
    channelJoin(`p${i}`, i + 1),
  );
  const timeline = (rows: typeof joins) => (
    <ChannelTimeline {...base} page={page(...[...rows].reverse())} />
  );
  const view = render(timeline(joins));
  const replacement = { ...joins[3], id: "replacement" };
  view.rerender(timeline([...joins.slice(0, 3), replacement]));
  fireEvent.click(screen.getByRole("button", { name: "and 3 others" }));
  view.rerender(
    timeline([
      replacement,
      channelJoin("p4", 5),
      channelJoin("p5", 6),
      channelJoin("p6", 7),
    ]),
  );
  expect(screen.queryByRole("button", { name: /others/ })).toBeNull();
  expect(screen.getByText("@p6")).toBeTruthy();
});

test("the focused join disclosure follows its group through pagination and a new reply", async () => {
  const user = userEvent.setup();
  const joins = Array.from({ length: 5 }, (_, i) =>
    channelJoin(`p${i}`, i + 1),
  );
  const timeline = (rows: typeof joins) => (
    <ChannelTimeline {...base} page={page(...[...rows].reverse())} />
  );
  const view = render(timeline(joins.slice(1)));
  Object.defineProperty(screen.getByRole("region"), "clientHeight", {
    value: 400,
  });
  screen.getByRole("button", { name: "and 3 others" }).focus();
  view.rerender(timeline(joins));
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "and 4 others" }),
  );
  view.rerender(
    timeline([
      {
        ...joins[0],
        threadSummary: { ...joins[0].threadSummary, replyCount: 1 },
      },
      ...joins.slice(1),
    ]),
  );
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "and 3 others" }),
  );
  await user.keyboard("{Enter}");
  expect(screen.queryByRole("button", { name: /others/ })).toBeNull();
  expect(screen.getByText("@p4")).toBeTruthy();
});

test("keyboard focus follows the revealed names across older pages with uncached profiles", async () => {
  const user = userEvent.setup();
  const joins = Array.from({ length: 4 }, (_, i) =>
    channelJoin(`p${i}`, i + 1),
  );
  const timeline = (rows: typeof joins) => (
    <ChannelTimeline {...base} page={page(...[...rows].reverse())} />
  );
  const view = render(timeline(joins.slice(1)));
  Object.defineProperty(screen.getByRole("region"), "clientHeight", {
    value: 400,
  });
  screen.getByRole("button", { name: "and 2 others" }).focus();
  await user.keyboard("{Enter}");
  const focusedNames = () => screen.getByText("@p3").closest('[tabindex="-1"]');
  expect(focusedNames()?.tagName).toBe("SPAN");
  expect(document.activeElement).toBe(focusedNames());
  view.rerender(timeline(joins));
  expect(focusedNames()?.tagName).toBe("SPAN");
  expect(document.activeElement).toBe(focusedNames());
});

test("revealed joins stay visible when a reply separates the original first event", () => {
  const members = Array.from({ length: 4 }, (_, i) =>
    channelJoin("p" + i, 200 + i),
  );
  const earlier = Array.from({ length: 3 }, (_, i) =>
    channelJoin("early" + i, 100 + i),
  );
  const show = (rows: ReturnType<typeof channelJoin>[]) => (
    <ChannelTimeline
      {...base}
      onOpenThread={() => {}}
      page={page(...[...rows].reverse())}
    />
  );
  const view = render(show(members));
  fireEvent.click(screen.getByRole("button", { name: "and 3 others" }));
  view.rerender(show([...earlier, ...members]));
  const discussed = {
    ...members[0],
    threadSummary: {
      ...members[0].threadSummary,
      replyCount: 1,
      lastReplyAt: 300,
    },
  };
  view.rerender(show([...earlier, discussed, ...members.slice(1)]));
  const events = screen.getAllByRole("article", { name: "System event" });
  expect(events).toHaveLength(3);
  expect(events[0].textContent).toContain(
    "@early0, @early1, and @early2 joined the channel.",
  );
  expect(
    within(events[1]).getByRole("button", { name: /Open thread/ }),
  ).toBeTruthy();
  expect(events[2].textContent).toContain(
    "@p1, @p2, and @p3 joined the channel.",
  );
  expect(screen.queryByRole("button", { name: /others/ })).toBeNull();
});

test("joins preserve both names in a pair and separate conversations and discussed events", () => {
  const joins = Array.from({ length: 6 }, (_, i) =>
    channelJoin("p" + i, 100 + i),
  );
  const open = vi.fn();
  const discussed = {
    ...joins[2],
    threadSummary: { replyCount: 1, lastReplyAt: 200, participantIds: [] },
  };
  const chat = post("hello", 103.5);
  render(
    <ChannelTimeline
      {...base}
      onOpenThread={open}
      page={page(
        joins[5],
        joins[4],
        chat,
        joins[3],
        discussed,
        joins[1],
        joins[0],
      )}
    />,
  );
  const events = screen.getAllByRole("article", { name: "System event" });
  expect(events).toHaveLength(4);
  expect(events[0].textContent).toContain("@p0 and @p1 joined the channel.");
  fireEvent.click(
    within(events[1]).getByRole("button", { name: /Open thread/ }),
  );
  expect(open).toHaveBeenCalledWith(discussed);
  expect(events[3].textContent).toContain("@p4 and @p5 joined the channel.");
});

test("the first join after a history gap starts a new group at that marker", () => {
  const events = ["first", "second", "third"].map((id, i) =>
    channelJoin(id, i + 1),
  );
  const history = { ...page(...events.reverse()), gapsBefore: ["second"] };
  const { container } = render(
    <ChannelTimeline {...base} offline page={history} />,
  );
  const rows = screen.getAllByRole("article", { name: "System event" });
  expect(rows.map((row) => row.dataset.postId)).toEqual(["first", "second"]);
  expect(container.querySelector(".timeline-gap")?.nextElementSibling).toBe(
    rows[1],
  );
  expect(rows[1].textContent).toContain(
    "@second and @third joined the channel.",
  );
});

test("joins on opposite sides of the unread marker stay in separate rows", () => {
  const joins = Array.from({ length: 7 }, (_, i) =>
    channelJoin("p" + i, 100 + i),
  );
  render(
    <ChannelTimeline
      {...base}
      initialUnreadId="p3"
      page={page(...joins.reverse())}
    />,
  );
  const events = screen.getAllByRole("article", { name: "System event" });
  expect(events.map((row) => row.dataset.postId)).toEqual(["p0", "p3"]);
  expect(
    within(events[0]).getByRole("button", { name: "and 2 others" }),
  ).toBeTruthy();
  expect(
    within(events[1]).getByRole("button", { name: "and 3 others" }),
  ).toBeTruthy();
  expect(
    events[1].previousElementSibling?.hasAttribute("data-live-unread"),
  ).toBe(true);
});

test("respects hidden guest labels on joins and grouped invitations", () => {
  const events = ["first", "second", "third", "join"].map((id, i) => ({
    ...post(id, i + 10),
    type: i === 3 ? "system_guest_join_channel" : "system_add_guest_to_chan",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  const timeline = (
    <ChannelTimeline {...base} page={page(...events.reverse())} />
  );
  const view = render(<HideGuestTags value={false}>{timeline}</HideGuestTags>);
  expect(view.container.textContent).toContain("to the channel as guests.");
  expect(view.container.textContent).toContain(
    "joined the channel as a guest.",
  );
  view.rerender(<HideGuestTags value>{timeline}</HideGuestTags>);
  expect(view.container.textContent).not.toContain("guest");
  expect(view.container.textContent).toContain("and 2 others to the channel.");
  expect(view.container.textContent).toContain("joined the channel.");
});

test("an unrepresentable event date ends a group of additions", () => {
  const maxDate = 8_640_000_000_000_000;
  const rows = ["a", "b", "c"].map((id, i) => ({
    ...post(id, maxDate - 1 + i),
    type: "system_add_to_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  render(<ChannelTimeline {...base} page={page(...rows.reverse())} />);
  expect(screen.getByText("Unknown date")).toBeTruthy();
  expect(screen.getAllByRole("article", { name: "System event" })).toHaveLength(
    3,
  );
});

test("the first fresh ordinary message continues its author below an existing unread divider", () => {
  const unread = createLiveUnread();
  const [first, second, fresh] = ["first", "second", "fresh"].map((id, i) => ({
    ...post(id, i + 1),
    fromWebhook: false,
    displayPriority: "standard" as const,
    aiAttribution: { kind: "none" } as const,
  }));
  const timeline = (...posts: LocalChannelWindow["posts"]) => (
    <ChannelTimeline
      {...base}
      author={(id) =>
        id === "ada" ? { name: "Ada Lovelace", isBot: false } : undefined
      }
      unread={unread}
      initialUnreadId={first.id}
      page={page(...posts)}
    />
  );
  const view = render(timeline(second, first));
  act(() =>
    unread.record(
      [
        {
          kind: "created",
          postId: fresh.id,
          channelId: fresh.channelId,
          rootId: null,
          audience: { mentioned: false, following: false },
          notification: { image: false, otherFile: false },
        },
      ],
      [fresh],
      [],
      "reader",
      "away",
      true,
    ),
  );
  view.rerender(timeline(fresh, second, first));
  const divider = view.container.querySelector("[data-live-unread]");
  expect(divider?.nextElementSibling?.getAttribute("data-post-id")).toBe(
    first.id,
  );
  expect(screen.getByRole("button", { name: "New messages" })).toBeTruthy();
  expect(
    view.container
      .querySelector('article[data-post-id="fresh"]')
      ?.hasAttribute("data-continuation"),
  ).toBe(true);
});

test("groups fresh additions on the same side of the live unread divider", () => {
  const unread = createLiveUnread();
  const rows = ["a", "b", "c", "d", "e"].map((id, i) => ({
    ...post(id, 10 + i),
    type: "system_add_to_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  unread.record(
    rows.map((row) => ({
      kind: "created",
      postId: row.id,
      channelId: row.channelId,
      rootId: null,
      audience: { mentioned: false, following: false },
      notification: { image: false, otherFile: false },
    })),
    rows,
    [],
    "reader",
    "away",
    true,
  );
  const view = render(
    <ChannelTimeline
      {...base}
      unread={unread}
      page={page(...rows.reverse())}
    />,
  );
  expect(screen.getAllByRole("article", { name: "System event" })).toHaveLength(
    1,
  );
  expect(screen.getByRole("button", { name: "and 4 others" })).toBeTruthy();
  expect(view.container.querySelectorAll("[data-live-unread]")).toHaveLength(1);
});

test("forming a live group keeps keyboard focus on the visible event", () => {
  const events = ["first", "second", "third"].map((id, i) => ({
    ...post(id, i + 10),
    type: "system_add_to_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  const [first, second, third] = events;
  const view = render(<ChannelTimeline {...base} page={page(second, first)} />);
  Object.defineProperty(screen.getByRole("region"), "clientHeight", {
    value: 400,
  });
  const secondRow = screen.getByText("@second").closest("article");
  secondRow?.focus();
  expect(document.activeElement).toBe(secondRow);
  view.rerender(
    <ChannelTimeline {...base} page={page(third, second, first)} />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("article", { name: "System event" }),
  );
});

test("keyboard paging to a grouped addition focuses its visible article", () => {
  const current = post("current", 100);
  const added = ["a", "b", "c"].map((id, i) => ({
    ...post(id, 10 + i),
    type: "system_add_to_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  const read = vi.fn();
  const view = render(
    <ChannelTimeline
      {...base}
      page={{ ...page(current), older: { kind: "more", postId: current.id } }}
      onReadEdge={read}
    />,
  );
  Object.defineProperty(screen.getByRole("region"), "clientHeight", {
    value: 400,
  });
  const action = screen.getByRole("button", { name: "Show earlier messages" });
  action.focus();
  fireEvent.click(action, { detail: 0 });
  view.rerender(
    <ChannelTimeline
      {...base}
      page={page(current, ...added.reverse())}
      onReadEdge={read}
    />,
  );
  expect(document.activeElement).toBe(
    screen.getByRole("article", { name: "System event" }),
  );
});

test.each(["ru", "en"] as const)(
  "distinguishes a voluntary departure from removal in %s",
  (locale) => {
    const events = ["system_leave_channel", "system_remove_from_channel"].map(
      (type, i) => ({
        ...post(type, i + 1),
        type,
        channelEvent: {
          kind: "member" as const,
          memberId: "u",
          memberName: "bob",
          actorName: "ada",
        },
      }),
    );
    const view = render(
      <ChannelTimeline
        {...base}
        locale={locale}
        page={page(...events.reverse())}
      />,
    );
    expect(view.container.textContent).toContain(
      locale === "en" ? "@bob left the channel." : "Выход из канала · @bob",
    );
    expect(view.container.textContent).toContain(
      locale === "en"
        ? "@bob was removed from the channel."
        : "Исключение из канала · @bob",
    );
  },
);

test("renders old cache and unknown system events with their original Markdown and keeps auto responses authored", () => {
  const legacy = {
    ...post("legacy", 100),
    type: "system_add_to_channel",
    message: "**Original** event",
  };
  const unknown = {
    ...post("other", 102),
    type: "system_example",
    message: "Unknown event text",
  };
  const automatic = {
    ...post("auto", 103),
    type: "system_auto_responder",
    message: "Out of office",
  };
  render(<ChannelTimeline {...base} page={page(automatic, unknown, legacy)} />);
  expect(screen.getByText("Original").tagName).toBe("STRONG");
  expect(screen.getAllByRole("article", { name: "System event" })).toHaveLength(
    2,
  );
  expect(
    screen.getByText("Ada Lovelace").closest("article")?.dataset.postId,
  ).toBe("auto");
});

test("keeps the saved row before a visit gap and moves the unread divider when the gap fills", () => {
  const oldest = post("gleb", 100),
    first = post("vera", 140),
    earlier = post("earlier", 120);
  const oldPage = {
    posts: [first, oldest],
    older: end,
    newer: end,
    firstInaccessiblePostTime: 0,
    gapsBefore: [first.id],
  };
  const joined = {
    ...oldPage,
    posts: [first, earlier, oldest],
    gapsBefore: [],
  };
  const view = (page: LocalChannelWindow, firstId: string) => (
    <ChannelTimeline
      {...base}
      locale="ru"
      offline
      page={page}
      initialUnreadId={firstId}
    />
  );
  const { container, rerender } = render(view(oldPage, first.id));
  const gap = container.querySelector<HTMLElement>(".timeline-gap");
  if (!gap) throw Error("Missing offline gap");
  expect(within(gap).getByRole("status").textContent).toBe(
    "Лента между этими сообщениями ещё не загружена.",
  );
  expect(gap.tabIndex).toBe(-1);
  expect(gap.nextElementSibling?.hasAttribute("data-live-unread")).toBe(true);
  expect(
    gap.nextElementSibling?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe(first.id);
  const before = container.querySelector('[data-post-id="gleb"]');
  expect(before).toBeTruthy();
  rerender(view(joined, earlier.id));
  expect(gap.isConnected).toBe(false);
  expect(container.querySelector('[data-post-id="gleb"]')).toBe(before);
  expect(
    container
      .querySelector("[data-live-unread]")
      ?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe(earlier.id);
});

test("grouped system events leave both an offline gap and the saved unread divider at their posts", () => {
  const events = ["first", "second", "third", "fourth"].map((id, i) => ({
    ...post(id, i + 10),
    type: "system_add_to_channel",
    channelEvent: {
      kind: "member" as const,
      memberId: id,
      memberName: id,
      actorName: "ada",
    },
    threadSummary: { replyCount: 0, lastReplyAt: 0, participantIds: null },
  }));
  const history = { ...page(...events.reverse()), gapsBefore: ["second"] };
  const { container } = render(
    <ChannelTimeline
      {...base}
      offline
      page={history}
      initialUnreadId="third"
    />,
  );
  expect(
    container
      .querySelector(".timeline-gap")
      ?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe("second");
  expect(
    container
      .querySelector("[data-live-unread]")
      ?.nextElementSibling?.getAttribute("data-post-id"),
  ).toBe("third");
});

test("applies confirmed clock changes to the same open conversation across languages", () => {
  const data = page(post("Afternoon", Date.UTC(2026, 10, 25, 15, 5)));
  const view = (locale: "en" | "ru", useMilitaryTime?: boolean) => (
    <DisplayPreferences
      value={
        useMilitaryTime === undefined
          ? undefined
          : { useMilitaryTime, oneClickReactionsEnabled: true }
      }
    >
      <ChannelTimeline {...base} locale={locale} page={data} />
    </DisplayPreferences>
  );
  const { rerender } = render(view("ru"));
  const message = screen.getByText("Afternoon").closest("article");
  const clock = message?.querySelector("time");
  const history = message?.closest(".channel-timeline");
  expect(clock?.textContent).toMatch(/^15:05/u);
  expect(history?.hasAttribute("data-hour12")).toBe(false);
  rerender(view("ru", false));
  expect(clock?.textContent).toMatch(/^3:05/u);
  expect(history?.getAttribute("data-hour12")).toBe("true");
  rerender(view("en", true));
  expect(clock?.textContent).toBe("15:05");
  expect(history?.hasAttribute("data-hour12")).toBe(false);
  expect(message?.querySelector("time")).toBe(clock);
  expect(clock?.dateTime).toBe("2026-11-25T15:05:00.000Z");
});

test.each([
  ["settled", 500],
  ["focus reveal", 500],
  ["wheel", 50],
  ["touch", 50],
  ["key", 50],
  ["scrollbar", 35],
  ["overlay before scroll event", 35],
  ["overlay after scroll event", 35],
  ["zoom before request", 500],
  ["context drag", 75],
  ["context clamp", 500],
  ["context fractional clamp before scroll", 500],
  ["context fractional clamp after scroll", 500],
  ["context zoom before scroll", 500],
  ["context zoom after scroll", 500],
  ["context browser zoom", 500],
  ["context zoom rounded up", 500],
  ["context zoom and drag", 75],
  ["superseded", 660],
  ["left", 50],
] as const)(
  "a link uses the folded card layout and respects later input (%s)",
  (action, expected) => {
    vi.useFakeTimers();
    try {
      const earlier = {
        ...post("report", 1),
        type: "slack_attachment",
        cards: [{ title: "Report", text: "Details\n".repeat(60), fields: [] }],
      };
      const history = page(post("next", 3), post("target", 2), earlier);
      const view = (requestId?: number) => (
        <ChannelTimeline
          {...base}
          page={history}
          address={
            requestId
              ? {
                  requestId,
                  anchorId: requestId === 1 ? "target" : "next",
                  threadContext:
                    action === "zoom before request" ||
                    action.startsWith("context"),
                }
              : undefined
          }
        />
      );
      const { rerender } = render(view());
      const pane = screen.getByRole("region", { name: "Channel messages" });
      let height = 2400;
      const fractional = action.startsWith("context fractional clamp");
      let scale = fractional ? 1.25 : 1;
      Object.defineProperties(pane, {
        currentCSSZoom: { get: () => scale },
        clientWidth: { value: action.startsWith("overlay") ? 360 : 344 },
        clientHeight: { value: 300 },
        scrollHeight: { get: () => height },
      });
      pane.getBoundingClientRect = () =>
        new DOMRect(0, 0, 360 * scale, 300 * scale);
      let top = 1500;
      for (const [id, delta] of [
        ["target", 0],
        ["next", 160],
      ] as const) {
        const row = screen.getByText(id).closest("article");
        if (!row) throw Error("missing post");
        row.getBoundingClientRect = () =>
          new DOMRect(
            0,
            (top + delta - pane.scrollTop) * scale,
            360 * scale,
            100 * scale,
          );
      }
      setTimelineScrollTop(
        pane,
        action === "context clamp" || fractional ? 1800 : 50,
      );
      if (action === "zoom before request") {
        pane.scrollTop = 100;
        pendingTimelineMovement(pane);
      }
      rerender(view(1));
      if (action === "zoom before request") fireEvent.scroll(pane);
      if (action === "context drag") pane.scrollTop = 75;
      if (
        action.startsWith("context zoom") ||
        action === "context browser zoom"
      ) {
        if (action === "context browser zoom")
          vi.spyOn(window, "devicePixelRatio", "get").mockReturnValue(1.1);
        else scale = 1.25;
        pane.scrollTop =
          action === "context zoom and drag"
            ? 75
            : action === "context zoom rounded up"
              ? 51
              : 50.4;
        if (action === "context zoom after scroll") fireEvent.scroll(pane);
      }
      if (action === "context clamp" || fractional) {
        height = 1249;
        // The integer CSSOM range is 949. The browser clamps on a device pixel.
        const end = fractional ? 948.8 : 949;
        vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
          (_, requested) => Math.min(requested, end),
        );
        pane.scrollTop = end;
        if (action !== "context fractional clamp before scroll")
          fireEvent.scroll(pane);
      }
      if (action === "focus reveal") {
        // WebKit can reveal the focused row at its original offset.
        pane.scrollTop = top;
        fireEvent.scroll(pane);
      }
      // The card commits its measured height before the browser paints.
      top = 600;
      if (action === "wheel") fireEvent.wheel(pane, { deltaY: -120 });
      if (action === "key") fireEvent.keyDown(pane, { key: "PageUp" });
      if (action === "touch") {
        fireEvent.touchStart(pane, {
          touches: [{ clientX: 10, clientY: 100 }],
        });
        fireEvent.touchMove(pane, { touches: [{ clientX: 10, clientY: 150 }] });
      }
      if (action === "scrollbar" || action.startsWith("overlay")) {
        fireEvent.pointerDown(pane, {
          pointerType: "mouse",
          clientX: 351,
          button: 0,
        });
        pane.scrollTop = 35;
        if (action !== "overlay before scroll event") fireEvent.scroll(pane);
      }
      if (action === "superseded") rerender(view(2));
      if (action === "left") rerender(view());
      act(() => vi.advanceTimersToNextFrame());
      expect(pane.scrollTop).toBe(expected);
      if (action !== "left") rerender(view(action === "superseded" ? 2 : 1));
      top = 700;
      act(() => vi.advanceTimersToNextFrame());
      expect(pane.scrollTop).toBe(expected);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test.each([
  [false, 1900],
  [true, 4000],
] as const)(
  "plays one arrival per request with reduced motion %s and duration %i ms",
  (reduce, duration) => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: reduce }));
    const first = post("first", Date.UTC(2026, 10, 25));
    const second = post("second", first.createAt + 1000);
    const arrival = (requestId: number, anchorId = first.id) => ({
      requestId,
      anchorId,
    });
    const renderPage = (
      address: NonNullable<Parameters<typeof ChannelTimeline>[0]["address"]>,
      data = page(second, first),
    ) => <ChannelTimeline {...base} page={data} address={address} />;
    const row = (id: string) => screen.getByText(id).closest("article");
    try {
      const view = render(renderPage(arrival(1)));
      const target = row(first.id);
      expect(target?.hasAttribute("data-post-arrival")).toBe(true);
      expect(document.activeElement).toBe(target);
      vi.advanceTimersByTime(duration - 1);
      view.rerender(renderPage(arrival(1)));
      expect(target?.hasAttribute("data-post-arrival")).toBe(true);
      vi.advanceTimersByTime(1);
      expect(target?.hasAttribute("data-post-arrival")).toBe(false);
      expect(target?.hasAttribute("data-navigation-target")).toBe(true);
      expect(document.activeElement).toBe(target);

      view.rerender(renderPage(arrival(2)));
      expect(target?.hasAttribute("data-post-arrival")).toBe(true);
      vi.advanceTimersByTime(duration - 1);
      view.rerender(renderPage(arrival(3)));
      vi.advanceTimersByTime(1);
      expect(target?.hasAttribute("data-post-arrival")).toBe(true);

      view.rerender(renderPage(arrival(4, second.id)));
      expect(target?.hasAttribute("data-post-arrival")).toBe(false);
      expect(row(second.id)?.hasAttribute("data-post-arrival")).toBe(true);
      view.rerender(renderPage(arrival(4, second.id), page(first)));
      view.rerender(renderPage(arrival(4, second.id)));
      expect(row(second.id)?.hasAttribute("data-post-arrival")).toBe(false);
      expect(row(second.id)?.hasAttribute("data-navigation-target")).toBe(true);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  },
);

test("renders oldest first, preserves tie order, local calendar days and escaped message text", () => {
  const midnight = Date.UTC(2026, 10, 25);
  const first = post("oldest", midnight - 60_000, "missing");
  const second = {
    ...post("tie-second", midnight),
    message: "<img src=x>\nSecond line",
    editAt: midnight + 1,
    isPinned: true,
  };
  const last = post("tie-first", midnight);
  const data = page(last, second, first);
  const { container, rerender } = render(
    <ChannelTimeline {...base} page={data} />,
  );
  const rows = screen.getAllByRole("article");
  expect(rows.map((el) => el.dataset.postId)).toEqual([
    "oldest",
    "tie-second",
    "tie-first",
  ]);
  expect(within(rows[0]).getByText("Unknown user")).toBeTruthy();
  expect(rows[1].querySelector("img")).toBeNull();
  expect(rows[1].querySelector(".published-post")?.textContent).toBe(
    "<img src=x>\nSecond line",
  );
  expect(within(rows[1]).getByText("edited")).toBeTruthy();
  expect(within(rows[1]).getByText("Pinned")).toBeTruthy();
  expect(rows[1].querySelector("time")?.dateTime).toBe(
    new Date(midnight).toISOString(),
  );
  expect(container.querySelectorAll(".timeline-day")).toHaveLength(2);
  rerender(
    <ChannelTimeline
      {...base}
      timeZone="America/Los_Angeles"
      locale="ru"
      page={data}
    />,
  );
  expect(container.querySelectorAll(".timeline-day")).toHaveLength(1);
  expect(screen.getByText("Неизвестный пользователь")).toBeTruthy();
  expect(screen.getByRole("region").tabIndex).toBe(0);
});

test("reveals priority and regrouping within the same post when history changes", () => {
  const at = Date.UTC(2026, 10, 25, 10);
  const known = {
    fromWebhook: false,
    displayPriority: "standard",
    aiAttribution: { kind: "none" },
  } as const;
  const author = () => ({ name: "Ada Lovelace", isBot: false });
  const first = { ...post("first", at), ...known };
  const second = { ...post("second", at + 60_000), ...known, isPinned: true };
  const urgent = {
    ...post("urgent-body", at + 120_000),
    ...known,
    displayPriority: "urgent",
  } as const;
  const important = {
    ...post("important-body", at + 180_000),
    ...known,
    displayPriority: "important",
  } as const;
  const renderPage = (...posts: LocalChannelWindow["posts"]) => (
    <ChannelTimeline {...base} author={author} page={page(...posts)} />
  );
  const { rerender } = render(renderPage(important, urgent, second));
  const row = screen.getByText("second").closest("article");
  if (!row) throw Error("Missing post");
  expect(row.hasAttribute("data-continuation")).toBe(false);

  rerender(renderPage(important, urgent, second, first));
  expect(screen.getByText("second").closest("article")).toBe(row);
  expect(row.hasAttribute("data-continuation")).toBe(true);
  expect(within(row).getByText("Ada Lovelace").className).toBe(
    "timeline-continuation-author",
  );
  expect(within(row).getByText("Pinned")).toBeTruthy();
  expect(row.querySelector(".timeline-avatar")).toBeNull();
  expect(row.querySelector("time")?.dateTime).toBe(
    new Date(second.createAt).toISOString(),
  );
  const [urgentRow, importantRow] = screen.getAllByRole("article").slice(-2);
  expect(within(urgentRow).getByText("Urgent")).toBeTruthy();
  expect(within(urgentRow).getByText("Ada Lovelace")).toBeTruthy();
  expect(within(importantRow).getByText("Important")).toBeTruthy();
  expect(within(importantRow).getByText("Ada Lovelace")).toBeTruthy();

  const intervening = {
    ...post("different author", at + 1000, "different"),
    ...known,
  };
  rerender(renderPage(important, urgent, second, intervening, first));
  expect(row.hasAttribute("data-continuation")).toBe(false);
  rerender(renderPage(important, urgent, second, first));
  expect(row.hasAttribute("data-continuation")).toBe(true);
  rerender(renderPage(important, urgent, second));
  expect(row.hasAttribute("data-continuation")).toBe(false);
});

test("keeps different years separate when their compact labels match", () => {
  const pageAcrossYears = page(
    post("new", Date.UTC(2026, 6, 1)),
    post("old", Date.UTC(2020, 6, 1)),
  );
  const { container, rerender } = render(
    <ChannelTimeline {...base} page={pageAcrossYears} />,
  );
  const labels = () => [...container.querySelectorAll(".timeline-day time")];
  expect(labels().map((el) => el.textContent)).toEqual([
    "Wednesday, July 1",
    "Wednesday, July 1",
  ]);
  expect(labels().map((el) => el.getAttribute("data-tooltip"))).toEqual([
    "Wednesday, July 1, 2020",
    "Wednesday, July 1, 2026",
  ]);
  rerender(<ChannelTimeline {...base} locale="ru" page={pageAcrossYears} />);
  expect(labels().map((el) => el.textContent)).toEqual([
    "среда, 1 июля",
    "среда, 1 июля",
  ]);
});

test("the account timezone changes both message clocks and day boundaries", () => {
  const history = page(
    post("after midnight", Date.UTC(2026, 6, 2, 0, 15)),
    post("before midnight", Date.UTC(2026, 6, 1, 23, 45)),
  );
  const timeline = (timeZone: string) => (
    <DisplayPreferences
      value={{
        useMilitaryTime: true,
        oneClickReactionsEnabled: false,
        timeZone,
      }}
    >
      <ChannelTimeline {...base} timeZone={undefined} page={history} />
    </DisplayPreferences>
  );
  const { container, rerender } = render(timeline("UTC"));
  const days = () =>
    [...container.querySelectorAll(".timeline-day time")].map(
      (label) => label.textContent,
    );
  const clocks = () =>
    screen
      .getAllByRole("article")
      .map((row) => row.querySelector("time")?.textContent);
  expect(days()).toEqual(["Wednesday, July 1", "Thursday, July 2"]);
  expect(clocks()).toEqual(["23:45", "00:15"]);
  rerender(timeline("Asia/Vladivostok"));
  expect(days()).toEqual(["Thursday, July 2"]);
  expect(clocks()).toEqual(["09:45", "10:15"]);
});

test("distinguishes cold, empty, offline, capped and missing parts without claiming a missing author or page", () => {
  const { rerender } = render(
    <ChannelTimeline {...base} page={null} offline />,
  );
  expect(screen.getByRole("status").textContent).toBe("Offline");
  expect(screen.getByText("No history saved on this device yet.")).toBeTruthy();
  rerender(<ChannelTimeline {...base} page={page()} offline />);
  expect(screen.getByRole("status").textContent).toContain(
    "Saved on this device",
  );
  expect(
    screen.getByText("There are no messages in this channel yet."),
  ).toBeTruthy();
  rerender(<ChannelTimeline {...base} page={null} inaccessibleBefore={100} />);
  expect(
    screen.getByText("Earlier messages are unavailable on this server."),
  ).toBeTruthy();
  expect(screen.queryByText("No history saved on this device yet.")).toBeNull();
  const data = {
    ...page(),
    firstInaccessiblePostTime: 100,
    older: { kind: "unknown" as const },
  };
  rerender(<ChannelTimeline {...base} page={data} />);
  expect(
    screen.getByText("No messages in this part of the history."),
  ).toBeTruthy();
  expect(
    screen.getByText("Earlier messages have not been loaded."),
  ).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("passes the exact neighboring ids supplied by SQLite and tolerates an unrepresentable date", () => {
  const data = {
    ...page(post("one", Number.MAX_SAFE_INTEGER)),
    older: { kind: "more" as const, postId: "older-id" },
    newer: { kind: "more" as const, postId: "newer-id" },
  };
  const read = vi.fn();
  render(<ChannelTimeline {...base} page={data} onReadEdge={read} />);
  fireEvent.click(
    screen.getByRole("button", { name: "Show earlier messages" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Show later messages" }));
  expect(read.mock.calls).toEqual([
    ["older", "older-id"],
    ["newer", "newer-id"],
  ]);
  expect(screen.getByText("Unknown date")).toBeTruthy();
  expect(screen.getByText("one")).toBeTruthy();
});

test("opens the published source row and shows only an authoritative collapsed count", () => {
  const open = vi.fn();
  const at = Date.UTC(2026, 10, 25, 12, 30);
  const root = {
    ...post("root", at),
    threadSummary: {
      replyCount: 2,
      participantIds: ["ada", "missing"],
      lastReplyAt: at,
    },
  };
  const reply = { ...post("flat-reply", at + 1), rootId: root.id };
  const empty = {
    ...post("new", at + 2),
    threadSummary: { replyCount: 0, participantIds: null, lastReplyAt: 0 },
  };
  const props = { ...base, page: page(empty, reply, root), onOpenThread: open };
  const { rerender } = render(
    <ChannelTimeline {...props} collapsedThreads openThreadPostId={root.id} />,
  );
  const rows = screen.getAllByRole("article");
  const count = within(rows[0]).getByRole("button", {
    name: /Open thread, 2 replies, Last reply: /,
  });
  expect(count.getAttribute("aria-expanded")).toBe("true");
  expect(count.querySelector("time")?.dateTime).toBe(
    new Date(at).toISOString(),
  );
  expect(count.querySelector(".timeline-participants")?.textContent).toBe("AL");
  rerender(
    <ChannelTimeline
      {...props}
      collapsedThreads
      openThreadPostId={root.id}
      author={(id) =>
        id === "missing" ? { name: "Grace Hopper" } : base.author(id)
      }
    />,
  );
  expect(count.querySelector(".timeline-participants")?.textContent).toBe(
    "ALGH",
  );
  fireEvent.click(count);
  const flat = within(rows[1]).getByRole("button", { name: "Open thread" });
  flat.focus();
  expect(document.activeElement).toBe(flat);
  fireEvent.click(flat);
  fireEvent.click(within(rows[2]).getByRole("button", { name: "Open thread" }));
  expect(open.mock.calls).toEqual([[root], [reply], [empty]]);
  rerender(<ChannelTimeline {...props} collapsedThreads={false} />);
  expect(screen.getAllByRole("button", { name: "Open thread" })).toHaveLength(
    3,
  );
  expect(screen.queryByText("2 replies")).toBeNull();
});

test.each([
  [1, "1 ответ"],
  [3, "3 ответа"],
  [11, "11 ответов"],
  [21, "21 ответ"],
  [22, "22 ответа"],
] as const)(
  "pluralizes %i replies and omits unavailable dates and profiles",
  (replyCount, expected) => {
    const root = {
      ...post("root", 1),
      threadSummary: {
        replyCount,
        participantIds: null,
        lastReplyAt: Number.MAX_SAFE_INTEGER,
      },
    };
    render(
      <ChannelTimeline
        {...base}
        locale="ru"
        page={page(root)}
        collapsedThreads
        onOpenThread={vi.fn()}
      />,
    );
    const button = screen.getByRole("button", {
      name: `Открыть тред, ${expected}`,
    });
    expect(button.textContent).toBe(expected);
    expect(button.querySelector("time, .timeline-participants")).toBeNull();
  },
);

test("offers no thread action on an outgoing row even after it acquires a server ID", () => {
  const outgoing = {
    sequence: 1,
    pendingId: "local",
    channelId: "general",
    rootId: null,
    message: "Pending",
    createdAt: 1,
    previousLogin: false,
    confirmedPostId: "server",
    state: { kind: "delivered" as const, postId: "server", actions: {} },
    files: [],
    attempt: 1,
    refusal: null,
  };
  const props = {
    ...base,
    page: null,
    onOpenThread: vi.fn(),
    collapsedThreads: true,
  };
  const { rerender } = render(
    <ChannelTimeline
      {...props}
      messages={[
        {
          id: outgoing.pendingId,
          outgoing,
          message: outgoing.message,
          createAt: 1,
          editAt: 0,
          isPinned: false,
          userId: "ada",
        },
      ]}
    />,
  );
  expect(screen.queryByRole("button")).toBeNull();
  const confirmed = { ...post("server", 1), localId: outgoing.pendingId };
  rerender(<ChannelTimeline {...props} messages={[confirmed]} />);
  fireEvent.click(screen.getByRole("button", { name: "Open thread" }));
  expect(props.onOpenThread).toHaveBeenCalledWith(confirmed);
});

test("restores the channel reader when a compact thread hides the feed across updates", () => {
  const rows = page(post("second", 2), post("first", 1));
  const feed = (hidden: boolean, data: LocalChannelWindow) => (
    <div hidden={hidden}>
      <ChannelTimeline {...base} page={data} />
    </div>
  );
  const { rerender } = render(feed(false, rows));
  const pane = screen.getByRole("region");
  const hidden = () => Boolean(pane.closest("[hidden]"));
  let top = 240;
  Object.defineProperties(pane, {
    clientHeight: { get: () => (hidden() ? 0 : 200) },
    scrollHeight: { get: () => (hidden() ? 0 : 800) },
    scrollTop: {
      get: () => (hidden() ? 0 : top),
      set: (value: number) => {
        top = value;
      },
    },
  });
  rerender(feed(true, rows));
  const updated = page(post("third", 3), ...rows.posts);
  rerender(feed(true, updated));
  rerender(feed(false, updated));
  expect(pane.scrollTop).toBe(240);
});

test("tight Markdown list items keep inline text beside their nested list; loose items keep paragraphs", () => {
  const message =
    "1. Mobile\n   - Light\n   - Dark\n2. Desktop\n\n---\n\n- First paragraph\n\n  Second paragraph\n";
  const { container } = render(
    <ChannelTimeline
      {...base}
      page={page({ ...post("layout", 1000), message })}
    />,
  );
  const body = container.querySelector(".published-post");
  if (!body) throw Error("Missing published post");
  expect(body.querySelector("ol > li")?.firstChild?.textContent).toBe("Mobile");
  expect(body.querySelector("ol > li")?.firstElementChild?.tagName).toBe("UL");
  expect(
    [...body.querySelectorAll(".post-loose-list > li > p")].map(
      (el) => el.textContent,
    ),
  ).toEqual(["First paragraph", "Second paragraph"]);
});

function Reader({ children }: { children: ReactNode }) {
  return (
    <PublishedReaderWindow value={{ limit: 3, open: vi.fn() }}>
      {children}
    </PublishedReaderWindow>
  );
}

test("reads the published body with native headings, labeled tasks, lists and code; raw text stays inert", () => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const message = [
    "# Notes",
    "## Release",
    "### Read",
    "#### Four",
    "##### Five",
    "###### Six",
    "",
    "> **Bold** *soft* ~~old~~ `inline`",
    "> > Nested",
    "",
    "3. Third",
    "   - [x] Test light theme",
    "   - [ ] Check dark theme",
    "",
    "---",
    "",
    "Line  ",
    "next",
    "",
    "~~~ts",
    "  const mark = '&amp;';",
    "~~~",
    "",
    "Read [docs](https://example.test/docs) ![](https://example.test/image)",
    "",
    "<small>HTML</small>",
    "",
    "| a | b |",
    "| - | - |",
    "| c | d |",
  ].join("\n");
  const saved = Object.freeze({
    ...post("formatted", 6),
    message,
    messageSource: "Original Markdown for editing",
  });
  const data = page(saved);
  const { container, rerender } = render(
    <ChannelTimeline {...base} page={data} />,
    { wrapper: Reader },
  );
  const row = screen.getByRole("article");
  for (let level = 1; level <= 6; level++)
    expect(within(row).getByRole("heading", { level })).toBeTruthy();
  expect(row.querySelector("blockquote blockquote")?.textContent).toBe(
    "Nested",
  );
  expect(row.querySelector("ol")?.start).toBe(3);
  for (const [index, input] of within(row)
    .getAllByRole<HTMLInputElement>("checkbox")
    .entries()) {
    expect(input.disabled).toBe(true);
    expect(input.checked).toBe(index === 0);
  }
  expect(
    within(row).getByRole("checkbox", { name: "Test light theme" }),
  ).toBeTruthy();
  expect(within(row).getByRole("separator")).toBeTruthy();
  expect(row.querySelector("strong:not(header strong)")?.textContent).toBe(
    "Bold",
  );
  expect(row.querySelector("del")?.textContent).toBe("old");
  expect(row.querySelector("em")?.textContent).toBe("soft");
  expect([...row.querySelectorAll("code")].map((n) => n.textContent)).toEqual([
    "inline",
    "  const mark = '&amp;';",
  ]);
  expect(row.querySelector("br")).toBeTruthy();
  expect(row.textContent).toContain("Read docs Image");
  expect(row.textContent).toContain("<small>HTML</small>");
  const table = within(row).getByRole("table");
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent),
  ).toEqual(["a", "b"]);
  expect(
    within(table)
      .getAllByRole("cell")
      .map((cell) => cell.textContent),
  ).toEqual(["c", "d"]);
  expect(row.textContent).not.toContain("Original Markdown for editing");
  expect(row.querySelector("a,img,small,iframe")).toBeNull();
  expect(container.querySelector(".published-post [tabindex]")).toBeNull();
  rerender(<ChannelTimeline {...base} page={data} locale="ru" />);
  expect(row.textContent).toContain("Read docs Изображение");
  expect(saved.messageSource).toBe("Original Markdown for editing");
});

test("parses 60 mounted canonical bodies once and only reparses the changed message", () => {
  const parse = vi.spyOn(markdownDocument, "publishedPostDocument");
  const history = Array.from({ length: 60 }, (_, i) => ({
    ...post("post-" + i, 100 + i),
    message: i === 19 ? "| A |\n| - |\n| Visible table |" : `**Body ${i}**`,
  }));
  const { rerender } = render(
    <ChannelTimeline {...base} page={page(...history)} />,
    { wrapper: Reader },
  );
  expect(parse).toHaveBeenCalledTimes(60);
  parse.mockClear();
  rerender(
    <ChannelTimeline
      {...base}
      page={page(...history.map((p) => ({ ...p })))}
      author={() => ({ name: "Known author" })}
      locale="ru"
    />,
  );
  expect(parse).not.toHaveBeenCalled();
  const edited = history.map((p, i) =>
    i === 20 ? { ...p, message: "_Changed_" } : p,
  );
  rerender(<ChannelTimeline {...base} page={page(...edited)} />);
  expect(parse).toHaveBeenCalledExactlyOnceWith(
    { message: "_Changed_" },
    "channels",
    false,
  );
  expect(screen.getByText("Changed").tagName).toBe("EM");
  expect(screen.getByRole("cell", { name: "Visible table" })).toBeTruthy();
});

test.each([
  ["older", "activate"],
  ["newer", "activate"],
  ["older", "page"],
  ["newer", "page"],
] as const)(
  "keeps the %s request focus after %s through a failure and moves it to the nearest result",
  (direction, input) => {
    const first = post("loaded-first", 100);
    const last = post("loaded-last", 200);
    const adjacent =
      direction === "older" ? post("adjacent", 50) : post("adjacent", 250);
    const edge = direction === "older" ? first : last;
    const initial = {
      ...page(last, first),
      [direction]: { kind: "more" as const, postId: edge.id },
    };
    const read = vi.fn();
    const view = render(
      <ChannelTimeline {...base} page={initial} onReadEdge={read} />,
    );
    Object.defineProperty(screen.getByRole("region"), "clientHeight", {
      value: 400,
    });

    const action = screen.getByRole("button", {
      name:
        direction === "older" ? "Show earlier messages" : "Show later messages",
    });
    action.focus();
    if (input === "page")
      fireEvent.keyDown(action, {
        key: direction === "older" ? "PageUp" : "PageDown",
      });
    else fireEvent.click(action, { detail: 0 });
    const firstCall =
      input === "page" ? [direction, edge.id, "scroll"] : [direction, edge.id];
    expect(read).toHaveBeenLastCalledWith(...firstCall);
    const loading = (
      <ChannelTimeline
        {...base}
        page={initial}
        edgeReads={{ [direction]: { postId: edge.id, status: "loading" } }}
        onReadEdge={read}
      />
    );
    view.rerender(loading);
    expect(document.activeElement?.getAttribute("data-channel-edge")).toBe(
      direction,
    );
    expect(
      screen.getByRole("status").closest(".page-edge--history[data-loading]"),
    ).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe("Loading messages…");

    view.rerender(
      <ChannelTimeline
        {...base}
        page={initial}
        edgeReads={{
          [direction]: { postId: edge.id, status: "error", reason: "server" },
        }}
        onReadEdge={read}
      />,
    );
    const retry = screen.getByRole("button", { name: /Try again$/ });
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry, { detail: 0 });
    expect(read.mock.calls).toEqual([firstCall, [direction, edge.id]]);
    view.rerender(loading);
    view.rerender(
      <ChannelTimeline
        {...base}
        page={
          direction === "older"
            ? page(last, first, adjacent)
            : page(adjacent, last, first)
        }
        onReadEdge={read}
      />,
    );
    expect(document.activeElement?.getAttribute("data-post-id")).toBe(
      adjacent.id,
    );
  },
);

test("a deferred edge returns keyboard navigation to the post still being read", () => {
  const reading = post("reading", 120),
    first = post("first", 100);
  const history = {
    ...page(reading, first),
    older: { kind: "more" as const, postId: first.id },
  };
  const load = vi.fn();
  const timeline = (current: LocalChannelWindow, busy = false) => (
    <ChannelTimeline
      {...base}
      page={current}
      onReadEdge={load}
      edgeReads={busy ? { older: { status: "loading", postId: first.id } } : {}}
    />
  );
  const view = render(timeline(history));
  const pane = screen.getByRole("region");
  Object.defineProperty(pane, "clientHeight", { value: 200 });
  const edge = screen.getByRole("button", { name: "Show earlier messages" });
  edge.focus();
  fireEvent.keyDown(edge, { key: "Home" });
  view.rerender(timeline(history, true));
  expect(document.activeElement?.getAttribute("data-channel-edge")).toBe(
    "older",
  );
  pane.getBoundingClientRect = () => new DOMRect(0, 0, 100, 200);
  const row = screen.getByText("reading").closest("article");
  if (!row) throw Error("Missing reading row");
  row.getBoundingClientRect = () => new DOMRect(0, 20, 100, 100);
  view.rerender(timeline(history));
  view.rerender(timeline({ ...history }));
  expect(document.activeElement).toBe(row);
});

test.each(["viewport only", "card reflow at the same scroll offset"] as const)(
  "preserves the visible article across the compact window breakpoint (%s)",
  (change) => {
    vi.stubGlobal("innerWidth", 680);
    vi.stubGlobal("CSS", { escape: (id: string) => id });
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        unobserve(element: Element) {
          observers.delete(element);
        }
        disconnect() {}
      },
    );
    const size = new DOMRect(0, 0, 800, 200);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      size,
    );
    const earlier = post("earlier", 100);
    const reading = post("reading", 200);
    render(<ChannelTimeline {...base} page={page(reading, earlier)} />);
    const pane = screen.getByRole("region", { name: "Channel messages" });
    const taller = () => window.innerWidth > 740;
    const cardReflow = change !== "viewport only";
    let placeholder = cardReflow ? 180 : 0;
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { get: () => (taller() ? 1200 : 1000) },
    });
    const bounds = (height: number, top: number) =>
      new DOMRect(0, top - pane.scrollTop, 800, height);
    const rows = within(pane).getAllByRole("article");
    Object.defineProperty(rows[0], "getBoundingClientRect", {
      value: () => bounds((taller() ? 340 : 140) + placeholder, 50),
    });
    Object.defineProperty(rows[1], "getBoundingClientRect", {
      value: () => bounds(240, (taller() ? 400 : 200) + placeholder),
    });
    pane.scrollTop = cardReflow ? 316 : 203;
    fireEvent.scroll(pane);

    const resize = (target: Element) =>
      observers.get(target)?.(
        [
          {
            target,
            contentRect: size,
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
          },
        ],
        {} as ResizeObserver,
      );
    if (cardReflow) {
      placeholder = 0;
      resize(rows[0]);
      expect(pane.scrollTop).toBe(316);
    }
    const offset = rows[1].getBoundingClientRect().top;
    vi.stubGlobal("innerWidth", 1496);
    resize(document.documentElement);
    expect(rows[1].getBoundingClientRect().top).toBe(offset);

    vi.stubGlobal("innerWidth", 680);
    resize(document.documentElement);
    expect(rows[1].getBoundingClientRect().top).toBe(offset);
  },
);

// At 1100px Android folds cards above 396px and post bodies above 604px.
// Keep the 360px title fixture open and only fold the 340px card at 410px.
test("keeps the title of the second card in place while the first card reflows", () => {
  vi.stubGlobal("innerHeight", 1100);
  vi.stubGlobal("innerWidth", 680);
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  let resize!: ResizeObserverCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        if (element === document.documentElement) resize = this.callback;
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const size = new DOMRect(0, 0, 680, 200);
  let scroll = 0;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.tagName === "ARTICLE")
        return new DOMRect(0, 100 - scroll, 680, 600);
      const card = this.closest("[data-published-card]");
      if (!card) return size;
      const upperHeight = window.innerWidth > 740 ? 300 : 360;
      if (card.getAttribute("data-published-card") === "0")
        return new DOMRect(0, 110 - scroll, 680, upperHeight);
      const top = 470 + upperHeight - 360 - scroll;
      return this === card
        ? new DOMRect(0, top, 680, 180)
        : new DOMRect(0, top + 4, 680, 20);
    },
  );
  const view = render(
    <ChannelTimeline
      {...base}
      page={page({
        ...post("reading", 100),
        cards: [
          { title: "First card", text: "A wrapping report", fields: [] },
          { title: "Second card", text: "Summary", fields: [] },
        ],
      })}
    />,
  );
  const pane = within(view.container).getByRole("region", {
    name: "Channel messages",
  });
  const title = within(pane).getByRole("heading", { name: "Second card" });
  scroll = 477;
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
    scrollTop: {
      get: () => scroll,
      set: (value: number) => {
        scroll = value;
      },
    },
  });
  fireEvent.scroll(pane);
  for (const width of [1496, 680]) {
    vi.stubGlobal("innerWidth", width);
    resize(
      [
        {
          target: document.documentElement,
          contentRect: size,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      {} as ResizeObserver,
    );
    expect(title.getBoundingClientRect().top).toBe(-3);
  }
  expect(pane.scrollTop).toBe(477);
});

test.each([
  "following",
  "reading below an integration card",
  "scrolled away",
  "expanded the last post",
] as const)(
  "late row layout preserves the reader's position when %s",
  (reader) => {
    vi.stubGlobal("innerHeight", 1100);
    vi.stubGlobal("innerWidth", 680);
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(element: Element) {
          observers.set(element, this.callback);
        }
        unobserve(element: Element) {
          observers.delete(element);
        }
        disconnect() {}
      },
    );
    const size = new DOMRect(0, 0, 800, 200);
    const readingCard = reader === "reading below an integration card";
    let refold = false;
    let scroll = 800;
    if (readingCard) {
      const createRange = document.createRange.bind(document);
      vi.spyOn(document, "createRange").mockImplementation(() => {
        const range = createRange();
        range.getClientRects = () =>
          [new DOMRect(0, 330, 100, 20)] as unknown as DOMRectList;
        return range;
      });
    }
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const row = this.closest<HTMLElement>("article[data-post-id]");
        if (this.matches(".published-card-body"))
          return new DOMRect(0, 0, 680, refold ? 410 : 340);
        if (this.matches(".post-body-disclosure-content"))
          return new DOMRect(
            0,
            0,
            680,
            row?.dataset.postId === "last" || (!readingCard && refold)
              ? 900
              : 600,
          );
        if (this === row)
          return row.dataset.postId === "earlier"
            ? new DOMRect(0, -900, 680, 720)
            : new DOMRect(
                0,
                800 +
                  (document.querySelector(
                    '[data-post-id="earlier"] [data-folded]',
                  )
                    ? 10
                    : 0) -
                  scroll,
                680,
                900,
              );
        return size;
      },
    );
    render(
      <ChannelTimeline
        {...base}
        page={page(post("last", 100), {
          ...post("earlier", 50),
          ...(readingCard && {
            cards: [{ title: "Integration", text: "Content", fields: [] }],
          }),
        })}
      />,
    );
    const pane = screen.getByRole("region", { name: "Channel messages" });
    const [earlier, last] = within(pane).getAllByRole("article");
    let contentHeight = 1000;
    let scrollWrites = 0;
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { get: () => contentHeight },
      scrollTop: {
        get: () => scroll,
        set: (value: number) => {
          scrollWrites++;
          scroll = Math.min(value, contentHeight - 200);
        },
      },
    });
    fireEvent.scroll(pane);
    const resize = (target: Element) =>
      observers.get(target)?.(
        [{ target, contentRect: size }] as ResizeObserverEntry[],
        {} as ResizeObserver,
      );

    vi.stubGlobal("innerWidth", 1496);
    contentHeight = 800;
    scroll = 600;
    resize(document.documentElement);
    expect(pane.scrollTop).toBe(600);

    vi.stubGlobal("innerWidth", 680);
    contentHeight = 980;
    resize(document.documentElement);
    expect(pane.scrollTop).toBe(780);

    // The resize has already fitted the pane. A body can change its folded state
    // in the following commit, before the row ResizeObserver notification.
    if (reader === "scrolled away" || readingCard) scroll = 700;
    if (readingCard) {
      expect(earlier.querySelector("[data-folded]")).toBeNull();
      fireEvent.scroll(pane);
    }
    contentHeight = 1000;
    if (reader === "expanded the last post") {
      const action = within(last).getByRole("button", {
        name: "Show full message",
      });
      fireEvent.click(action);
      expect(action.getAttribute("aria-expanded")).toBe("true");
      expect(document.activeElement).toBe(action);
    } else {
      const body = earlier.querySelector(
        readingCard ? ".published-card-body" : ".post-body-disclosure-content",
      );
      if (!body) throw Error("The earlier message body is missing");
      refold = true;
      act(() => resize(body));
      expect(body.parentElement?.hasAttribute("data-folded")).toBe(true);
      if (reader === "following") fireEvent.scroll(pane);
    }
    resize(last);
    expect(pane.scrollTop).toBe(
      reader === "following"
        ? 800
        : readingCard
          ? 710
          : reader === "scrolled away"
            ? 700
            : 780,
    );
    const afterLayout = scrollWrites;
    resize(last);
    expect(scrollWrites).toBe(afterLayout);
  },
);

test("scrolling across a visible interior gap pages online and keeps offline history readable", () => {
  const history = {
    ...page(post("upper", 20), post("lower", 10)),
    older: { kind: "more" as const, postId: "before" },
    gapsBefore: ["upper"],
  };
  const load = vi.fn();
  const view = (offline: boolean, status?: "loading" | "error") => (
    <ChannelTimeline
      {...base}
      offline={offline}
      page={history}
      onReadEdge={load}
      edgeReads={
        status ? { upper: { postId: "upper", status, reason: "server" } } : {}
      }
    />
  );
  const { rerender } = render(view(true));
  const pane = screen.getByRole("region", { name: "Channel messages" });
  const gap = pane.querySelector<HTMLElement>(".timeline-gap");
  if (!gap) throw Error("Missing gap");
  const caption = within(gap).getByRole("status");
  expect(caption.textContent).toBe(
    "History between these messages hasn’t loaded yet.",
  );
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 500, 200),
  );
  vi.spyOn(gap, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 80, 500, 25),
  );
  setTimelineScrollTop(pane, 450);
  fireEvent.scroll(pane);
  pane.scrollTop = 420;
  fireEvent.scroll(pane);
  expect(load).not.toHaveBeenCalled();
  rerender(view(false));
  setTimelineScrollTop(pane, 410);
  fireEvent.scroll(pane);
  expect(load).not.toHaveBeenCalled();
  pane.focus();
  pane.scrollTop = 390;
  fireEvent.scroll(pane);
  expect(load).toHaveBeenCalledExactlyOnceWith("older", "upper", "scroll");
  rerender(view(false, "loading"));
  expect(within(gap).getByRole("status")).toBe(caption);
  rerender(view(false, "error"));
  expect(within(gap).getByRole("status")).toBe(caption);
  expect(caption.textContent).toContain("the server didn’t return the page");
  expect(
    within(gap).getByRole("button", {
      name: caption.textContent + " Try again",
    }),
  ).toBeTruthy();
  expect(document.activeElement).toBe(pane);
});
test.each([false, true])(
  "keyboard retry keeps the failed gap reachable and respects a focus change (%s)",
  (moveFocus) => {
    const history = {
      ...page(post("upper", 30), post("lower", 10)),
      gapsBefore: ["upper"],
    };
    const load = vi.fn();
    const timeline = (loading: boolean) => (
      <>
        <input aria-label="Draft" />
        <ChannelTimeline
          {...base}
          page={history}
          onReadEdge={load}
          edgeReads={{
            upper: loading
              ? { postId: "upper", status: "loading" }
              : { postId: "upper", status: "error", reason: "server" },
          }}
        />
      </>
    );
    const { rerender } = render(timeline(false));
    const pane = screen.getByRole("region");
    Object.defineProperty(pane, "clientHeight", { value: 200 });
    const retry = screen.getByRole("button", { name: /Try again$/ });
    retry.focus();
    fireEvent.click(retry, { detail: 0 });
    expect(load).toHaveBeenCalledExactlyOnceWith("older", "upper");
    rerender(timeline(true));
    const draft = screen.getByRole("textbox", { name: "Draft" });
    if (moveFocus) draft.focus();
    rerender(timeline(false));
    const returned = screen.getByRole("button", { name: /Try again$/ });
    expect(document.activeElement).toBe(moveFocus ? draft : returned);
    if (!moveFocus) {
      fireEvent.click(returned, { detail: 0 });
      expect(load).toHaveBeenCalledTimes(2);
    }
  },
);

test.each(["middle", "older", "newer"] as const)(
  "the %s Retry keeps focus while a different gap loads",
  (failed) => {
    const history = {
      ...page(post("upper", 30), post("middle", 20), post("bottom", 10)),
      gapsBefore: failed === "middle" ? ["middle", "upper"] : ["upper"],
      ...(failed !== "middle" && {
        [failed]: { kind: "more" as const, postId: failed },
      }),
    };
    const load = vi.fn();
    const timeline = (busy: boolean) => (
      <ChannelTimeline
        {...base}
        page={history}
        onReadEdge={load}
        edgeReads={{
          [failed]: { postId: failed, status: "error", reason: "server" },
          ...(busy && {
            upper: { postId: "upper", status: "loading" as const },
          }),
        }}
      />
    );
    const { container, rerender } = render(timeline(false));
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 1000 },
    });
    vi.spyOn(pane, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 500, 200),
    );
    for (const gap of container.querySelectorAll("[data-history-gap]"))
      vi.spyOn(gap, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, 80, 500, 25),
      );
    const retry = screen.getByRole("button", { name: /Try again$/ });
    retry.focus();
    fireEvent.keyDown(retry, { key: "PageDown" });
    pane.scrollTop = 150;
    fireEvent.scroll(pane);
    expect(load).toHaveBeenCalledExactlyOnceWith("older", "upper", "scroll");
    rerender(timeline(true));
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(load).toHaveBeenCalledTimes(1);
    rerender(timeline(false));
    expect(document.activeElement).toBe(retry);
    fireEvent.click(retry);
    expect(load).toHaveBeenLastCalledWith(
      failed === "newer" ? "newer" : "older",
      failed,
    );
  },
);
test("user scrolling requests the approaching edge and leaves a failed edge for manual retry", () => {
  const history = page(post("first", 10), post("last", 20));
  history.older = { kind: "more", postId: "before" };
  history.newer = { kind: "more", postId: "after" };
  const load = vi.fn();
  const view = (offline = false, failed = false) => (
    <ChannelTimeline
      {...base}
      page={history}
      offline={offline}
      onReadEdge={load}
      edgeReads={
        failed
          ? { older: { status: "error", reason: "server", postId: "before" } }
          : {}
      }
    />
  );
  const { rerender } = render(view());
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
  });
  const scroll = (y: number) => {
    pane.scrollTop = y;
    fireEvent.scroll(pane);
  };
  setTimelineScrollTop(pane, 400);
  fireEvent.scroll(pane);
  setTimelineScrollTop(pane, 10);
  fireEvent.scroll(pane);
  expect(load).not.toHaveBeenCalled();
  scroll(350);
  fireEvent.wheel(pane, { deltaY: -300 });
  scroll(60);
  scroll(20);
  expect(load.mock.calls).toEqual([["older", "before", "scroll"]]);
  fireEvent.touchStart(pane, { touches: [{ clientX: 40, clientY: 100 }] });
  fireEvent.touchMove(pane, { touches: [{ clientX: 40, clientY: 45 }] });
  scroll(780);
  expect(load.mock.calls).toEqual([
    ["older", "before", "scroll"],
    ["newer", "after", "scroll"],
  ]);
  rerender(view(true));
  fireEvent.wheel(pane, { deltaY: -120 });
  scroll(10);
  expect(load.mock.calls.at(-1)).toEqual(["older", "before", "scroll"]);
  rerender(view(false, true));
  scroll(350);
  fireEvent.keyDown(pane, { key: "PageUp" });
  scroll(10);
  expect(load).toHaveBeenCalledTimes(3);
});

test.each(["track click", "diagonal wheel"])(
  "actual channel movement after a %s reads the adjacent page",
  (gesture) => {
    const history = page(post("first", 10));
    history.older = { kind: "more", postId: "first" };
    const load = vi.fn();
    render(<ChannelTimeline {...base} page={history} onReadEdge={load} />);
    const pane = screen.getByRole("region");
    Object.defineProperties(pane, {
      scrollHeight: { value: 1000 },
      clientHeight: { value: 300 },
    });
    setTimelineScrollTop(pane, 320);
    fireEvent.scroll(pane);
    if (gesture === "track click") {
      fireEvent.pointerDown(pane, { pointerType: "mouse", button: 0 });
      fireEvent.pointerUp(pane, { pointerType: "mouse", button: 0 });
    } else fireEvent.wheel(pane, { deltaX: 450, deltaY: -400 });
    expect(load).not.toHaveBeenCalled();
    pane.scrollTop = 0;
    fireEvent.scroll(pane);
    expect(load.mock.calls).toEqual([["older", "first", "scroll"]]);
  },
);

test.each(["viewport grows", "message shrinks"] as const)(
  "a clamped offset only pages on the next gesture when the %s",
  checkClampedOffset,
);
function checkClampedOffset(change: "viewport grows" | "message shrinks") {
  let resize!: ResizeObserverCallback;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        resize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const history = page(post("first", 10));
  history.older = { kind: "more", postId: "first" };
  history.newer = { kind: "more", postId: "last" };
  const load = vi.fn();
  render(<ChannelTimeline {...base} page={history} onReadEdge={load} />);
  const pane = screen.getByRole("region");
  const frame = pane.parentElement;
  const row = pane.querySelector("article");
  if (!frame || !row) throw Error("Missing mounted timeline");
  let offset = 0;
  let contentHeight = 720;
  Object.defineProperties(pane, {
    clientHeight: { get: () => Number.parseInt(pane.style.height) || 250 },
    scrollHeight: { get: () => contentHeight },
    scrollTop: {
      get: () =>
        Math.min(offset, Math.max(0, contentHeight - pane.clientHeight)),
      set: (value: number) => {
        offset = value;
      },
    },
  });
  vi.spyOn(pane, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 390, pane.clientHeight),
  );
  vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 390, 36),
  );
  const resized = (target: Element, height: number) =>
    resize(
      [
        {
          target,
          contentRect: new DOMRect(0, 0, 390, height),
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: [],
        },
      ],
      {} as ResizeObserver,
    );
  resized(frame, 250);
  setTimelineScrollTop(pane, 470);
  fireEvent.scroll(pane);
  for (const end of [90, 0]) {
    if (change === "viewport grows") resized(frame, contentHeight - end);
    else {
      contentHeight = pane.clientHeight + end;
      resized(row, 36);
    }
    fireEvent.scroll(pane);
    expect(load).not.toHaveBeenCalled();
  }
  expect(pane.scrollTop).toBe(0);
  fireEvent.wheel(pane, { deltaY: -72 });
  expect(load.mock.calls).toEqual([["older", "first", "scroll"]]);
}

test("an outward gesture loads a short window without a scroll event", () => {
  const history = page(post("only", 10));
  history.older = { kind: "more", postId: "before" };
  history.newer = { kind: "more", postId: "after" };
  const load = vi.fn();
  render(<ChannelTimeline {...base} page={history} onReadEdge={load} />);
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 250 },
    scrollHeight: { value: 250 },
  });
  fireEvent.wheel(pane, { deltaY: -60, ctrlKey: true });
  fireEvent.touchStart(pane, { touches: [{ clientX: 20, clientY: 100 }] });
  fireEvent.touchMove(pane, { touches: [{ clientX: 90, clientY: 97 }] });
  expect(load).not.toHaveBeenCalled();
  fireEvent.touchMove(pane, { touches: [{ clientX: 90, clientY: 200 }] });
  expect(load).not.toHaveBeenCalled();
  fireEvent.wheel(pane, { deltaY: -60 });
  fireEvent.touchStart(pane, { touches: [{ clientX: 20, clientY: 100 }] });
  fireEvent.touchMove(pane, { touches: [{ clientX: 20, clientY: 40 }] });
  fireEvent.touchMove(pane, { touches: [{ clientX: 20, clientY: 65 }] });
  fireEvent.keyDown(pane, { key: "PageUp" });
  expect(load.mock.calls).toEqual([
    ["older", "before", "scroll"],
    ["newer", "after", "scroll"],
    ["older", "before", "scroll"],
    ["older", "before", "scroll"],
  ]);
});

test.each(["released pointer", "pending wheel"])(
  "a permalink jump cannot reuse a %s to paginate",
  (source) => {
    const history = page(post("first", 10), post("last", 20));
    history.older = { kind: "more", postId: "before" };
    history.newer = { kind: "more", postId: "after" };
    const load = vi.fn();
    const view = (address?: { requestId: number; anchorId: string }) => (
      <ChannelTimeline
        {...base}
        page={history}
        address={address}
        onReadEdge={load}
      />
    );
    const { rerender } = render(view());
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 1000 },
    });
    setTimelineScrollTop(pane, 800);
    fireEvent.scroll(pane);
    if (source === "released pointer") {
      fireEvent.pointerDown(pane, { pointerType: "mouse", button: 0 });
      fireEvent.pointerUp(pane, { pointerType: "mouse", button: 0 });
    } else fireEvent.wheel(pane, { deltaY: -120 });
    rerender(view({ requestId: 1, anchorId: "first" }));
    expect(document.activeElement).toBe(
      screen.getByText("first").closest("article"),
    );
    // The browser delivers the scroll from the permalink placement after focus.
    fireEvent.scroll(pane);
    expect(load).not.toHaveBeenCalled();
  },
);

test("scroll keys on message links and buttons page the channel without activating controls", () => {
  const history = page({
    ...post("first", 10),
    message: "Read [docs](https://example.test/docs)",
  });
  history.older = { kind: "more", postId: "before" };
  history.newer = { kind: "more", postId: "after" };
  const load = vi.fn();
  render(
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
    >
      <ChannelTimeline {...base} page={history} onReadEdge={load} />
    </PublishedLinkNavigation>,
  );
  const link = screen.getByRole("link", { name: "docs" });
  link.focus();
  fireEvent.keyDown(link, { key: "PageDown" });
  const button = screen.getByRole("button", { name: "Show earlier messages" });
  button.focus();
  fireEvent.keyDown(button, { key: " " });
  fireEvent.keyDown(button, { key: "Enter" });
  fireEvent.keyDown(button, { key: "Home" });
  expect(load.mock.calls).toEqual([
    ["newer", "after", "scroll"],
    ["older", "before", "scroll"],
  ]);
});

test.each([
  { offset: 60, height: 300, tap: false, continued: false },
  { offset: 180, height: 400, tap: false, continued: false },
  { offset: 180, height: 400, tap: true, continued: false },
  { offset: 180, height: 400, tap: true, continued: true },
])(
  "a scrollbar drag sampled by frame resize at $offset pages older rows at height $height (tap $tap, continued $continued)",
  async ({ offset, height, tap, continued }) => {
    const observers = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe(node: Element) {
          observers.set(node, this.callback);
        }
        unobserve(node: Element) {
          observers.delete(node);
        }
        disconnect() {}
      },
    );
    const read = vi.fn();
    const load = vi.fn(
      (signal: AbortSignal) =>
        new Promise<null>((resolve) =>
          signal.addEventListener("abort", () => resolve(null)),
        ),
    );
    const history = page(post("saved", 1));
    history.older = { kind: "more", postId: "previous" };
    history.newer = { kind: "more", postId: "latest" };
    render(
      <ChannelTimeline
        {...base}
        page={history}
        onReadEdge={read}
        onLoadLatest={load}
      />,
    );
    const pane = screen.getByRole("region", { name: "Channel messages" });
    const frame = pane.parentElement;
    if (!frame) throw Error("missing timeline frame");
    Object.defineProperties(pane, {
      clientHeight: { get: () => Number.parseFloat(pane.style.height) || 300 },
      scrollHeight: { value: 1000 },
    });
    setTimelineScrollTop(pane, 300);
    fireEvent.click(
      screen.getByRole("button", { name: "Jump to latest message" }),
    );
    pane.scrollTop = offset;
    // A tap must not consume the movement that still needs to trigger paging.
    const stayed = tap ? trackTimelineReader(pane) : undefined;
    if (stayed) {
      expect(stayed()).toBe(true);
      // The editor can correct the offset before the frame or scroll handler.
      setTimelineScrollTop(pane, 195);
      setTimelineScrollTop(pane, 190);
      if (continued) {
        // The drag continues upward after the editor wrote a smaller offset.
        setTimelineScrollTop(pane, 100);
        pane.scrollTop = 170;
      }
    }
    const resize = observers.get(frame);
    if (!resize) throw Error("missing frame observer");
    act(() =>
      resize(
        [
          {
            target: frame,
            borderBoxSize: [],
            contentBoxSize: [],
            devicePixelContentBoxSize: [],
            contentRect: new DOMRect(0, 0, 500, height),
          },
        ],
        {} as ResizeObserver,
      ),
    );
    fireEvent.scroll(pane);
    await act(async () => undefined);
    expect(load.mock.calls[0][0].aborted).toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith("older", "previous", "scroll");
    if (stayed) expect(stayed()).toBe(!continued);
  },
);

test("a scrollbar drag continues through a live post edit", () => {
  const before = post("before", 10),
    after = post("after", 20);
  const view = (message: string) => {
    const history = page(after, { ...before, message });
    history.older = { kind: "more", postId: before.id };
    history.newer = { kind: "more", postId: after.id };
    return <ChannelTimeline {...base} page={history} onReadEdge={load} />;
  };
  const load = vi.fn();
  const { rerender } = render(view("Before"));
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1800 },
  });
  setTimelineScrollTop(pane, 700);
  fireEvent.scroll(pane);
  fireEvent.pointerDown(pane, { pointerType: "mouse", button: 0 });
  pane.scrollTop = 650;
  fireEvent.scroll(pane);
  rerender(view("After edit"));
  fireEvent.scroll(pane);
  expect(load).not.toHaveBeenCalled();
  pane.scrollTop = 0;
  fireEvent.scroll(pane);
  expect(load.mock.calls).toEqual([["older", before.id, "scroll"]]);
  fireEvent.pointerUp(pane, { pointerType: "mouse", button: 0 });
});

test("a dialog rendered into the document cannot drive its channel's history", () => {
  const history = page(post("first", 10));
  history.older = { kind: "more", postId: "first" };
  const load = vi.fn();
  render(
    <ChannelTimeline
      {...base}
      page={history}
      onReadEdge={load}
      localNotice={createPortal(
        <dialog open aria-label="Message actions">
          <button type="button">Action</button>
        </dialog>,
        document.body,
      )}
    />,
  );
  const button = screen.getByRole("button", { name: "Action" });
  const message = screen.getByText("first");
  fireEvent.touchStart(message, { touches: [{ clientX: 10, clientY: 20 }] });
  // A held touch keeps its original DOM target after the sheet receives focus.
  button.focus();
  fireEvent.touchMove(message, { touches: [{ clientX: 10, clientY: 85 }] });
  fireEvent.wheel(button, { deltaY: -80 });
  fireEvent.touchStart(button, { touches: [{ clientX: 10, clientY: 20 }] });
  fireEvent.touchMove(button, { touches: [{ clientX: 10, clientY: 140 }] });
  fireEvent.keyDown(button, { key: "PageUp" });
  expect(load).not.toHaveBeenCalled();
});

test("paging from the opposite edge keeps a channel keyboard target while loading", () => {
  const history = page(post("only", 10));
  history.older = { kind: "more", postId: "before" };
  history.newer = { kind: "more", postId: "after" };
  const load = vi.fn();
  const view = (busy: boolean) => (
    <ChannelTimeline
      {...base}
      page={history}
      onReadEdge={load}
      edgeReads={busy ? { newer: { status: "loading", postId: "after" } } : {}}
    />
  );
  const { rerender } = render(view(false));
  const pane = screen.getByRole("region");
  Object.defineProperty(pane, "clientHeight", { value: 400 });
  const earlier = screen.getByRole("button", { name: "Show earlier messages" });
  earlier.focus();
  fireEvent.keyDown(earlier, { key: "End" });
  expect(load.mock.calls).toEqual([["newer", "after", "scroll"]]);
  rerender(view(true));
  expect(document.activeElement).toBe(earlier);
  expect(earlier.getAttribute("aria-disabled")).toBe("true");
  rerender(view(false));
  fireEvent.keyDown(earlier, { key: "Home" });
  expect(load.mock.calls.at(-1)).toEqual(["older", "before", "scroll"]);
});

test("a held scrollbar can page again after the first page restores its position", () => {
  const load = vi.fn();
  const view = (older: string) => (
    <ChannelTimeline
      {...base}
      onReadEdge={load}
      page={{
        ...page(post("last", 50), post(older, 10)),
        older: { kind: "more", postId: older },
        newer: { kind: "more", postId: "last" },
      }}
    />
  );
  const { rerender } = render(view("first"));
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1200 },
  });
  setTimelineScrollTop(pane, 500);
  fireEvent.scroll(pane);
  fireEvent.pointerDown(pane, { pointerType: "mouse", button: 0 });
  pane.scrollTop = 80;
  fireEvent.scroll(pane);
  expect(load.mock.calls).toEqual([["older", "first", "scroll"]]);
  fireEvent(pane, new Event("scrollend"));
  rerender(view("previous"));
  fireEvent.scroll(pane);
  expect(load).toHaveBeenCalledTimes(1);
  pane.scrollTop = 0;
  fireEvent.scroll(pane);
  expect(load.mock.calls).toEqual([
    ["older", "first", "scroll"],
    ["older", "previous", "scroll"],
  ]);
  fireEvent.pointerUp(document.body, { pointerType: "mouse", button: 0 });
  rerender(view("oldest"));
  pane.scrollTop = 60;
  fireEvent.scroll(pane);
  expect(load).toHaveBeenCalledTimes(2);
});

test("scrolling an inline editor or horizontally scrolling code keeps the channel at its edge", () => {
  const history = page(post("first", 10));
  history.older = { kind: "more", postId: "first" };
  const load = vi.fn();
  render(
    <ChannelTimeline
      {...base}
      page={history}
      onReadEdge={load}
      localNotice={
        <>
          <textarea aria-label="Edit" style={{ overflowY: "auto" }} />
          <pre>Wide code</pre>
        </>
      }
    />,
  );
  const editor = screen.getByRole("textbox", { name: "Edit" });
  Object.defineProperties(editor, {
    clientHeight: { value: 90 },
    scrollHeight: { value: 500 },
  });
  editor.scrollTop = 230;
  fireEvent.wheel(editor, { deltaY: -80 });
  fireEvent.touchStart(editor, { touches: [{ clientX: 10, clientY: 20 }] });
  fireEvent.touchMove(editor, { touches: [{ clientX: 10, clientY: 80 }] });
  const code = screen.getByText("Wide code");
  fireEvent.touchStart(code, { touches: [{ clientX: 160, clientY: 40 }] });
  fireEvent.touchMove(code, { touches: [{ clientX: 80, clientY: 42 }] });
  code.scrollLeft = 80;
  fireEvent.scroll(code);
  fireEvent.touchMove(code, { touches: [{ clientX: 75, clientY: 190 }] });
  fireEvent.wheel(code, {
    deltaY: -80,
    shiftKey: true,
  });
  expect(load).not.toHaveBeenCalled();
  editor.scrollTop = 0;
  fireEvent.wheel(editor, { deltaY: -80 });
  expect(load.mock.calls).toEqual([["older", "first", "scroll"]]);
});

test("moving focus after horizontal scrolling does not read channel history", async () => {
  const history = page(post("first", 10));
  history.older = { kind: "more", postId: "first" };
  const load = vi.fn();
  render(
    <ChannelTimeline
      {...base}
      page={history}
      onReadEdge={load}
      localNotice={<pre>Wide code</pre>}
    />,
  );
  const pane = screen.getByRole("region");
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1000 },
  });
  pane.focus();
  setTimelineScrollTop(pane, 300);
  fireEvent.scroll(pane);
  fireEvent.wheel(screen.getByText("Wide code"), {
    deltaY: -100,
    shiftKey: true,
  });
  screen.getByRole("button", { name: "Show earlier messages" }).focus();
  pane.scrollTop = 0;
  await Promise.resolve(); // Native focus scroll is applied before scroll delivery.
  fireEvent.scroll(pane);
  expect(load).not.toHaveBeenCalled();
});

test.each(["trimmed", "retained", "left"] as const)(
  "a newer history page preserves keyboard navigation when the focused post is %s",
  (where) => {
    const load = vi.fn();
    const view = (start: number, end: number) => {
      const rows = Array.from({ length: end - start + 1 }, (_, i) => ({
        ...post(String(end - i), end - i),
        message: `[docs ${end - i}](https://example.test/docs)`,
      }));
      const history = page(...rows);
      history.newer = { kind: "more", postId: String(end) };
      return (
        <>
          <button type="button">Elsewhere</button>
          <PublishedLinkNavigation
            value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
          >
            <ChannelTimeline {...base} page={history} onReadEdge={load} />
          </PublishedLinkNavigation>
        </>
      );
    };
    const { rerender } = render(view(1, 40));
    const pane = screen.getByRole("region");
    Object.defineProperties(pane, {
      clientHeight: { value: 300 },
      scrollHeight: { value: 1000 },
    });
    const link = screen.getByRole("link", {
      name: where === "retained" ? "docs 35" : "docs 5",
    });
    link.focus();
    fireEvent.keyDown(link, { key: "End" });
    // A previous native animation can finish while this End key is in flight.
    pane.dispatchEvent(new Event("scrollend"));
    pane.scrollTop = 700;
    fireEvent.scroll(pane);
    expect(load.mock.calls).toEqual([["newer", "40", "scroll"]]);
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    if (where === "left") elsewhere.focus();
    rerender(view(20, 80));
    const active =
      where === "left" ? elsewhere : where === "trimmed" ? pane : link;
    expect(document.activeElement).toBe(active);
    pane.scrollTop = 700;
    fireEvent.keyDown(active, { key: "End" });
    expect(load.mock.calls.length).toBe(where === "left" ? 1 : 2);
  },
);

test("a held scrollbar can reverse after a failed page and leaves the failed edge for retry", () => {
  const history = page(post("last", 50), post("first", 10));
  history.older = { kind: "more", postId: "first" };
  history.newer = { kind: "more", postId: "last" };
  const load = vi.fn();
  const view = (
    edgeReads: NonNullable<Parameters<typeof ChannelTimeline>[0]["edgeReads"]>,
  ) => (
    <ChannelTimeline
      {...base}
      page={history}
      edgeReads={edgeReads}
      onReadEdge={load}
    />
  );
  const { rerender } = render(view({}));
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    clientHeight: { value: 200 },
    scrollHeight: { value: 1100 },
  });
  pane.scrollTop = 400;
  fireEvent.scroll(pane);
  fireEvent.pointerDown(pane, { pointerType: "mouse", button: 0 });
  pane.scrollTop = 80;
  fireEvent.scroll(pane);
  rerender(view({ older: { status: "loading", postId: "first" } }));
  rerender(
    view({ older: { status: "error", reason: "server", postId: "first" } }),
  );
  pane.scrollTop = 0;
  fireEvent.scroll(pane);
  pane.scrollTop = 900;
  fireEvent.scroll(pane);
  fireEvent.pointerUp(document.body, { pointerType: "mouse", button: 0 });
  expect(load.mock.calls).toEqual([
    ["older", "first", "scroll"],
    ["newer", "last", "scroll"],
  ]);
});

test.each([
  { place: "saved end", canPage: false, canJump: false },
  { place: "before a saved gap", canPage: false, canJump: true },
  { place: "inside a saved block", canPage: true, canJump: true },
])(
  "offline scrolling at $place follows only adjacent rows",
  ({ canPage, canJump }) => {
    const history = page(post("saved", 2), post("first", 1));
    history.newer = { kind: "more", postId: "later" };
    const read = vi.fn();
    const load = vi.fn();
    render(
      <ChannelTimeline
        {...base}
        page={history}
        offline
        savedNewer={canJump}
        savedNewerEdge={canPage}
        onReadEdge={read}
        onLoadLatest={load}
      />,
    );
    expect(
      Boolean(screen.queryByRole("button", { name: "Show later messages" })),
    ).toBe(canPage);
    expect(
      Boolean(
        screen.queryByRole("button", { name: "Jump to last saved message" }),
      ),
    ).toBe(canJump);
    const pane = screen.getByRole("region", { name: "Channel messages" });
    fireEvent.wheel(pane, { deltaY: 72 });
    expect(read.mock.calls).toEqual(
      canPage ? [["newer", "later", "scroll"]] : [],
    );
  },
);

test("a reply permalink at the channel end still opens the bounded latest page", async () => {
  const posts = Array.from({ length: 61 }, (_, i) =>
    post(String(61 - i), 61 - i),
  );
  const load = vi.fn(async () => posts[0].id);
  render(
    <ChannelTimeline
      {...base}
      page={page(...posts)}
      address={{ requestId: 1, anchorId: posts[30].id, threadContext: true }}
      onLoadLatest={load}
    />,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 800 },
    clientHeight: { value: 300 },
  });
  setTimelineScrollTop(pane, 50);
  fireEvent.scroll(pane);
  await act(async () =>
    fireEvent.click(
      screen.getByRole("button", { name: "Jump to latest message" }),
    ),
  );
  expect(load).toHaveBeenCalledOnce();
});
test("the neutral jump focuses the latest row and hides at the end", () => {
  const load = vi.fn<(signal: AbortSignal) => Promise<string | null>>();
  render(
    <ChannelTimeline
      {...base}
      page={page(post("latest", 2), post("older", 1))}
      onLoadLatest={load}
    />,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 800 },
    clientHeight: { value: 300 },
  });
  setTimelineScrollTop(pane, 50);
  fireEvent.scroll(pane);
  const jump = screen.getByRole("button", { name: "Jump to latest message" });
  jump.focus();
  fireEvent.click(jump);
  expect(document.activeElement).toBe(
    screen.getByText("latest").closest("article"),
  );
  expect(
    screen.queryByRole("button", { name: "Jump to latest message" }),
  ).toBeNull();
  expect(load).not.toHaveBeenCalled();
});

test.each(["cancel", "success", "failure"] as const)(
  "a pending jump can %s without losing the reading controls",
  async (outcome) => {
    let finish!: (id: string | null) => void;
    const load = vi.fn(
      (_signal: AbortSignal) =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    const fail = vi.fn();
    const partial = {
      ...page(post("older", 1)),
      newer: { kind: "more" as const, postId: "latest" },
    };
    const show = (value: LocalChannelWindow) => (
      <ChannelTimeline
        {...base}
        page={value}
        onLoadLatest={load}
        onLatestError={fail}
      />
    );
    const view = render(show(partial));
    const pane = screen.getByRole("region", { name: "Channel messages" });
    Object.defineProperties(pane, {
      scrollHeight: { value: 800 },
      clientHeight: { value: 300 },
    });
    setTimelineScrollTop(pane, 50);
    const jump = screen.getByRole("button", { name: "Jump to latest message" });
    jump.focus();
    fireEvent.click(jump);
    expect(jump.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(jump);
    expect(load).toHaveBeenCalledOnce();
    if (outcome === "cancel") {
      fireEvent.wheel(pane, { deltaY: 72 });
      expect(load.mock.calls[0][0].aborted).toBe(true);
    } else if (outcome === "success") {
      view.rerender(show(page(post("latest", 2), post("older", 1))));
    }
    await act(async () => finish(outcome === "failure" ? null : "latest"));
    if (outcome === "success") {
      expect(document.activeElement).toBe(
        screen.getByText("latest").closest("article"),
      );
      expect(
        screen.queryByRole("button", { name: "Jump to latest message" }),
      ).toBeNull();
    } else {
      expect(jump.getAttribute("aria-busy")).toBeNull();
      expect(document.activeElement).toBe(jump);
      expect(pane.scrollTop).toBe(50);
    }
    expect(fail).toHaveBeenCalledTimes(outcome === "failure" ? 1 : 0);
  },
);

test.each([
  ["newer", "Show later messages", "latest"],
  ["older", "Show earlier messages", "previous"],
] as const)(
  "opening a %s page cancels the pending latest jump",
  async (direction, name, postId) => {
    let finish!: (id: string | null) => void;
    const load = vi.fn(
      (_signal: AbortSignal) =>
        new Promise<string | null>((resolve) => {
          finish = resolve;
        }),
    );
    const read = vi.fn();
    const fail = vi.fn();
    const history = page(post("saved", 1));
    history.older = { kind: "more", postId: "previous" };
    history.newer = { kind: "more", postId: "latest" };
    render(
      <ChannelTimeline
        {...base}
        page={history}
        onReadEdge={read}
        onLoadLatest={load}
        onLatestError={fail}
      />,
    );
    const jump = screen.getByRole("button", { name: "Jump to latest message" });
    fireEvent.click(jump);
    fireEvent.click(screen.getByRole("button", { name }));
    expect(load.mock.calls[0][0].aborted).toBe(true);
    expect(read).toHaveBeenCalledExactlyOnceWith(direction, postId);
    await act(async () => finish(null));
    expect(jump.getAttribute("aria-busy")).toBeNull();
    expect(fail).not.toHaveBeenCalled();
  },
);

test("focusing the jump arrow with the keyboard reveals and dismisses its shared tooltip", () => {
  const closeTooltips = observeTextTooltips(window);
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  try {
    const partial = {
      ...page(post("older", 1)),
      newer: { kind: "more" as const, postId: "latest" },
    };
    render(<ChannelTimeline {...base} page={partial} onLoadLatest={vi.fn()} />);
    const button = screen.getByRole("button", {
      name: "Jump to latest message",
    });
    const bounds = new DOMRect(100, 160, 34, 34);
    vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(
      400,
    );
    vi.spyOn(button, "getBoundingClientRect").mockReturnValue(bounds);
    vi.spyOn(button, "getClientRects").mockReturnValue(
      Object.assign([bounds], {
        item: (i: number) => (i === 0 ? bounds : null),
      }),
    );
    button.focus();
    const tip = document.querySelector<HTMLElement>(".text-tooltip");
    expect(tip?.hidden).toBe(false);
    expect(tip?.textContent).toBe("Jump to latest message");
    fireEvent.keyDown(button, { key: "Escape" });
    expect(tip?.hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  } finally {
    closeTooltips();
    document.documentElement.removeAttribute("data-keyboard-navigation");
  }
});

test("focuses the visible system event group when it contains the newest row", () => {
  const group = [channelJoin("second", 2), channelJoin("first", 1)];
  render(
    <ChannelTimeline {...base} page={page(...group)} onLoadLatest={vi.fn()} />,
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  Object.defineProperties(pane, {
    scrollHeight: { value: 800 },
    clientHeight: { value: 300 },
  });
  setTimelineScrollTop(pane, 50);
  fireEvent.scroll(pane);
  const event = screen.getByRole("article", { name: "System event" });
  expect(event.querySelector('[data-post-id="second"]')).toBeTruthy();
  const button = screen.getByRole("button", { name: "Jump to latest message" });
  button.focus();
  fireEvent.click(button);
  expect(document.activeElement).toBe(event);
});

test.each(["older", "newer"] as const)(
  "a prepared %s page can land early, but a reversal or a miss cannot publish it",
  async (side) => {
    const history = page(post("last", 20), post("first", 10));
    history[side] = { kind: "more", postId: "cursor" };
    const read = vi.fn();
    const apply = vi.fn();
    const prepare = vi.fn<() => Promise<typeof apply | undefined>>();
    render(
      <ChannelTimeline
        {...base}
        page={history}
        onReadEdge={read}
        onPrepareEdge={prepare}
      />,
    );
    const pane = screen.getByRole("region");
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 2200 },
    });
    const top = (distance: number) =>
      side === "older" ? distance : 2000 - distance;
    function move(distance: number) {
      pane.scrollTop = top(distance);
      fireEvent.scroll(pane);
    }
    setTimelineScrollTop(pane, top(1500));
    fireEvent.scroll(pane);
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockResolvedValueOnce(apply);
    move(1300);
    expect(prepare).toHaveBeenCalledExactlyOnceWith(side, "cursor");
    prepare.mockResolvedValueOnce(undefined);
    await act(async () => move(750));
    expect(apply).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    let complete!: (ready: typeof apply) => void;
    prepare.mockReturnValueOnce(
      new Promise<typeof apply>((resolve) => {
        complete = resolve;
      }),
    );
    move(670);
    move(720);
    await act(async () => complete(apply));
    expect(apply).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    prepare.mockResolvedValueOnce(apply);
    await act(async () => move(610));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(read).not.toHaveBeenCalled();
  },
);

test.each(["older", "newer"] as const)(
  "the %s server page starts three screens ahead and stays idle after an anchor correction",
  (side) => {
    const history = page(post("last", 20), post("first", 10));
    history[side] = { kind: "more", postId: "cursor" };
    const read = vi.fn();
    const view = render(
      <ChannelTimeline {...base} page={history} onReadEdge={read} />,
    );
    const pane = screen.getByRole("region");
    Object.defineProperties(pane, {
      clientHeight: { value: 200 },
      scrollHeight: { value: 2200 },
    });
    const top = (distance: number) =>
      side === "older" ? distance : 2000 - distance;
    setTimelineScrollTop(pane, top(1000));
    pane.scrollTop = top(601);
    fireEvent.scroll(pane);
    expect(read).not.toHaveBeenCalled();
    pane.scrollTop = top(600);
    fireEvent.scroll(pane);
    expect(read).toHaveBeenCalledExactlyOnceWith(side, "cursor", "scroll");
    view.rerender(
      <ChannelTimeline
        {...base}
        page={{ ...history, [side]: { kind: "more", postId: "next" } }}
        onReadEdge={read}
      />,
    );
    setTimelineScrollTop(pane, top(180));
    fireEvent.scroll(pane);
    expect(read).toHaveBeenCalledTimes(1);
  },
);
