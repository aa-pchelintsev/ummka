import { act, cleanup, fireEvent, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { accountPresence } from "../mattermost/account-presence.ts";
import { channelEventDetails } from "../mattermost/channel-event-details.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { TimelinePost } from "./TimelinePost.tsx";
import {
  timelinePostPresentation,
  timelinePostRevision,
} from "./use-own-published-post.ts";

const reply: LocalPost = {
  id: "r".repeat(26),
  channelId: "releases",
  rootId: "root",
  userId: "vera",
  createAt: Date.UTC(2026, 10, 19, 0, 0, 20),
  updateAt: Date.UTC(2026, 10, 19, 0, 0, 20),
  editAt: 0,
  hashtags: "",
  isPinned: false,
  type: "",
  message: "Checked the log.",
  messageSource: null,
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("only shows confirmed human author presence and keeps it through a temporary error", async () => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        queueMicrotask(() =>
          this.callback(
            [{ target, intersectionRatio: 1 } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      unobserve() {}
    },
  );
  const peer = "s".repeat(26);
  const userId = "f".repeat(26);
  const fetchApi = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json([
        {
          user_id: peer,
          status: "online",
          manual: false,
          last_activity_at: 0,
          dnd_end_time: 0,
        },
      ]),
    )
    .mockResolvedValueOnce(Response.json({}, { status: 500 }))
    .mockResolvedValueOnce(Response.json([]));
  const presence = accountPresence(new Configuration({ fetchApi }), userId);
  const workspace = {
    online: true,
    userId,
    connection: { presence },
    policy: { server: { value: { userStatusesEnabled: true } } },
  } as TeamWorkspace;
  const time = new Intl.DateTimeFormat("en", { timeZone: "UTC" });
  const view = (fromWebhook?: boolean) => (
    <ProfileCardSettings.Provider value={{ workspace }}>
      <TimelinePost
        post={{ ...reply, userId: peer, fromWebhook }}
        author={() => ({
          name: "Vera",
          profile: { id: peer, lastPictureUpdate: null },
        })}
        inThread
        locale="en"
        time={time}
        titleDate={time}
      />
    </ProfileCardSettings.Provider>
  );
  presence.setActive(true);
  const ui = render(view());
  const badge = () =>
    ui.container
      .querySelector(".timeline-avatar")
      ?.getAttribute("data-presence");
  try {
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(badge()).toBeNull();
    expect(fetchApi).not.toHaveBeenCalled();
    ui.rerender(view(true));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(badge()).toBeNull();
    expect(fetchApi).not.toHaveBeenCalled();
    ui.rerender(view(false));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetchApi).toHaveBeenCalledTimes(1);
    expect(badge()).toBe("online");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchApi).toHaveBeenCalledTimes(2);
    expect(badge()).toBe("online");
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetchApi).toHaveBeenCalledTimes(3);
    expect(badge()).toBeNull();
  } finally {
    ui.unmount();
    presence.close();
  }
});

test("team and channel events show the right names in both thread languages", () => {
  const time = new Intl.DateTimeFormat("ru");
  const userId = "v".repeat(26);
  const member = "e".repeat(26);
  const profiles = new Map([
    [userId, { name: "Vera" }],
    [member, { name: "Egor" }],
  ]);
  const view = (type: string, locale: "ru" | "en", enabled = true) => (
    <TimelinePost
      post={{
        ...reply,
        rootId: null,
        userId,
        type,
        channelEvent: channelEventDetails(type, userId, {
          username: "oldvera",
          addedUserId: member,
          addedUsername: "oldego",
          enabled,
          convertedByUserId: userId,
          gmMembersDuringConversionIDs: [userId, member],
        }),
      }}
      author={(id) => profiles.get(id)}
      inThread
      locale={locale}
      time={time}
      titleDate={time}
    />
  );
  const ui = render(view("system_join_team", "ru"));
  const text = () =>
    ui.container.querySelector(".system-event__text")?.textContent;
  for (const [type, ru, en] of [
    ["system_join_team", "@Vera теперь в команде.", "@Vera joined the team."],
    ["system_leave_team", "Выход из команды · @Vera", "@Vera left the team."],
    [
      "system_add_to_team",
      "Теперь в команде @Egor · Инициатор @Vera",
      "@Vera added @Egor to the team.",
    ],
    [
      "system_remove_from_team",
      "Исключение из команды · @Vera",
      "@Vera was removed from the team.",
    ],
    [
      "system_channel_deleted",
      "Канал в архиве · @Vera",
      "Channel archived · @Vera",
    ],
    [
      "system_channel_restored",
      "Канал восстановлен · @Vera",
      "Channel restored · @Vera",
    ],
    [
      "system_convert_channel",
      "Канал стал закрытым · @Vera",
      "Channel made private · @Vera",
    ],
    [
      "system_autotranslation",
      "Автоперевод включён · @Vera",
      "Auto-translation enabled · @Vera",
    ],
    [
      "system_gm_to_channel",
      "Групповой чат стал закрытым каналом · Инициатор @Vera · Участники @Egor",
      "@Vera created this private channel from a group chat with @Egor.",
    ],
  ]) {
    ui.rerender(view(type, "ru"));
    expect(text()).toContain(ru);
    ui.rerender(view(type, "en"));
    expect(text()).toContain(en);
    expect(ui.container.querySelectorAll("time")).toHaveLength(1);
  }
  ui.rerender(view("system_autotranslation", "ru", false));
  expect(text()).toContain("Автоперевод выключен · @Vera");
  profiles.delete(member);
  ui.rerender(view("system_gm_to_channel", "ru"));
  expect(text()).toContain("Участники участник");
  expect(text()).not.toContain(member);
});

test("thread channel changes keep linked values, literal names and empty sides distinct", () => {
  const time = new Intl.DateTimeFormat("ru");
  const view = (type: string, before: string, after: string) => (
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.example.org", open: vi.fn() }}
    >
      <TimelinePost
        post={{
          ...reply,
          id: type,
          type,
          rootId: null,
          channelEvent: { kind: "change", actorName: "vera", before, after },
        }}
        author={() => ({ name: "Вера Ледовая" })}
        inThread
        locale="ru"
        time={time}
        titleDate={time}
      />
    </PublishedLinkNavigation>
  );
  const url = "[Релизы](https://example.org)";
  const ui = render(view("system_header_change", "", url));
  const text = () =>
    ui.container.querySelector(".system-event__text")?.textContent;
  expect(text()).toContain("Заголовок добавлен · @Вера Ледовая");
  fireEvent.click(ui.getByRole("button", { name: "Заголовок добавлен" }));
  expect(ui.queryByText("Было")).toBeNull();
  expect(ui.getByRole("region", { name: "Стало" }).textContent).toBe(
    "СталоРелизы",
  );
  expect(ui.getByRole("link", { name: "Релизы" })).toBeTruthy();
  ui.rerender(view("system_purpose_change", "Сборки", ""));
  expect(text()).toContain("Описание удалено · @Вера Ледовая");
  expect(ui.queryByText("Было")).toBeNull();
  fireEvent.click(ui.getByRole("button", { name: "Описание удалено" }));
  expect(ui.getByRole("region", { name: "Было" }).textContent).toBe(
    "БылоСборки",
  );
  expect(ui.queryByText("Стало")).toBeNull();
  ui.rerender(view("system_header_change", "Сборки", url));
  expect(text()).toContain("Заголовок: «Сборки» → «Релизы» · @Вера Ледовая");
  expect(ui.getByRole("link", { name: "Релизы" })).toBeTruthy();
  ui.rerender(view("system_displayname_change", "Сборки", url));
  expect(text()).toContain(
    `Название канала: «Сборки» → «${url}» · @Вера Ледовая`,
  );
  expect(ui.queryByRole("link", { name: "Релизы" })).toBeNull();
});

test.each([false, true])(
  "opens a confirmed channel mention from a post (inThread=%s)",
  async (inThread) => {
    const post = {
      ...reply,
      rootId: inThread ? reply.rootId : null,
      message:
        "Напишите в ~Release-notes~. Остальное ~unknown, ~release-notes\\-archive, ~~release-notes~~, `~release-notes`, \\~release-notes и [~release-notes](https://example.test/guide). Ещё ~release\\-notes и ~release-notes:сегодня. Также ~~obsolete~~~release-notes.\n\n~~Review `a~~~release-notes` before merging~~",
    };
    const open = vi.fn();
    const serverUrl = "https://chat.example.test/workspace";
    const time = new Intl.DateTimeFormat("ru", { timeZone: "UTC" });
    const view = (row: LocalPost) => (
      <PublishedLinkNavigation.Provider value={{ serverUrl, open }}>
        <TimelinePost
          post={row}
          author={() => ({ name: "Vera" })}
          inThread={inThread}
          locale="ru"
          time={time}
          titleDate={time}
        />
      </PublishedLinkNavigation.Provider>
    );
    const ui = render(view(post));
    expect(ui.queryByRole("link", { name: "~Релизы" })).toBeNull();
    ui.rerender(
      view({
        ...post,
        channelMentions: {
          "release-notes": { displayName: "Релизы", teamName: "other-team" },
        },
      }),
    );
    const links = ui.getAllByRole("link", { name: "~Релизы" });
    const [link] = links;
    const href = `${serverUrl}/other-team/channels/release-notes`;
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      href,
      href,
      href,
      href,
    ]);
    expect(links[2].nextSibling?.textContent).toBe(":сегодня. Также ");
    expect(links[3].previousSibling).toBe(
      ui.getByText("obsolete", { selector: "del" }),
    );
    expect(link.nextSibling?.textContent).toBe(
      "~. Остальное ~unknown, ~release-notes-archive, ",
    );
    expect(ui.container.querySelector("del")?.textContent).toBe(
      "release-notes",
    );
    expect(
      ui.getByRole("link", { name: "~release-notes" }).getAttribute("href"),
    ).toBe("https://example.test/guide");
    expect(ui.container.querySelector("code")?.textContent).toBe(
      "~release-notes",
    );
    expect(
      ui.getByText("a~~~release-notes", { selector: "code" }).closest("del")
        ?.textContent,
    ).toBe("Review a~~~release-notes before merging");
    link.focus();
    await userEvent.keyboard("{Enter}");
    expect(open).toHaveBeenCalledExactlyOnceWith(href, link);
    ui.rerender(view({ ...post, channelMentions: {} }));
    expect(ui.queryByRole("link", { name: "~Релизы" })).toBeNull();
  },
);

test("an own edit keeps its presented body and uses the newer confirmed channel mentions", () => {
  const post = {
    ...reply,
    message: "Ask in ~general.",
    editAt: reply.updateAt,
  };
  const edit = {
    ...post,
    channelMentions: {
      general: { displayName: "General", teamName: "workspace" },
    },
    channelMentionsObservation: "19",
  };
  const stored = {
    ...post,
    editAt: 0,
    channelMentions: {},
    channelMentionsObservation: "21",
  };
  const own = {
    form: null,
    readings: new Map([[post.id, { kind: "post" as const, post: edit }]]),
  };
  const revision = timelinePostRevision(stored, own, "thread");
  const presented = timelinePostPresentation(
    stored,
    revision.body,
    Boolean(revision.edit),
  );
  expect(presented.editAt).toBe(edit.editAt);
  expect(presented).toHaveProperty("channelMentions", {});
  expect(presented).toHaveProperty("channelMentionsObservation", "21");
});

test("an unchanged post reuses its clock and tooltip while its permalink follows the server", () => {
  const clock = new Intl.DateTimeFormat("en", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
  const title = new Intl.DateTimeFormat("en", {
    dateStyle: "full",
    timeZone: "UTC",
  });
  const label = vi.fn(clock.format);
  const day = vi.fn(title.format);
  Object.defineProperty(clock, "format", { value: label });
  Object.defineProperty(title, "format", { value: day });
  const view = (serverUrl: string, createAt: number, time = clock) => (
    <PublishedLinkNavigation value={{ serverUrl, open: vi.fn() }}>
      <TimelinePost
        post={{ ...reply, createAt }}
        author={() => ({ name: "Vera" })}
        locale="en"
        time={time}
        titleDate={title}
      />
    </PublishedLinkNavigation>
  );
  const first = "https://first.example.test";
  const next = "https://second.example.test";
  const ui = render(view(first, reply.createAt));
  const link = () => ui.getByRole("link") as HTMLAnchorElement;
  expect(link().href).toBe(first + "/_redirect/pl/" + reply.id);
  ui.rerender(view(next, reply.createAt));
  expect(link().href).toBe(next + "/_redirect/pl/" + reply.id);
  expect(label).toHaveBeenCalledOnce();
  expect(day).toHaveBeenCalledOnce();
  const later = reply.createAt + 3600000;
  ui.rerender(view(next, later));
  expect(link().textContent).toBe("1:00 AM");
  const pacific = new Intl.DateTimeFormat("en", {
    hour: "numeric",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "America/Los_Angeles",
  });
  ui.rerender(view(next, later, pacific));
  expect(link().textContent).toBe("17:00");
  ui.rerender(view(next, Number.NaN));
  expect(ui.container.querySelector("time")).toBeNull();
});

test.each([
  ["en", "12:00 AM"],
  ["ru", "0:00"],
] as const)(
  "preserves the full %s timestamp in a continuation",
  (locale, label) => {
    const time = new Intl.DateTimeFormat(locale, {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });
    const titleDate = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      day: "numeric",
      month: "long",
      timeZone: "UTC",
    });
    const { getByRole } = render(
      <PublishedLinkNavigation.Provider
        value={{ serverUrl: "https://chat.example.test", open: vi.fn() }}
      >
        <TimelinePost
          post={reply}
          author={() => ({ name: "Vera" })}
          continuation
          inThread
          locale={locale}
          time={time}
          titleDate={titleDate}
        />
      </PublishedLinkNavigation.Provider>,
    );
    const link = getByRole("link", { name: label });
    const clock = link.closest(".timeline-continuation-time");
    if (!clock) throw Error("Missing the continuation timestamp");
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(false);
    fireEvent.focus(link);
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(true);
    fireEvent.blur(link);
    expect(clock.hasAttribute("data-timestamp-focused")).toBe(false);
    expect(clock.getAttribute("datetime")).toBe("2026-11-19T00:00:20.000Z");
    expect(clock.getAttribute("data-tooltip")).toBe(
      `${titleDate.format(reply.createAt)}, ${time.format(reply.createAt)}`,
    );
  },
);

test("the mounted author portrait follows name and custom avatar changes", () => {
  const time = new Intl.DateTimeFormat("en");
  const view = (name: string, avatar?: string) => (
    <TimelinePost
      post={reply}
      locale="en"
      time={time}
      author={() => ({ name, avatar })}
    />
  );
  const ui = render(view("Vera"));
  const portrait = () =>
    ui.container.querySelector(".timeline-avatar")?.textContent;
  expect(portrait()).toBe("V");
  ui.rerender(view("Ada"));
  expect(portrait()).toBe("A");
  ui.rerender(view("Ada", "custom"));
  expect(portrait()).toBe("custom");
  ui.rerender(view("Ada"));
  expect(portrait()).toBe("A");
});

test.each([false, true])(
  "uses the webhook identity only on its post (thread %s)",
  (inThread) => {
    const time = new Intl.DateTimeFormat("en", { timeZone: "UTC" });
    const view = (post: LocalPost, name = true, icon = true, owner = true) => (
      <ProfileCardSettings
        value={{
          workspace: {
            connection: {},
            policy: {
              server: {
                value: {
                  allowPostUsernameOverride: name,
                  allowPostIconOverride: icon,
                },
              },
            },
          } as TeamWorkspace,
        }}
      >
        <TimelinePost
          post={post}
          author={() => (owner ? { name: "Vera" } : undefined)}
          inThread={inThread}
          locale="en"
          time={time}
          titleDate={time}
        />
      </ProfileCardSettings>
    );
    const hook = {
      ...reply,
      type: "slack_attachment",
      fromWebhook: true,
      webhookAuthor: { username: "kustomize-controller" },
    };
    const ui = render(view(hook));
    const check = (name: string, accountIcon: boolean, bot = true) => {
      expect(ui.container.querySelector("header strong")?.textContent).toBe(
        name,
      );
      expect(ui.container.querySelectorAll(".timeline-bot")).toHaveLength(
        bot ? 1 : 0,
      );
      const avatar = ui.container.querySelector(".timeline-avatar");
      expect(avatar?.textContent).toBe(accountIcon ? "V" : "");
      expect(!!avatar?.querySelector("svg")).toBe(!accountIcon);
    };
    check("kustomize-controller", false);
    ui.rerender(view(hook, true, true, false));
    check("kustomize-controller", false);
    ui.rerender(view(hook, false, true));
    check("Vera", false);
    ui.rerender(view(hook, true, false));
    check("kustomize-controller", true);
    ui.rerender(
      view({
        ...hook,
        webhookAuthor: { ...hook.webhookAuthor, userIcon: "always" },
      }),
    );
    check("kustomize-controller", true);
    ui.rerender(
      view({
        ...hook,
        webhookAuthor: { ...hook.webhookAuthor, userIcon: "desktop" },
      }),
    );
    check("kustomize-controller", process.env.TAURI_ENV_PLATFORM !== "android");
    ui.rerender(view({ ...hook, webhookAuthor: undefined }));
    check("Vera", false);
    ui.rerender(view({ ...hook, fromWebhook: false }));
    check("Vera", true, false);
  },
);
