import { onBackButtonPress } from "@tauri-apps/api/app";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, onTestFinished, test, vi } from "vitest";
import {
  ChannelsApi,
  Configuration,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import { App } from "../App.tsx";
import {
  isAndroid,
  isMobile,
  usesCommandKey,
  usesMacOSOverlay,
} from "../build-platform.ts";
import { observeTextTooltips } from "../controls/text-tooltip.ts";
import { accountCategoryEdits } from "../mattermost/account-category-edits.ts";
import { createChannelMembershipChanges } from "../mattermost/channel-membership-changes.ts";
import { ChannelMembershipChanged } from "../mattermost/own-channel-membership.ts";
import "../empty-link-inbox.test-utils.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { sidebarPreferences } from "../mattermost/workspace-preferences.ts";
import { channelKindIconPaths } from "./channel-kind-icon-paths.ts";
import {
  design,
  fixture,
  home,
  other,
  reply,
  root,
  summer,
  user,
  winter,
} from "./navigation-app.test-utils.tsx";
import * as conversationRows from "./SidebarConversationRow.tsx";
import { workspaceFeedbackDuration } from "./WorkspaceFeedback.tsx";
import * as sidebar from "./WorkspaceSidebar.tsx";

vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async () => ({ unregister: vi.fn() })),
}));
vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  openAccountRestConnection: vi.fn(),
}));

const studio = "z".repeat(26);
type Category = TeamSidebar["data"]["categories"][number];
const category = (
  id: string,
  displayName: string,
  channelIds: string[] = [],
  kind: Category["kind"] = "custom",
): Category => ({
  id,
  kind,
  displayName,
  channelIds,
  sorting: kind === "direct_messages" ? "recent" : "manual",
  collapsed: false,
  muted: false,
});
// Desktop account leases copy the connection. Install method overrides before the first await.
function start({
  width = 1180,
  manage = false,
  partial = false,
  group = false,
  homeKind = "O" as "O" | "P",
  homeName = "Home",
  archivedHome = false,
  groupConstrained = false,
  unreadHome = false,
  separateUnreads = false,
  studioChannels = [home],
  extra: initialCategories = [] as Category[],
} = {}) {
  let resizeWorkspace: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (!node.classList.contains("workspace-window")) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        resizeWorkspace = this.callback;
        this.callback();
      }
      unobserve() {}
      disconnect() {}
    },
  );
  const { account, view } = fixture({
    group,
    homeKind,
    homeName,
    archivedHome,
    preferences: {
      ...sidebarPreferences(
        user,
        group
          ? [
              {
                userId: user,
                category: "group_channel_show",
                name: design,
                value: "true",
              },
            ]
          : [],
      ),
      separateUnreads,
    },
  });
  Object.assign(account, {
    recordChannelsRead: vi.fn(async (ids: string[]) => {
      if (ids.includes(home)) unreadHome = false;
      return {
        order: "1",
        times: Object.fromEntries(ids.map((id) => [id, 100])),
      };
    }),
  });
  const first = category(studio, "Studio", studioChannels);
  const remote = new Map<string, Category[]>([
    [winter, [...initialCategories, first]],
  ]);
  const local = new Map(remote);
  const snapshots = account.readTeamSidebar.getMockImplementation();
  const refresh = account.refreshTeamSidebar.getMockImplementation();
  let next = 0;
  account.readTeamSidebar.mockImplementation(async (team) => {
    const snapshot = await snapshots?.(team);
    if (!snapshot) return null;
    const custom = local.get(team) ?? [];
    const favorite = category(
      "favorites",
      "My favorites",
      team === winter ? [other] : [],
      "favorites",
    );
    const claimed = new Set(
      [...custom, favorite].flatMap((row) => row.channelIds),
    );
    return {
      ...snapshot,
      data: {
        ...snapshot.data,
        channels: snapshot.data.channels.map((channel) =>
          channel.id === home
            ? {
                ...channel,
                groupConstrained,
                ...(unreadHome && { mentionCount: 1, mentionCountRoot: 1 }),
              }
            : channel,
        ),
        categories: [
          favorite,
          ...custom,
          ...(group
            ? [
                category(
                  "direct_messages",
                  "Direct messages",
                  [design].filter((id) => !claimed.has(id)),
                  "direct_messages",
                ),
              ]
            : []),
          ...snapshot.data.categories.map((row) => ({
            ...row,
            channelIds: row.channelIds.filter(
              (id) => !claimed.has(id) && (!group || id !== design),
            ),
          })),
        ],
      },
    };
  });
  account.refreshTeamSidebar.mockImplementation(async (...args) => {
    local.set(args[0], remote.get(args[0]) ?? []);
    return refresh?.(...args);
  });
  account.createCustomCategory.mockImplementation(
    async (team, name, requested) => {
      const newId = String(++next).padStart(26, "x");
      const accepted = partial ? requested.slice(0, -1) : [...requested];
      remote.set(team, [
        category(newId, name, accepted),
        ...(remote.get(team) ?? []),
      ]);
      return { id: newId, channelIds: accepted };
    },
  );
  account.removeCustomCategory.mockImplementation(async (team, id) => {
    remote.set(team, remote.get(team)?.filter((row) => row.id !== id) ?? []);
  });
  if (manage) {
    account.readManagedChannelCategories.mockImplementation(async (teamId) => ({
      kind: "available",
      teamId,
      assignments: new Map([[home, "Owners"]]),
    }));
  }
  return {
    account,
    remote,
    local,
    view,
    resize(next: number) {
      act(() => {
        width = next;
        resizeWorkspace?.();
      });
    },
  };
}

function deferred() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, promise };
}
async function draft() {
  return screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Home…",
  });
}
const menu = async (name: string) => {
  const opener = await screen.findByRole("button", {
    name: `Actions for ${name}`,
  });
  fireEvent.click(opener);
  return within(screen.getByRole("dialog"));
};
async function switchTeam(from: string, to: string) {
  fireEvent.click(screen.getByRole("button", { name: `Team menu, ${from}` }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: to }),
  );
  await screen.findByRole("button", { name: `Team menu, ${to}` });
}
const editor = () =>
  within(screen.getByRole("dialog", { name: "New category" }));
const input = () =>
  editor().getByRole<HTMLInputElement>("textbox", { name: "Category name" });
const save = () => editor().getByRole("button", { name: "Create" });
const fill = (value: string) =>
  fireEvent.change(input(), { target: { value } });
const create = async (name: string) => {
  fireEvent.click(
    (await menu("Channels")).getByRole("button", { name: "New category" }),
  );
  fill(name);
};
const knownCategories = () =>
  within(
    screen.getByRole("region", {
      name: "Channel categories",
    }),
  )
    .getAllByRole("heading", { level: 2 })
    .map((item) => item.textContent);
function onlineChange(online: boolean) {
  act(() => window.dispatchEvent(new Event(online ? "online" : "offline")));
}

test("validates UTF-16, preserves a refused name, and waits for the signed catalog without changing the channel", async () => {
  const { account } = start();
  const existing = await draft();
  fireEvent.change(existing, { target: { value: "Locally unsent text" } });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  feed.scrollTop = 137;
  account.refreshTeamSidebar.mockClear();

  await create(`${"a".repeat(21)}🌌`);
  expect(document.activeElement).toBe(input());
  expect(editor().getByText("23 of 22 — 1 over")).toBeTruthy();
  fireEvent.click(save());
  expect(editor().getByRole("alert").textContent).toContain("Remove 1");
  expect(account.createCustomCategory).not.toHaveBeenCalled();

  const name = `${"a".repeat(20)}🌌`;
  fill(name);
  expect(editor().getByText("22 of 22")).toBeTruthy();
  account.createCustomCategory.mockRejectedValueOnce(
    new ResponseError(new Response(null, { status: 403 })),
  );
  fireEvent.click(save());
  await editor().findByText("The server declined the request. Try again.");
  expect(input().value).toBe(name);
  expect(document.activeElement).toBe(save());
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();

  const write = deferred();
  const readback = deferred();
  const originalWrite = account.createCustomCategory.getMockImplementation();
  const originalRead = account.refreshTeamSidebar.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await write.promise;
    return originalWrite?.(...args) as ReturnType<
      NonNullable<typeof originalWrite>
    >;
  });
  account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
    await readback.promise;
    return originalRead?.(...args);
  });
  fireEvent.click(save());
  const pending = editor().getByRole("button", { name: "Creating…" });
  expect(pending.getAttribute("aria-disabled")).toBe("true");
  expect(input().readOnly).toBe(true);
  fireEvent.click(pending);
  fireEvent(
    screen.getByRole("dialog"),
    new Event("cancel", { cancelable: true }),
  );
  expect(editor().getByRole("button", { name: "Creating…" })).toBe(pending);
  expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
  await act(async () => write.release());
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { name })).toBeNull();
  await act(async () => readback.release());
  const heading = await screen.findByRole("heading", { name });
  expect(knownCategories().slice(0, 3)).toEqual(["Favorites", name, "Studio"]);
  expect(document.activeElement).toBe(heading);
  expect(await draft()).toBe(existing);
  expect(existing.value).toBe("Locally unsent text");
  expect(feed.scrollTop).toBe(137);
});

test("switching channels keeps unrelated sidebar rows mounted without rendering them", async () => {
  const renderRow = vi.spyOn(conversationRows, "SidebarConversationRow");
  onTestFinished(() => renderRow.mockRestore());
  start();
  await draft();
  const third = screen.getByRole("button", { name: "Third channel" });
  renderRow.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "Design" }));
  await screen.findByRole("textbox", { name: "Message #Design…" });
  expect(screen.getByRole("button", { name: "Third channel" })).toBe(third);
  const rendered = renderRow.mock.calls.map(([props]) => props.row.title);
  expect(rendered).toContain("Design");
  expect(rendered).not.toContain("Third channel");
});

test("only the open sidebar menu prepares its favorite command", async () => {
  const Sidebar = sidebar.WorkspaceSidebar;
  const prepared = new Set<string>();
  const render = vi
    .spyOn(sidebar, "WorkspaceSidebar")
    .mockImplementation((props) => (
      <Sidebar
        {...props}
        favorite={{
          ...props.favorite,
          action(id, kind, archived) {
            prepared.add(id);
            return props.favorite.action(id, kind, archived);
          },
        }}
      />
    ));
  onTestFinished(() => render.mockRestore());
  start();
  await draft();
  expect(
    screen.getByRole("button", { name: "Actions for Design" }),
  ).toBeTruthy();
  expect(prepared.size).toBe(0);
  const actions = await menu("Design");
  expect([...prepared]).toEqual([design]);
  prepared.clear();
  fireEvent.click(actions.getByRole("button", { name: "Move to…" }));
  const move = () => within(screen.getByRole("dialog", { name: "Move to…" }));
  fireEvent.click(move().getByRole("button", { name: "New category" }));
  expect(input()).toBe(document.activeElement);
  expect(prepared.size).toBe(0);
  fireEvent.click(editor().getByRole("button", { name: "Cancel" }));
  expect(move().getByRole("button", { name: "New category" })).toBe(
    document.activeElement,
  );
  expect(prepared.size).toBe(0);
});

test("unchanged sidebar rows skip selection renders and still use the latest selection", async () => {
  const renderRow = vi.spyOn(conversationRows, "SidebarConversationRow");
  onTestFinished(() => renderRow.mockRestore());
  start();
  await draft();
  const homeRow = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const designRow = screen.getByRole("button", { name: "Design" });
  const third = within(
    screen.getByRole("region", { name: "Favorites" }),
  ).getByRole("button", { name: "Third channel" });
  const toggle = { key: "Enter", ctrlKey: true, metaKey: true };
  renderRow.mockClear();
  fireEvent.keyDown(designRow, toggle);
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(renderRow.mock.calls.map(([props]) => props.row.title)).not.toContain(
    "Third channel",
  );
  fireEvent.keyDown(third, toggle);
  expect(third.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(
    screen.getByText("Selected: 3 — Third channel, Home, Design."),
  ).toBeTruthy();
  fireEvent.keyDown(designRow, toggle);
  expect(screen.getByText("Selected: 2 — Third channel, Home.")).toBeTruthy();
  expect(designRow.hasAttribute("aria-pressed")).toBe(false);
});

test("selected channels are sent in panel order, and only the accepted selection leaves its section", async () => {
  const { account } = start({ partial: true });
  await draft();
  const homeRow = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const designRow = screen.getByRole("button", { name: "Design" });
  fireEvent.keyDown(designRow, { key: "Enter", ctrlKey: true, metaKey: true });
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(designRow.hasAttribute("aria-current")).toBe(false);
  const actions = await menu("Design");
  expect(actions.getByText("Selected: 2", { exact: true })).toBeTruthy();
  fireEvent.click(actions.getByRole("button", { name: "Move to…" }));
  fireEvent.click(
    within(screen.getByRole("dialog", { name: "Move to…" })).getByRole(
      "button",
      { name: "New category" },
    ),
  );
  fill("Release");
  fireEvent.click(save());
  const category = await screen.findByRole("region", { name: "Release" });
  expect(account.createCustomCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    "Release",
    [home, design],
    expect.any(AbortSignal),
  );
  expect(
    within(category)
      .getByRole("button", { name: "Home" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(within(category).queryByRole("button", { name: "Design" })).toBeNull();
  expect(designRow.getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByText(/left “Design” in place/)).toBeTruthy();
});

test("a managed channel in a selection disables moving the entire selection", async () => {
  const { account } = start({ manage: true });
  await draft();
  await waitFor(() =>
    expect(
      screen.getByRole("button", {
        name: "Channels in managed categories cannot be added to favorites",
      }),
    ).toBeTruthy(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Design" }), {
    ctrlKey: true,
    metaKey: true,
  });
  const actions = await menu("Design");
  const move = actions.getByRole("button", { name: /Move to/ });
  expect(move.getAttribute("aria-disabled")).toBe("true");
  expect(move.textContent).toContain(
    "Channels in managed categories cannot be moved.",
  );
  fireEvent.click(move);
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(account.createCustomCategory).not.toHaveBeenCalled();
});

test("a successful delete waits for confirmed membership and leaves the same draft and a neighboring heading", async () => {
  const { account } = start();
  const existing = await draft();
  const readback = deferred();
  const originalRead = account.refreshTeamSidebar.getMockImplementation();
  account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
    await readback.promise;
    return originalRead?.(...args);
  });
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  const deletion = within(
    screen.getByRole("dialog", { name: "Delete category “Studio”?" }),
  );
  expect(
    deletion
      .getByText(/“Home” will stay open with its draft/)
      .closest("[data-confirmation]"),
  ).toBeTruthy();
  expect(document.activeElement).toBe(
    deletion.getByRole("button", { name: "Cancel" }),
  );
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenLastCalledWith(
      winter,
      expect.any(AbortSignal),
    ),
  );
  expect(deletion.getByRole("button", { name: "Deleting…" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Studio" })).toBeTruthy();
  await act(async () => readback.release());
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(account.removeCustomCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    studio,
    expect.any(AbortSignal),
  );
  const next = screen.getByRole("region", { name: "Channels" });
  expect(document.activeElement).toBe(
    within(next).getByRole("heading", { name: "Channels" }),
  );
  expect(
    within(next)
      .getByRole("button", { name: "Home" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await draft()).toBe(existing);
  expect(existing.value).toBe("Original unfinished draft");
});

test("a lost create is checked through the ordinary reconnect read and reports name presence only", async () => {
  let online = true;
  const network = vi
    .spyOn(navigator, "onLine", "get")
    .mockImplementation(() => online);
  try {
    const { account } = start();
    await draft();
    const actual = account.createCustomCategory.getMockImplementation();
    account.createCustomCategory.mockImplementationOnce(async (...args) => {
      await actual?.(...args);
      throw new TypeError("Connection lost", { cause: "network" });
    });
    await create("Plan");
    fireEvent.click(save());
    const read = await editor().findByRole("button", {
      name: "Check the list",
    });
    expect(document.activeElement).toBe(read);
    const before = account.refreshTeamSidebar.mock.calls.length;
    online = false;
    onlineChange(false);
    fireEvent.click(read);
    expect(editor().getByRole("status").textContent).toContain("No connection");
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(before);
    online = true;
    onlineChange(true);
    const done = await editor().findByRole("button", { name: "Done" });
    expect(editor().getByRole("status").textContent).toBe(
      "The server’s category list includes “Plan”.",
    );
    fireEvent.click(done);
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Plan" }),
    );
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(before + 1);
  } finally {
    network.mockRestore();
  }
});

test("reopening a lost create restores the original read-only check instead of a dead end", async () => {
  const { account } = start();
  await draft();
  const actual = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await actual?.(...args);
    throw new TypeError("Response lost", { cause: "network" });
  });
  await create("Projects");
  fireEvent.click(save());
  await editor().findByRole("button", { name: "Check the list" });
  fireEvent.click(editor().getByText("Close", { exact: true }));
  account.refreshTeamSidebar.mockClear();

  await create("projects");
  fireEvent.click(save());
  const review = editor().getByRole("button", { name: "Check the list" });
  expect(input().readOnly).toBe(true);
  expect(input().value).toBe("Projects");
  expect(document.activeElement).toBe(review);
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();
  fireEvent.click(review);
  const dismiss = await editor().findByRole("button", { name: "Done" });
  expect(editor().getByRole("status").textContent).toBe(
    "The server’s category list includes “Projects”.",
  );
  fireEvent.click(dismiss);
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
});

test.each([true, false])(
  "an ordinary retry checks a closed lost create while navigator stays online, written=%s",
  async (written) => {
    const { account } = start();
    const first = deferred();
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await first.promise;
      throw new TypeError("Read failed", { cause: "network" });
    });
    const createRemote = account.createCustomCategory.getMockImplementation();
    account.createCustomCategory.mockImplementationOnce(async (...args) => {
      if (written) await createRemote?.(...args);
      throw new TypeError("Response lost", { cause: "network" });
    });
    await draft();
    await create("Waiting");
    fireEvent.click(save());
    await editor().findByRole("button", { name: "Check the list" });
    fireEvent.click(editor().getByText("Close", { exact: true }));
    await act(async () => first.release());
    const failure = screen.getByText(
      "Couldn’t update from Mattermost.",
    ).parentElement;
    if (!failure) throw new Error("Missing workspace retry");
    fireEvent.click(within(failure).getByRole("button", { name: "Try again" }));
    await screen.findAllByText(
      written
        ? "The server’s category list includes “Waiting”."
        : "The updated category list does not include “Waiting”. You can create it again.",
    );
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);

    await create("Waiting");
    fireEvent.click(save());
    if (written) {
      expect(editor().getByRole("alert").textContent).toMatch(/already|name/i);
      expect(account.createCustomCategory).toHaveBeenCalledOnce();
    } else {
      await screen.findByRole("heading", { name: "Waiting" });
      expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
    }
  },
);

test("a response from a catalog request started before a lost create cannot allow a second POST", async () => {
  const { account } = start();
  const old = deferred();
  account.refreshTeamSidebar.mockImplementationOnce(async () => {
    await old.promise;
    return true;
  });
  const createRemote = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory.mockImplementationOnce(async (...args) => {
    await createRemote?.(...args);
    throw new TypeError("Response lost", { cause: "network" });
  });
  await draft();
  await create("Projects");
  fireEvent.click(save());
  await editor().findByRole("button", { name: "Check the list" });
  fireEvent.click(editor().getByText("Close", { exact: true }));
  await act(async () => old.release());
  await create("Projects");
  fireEvent.click(save());
  fireEvent.click(editor().getByRole("button", { name: "Check the list" }));
  await editor().findByRole("button", { name: "Done" });
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
});

test("closing a pending form allows a different name while protecting the original operation and team", async () => {
  const { account } = start();
  await draft();
  const prior = deferred();
  const later = deferred();
  const real = account.createCustomCategory.getMockImplementation();
  account.createCustomCategory
    .mockImplementationOnce(async (...args) => {
      await prior.promise;
      return real?.(...args) as ReturnType<NonNullable<typeof real>>;
    })
    .mockImplementationOnce(async (...args) => {
      await later.promise;
      return real?.(...args) as ReturnType<NonNullable<typeof real>>;
    });
  await create("Проверка");
  fireEvent.click(save());
  fireEvent.click(editor().getByText("Close", { exact: true }));
  await create("Провёрка");
  fireEvent.click(save());
  expect(editor().getByText(/already being created/)).toBeTruthy();
  expect(account.createCustomCategory).toHaveBeenCalledOnce();
  fill("Retro");
  fireEvent.click(save());
  await act(async () => prior.release());
  expect(await screen.findByRole("heading", { name: "Проверка" })).toBeTruthy();
  expect(input().value).toBe("Retro");
  expect(editor().getByRole("button", { name: "Creating…" })).toBeTruthy();
  expect(account.createCustomCategory).toHaveBeenCalledTimes(2);
  fireEvent.click(editor().getByText("Close", { exact: true }));
  const signal = account.createCustomCategory.mock.calls[1]?.at(
    -1,
  ) as AbortSignal;
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Summer" }),
  );
  await screen.findByRole("heading", { name: "Other", level: 1 });
  expect(signal.aborted).toBe(true);
  const reads = account.refreshTeamSidebar.mock.calls.length;
  await act(async () => later.release());
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(reads);
  expect(screen.queryByText(/Retro/)).toBeNull();
  await create("Retro");
  await userEvent.setup().keyboard("{Enter}");
  await screen.findByRole("heading", { name: "Retro" });
  expect(account.createCustomCategory).toHaveBeenLastCalledWith(
    summer,
    "Retro",
    [],
    expect.any(AbortSignal),
  );
});

test.each(["create", "delete"] as const)(
  "a confirmed %s with an old catalog can be reattached to the same read after Close",
  async (operation) => {
    const { account } = start();
    await draft();
    account.refreshTeamSidebar.mockClear();
    account.refreshTeamSidebar.mockResolvedValueOnce(true);
    const creating = operation === "create";
    const name = creating ? "Projects" : "Studio";
    const expectedHeading = `Category “${name}” ${creating ? "created" : "deleted"}`;
    const begin = async () => {
      if (creating) {
        await create(name);
        return save();
      }
      fireEvent.click(
        (await menu(name)).getByRole("button", { name: "Delete category" }),
      );
      return within(screen.getByRole("dialog")).getByRole("button", {
        name: "Delete",
      });
    };
    fireEvent.click(await begin());
    let confirmed = within(
      await screen.findByRole("dialog", { name: expectedHeading }),
    );
    let retry = confirmed.getByRole("button", { name: "Check the list" });
    expect(document.activeElement).toBe(retry);
    expect(retry.getAttribute("data-tone")).toBe("primary");
    expect(confirmed.getByRole("alert").textContent).toBe(
      "Could not update the category list.",
    );
    expect(confirmed.queryByText(/will move/)).toBeNull();
    expect(screen.queryByRole("region", { name })).toBe(
      creating ? null : screen.getByRole("region", { name }),
    );
    if (creating)
      expect(confirmed.getByRole<HTMLInputElement>("textbox").readOnly).toBe(
        true,
      );
    fireEvent.click(confirmed.getByText("Close", { exact: true }));
    fireEvent.click(await begin());
    confirmed = within(
      await screen.findByRole("dialog", { name: expectedHeading }),
    );
    retry = confirmed.getByRole("button", { name: "Check the list" });
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
    const write = creating
      ? account.createCustomCategory
      : account.removeCustomCategory;
    expect(write).toHaveBeenCalledOnce();
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(write).toHaveBeenCalledOnce();
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
    const focused = screen.getByRole("heading", {
      name: creating ? name : "Channels",
      level: 2,
    });
    expect(document.activeElement).toBe(focused);
  },
);

test("returning to the window preserves an in-flight signed favorite verification", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const { account } = start();
    await draft();
    const before = await account.readTeamSidebar(winter);
    if (!before) throw Error("Missing sidebar");
    const favorite = {
      ...before,
      data: {
        ...before.data,
        channels: before.data.channels.map((room) =>
          room.id === other
            ? { ...room, mentionCount: 1, mentionCountRoot: 1 }
            : room,
        ),
        categories: before.data.categories.map((row) => ({
          ...row,
          channelIds:
            row.kind === "favorites"
              ? [...row.channelIds, home]
              : row.channelIds.filter((id) => id !== home),
        })),
      },
    };
    const held = deferred();
    account.refreshTeamSidebar.mockClear();
    account.refreshTeamSidebar
      .mockImplementationOnce(async () => {
        await held.promise;
        account.readTeamSidebar.mockResolvedValue(favorite);
        return true;
      })
      .mockImplementationOnce(async () => {
        account.readTeamSidebar.mockResolvedValue({
          ...favorite,
          data: {
            ...favorite.data,
            channels: favorite.data.channels.map((room) =>
              room.id === other
                ? {
                    ...room,
                    mentionCount: 0,
                    mentionCountRoot: 0,
                    msgCount: room.totalMsgCount,
                    msgCountRoot: room.totalMsgCountRoot,
                  }
                : room,
            ),
          },
        });
        return true;
      });
    fireEvent.click(
      (await menu("Home")).getByRole("button", { name: "Add to favorites" }),
    );
    await waitFor(() =>
      expect(account.refreshTeamSidebar).toHaveBeenCalledOnce(),
    );
    focus.mockReturnValue(false);
    fireEvent(window, new Event("blur"));
    focus.mockReturnValue(true);
    await act(async () => {
      fireEvent(window, new Event("focus"));
    });
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
    await act(async () => held.release());
    await screen.findByText("Channel added to favorites");
    expect(
      within(screen.getByRole("region", { name: "Favorites" })).getByRole(
        "button",
        { name: "Home" },
      ),
    ).toBeTruthy();
    expect(
      screen.queryByText("It is unclear whether this channel is in favorites"),
    ).toBeNull();
    await waitFor(() =>
      expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Third channel" })
          .hasAttribute("data-unread"),
      ).toBe(false),
    );
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  } finally {
    focus.mockRestore();
  }
});

test("a held foreground retry yields to the signed favorite confirmation", async () => {
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => focus.mockRestore());
  const { account } = start();
  await draft();
  const saved = await account.readTeamSidebar(winter);
  if (!saved) throw Error("Missing sidebar");
  account.moveSidebarChannels.mockImplementationOnce(async () => {
    account.readTeamSidebar.mockResolvedValue({
      ...saved,
      data: {
        ...saved.data,
        categories: saved.data.categories.map((row) => ({
          ...row,
          channelIds:
            row.kind === "favorites"
              ? [...row.channelIds, home]
              : row.channelIds.filter((id) => id !== home),
        })),
      },
    });
  });
  const entered = deferred();
  const held = deferred();
  account.refreshTeamSidebar.mockClear();
  account.refreshTeamSidebar
    .mockRejectedValueOnce(
      new ResponseError(new Response(null, { status: 503 })),
    )
    .mockImplementationOnce(async (_team, signal) => {
      entered.release();
      await held.promise;
      signal?.throwIfAborted();
      return true;
    });
  focus.mockReturnValue(false);
  fireEvent(window, new Event("blur"));
  focus.mockReturnValue(true);
  fireEvent(window, new Event("focus"));
  await entered.promise;
  try {
    fireEvent.click(
      (await menu("Home")).getByRole("button", { name: "Add to favorites" }),
    );
    await screen.findByText("Channel added to favorites");
    expect(
      within(screen.getByRole("region", { name: "Favorites" })).getByRole(
        "button",
        { name: "Home" },
      ),
    ).toBeTruthy();
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  } finally {
    await act(async () => held.release());
  }
  await waitFor(() =>
    expect(account.refreshTeamSidebar.mock.calls.length).toBe(4),
  );
});

test("favorite confirmation leaves a newer visible category intact when the signed catalog is older", async () => {
  const { account } = start();
  await draft();
  const oldCatalog = await account.readTeamSidebar(winter);
  await create("Projects");
  fireEvent.click(save());
  const heading = await screen.findByRole("heading", { name: "Projects" });
  account.readTeamSidebar.mockResolvedValueOnce(oldCatalog);
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Add to favorites" }),
  );
  await screen.findByText("It is unclear whether this channel is in favorites");
  expect(screen.getByRole("heading", { name: "Projects" })).toBe(heading);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(screen.queryByText("Channel was not added to favorites")).toBeNull();

  const current = await account.readTeamSidebar(winter);
  if (!current) throw new Error("Missing saved categories");
  account.readTeamSidebar.mockResolvedValueOnce({
    ...current,
    data: {
      ...current.data,
      categories: current.data.categories.map((row) => ({
        ...row,
        channelIds:
          row.kind === "favorites"
            ? [...row.channelIds, home]
            : row.channelIds.filter((id) => id !== home),
      })),
    },
  });
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Check favorites" }),
  );
  await screen.findByText("Channel added to favorites");
  expect(
    within(screen.getByRole("region", { name: "Favorites" })).getByRole(
      "button",
      { name: "Home" },
    ),
  ).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Projects" })).toBe(heading);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("identical late category notes replace the announcement inside the same live region", async () => {
  const { account } = start();
  await draft();
  const copy = "Could not read the list. Try checking again.";
  async function failAfterClose(name: string) {
    const read = deferred();
    account.createCustomCategory.mockRejectedValueOnce(
      new TypeError("Response lost", { cause: "network" }),
    );
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      await read.promise;
      throw new TypeError("Read failed", { cause: "network" });
    });
    await create(name);
    fireEvent.click(save());
    fireEvent.click(
      await editor().findByRole("button", { name: "Check the list" }),
    );
    fireEvent.click(editor().getByText("Close", { exact: true }));
    await act(async () => read.release());
    const status = screen
      .getAllByRole("status")
      .filter((node) => node.textContent === copy);
    expect(status).toHaveLength(1);
    const [region] = status;
    if (!region) throw new Error("Missing category announcement");
    return region;
  }
  const region = await failAfterClose("Projects");
  const first = region.firstChild;
  expect(await failAfterClose("Topics")).toBe(region);
  expect(region.firstChild).not.toBe(first);
});

test.each([403, 404])(
  "signed catalog refusal (%s) retires the old form and hides its unavailable sidebar",
  async (status) => {
    const { account } = start();
    await draft();
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    await create("Releases");
    fireEvent.click(save());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(account.createCustomCategory).toHaveBeenCalledOnce();
    expect(screen.queryByRole("heading", { name: "Releases" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Actions for Studio" }),
    ).toBeNull();
  },
);

test("a lost DELETE uses the same ID when the person explicitly retries", async () => {
  const { account } = start();
  await draft();
  account.removeCustomCategory.mockRejectedValueOnce(
    new TypeError("Lost", { cause: "network" }),
  );
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  const deletion = within(
    screen.getByRole("dialog", { name: "Delete category “Studio”?" }),
  );
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await deletion.findByText(/may have been deleted/);
  expect(account.removeCustomCategory).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).not.toHaveBeenCalled();
  fireEvent.click(deletion.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(
    account.removeCustomCategory.mock.calls.map((args) => args.slice(0, 2)),
  ).toEqual([
    [winter, studio],
    [winter, studio],
  ]);
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
});

test("category deletion keeps an open thread and both editors alive", async () => {
  const { account } = start();
  const currentRoot = {
    ...root,
    channelId: home,
    threadSummary: {
      replyCount: 1,
      lastReplyAt: reply.createAt,
      participantIds: [user],
    },
  };
  account.readChannelWindow.mockImplementation(async ({ channelId }) => ({
    posts: channelId === home ? [currentRoot] : [],
    newer: { kind: "end" },
    older: { kind: "end" },
    firstInaccessiblePostTime: 0,
  }));
  account.readThreadPage.mockResolvedValue({
    kind: "page",
    root: { ...currentRoot, messageSource: undefined, rootId: "", deleteAt: 0 },
    replies: [
      { ...reply, channelId: home, messageSource: undefined, deleteAt: 0 },
    ],
    next: null,
  });
  const channelDraft = await draft();
  fireEvent.click(
    await screen.findByRole("button", { name: /Open thread, 1 reply/ }),
  );
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const replyDraft = await thread.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(replyDraft, { target: { value: "Unsent reply" } });
  const replyRow = await thread.findByText("Exact remote reply");
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Delete category" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Delete" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(await draft()).toBe(channelDraft);
  expect(await thread.findByRole("textbox", { name: "Reply in thread…" })).toBe(
    replyDraft,
  );
  expect(await thread.findByText("Exact remote reply")).toBe(replyRow);
  expect(channelDraft.value).toBe("Original unfinished draft");
  expect(replyDraft.value).toBe("Unsent reply");
});

test("Shift selects the visible range, and each Back returns to the menu item that led there", async () => {
  start();
  await draft();
  const homeRow = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const favorite = within(
    screen.getByRole("region", { name: "Favorites" }),
  ).getByRole("button", { name: "Third channel" });
  fireEvent.keyDown(favorite, { key: "Enter", shiftKey: true });
  expect(homeRow.getAttribute("aria-pressed")).toBe("true");
  expect(favorite.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Move to…" }),
  );
  const move = () => within(screen.getByRole("dialog", { name: "Move to…" }));
  fireEvent.click(move().getByRole("button", { name: "New category" }));
  fireEvent.click(editor().getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(
    move().getByRole("button", { name: "New category" }),
  );
  fireEvent(
    screen.getByRole("dialog", { name: "Move to…" }),
    new Event("cancel", { cancelable: true }),
  );
  const actions = within(screen.getByRole("dialog", { name: "Home" }));
  expect(document.activeElement).toBe(
    actions.getByRole("button", { name: "Move to…" }),
  );
  fireEvent(
    actions.getByRole("button", { name: "Close" }),
    new MouseEvent("click", { bubbles: true }),
  );
  fireEvent.keyDown(homeRow, { key: "Escape" });
  expect(homeRow.hasAttribute("aria-pressed")).toBe(false);
  expect(favorite.hasAttribute("aria-pressed")).toBe(false);
});

const moveMenu = () => within(screen.getByRole("dialog", { name: "Move to…" }));
async function openMove(name: string) {
  fireEvent.click((await menu(name)).getByRole("button", { name: "Move to…" }));
  return moveMenu();
}

function moveInsideCatalog(
  remote: Map<string, Category[]>,
  team: string,
  destination: string,
  ids: readonly string[],
) {
  remote.set(
    team,
    (remote.get(team) ?? []).map((row) => ({
      ...row,
      channelIds: [
        ...(row.id === destination ? ids : []),
        ...row.channelIds.filter((id) => !ids.includes(id)),
      ],
    })),
  );
}

test.each([false, true])(
  "a newly created heading reveals its full name on keyboard focus only when clipped (%s)",
  async (clipped) => {
    start();
    const name = "W".repeat(22);
    await create(name);
    onTestFinished(observeTextTooltips(window));
    function measureHeading(event: FocusEvent) {
      const heading = event.target;
      if (!(heading instanceof HTMLHeadingElement)) return;
      const label = within(heading).getByText(name);
      vi.spyOn(label, "clientWidth", "get").mockReturnValue(89);
      vi.spyOn(label, "scrollWidth", "get").mockReturnValue(clipped ? 256 : 89);
      const bounds = new DOMRect(100, 100, 89, 24);
      vi.spyOn(heading, "getClientRects").mockReturnValue(
        Object.assign([bounds], {
          item: (i: number) => (i === 0 ? bounds : null),
        }),
      );
    }
    document.addEventListener("focus", measureHeading, true);
    onTestFinished(() =>
      document.removeEventListener("focus", measureHeading, true),
    );
    document.documentElement.setAttribute("data-keyboard-navigation", "");
    onTestFinished(() =>
      document.documentElement.removeAttribute("data-keyboard-navigation"),
    );
    save().focus();
    await userEvent.keyboard("{Enter}");
    const heading = await screen.findByRole("heading", { name });
    expect(document.activeElement).toBe(heading);
    expect(
      document.querySelector(".text-tooltip:not([hidden])")?.textContent,
    ).toBe(clipped ? name : undefined);
  },
);

test("the category toggle shows only the full name when clipped", async () => {
  start();
  const toggle = await screen.findByRole("button", {
    name: "Collapse category · Studio",
    expanded: true,
  });
  const label = within(toggle).getByText("Studio");
  const width = vi.spyOn(label, "scrollWidth", "get").mockReturnValue(80);
  vi.spyOn(label, "clientWidth", "get").mockReturnValue(80);
  onTestFinished(observeTextTooltips(window));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const hover = () => {
      fireEvent.pointerOver(label, { pointerType: "mouse" });
      vi.advanceTimersByTime(600);
    };
    hover();
    expect(document.querySelector(".text-tooltip:not([hidden])")).toBeNull();
    width.mockReturnValue(140);
    hover();
    expect(
      document.querySelector(".text-tooltip:not([hidden])")?.textContent,
    ).toBe("Studio");
  } finally {
    vi.useRealTimers();
  }
  expect(toggle.getAttribute("aria-keyshortcuts")).toBe(
    "Alt+ArrowUp Alt+ArrowDown",
  );
});

function dragBounds(element: Element, top: number, height: number) {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 0, y: top, width: 250, height }),
  );
}

function dragPointer(
  node: Element,
  type: string,
  y: number,
  buttons = type === "pointerup" ? 0 : 1,
  button = 0,
) {
  fireEvent(
    node,
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      pointerType: "mouse",
      button,
      buttons,
      clientX: 24,
      clientY: y,
    }),
  );
}

function categoryDragBounds(toggle: HTMLElement) {
  const scroll = toggle.closest(".channels-pane-body");
  if (!scroll) throw new Error("Missing sidebar");
  dragBounds(scroll, 0, 500);
  scroll.querySelectorAll("[data-sidebar-drop-area]").forEach((el, i) => {
    dragBounds(el, i * 80, 80);
  });
  return scroll;
}

function categoryOrderFixture() {
  const teams = "t".repeat(26);
  const { account, resize } = start({ extra: [category(teams, "Teams")] });
  const hold = deferred();
  const move = vi.fn(() => hold.promise);
  const update = vi.fn();
  Object.assign(account, {
    moveSidebarCategory: move,
    updateSidebarCategory: update,
  });
  onTestFinished(hold.release);
  return { move, update, teams, resize };
}

test("category shortcuts preserve focus and block a second move", async () => {
  const { move } = categoryOrderFixture();
  const toggle = await screen.findByRole("button", {
    name: "Collapse category · Studio",
  });
  toggle.scrollIntoView = vi.fn();
  toggle.focus();
  fireEvent.keyDown(toggle, { key: "ArrowUp", altKey: true });
  expect(move).toHaveBeenCalledExactlyOnceWith(
    winter,
    studio,
    "favorites",
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(toggle);
  fireEvent.keyDown(toggle, { key: "ArrowDown", altKey: true });
  expect(move).toHaveBeenCalledTimes(1);
});

test.runIf(!isMobile).each([
  [1, 4],
  [2, 2],
])(
  "a second mouse button (%i) cancels the category drag before the last release",
  async (button, mask) => {
    const { move, update } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    const scroll = categoryDragBounds(source);
    dragPointer(source, "pointerdown", 170);
    dragPointer(scroll, "pointermove", 32);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    dragPointer(scroll, "pointermove", 32, 1 | mask, button);
    dragPointer(scroll, "pointermove", 510, mask, 0);
    dragPointer(scroll, "pointermove", 32, mask, -1);
    dragPointer(scroll, "pointerup", 32, 0, button);
    expect(move).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
  },
);

test.runIf(!isMobile)(
  "a press intercepted by a tooltip cannot drag the category underneath",
  async () => {
    document.addEventListener(
      "pointerdown",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true, once: true },
    );
    const { move } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    const scroll = categoryDragBounds(source);
    const drag = () => {
      dragPointer(source, "pointerdown", 170);
      dragPointer(scroll, "pointermove", 32);
      dragPointer(scroll, "pointerup", 32);
    };
    drag();
    expect(move).not.toHaveBeenCalled();
    drag();
    expect(move).toHaveBeenCalledTimes(1);
  },
);

test.runIf(!isMobile)(
  "opening Quick Switch cancels a category drag before a backdrop release",
  async () => {
    const { move } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    const scroll = categoryDragBounds(source);
    dragPointer(source, "pointerdown", 170);
    dragPointer(scroll, "pointermove", 32);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    fireEvent.keyDown(document, {
      code: "KeyK",
      key: "k",
      metaKey: usesCommandKey,
      ctrlKey: !usesCommandKey,
    });
    const dialog = await screen.findByRole("dialog", {
      name: "Find a channel",
    });
    expect(document.querySelector(".sidebar-drop-line")).toBeNull();
    dragPointer(dialog, "pointerup", 32);
    expect(move).not.toHaveBeenCalled();
    expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
  },
);

test.runIf(!isMobile)(
  "a blocked category drag consumes its release click but allows a new click",
  async () => {
    const { move, update } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    fireEvent.keyDown(source, { key: "ArrowUp", altKey: true });
    categoryDragBounds(source);
    dragPointer(source, "pointerdown", 90);
    dragPointer(source, "pointermove", 112);
    dragPointer(source, "pointerup", 90);
    fireEvent.click(source, { detail: 1 });
    expect(update).not.toHaveBeenCalled();
    expect(move).toHaveBeenCalledTimes(1);
    dragPointer(source, "pointerdown", 90);
    dragPointer(source, "pointerup", 90);
    fireEvent.click(source, { detail: 1 });
    expect(update).toHaveBeenCalledExactlyOnceWith(
      winter,
      studio,
      { field: "collapsed", value: true },
      expect.any(AbortSignal),
    );
  },
);

test.each([
  ["write", false],
  ["write", true],
  ["refresh", false],
  ["refresh", true],
] as const)(
  "category %s failure scrolls the restored opener only if focus stayed (moved %s)",
  async (failure, moved) => {
    const teams = "t".repeat(26);
    const { account } = start({ extra: [category(teams, "Teams")] });
    const hold = deferred();
    const move = vi.fn(async () => {
      await hold.promise;
      if (failure === "write")
        throw new ResponseError(new Response(null, { status: 400 }));
    });
    Object.assign(account, { moveSidebarCategory: move });
    const input = await draft();
    if (failure === "refresh")
      account.refreshTeamSidebar.mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 500 })),
      );
    const opener = await screen.findByRole("button", {
      name: isMobile ? "Actions for Studio" : "Collapse category · Studio",
    });
    opener.scrollIntoView = vi.fn();
    const order = () =>
      [...document.querySelectorAll(".workspace-category__toggle")].map(
        (node) => node.textContent,
      );
    const before = order();
    if (isMobile)
      fireEvent.click(
        (await menu("Studio")).getByRole("button", { name: "Move up" }),
      );
    else fireEvent.keyDown(opener, { key: "ArrowUp", altKey: true });
    expect(order().indexOf("Studio")).toBeLessThan(order().indexOf("Teams"));
    expect(document.activeElement).toBe(opener);
    expect(opener.scrollIntoView).toHaveBeenCalledTimes(1);
    if (moved) input.focus();
    await act(async () => hold.release());
    expect(order()).toEqual(before);
    if (failure === "refresh")
      expect(
        screen.getByRole("button", { name: "Check the list" }),
      ).toBeTruthy();
    expect(move).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(moved ? input : opener);
    expect(opener.scrollIntoView).toHaveBeenCalledTimes(moved ? 1 : 2);
  },
);

test.runIf(!isMobile)(
  "a category follows the pointer inside one slot and drops at the latest line",
  async () => {
    const renderSidebar = vi.spyOn(sidebar, "WorkspaceSidebar");
    onTestFinished(() => renderSidebar.mockRestore());
    const { move } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    const scroll = categoryDragBounds(source);
    renderSidebar.mockClear();
    dragPointer(source, "pointerdown", 170);
    dragPointer(scroll, "pointermove", 32);
    const ghost = document.querySelector<HTMLElement>(".sidebar-drag-ghost");
    const line = () =>
      document.querySelector<HTMLElement>(".sidebar-drop-line")?.style.top;
    expect(ghost?.style.top).toBe("42px");
    expect(line()).toBe("-1px");
    expect(renderSidebar).toHaveBeenCalled();
    renderSidebar.mockClear();
    dragPointer(scroll, "pointermove", 37);
    expect(renderSidebar).not.toHaveBeenCalled();
    expect(ghost?.style.top).toBe("47px");
    expect(line()).toBe("-1px");
    dragPointer(scroll, "pointermove", 90);
    expect(ghost?.style.top).toBe("100px");
    expect(line()).toBe("79px");
    dragPointer(scroll, "pointerup", 90);
    expect(move).toHaveBeenCalledExactlyOnceWith(
      winter,
      studio,
      "favorites",
      expect.any(AbortSignal),
    );
    expect(ghost?.isConnected).toBe(false);
  },
);

test.runIf(!isMobile)(
  "a stationary drag tracks sidebar changes and cannot drop on a stale line",
  async () => {
    const { move, resize } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    const scroll = categoryDragBounds(source);
    const first = screen.getByRole("region", { name: "Favorites" });
    dragPointer(source, "pointerdown", 170);
    dragPointer(scroll, "pointermove", 32);
    const line = () =>
      document.querySelector<HTMLElement>(".sidebar-drop-line")?.style.top;
    expect(line()).toBe("-1px");
    dragBounds(first, 20, 80);
    resize(850);
    expect(line()).toBe("19px");
    dragBounds(first, 30, 80);
    dragPointer(scroll, "pointerup", 32);
    expect(move).not.toHaveBeenCalled();
    expect(line()).toBeUndefined();
  },
);

test.runIf(!isMobile)(
  "dragging a category allows cancellation, skips its own slot and never collapses it",
  async () => {
    const { move, update } = categoryOrderFixture();
    const toggle = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    toggle.scrollIntoView = vi.fn();
    const scroll = categoryDragBounds(toggle);
    const drag = (y: number) => {
      dragPointer(toggle, "pointerdown", 170);
      dragPointer(scroll, "pointermove", y);
    };
    drag(185);
    expect(document.querySelector(".sidebar-drop-line")).toBeNull();
    dragPointer(scroll, "pointerup", 185);
    drag(10);
    expect(document.querySelector(".sidebar-drag-ghost")?.textContent).toBe(
      "Studio",
    );
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.keyDown(document, { key: "Shift" });
    dragPointer(toggle, "pointerup", 170);
    fireEvent.click(toggle, { detail: 1 });
    expect(update).not.toHaveBeenCalled();
    drag(10);
    dragPointer(scroll, "pointerup", 505);
    expect(move).not.toHaveBeenCalled();
    drag(10);
    dragPointer(scroll, "pointerup", 10);
    fireEvent.click(toggle, { detail: 1 });
    expect(update).not.toHaveBeenCalled();
    expect(move).toHaveBeenCalledExactlyOnceWith(
      winter,
      studio,
      null,
      expect.any(AbortSignal),
    );
    expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
  },
);

test.runIf(!isMobile)(
  "a category drop requires a visible insertion boundary, including after scrolling",
  async () => {
    const { move } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    const scroll = categoryDragBounds(source);
    dragBounds(scroll, 0, 360);
    const target = screen.getByRole("region", { name: "Channels" });
    dragBounds(target, 190, 260);
    dragPointer(source, "pointerdown", 170);
    dragPointer(target, "pointermove", 330);
    expect(document.querySelector(".sidebar-drop-line")).toBeNull();
    dragPointer(target, "pointerup", 330);
    expect(move).not.toHaveBeenCalled();
    dragPointer(source, "pointerdown", 170);
    dragPointer(target, "pointermove", 330);
    dragBounds(target, 90, 260);
    fireEvent.scroll(scroll);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    dragPointer(target, "pointerup", 330);
    expect(move).toHaveBeenCalledTimes(1);
  },
);

test.runIf(!isMobile).each([false, true])(
  "Escape dismisses a clipped name and cancels the category press (drag started %s)",
  async (started) => {
    onTestFinished(observeTextTooltips(window));
    const { move } = categoryOrderFixture();
    const source = await screen.findByRole("button", {
      name: "Collapse category · Studio",
    });
    source.scrollIntoView = vi.fn();
    const target = screen.getByRole("button", {
      name: "Collapse category · Teams",
    });
    const label = within(target).getByText("Teams");
    vi.spyOn(label, "clientWidth", "get").mockReturnValue(80);
    vi.spyOn(label, "scrollWidth", "get").mockReturnValue(120);
    categoryDragBounds(source);
    dragPointer(source, "pointerdown", 170);
    if (started) {
      dragPointer(target, "pointermove", 90);
      expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    }
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      if (started)
        fireEvent.pointerOver(label, { pointerType: "mouse", buttons: 1 });
      vi.advanceTimersByTime(600);
      expect(document.querySelector(".text-tooltip:not([hidden])")).toBeNull();
      fireEvent.keyDown(source, { key: "Tab" });
      document.documentElement.setAttribute("data-keyboard-navigation", "");
      act(() => target.focus());
      expect(
        document.querySelector(".text-tooltip:not([hidden])")?.textContent,
      ).toBe("Teams");
      fireEvent.keyDown(target, { key: "Escape" });
      expect(document.querySelector(".text-tooltip:not([hidden])")).toBeNull();
      dragPointer(target, "pointermove", 90);
      dragPointer(target, "pointerup", 90);
      expect(move).not.toHaveBeenCalled();
      expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
    } finally {
      document.documentElement.removeAttribute("data-keyboard-navigation");
      vi.useRealTimers();
    }
  },
);

test.runIf(isMobile)(
  "category menu moves one slot, restores the opener and hides impossible moves",
  async () => {
    const { move, teams } = categoryOrderFixture();
    const opener = await screen.findByRole("button", {
      name: "Actions for Favorites",
    });
    opener.scrollIntoView = vi.fn();
    if (isAndroid) {
      await menu("Favorites");
      const listener = vi.mocked(onBackButtonPress).mock.lastCall;
      if (!listener) throw new Error("Missing Android Back listener");
      await act(async () => listener[0]({ canGoBack: false }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(move).not.toHaveBeenCalled();
    }
    const first = await menu("Favorites");
    expect(first.queryByRole("button", { name: "Move up" })).toBeNull();
    first.getByRole("button", { name: "Move down" }).focus();
    const keyboard = userEvent.setup();
    await keyboard.keyboard("{Enter>}");
    expect(move).toHaveBeenCalledExactlyOnceWith(
      winter,
      "favorites",
      teams,
      expect.any(AbortSignal),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Actions for Favorites" }),
    );
    expect(opener.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.querySelector("[data-sidebar-move-category]")).toBeNull();
    expect(fireEvent.keyDown(opener, { key: "Enter", repeat: true })).toBe(
      false,
    );
    await keyboard.keyboard("{/Enter}{Enter}");
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(move).toHaveBeenCalledTimes(1);
  },
);

test.each([
  ["Home", "Design", 160, 180, design],
  ["Design", "Home", 180, 160, null],
] as const)(
  "dragging %s skips its current place in a manual category",
  async (name, neighbor, same, moved, after) => {
    const { account } = start({ studioChannels: [home, design] });
    await draft();
    const area = screen.getByRole("region", { name: "Studio" });
    const source = within(area).getByRole("button", { name });
    const otherRow = within(area).getByRole("button", { name: neighbor });
    const scroll = area.closest(".channels-pane-body");
    if (!scroll) throw new Error("Missing sidebar");
    dragBounds(scroll, 0, 500);
    dragBounds(area, 120, 110);
    dragBounds(otherRow, 150, 40);
    account.moveSidebarChannels.mockImplementation(() => new Promise(() => {}));
    dragPointer(source, "pointerdown", 202);
    dragPointer(otherRow, "pointermove", same);
    expect(document.querySelector(".sidebar-drop-line")).toBeNull();
    dragPointer(otherRow, "pointermove", moved);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    dragPointer(otherRow, "pointerup", moved);
    expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
      winter,
      studio,
      [name === "Home" ? home : design],
      { after },
      expect.any(AbortSignal),
    );
  },
);

test("a drag only confirms the exact predecessor and never repeats the PUT while checking", async () => {
  const teamsId = "t".repeat(26);
  const { account, remote } = start({
    extra: [category(teamsId, "Teams", [other])],
  });
  const editor = await draft();
  const teams = await screen.findByRole("region", { name: "Teams" });
  const source = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Home" });
  const heading = within(teams).getByRole("heading", { name: "Teams" });
  const neighbor = teams.querySelector("button[data-sidebar-room-id]");
  const scroll = teams.closest(".channels-pane-body");
  if (!neighbor || !scroll || !heading.parentElement)
    throw Error("The sidebar geometry fixture is incomplete");
  dragBounds(scroll, 0, 500);
  dragBounds(teams, 120, 80);
  dragBounds(heading.parentElement, 120, 30);
  dragBounds(neighbor, 150, 34);
  dragBounds(source, 234, 33);
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    // The read sees the intended member, but from a different write position.
    moveInsideCatalog(remote, team, id, ids);
    throw new TypeError("Lost response", { cause: "network" });
  });
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  fireEvent.change(editor, { target: { value: "Unsent draft" } });

  dragPointer(source, "pointerdown", 250);
  dragPointer(neighbor, "pointermove", 179);
  expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
  dragPointer(neighbor, "pointerup", 179);
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsId,
    [home],
    { after: other },
    expect.any(AbortSignal),
  );
  const check = await screen.findByRole("button", { name: "Check the list" });
  dragPointer(source, "pointerdown", 250);
  dragPointer(neighbor, "pointermove", 179);
  expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
  dragPointer(neighbor, "pointerup", 179);
  fireEvent.click(check);
  await screen.findAllByText("The move was not confirmed.");
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(await draft()).toBe(editor);
  expect(editor.value).toBe("Unsent draft");
});

test("a pointer release after Escape or after leaving the sidebar never opens or moves a channel", async () => {
  const teamsId = "t".repeat(26);
  const { account } = start({ extra: [category(teamsId, "Teams")] });
  const editor = await draft();
  const teams = await screen.findByRole("region", { name: "Teams" });
  const town = within(screen.getByRole("region", { name: "Studio" })).getByRole(
    "button",
    { name: "Home" },
  );
  const source = within(
    screen.getByRole("region", { name: "Favorites" }),
  ).getByRole("button", { name: "Third channel" });
  const scroll = teams.closest(".channels-pane-body");
  const heading = within(teams).getByRole("heading", {
    name: "Teams",
  }).parentElement;
  if (!scroll || !heading)
    throw Error("The sidebar geometry fixture is incomplete");
  dragBounds(scroll, 0, 500);
  dragBounds(teams, 120, 45);
  dragBounds(heading, 120, 45);
  for (const pressEscape of [true, false]) {
    dragPointer(source, "pointerdown", 75);
    dragPointer(heading, "pointermove", 145);
    expect(document.querySelector(".sidebar-drop-line")).not.toBeNull();
    if (pressEscape) fireEvent.keyDown(source, { key: "Escape" });
    else dragPointer(editor, "pointermove", 600);
    dragPointer(editor, "pointerup", 600);
    fireEvent.click(source, { detail: 1 });
    expect(document.querySelector(".sidebar-drag-ghost")).toBeNull();
    expect(town.getAttribute("aria-current")).toBe("page");
  }
  expect(account.moveSidebarChannels).not.toHaveBeenCalled();
  expect(await draft()).toBe(editor);
});

test("an empty new category is available by keyboard, confirmed by ID, and remembered on reopening", async () => {
  const { account, remote, view } = start();
  const editorBefore = await draft();
  fireEvent.change(editorBefore, { target: { value: "Draft stays in Home" } });
  const feed = screen.getByRole("region", { name: "Channel messages" });
  feed.scrollTop = 93;
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  const destinationId = remote
    .get(winter)
    ?.find((item) => item.displayName === "Teams")?.id;
  expect(destinationId).toBeTruthy();
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    moveInsideCatalog(remote, team, id, ids);
  });
  const choices = await openMove("Home");
  expect(
    choices
      .getAllByRole("button")
      .slice(2)
      .map((button) => button.textContent),
  ).toEqual(["Favorites", "Teams", "Studio", "Channels", "New category"]);
  expect(
    choices
      .getByRole("button", { name: "Studio" })
      .getAttribute("aria-current"),
  ).toBe("true");
  expect(document.activeElement).toBe(
    choices.getByRole("button", { name: "Favorites" }),
  );
  await userEvent.keyboard("{ArrowDown}{Enter}");
  await within(teams).findByRole("button", { name: "Home" });
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    destinationId,
    [home],
    "menu",
    expect.any(AbortSignal),
  );
  expect(document.activeElement).toBe(
    within(teams).getByRole("button", { name: "Actions for Home" }),
  );
  expect(await draft()).toBe(editorBefore);
  expect(editorBefore.value).toBe("Draft stays in Home");
  expect(feed.scrollTop).toBe(93);

  view.rerender(<App key="confirmed-cold-read" language="en" />);
  const reopened = await screen.findByRole("region", { name: "Teams" });
  expect(
    await within(reopened).findByRole("button", { name: "Home" }),
  ).toBeTruthy();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", {
      name: "Teams",
      current: true,
    }),
  );
  expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("a mixed selection can move to a collapsed personal category in sidebar order", async () => {
  const teamsId = "t".repeat(26);
  const alpha = {
    ...category(teamsId, "Teams", [other]),
    collapsed: true,
    sorting: "alpha" as const,
  };
  const { account, remote } = start({ group: true, extra: [alpha] });
  await draft();
  await screen.findByRole("region", { name: "Teams" });
  const dm = within(
    screen.getByRole("region", { name: "Direct messages" }),
  ).getByRole("button", { name: "Design" });
  const direct = await openMove("Design");
  expect(direct.queryByRole("button", { name: "Channels" })).toBeNull();
  expect(
    direct.getByRole("button", { name: "Direct messages", current: true }),
  ).toBeTruthy();
  fireEvent.click(direct.getByRole("button", { name: "Close" }));
  fireEvent.keyDown(dm, { key: "Enter", ctrlKey: true, metaKey: true });
  const submenu = await openMove("Home");
  expect(submenu.queryByRole("button", { name: "Channels" })).toBeNull();
  expect(submenu.queryByRole("button", { name: "Direct messages" })).toBeNull();
  expect(
    submenu.getByRole("button", { name: "Studio", current: true }),
  ).toBeTruthy();
  account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
    moveInsideCatalog(remote, team, id, ids);
  });
  fireEvent.click(submenu.getByRole("button", { name: "Teams" }));
  await within(screen.getByRole("region", { name: "Teams" })).findByRole(
    "button",
    { name: "Home" },
  );
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsId,
    [home, design],
    "menu",
    expect.any(AbortSignal),
  );
  expect(remote.get(winter)?.[0]).toMatchObject({
    channelIds: [home, design, other],
    collapsed: true,
    sorting: "alpha",
  });
});

test.each(["destination", "selected channel"] as const)(
  "the open move menu recovers keyboard focus when the %s disappears",
  async (missing) => {
    let online = true;
    const network = vi
      .spyOn(navigator, "onLine", "get")
      .mockImplementation(() => online);
    try {
      const teamsId = "t".repeat(26);
      const { account, remote } = start({
        extra: [category(teamsId, "Teams")],
      });
      await draft();
      if (missing === "selected channel") {
        fireEvent.keyDown(
          screen.getByRole("button", { name: "Third channel" }),
          {
            key: "Enter",
            ctrlKey: true,
            metaKey: true,
          },
        );
      }
      const submenu = await openMove("Home");
      if (missing === "selected channel")
        expect(submenu.getByText("Selected: 2")).toBeTruthy();
      submenu.getByRole("button", { name: "Teams" }).focus();

      const read = account.readTeamSidebar.getMockImplementation();
      if (!read) throw Error("Expected the sidebar fixture reader");
      if (missing === "destination") {
        remote.set(
          winter,
          remote.get(winter)?.filter((row) => row.id !== teamsId) ?? [],
        );
      } else {
        account.readTeamSidebar.mockImplementation(async (team) => {
          const saved = await read(team);
          return (
            saved && {
              ...saved,
              data: {
                ...saved.data,
                channels: saved.data.channels.filter(
                  (channel) => channel.id !== other,
                ),
              },
            }
          );
        });
      }
      online = false;
      onlineChange(false);
      online = true;
      onlineChange(true);
      await waitFor(() => {
        expect(submenu.queryByRole("button", { name: "Teams" })).toBeNull();
      });
      if (missing === "selected channel") {
        expect(submenu.getByText("Selected: 2")).toBeTruthy();
        expect(
          submenu.getByText(
            "The category or channels are no longer available.",
          ),
        ).toBeTruthy();
      }
      expect(document.activeElement).toBe(
        submenu.getByRole("button", { name: "Back" }),
      );
      await userEvent.keyboard("{Enter}");
      expect(document.activeElement).toBe(
        within(screen.getByRole("dialog", { name: "Home" })).getByRole(
          "button",
          { name: "Move to…" },
        ),
      );
      expect(account.moveSidebarChannels).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  },
);

test.each(["keyboard", "foreground"])(
  "an uncertain category move is confirmed by %s without writing again",
  async (trigger) => {
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    onTestFinished(() => focus.mockRestore());
    const { account, remote } = start();
    await draft();
    await create("Teams");
    fireEvent.click(save());
    await screen.findByRole("region", { name: "Teams" });
    const pending = deferred();
    account.moveSidebarChannels.mockImplementation(async (team, id, ids) => {
      await pending.promise;
      moveInsideCatalog(remote, team, id, ids);
      throw new TypeError("Connection lost", { cause: "network" });
    });
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new TypeError("Read failed", { cause: "network" }),
    );
    const first = (await openMove("Home")).getByRole("button", {
      name: "Teams",
    });
    fireEvent.click(first);
    const whileSending = (await openMove("Home")).getByRole("button", {
      name: "Teams",
    });
    expect(whileSending.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(whileSending);
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
    await act(async () => pending.release());
    await screen.findAllByText(
      "Could not confirm the move. Check the category list.",
    );
    const check = moveMenu().getByRole("button", { name: "Check the list" });
    check.focus();
    if (trigger === "keyboard") await userEvent.setup().keyboard("{Enter}");
    else {
      focus.mockReturnValue(false);
      fireEvent(window, new Event("blur"));
      focus.mockReturnValue(true);
      fireEvent(window, new Event("focus"));
    }
    await screen.findAllByText("Moved 1 to “Teams”.");
    expect(
      await within(screen.getByRole("region", { name: "Teams" })).findByRole(
        "button",
        {
          name: "Home",
        },
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Move to…" })).toBeNull();
    expect(document.activeElement).toBe(
      within(screen.getByRole("region", { name: "Teams" })).getByRole(
        "button",
        {
          name: "Actions for Home",
        },
      ),
    );
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  },
);

test.each([
  ["another client deleted Teams", true],
  ["another client moved Home out of Teams", false],
] as const)(
  "acknowledged Teams move releases subsequent actions when %s",
  async (_reason, deleted) => {
    const { account, remote, local } = start();
    await draft();
    await create("Teams");
    fireEvent.click(save());
    await screen.findByRole("region", { name: "Teams" });
    account.refreshTeamSidebar.mockClear();
    const teamsID = remote
      .get(winter)
      ?.find((row) => row.displayName === "Teams")?.id;
    expect(teamsID).toBeTruthy();
    account.moveSidebarChannels.mockImplementationOnce(
      async (team, id, ids) => {
        moveInsideCatalog(remote, team, id, ids);
        // The server confirms the move, then another signed client changes it before
        // the first authoritative GET can begin. The move Promise resolves (ACK).
        expect(remote.get(team)?.[0].channelIds).toEqual([home]);
        if (deleted)
          remote.set(
            team,
            remote.get(team)?.filter((row) => row.id !== id) ?? [],
          );
        else moveInsideCatalog(remote, team, studio, ids);
      },
    );
    fireEvent.click(
      (await openMove("Home")).getByRole("button", { name: "Teams" }),
    );

    await screen.findAllByText("The category list changed after the move.");
    expect(local.get(winter)).toEqual(remote.get(winter));
    expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
    if (deleted)
      expect(screen.queryByRole("region", { name: "Teams" })).toBeNull();
    else
      expect(
        within(screen.getByRole("region", { name: "Teams" })).queryByRole(
          "button",
          { name: "Home" },
        ),
      ).toBeNull();
    expect(
      within(
        screen.getByRole("region", { name: deleted ? "Channels" : "Studio" }),
      ).getByRole("button", { name: "Home" }),
    ).toBeTruthy();
    const choices = await openMove("Home");
    expect(
      choices
        .getByRole("button", { name: "Favorites" })
        .getAttribute("aria-disabled"),
    ).toBeNull();
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  },
);

test("a superseded catalog refresh cannot settle or publish the acknowledged move", async () => {
  const { account, remote } = start();
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  account.moveSidebarChannels.mockImplementationOnce(async (team, id, ids) =>
    moveInsideCatalog(remote, team, id, ids),
  );
  account.refreshTeamSidebar.mockResolvedValueOnce(false);
  account.readTeamSidebar.mockClear();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  await screen.findAllByText(
    "Could not confirm the move. Check the category list.",
  );
  expect(account.readTeamSidebar).not.toHaveBeenCalled();
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Check the list" }),
  );
  await within(teams).findByRole("button", { name: "Home" });
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test("fresh partial placement releases only placed rows and accepts a new deliberate move", async () => {
  const { account, remote } = start({ group: true });
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  const designRow = within(
    screen.getByRole("region", { name: "Direct messages" }),
  ).getByRole("button", { name: "Design" });
  fireEvent.keyDown(designRow, { key: "Enter", ctrlKey: true, metaKey: true });
  const teamsID = remote
    .get(winter)
    ?.find((row) => row.displayName === "Teams")?.id;
  account.moveSidebarChannels
    .mockImplementationOnce(async (team, id, ids) => {
      moveInsideCatalog(remote, team, id, ids);
      // Another client moves just one of the selected rows before readback.
      moveInsideCatalog(remote, team, studio, [design]);
    })
    .mockImplementation(async (team, id, ids) =>
      moveInsideCatalog(remote, team, id, ids),
    );
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  await screen.findAllByText(
    "“Teams” now contains 1 of 2 selected conversations.",
  );
  expect(
    within(teams)
      .getByRole("button", { name: "Home" })
      .hasAttribute("aria-pressed"),
  ).toBe(false);
  expect(within(teams).queryByRole("button", { name: "Design" })).toBeNull();
  const remaining = within(
    screen.getByRole("region", { name: "Studio" }),
  ).getByRole("button", { name: "Design" });
  expect(remaining.getAttribute("aria-pressed")).toBe("true");
  expect(account.moveSidebarChannels).toHaveBeenCalledExactlyOnceWith(
    winter,
    teamsID,
    [home, design],
    "menu",
    expect.any(AbortSignal),
  );
  const next = await openMove("Design");
  fireEvent.click(next.getByRole("button", { name: "Teams" }));
  await within(teams).findByRole("button", { name: "Design" });
  expect(account.moveSidebarChannels).toHaveBeenCalledTimes(2);
  expect(account.moveSidebarChannels).toHaveBeenLastCalledWith(
    winter,
    teamsID,
    [design],
    "menu",
    expect.any(AbortSignal),
  );
  expect(remote.get(winter)?.[0].channelIds).toEqual([design, home]);
});

test("the post-ACK move check waits for an older catalog read and starts its own read", async () => {
  const { account, remote, local } = start();
  await draft();
  await create("Teams");
  fireEvent.click(save());
  const teams = await screen.findByRole("region", { name: "Teams" });
  const earlier = deferred();
  const entered = deferred();
  account.refreshTeamSidebar
    .mockClear()
    .mockImplementationOnce(async (team) => {
      const beforeMove = remote.get(team) ?? [];
      entered.release();
      await earlier.promise;
      local.set(team, beforeMove);
      return true;
    });
  await create("Projects");
  fireEvent.click(save());
  await entered.promise;
  fireEvent.click(editor().getByText("Close", { exact: true }));

  account.moveSidebarChannels.mockImplementationOnce(
    async (team, target, ids) => moveInsideCatalog(remote, team, target, ids),
  );
  fireEvent.click(
    (await openMove("Home")).getByRole("button", { name: "Teams" }),
  );
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
  expect(account.refreshTeamSidebar).toHaveBeenCalledOnce();
  expect(within(teams).queryByRole("button", { name: "Home" })).toBeNull();
  await act(async () => earlier.release());
  await within(teams).findByRole("button", { name: "Home" });
  expect(await screen.findByRole("region", { name: "Projects" })).toBeTruthy();
  expect(account.refreshTeamSidebar.mock.calls.map(([team]) => team)).toEqual([
    winter,
    winter,
  ]);
  expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
});

test.each(["write", "read"])(
  "a failing %s from the previous team cannot reopen its uncertain move",
  async (stage) => {
    const { account, remote } = start();
    await draft();
    await create("Teams");
    fireEvent.click(save());
    await screen.findByRole("region", { name: "Teams" });
    const held = deferred();
    const entered = deferred();
    let signal: AbortSignal | undefined;
    async function fail() {
      entered.release();
      await held.promise;
      throw new TypeError("Late network failure", { cause: "network" });
    }
    account.moveSidebarChannels.mockImplementationOnce(
      async (team, category, ids, _placement, active) => {
        moveInsideCatalog(remote, team, category, ids);
        if (stage === "write") {
          signal = active;
          await fail();
        }
      },
    );
    if (stage === "read")
      account.refreshTeamSidebar.mockImplementationOnce(
        async (_team, active) => {
          signal = active;
          return fail();
        },
      );
    fireEvent.click(
      (await openMove("Home")).getByRole("button", { name: "Teams" }),
    );
    await entered.promise;
    fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Summer",
      }),
    );
    await screen.findByRole("heading", { name: "Other", level: 1 });
    expect(signal?.aborted).toBe(true);
    const reads = account.refreshTeamSidebar.mock.calls.length;
    await act(async () => held.release());
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(reads);
    expect(account.moveSidebarChannels).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Could not confirm the move/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Teams" })).toBeNull();
  },
);

test("the direct message menu saves the account limit, and custom sorting follows the confirmed team catalog", async () => {
  const { account, remote, resize } = start({ group: true });
  const updateCategory = vi.fn(
    async (
      _team: string,
      id: string,
      change: { field: "sorting"; value: string },
    ) => {
      const row = remote.get(winter)?.find((item) => item.id === id);
      if (!row) throw Error("Unknown category");
      Object.assign(row, { [change.field]: change.value });
    },
  );
  const updateLimit = vi.fn(
    async (setting: { kind: "conversationLimit"; value: number }) => {
      const state = await account.readWorkspaceSettings();
      account.readWorkspaceSettings.mockResolvedValue({
        ...state,
        preferences: { ...state.preferences, limit: setting.value },
      });
    },
  );
  Object.assign(account, {
    updateSidebarCategory: updateCategory,
    updateSidebarDisplaySetting: updateLimit,
  });
  await draft();
  expect(screen.queryByRole("button", { name: /^Drafts/ })).toBeNull();
  const opener = await screen.findByRole("button", {
    name: "Direct message actions",
  });
  const dialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(opener);
  expect(
    dialog()
      .getAllByRole("button")
      .map((item) => item.textContent)
      .filter(Boolean),
  ).toEqual([
    ...(isMobile ? ["Move up", "Move down"] : []),
    "Sort byMost recent activity",
    "Show40",
    "Write a message",
  ]);
  fireEvent.click(dialog().getByRole("button", { name: /^Show/ }));
  expect(
    dialog().getByRole("button", { name: "40" }).getAttribute("aria-current"),
  ).toBe("true");
  fireEvent.click(dialog().getByRole("button", { name: "40" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateLimit).toHaveBeenCalledExactlyOnceWith(
    { kind: "conversationLimit", value: 40 },
    expect.any(AbortSignal),
  );
  updateLimit.mockClear();
  resize(390);
  const nav = screen.queryByRole("button", { name: "Channels" });
  if (nav) fireEvent.click(nav);
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct message actions" }),
  );
  expect(dialog().getByRole("button", { name: /Show.*40/ })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  resize(1180);
  fireEvent.click(
    await screen.findByRole("button", { name: "Direct message actions" }),
  );
  fireEvent.click(dialog().getByRole("button", { name: /^Show/ }));
  fireEvent.click(dialog().getByRole("button", { name: "10" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateLimit).toHaveBeenCalledExactlyOnceWith(
    { kind: "conversationLimit", value: 10 },
    expect.any(AbortSignal),
  );
  fireEvent.click(opener);
  expect(dialog().getByRole("button", { name: /Show.*10/ })).toBeTruthy();
  fireEvent.click(dialog().getByRole("button", { name: /^Sort by/ }));
  expect(dialog().queryByRole("button", { name: "Manually" })).toBeNull();
  fireEvent.click(dialog().getByRole("button", { name: "Close" }));
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: /^Sort by/ }),
  );
  fireEvent.click(
    dialog().getByRole("button", { name: "Most recent activity" }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(updateCategory).toHaveBeenCalledExactlyOnceWith(
    winter,
    studio,
    { field: "sorting", value: "recent" },
    expect.any(AbortSignal),
  );
  expect(
    (await menu("Studio")).getByRole("button", {
      name: /Sort by.*Most recent activity/,
    }),
  ).toBeTruthy();
});

test("a delayed mark as read closes the menu and leaves unrelated commands available", async () => {
  const { account } = start({ unreadHome: true });
  const held = deferred();
  const mark = vi.fn(async () => {
    await held.promise;
    return { order: "1", times: { [home]: 100 } };
  });
  Object.assign(account, { recordChannelsRead: mark });
  await draft();
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Mark as read" }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  const reopened = await menu("Home");
  expect(
    reopened.getByRole<HTMLButtonElement>("button", { name: "Mark as unread" })
      .disabled,
  ).toBe(true);
  expect(
    reopened.getByRole<HTMLButtonElement>("button", { name: "Move to…" })
      .disabled,
  ).toBe(false);
  expect(mark).toHaveBeenCalledExactlyOnceWith(
    [home],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await act(async () => held.release());
});

test.each(["GET", "PUT"])(
  "a refused category %s retires only the scope denied by the server",
  async (deniedMethod) => {
    const { account } = start();
    const methods: string[] = [];
    const categories = {
      order: [studio],
      categories: [
        {
          id: studio,
          user_id: user,
          team_id: winter,
          type: "custom",
          display_name: "Studio",
          channel_ids: [home],
          sort_order: 0,
          sorting: "manual",
          muted: false,
          collapsed: false,
        },
      ],
    };
    const signed = new ChannelsApi(
      new Configuration({
        basePath: "https://chat.example.test",
        fetchApi: async (_input, options) => {
          const method = options?.method ?? "GET";
          methods.push(method);
          return method === deniedMethod
            ? new Response(null, { status: 403 })
            : Response.json(categories);
        },
      }),
    );
    const edits = accountCategoryEdits(signed, user, (_team, run, signal) =>
      run(signal ?? new AbortController().signal),
    );
    Object.assign(account, {
      updateSidebarCategory: edits.updateSidebarCategory,
    });
    await draft();
    fireEvent.click(
      (await menu("Studio")).getByRole("button", { name: /^Sort by/ }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Most recent activity",
      }),
    );
    if (deniedMethod === "GET") {
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Actions for Studio" }),
        ).toBeNull(),
      );
      expect(methods).toEqual(["GET"]);
    } else {
      await waitFor(() => expect(methods).toEqual(["GET", "PUT"]));
      expect(
        (await menu("Studio")).getByRole("button", { name: /Sort by.*Manual/ }),
      ).toBeTruthy();
    }
  },
);

test("a pending rename reserves its former and proposed names for other categories", async () => {
  const { account } = start({ extra: [category("p".repeat(26), "Projects")] });
  const reply = deferred();
  const write = vi.fn(async () => {
    await reply.promise;
    throw new ResponseError(new Response(null, { status: 403 }));
  });
  Object.assign(account, { updateSidebarCategory: write });
  await draft();
  async function rename(label: string) {
    fireEvent.click(
      (await menu(label)).getByRole("button", { name: "Rename" }),
    );
    return within(screen.getByRole("dialog"));
  }
  const first = await rename("Studio");
  fireEvent.change(first.getByRole("textbox"), {
    target: { value: "Design studio" },
  });
  fireEvent.click(first.getByRole("button", { name: "Done" }));
  const second = await rename("Projects");
  for (const value of ["studio", "Design studio"]) {
    fireEvent.change(second.getByRole("textbox"), { target: { value } });
    expect(
      second.getByRole<HTMLButtonElement>("button", { name: "Done" }).disabled,
    ).toBe(true);
    expect(second.getByRole("alert").textContent).toBe("Enter a unique name.");
  }
  await act(async () => reply.release());
  await screen.findByRole("heading", { name: "Studio" });
  expect(
    second.getByRole<HTMLButtonElement>("button", { name: "Done" }).disabled,
  ).toBe(false);
  expect(write).toHaveBeenCalledOnce();
});

test.each([
  [false, "sidebar"],
  [true, "sidebar"],
  [false, "heading"],
] as const)(
  "leave retires its editor through a failed refresh, newer navigation %s, from %s",
  async (navigate, source) => {
    const { account } = start();
    Object.assign(account, {
      readOwnChannelMembership: vi
        .fn()
        .mockResolvedValueOnce("absent")
        .mockResolvedValue("member"),
      reconcileChannelMembership: vi.fn().mockResolvedValue(true),
    });
    await draft();
    fireEvent.click(await screen.findByRole("button", { name: "Design" }));
    const composer = await screen.findByRole("textbox", {
      name: "Message #Design…",
    });
    fireEvent.change(composer, { target: { value: "local draft" } });
    const held = deferred();
    account.changeOwnMembership.mockImplementation(async () => {
      await held.promise;
      return { kind: "applied" as const };
    });
    if (source === "heading") {
      fireEvent.click(
        screen.getByRole("button", { name: "Channel menu, Design" }),
      );
      fireEvent.click(screen.getByRole("menuitem", { name: "Leave channel" }));
    } else {
      fireEvent.click(
        (await menu("Design")).getByRole("button", { name: "Leave channel" }),
      );
    }
    account.refreshTeamSidebar.mockRejectedValueOnce(Error("offline"));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    );
    const destination = navigate ? "Message #Third channel…" : "Message #Home…";
    if (navigate)
      fireEvent.click(
        await screen.findByRole("button", { name: "Third channel" }),
      );
    await act(async () => held.release());
    const retry = await screen.findByRole("button", { name: "Check the list" });
    expect(
      screen.queryByRole("button", { name: "Actions for Design" }),
    ).toBeNull();
    expect(
      screen.queryByRole("textbox", { name: "Message #Design…" }),
    ).toBeNull();
    const next = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: destination,
    });
    expect(next.value).not.toBe("local draft");
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "Actions for Design" });
    expect(screen.getByRole("textbox", { name: destination })).toBe(next);
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  },
);

test.each([1180, 390])(
  "cancelling private-channel leave restores the heading menu and draft at %s px",
  async (width) => {
    const { account } = start({ width, homeKind: "P" });
    const opener = await screen.findByRole("button", {
      name: "Channel menu, Home",
    });
    const draft = await screen.findByRole<HTMLTextAreaElement>("textbox");
    fireEvent.change(draft, { target: { value: "private draft" } });
    fireEvent.click(opener);
    const channelMenu = screen.getByRole("menu", { name: "Channel menu" });
    const items = within(channelMenu).getAllByRole("menuitem");
    const leave = within(channelMenu).getByRole("menuitem", {
      name: "Leave channel",
    });
    expect(items.at(-1)).toBe(leave);
    expect(leave.hasAttribute("data-destructive")).toBe(true);
    const [first] = items;
    if (!first) throw Error("No channel menu items");
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement).toBe(leave);
    fireEvent.click(leave);
    const prompt = screen.getByRole("dialog", {
      name: "Leave private channel?",
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(within(prompt).getByText(/need another invitation/)).toBeTruthy();
    expect(document.activeElement).toBe(
      within(prompt).getByRole("button", { name: "Cancel" }),
    );
    fireEvent.keyDown(prompt, { key: "Escape" });
    expect(document.activeElement).toBe(
      screen.getByRole("menuitem", { name: "Leave channel" }),
    );
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(document.activeElement).toBe(opener);
    expect(draft.value).toBe("private draft");
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test.each([
  { channel: "Town Square", homeName: "town-square", canMute: true },
  { channel: "archived", archivedHome: true, canMute: false },
  { channel: "group-constrained", groupConstrained: true, canMute: true },
])(
  "heading command availability for a $channel channel",
  async ({ canMute, ...options }) => {
    start(options);
    fireEvent.click(
      await screen.findByRole("button", { name: "Channel menu, Home" }),
    );
    expect(
      screen.queryByRole("menuitem", { name: "Leave channel" }),
    ).toBeNull();
    expect(Boolean(screen.queryByRole("menuitem", { name: "Mute" }))).toBe(
      canMute,
    );
  },
);

test.each(["heading", "sidebar", "quick actions"])(
  "a guest can open and cancel the leave prompt from the %s",
  async (source) => {
    const { account } = start({
      width: source === "quick actions" ? 390 : 1180,
    });
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "system_guest",
      definitions: [
        {
          name: "writer",
          permissions: ["create_post", "read_channel_content"],
        },
      ],
    });
    await draft();
    if (source !== "sidebar") {
      const quick = source === "quick actions";
      fireEvent.click(
        screen.getByRole("button", {
          name: quick ? "Channel actions" : "Channel menu, Home",
        }),
      );
      fireEvent.click(
        screen.getByRole(quick ? "button" : "menuitem", {
          name: "Leave channel",
        }),
      );
    } else {
      fireEvent.click(
        (await menu("Home")).getByRole("button", { name: "Leave channel" }),
      );
    }
    const prompt = screen.getByRole("dialog", { name: "Leave channel?" });
    fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }));
    expect(prompt.isConnected).toBe(false);
    expect(account.changeOwnMembership).not.toHaveBeenCalled();
  },
);

test("the heading keeps mute and leave unavailable offline", async () => {
  const { account } = start();
  await draft();
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  onTestFinished(() => network.mockRestore());
  onlineChange(false);
  fireEvent.click(screen.getByRole("button", { name: "Channel menu, Home" }));
  for (const name of ["Mute", "Leave channel"]) {
    const item = screen.getByRole("menuitem", { name });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
  }
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.updateChannelNotifications).not.toHaveBeenCalled();
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

function startMute(width = 1180, applied = true, initiallyMuted = false) {
  const { account, resize } = start({ width });
  const held = deferred();
  let muted = initiallyMuted;
  const baseRead = account.readTeamSidebar.getMockImplementation();
  if (!baseRead) throw Error("No sidebar fixture");
  account.readTeamSidebar.mockImplementation(async (id) => {
    const snapshot = await baseRead(id);
    return (
      snapshot && {
        ...snapshot,
        data: {
          ...snapshot.data,
          channels: snapshot.data.channels.map((room) =>
            room.id === home ? { ...room, muted } : room,
          ),
        },
      }
    );
  });
  account.updateChannelNotifications.mockImplementation(
    async (_id, changes) => {
      await held.promise;
      if (applied) muted = changes.markUnread === "mention";
    },
  );
  return { account, held, resize };
}

function emulateLegacyFocus(focusVisible = true) {
  const supports = vi
    .spyOn(CSS, "supports")
    .mockImplementation(
      (query) => focusVisible && query === "selector(:focus-visible)",
    );
  onTestFinished(() => supports.mockRestore());
}

test("keyboard input reveals a muted row action that kept focus after a pointer dismissal", async () => {
  emulateLegacyFocus(false);
  startMute(1180, true, true);
  await draft();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const trigger = screen.getByRole("button", { name: "Actions for Home" });
  const user = userEvent.setup();
  await user.click(trigger);
  await user.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }),
  );
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest("li")?.dataset.sidebarFocus).toBeUndefined();
  await user.keyboard("{ArrowDown}");
  expect(trigger.closest("li")?.dataset.sidebarFocus).toBe("menu");
});

test("Escape restores visible focus to a muted row's pointer-opened menu button", async () => {
  emulateLegacyFocus(false);
  startMute(1180, true, true);
  await draft();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const trigger = screen.getByRole("button", { name: "Actions for Home" });
  const user = userEvent.setup();
  await user.click(trigger);
  await user.unhover(trigger);
  await user.keyboard("{Escape}");
  expect(document.activeElement).toBe(trigger);
  expect(trigger.closest("li")?.dataset.sidebarFocus).toBe("menu");
  await user.tab();
  expect(trigger.closest("li")?.dataset.sidebarFocus).toBeUndefined();
});

test("removing a focused menu button restores the muted row on resize", async () => {
  emulateLegacyFocus();
  const { resize } = startMute(1180, true, true);
  await draft();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const row = await screen.findByRole("button", { name: "Home Muted" });
  row.focus();
  await userEvent.setup().tab();
  const opener = screen.getByRole("button", { name: "Actions for Home" });
  expect(document.activeElement).toBe(opener);
  expect(row.closest("li")?.dataset.sidebarFocus).toBe("menu");
  resize(700);
  expect(opener.isConnected).toBe(false);
  resize(1180);
  const restored = await screen.findByRole("button", { name: "Home Muted" });
  expect(restored.closest("li")?.dataset.sidebarFocus).toBeUndefined();
});

test("the header and sidebar share a pending mute and the confirmed setting", async () => {
  emulateLegacyFocus();
  const { account, held } = startMute();
  await draft();
  const opener = screen.getByRole("button", { name: "Channel menu, Home" });
  fireEvent.click(opener);
  const items = screen.getAllByRole("menuitem");
  const mute = screen.getByRole("menuitem", { name: "Mute" });
  expect(
    items[
      items.indexOf(screen.getByRole("menuitem", { name: "Notifications" })) + 1
    ],
  ).toBe(mute);
  fireEvent.click(mute);
  expect(document.activeElement).toBe(opener);
  const rowMenu = await menu("Home");
  const blocked = rowMenu.getByRole<HTMLButtonElement>("button", {
    name: "Unmute",
  });
  expect(blocked.disabled).toBe(true);
  await act(async () => held.release());
  expect(blocked.disabled).toBe(false);
  fireEvent.click(rowMenu.getByRole("button", { name: "Close" }));
  const muted = screen.getByRole("button", { name: "Home Muted" });
  expect(muted.hasAttribute("data-muted")).toBe(true);
  expect(
    muted.querySelectorAll(".sidebar-conversation-row__icon"),
  ).toHaveLength(1);
  const item = muted.closest("li");
  const actions = screen.getByRole("button", { name: "Actions for Home" });
  const keyboard = userEvent.setup();
  muted.focus();
  expect(item?.dataset.sidebarFocus).toBe("row");
  await keyboard.tab();
  expect(document.activeElement).toBe(actions);
  expect(item?.dataset.sidebarFocus).toBe("menu");
  await keyboard.keyboard("{Enter}");
  expect(item?.hasAttribute("data-sidebar-focus")).toBe(false);
  expect(item?.hasAttribute("data-sidebar-menu-open")).toBe(true);
  await keyboard.keyboard("{Escape}");
  expect(item?.hasAttribute("data-sidebar-menu-open")).toBe(false);
  await keyboard.tab();
  expect(item?.hasAttribute("data-sidebar-focus")).toBe(false);
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("menuitem", { name: "Unmute" }));
  expect(
    account.updateChannelNotifications.mock.calls.map(([id, changes]) => [
      id,
      changes,
    ]),
  ).toEqual([
    [home, { markUnread: "mention" }],
    [home, { markUnread: "all" }],
  ]);
  expect(
    (await menu("Home")).getByRole("button", { name: "Mute" }),
  ).toBeTruthy();
  expect(muted.hasAttribute("data-muted")).toBe(false);
});

test.runIf(isMobile).each([true, false])(
  "mute feedback after a lost reply waits for the readback, applied=%s",
  async (applied) => {
    const { account, held } = startMute(390, applied);
    const readback = deferred();
    const write = account.updateChannelNotifications.getMockImplementation();
    const refresh = account.refreshTeamSidebar.getMockImplementation();
    if (!write || !refresh) throw Error("No mute fixture");
    account.updateChannelNotifications.mockImplementationOnce(
      async (...args) => {
        await write(...args);
        throw new TypeError("Network request failed");
      },
    );
    await draft();
    account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
      await readback.promise;
      return refresh(...args);
    });
    const opener = screen.getByRole("button", { name: "Channel menu, Home" });
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
    await act(async () => held.release());
    const failure = "Could not confirm the change.";
    expect(screen.queryByText(failure)).toBeNull();
    expect(screen.queryByText("Channel muted")).toBeNull();
    await act(async () => readback.release());
    expect(screen.getByText(applied ? "Channel muted" : failure)).toBeTruthy();
    expect(screen.queryByText(applied ? failure : "Channel muted")).toBeNull();
    fireEvent.click(opener);
    const mute = screen.getByRole("menuitem", {
      name: applied ? "Unmute" : "Mute",
    });
    expect(mute.getAttribute("aria-disabled")).toBeNull();
    expect(account.updateChannelNotifications).toHaveBeenCalledOnce();
  },
);

test.runIf(isMobile)(
  "a heading mute with failed readback can be checked without writing again",
  async () => {
    const { account, held } = startMute(390);
    await draft();
    account.refreshTeamSidebar.mockResolvedValueOnce(false);
    const opener = screen.getByRole("button", { name: "Channel menu, Home" });
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
    await act(async () => held.release());
    expect(screen.queryByText("Channel muted")).toBeNull();
    fireEvent.click(opener);
    const check = screen.getByRole("menuitem", { name: "Check mute setting" });
    expect(check.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(check);
    await screen.findByText("Channel muted");
    fireEvent.click(opener);
    expect(screen.getByRole("menuitem", { name: "Unmute" })).toBeTruthy();
    expect(account.updateChannelNotifications).toHaveBeenCalledOnce();
  },
);

test.runIf(isMobile)(
  "a pending heading mute is checked on return to the channel team",
  async () => {
    vi.stubGlobal("innerWidth", 844);
    vi.stubGlobal("innerHeight", 390);
    const { account, held } = startMute(844);
    await draft();
    fireEvent.click(screen.getByRole("button", { name: "Channel menu, Home" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
    await switchTeam("Winter", "Summer");
    account.refreshTeamSidebar.mockClear();
    await act(async () => held.release());
    expect(screen.queryByText("Channel muted")).toBeNull();
    expect(
      account.refreshTeamSidebar.mock.calls.some(([team]) => team === winter),
    ).toBe(false);
    await switchTeam("Summer", "Winter");
    await screen.findByText("Channel muted");
    expect(account.refreshTeamSidebar).toHaveBeenCalledWith(
      winter,
      expect.any(AbortSignal),
    );
    expect(account.updateChannelNotifications).toHaveBeenCalledOnce();
  },
);

test.runIf(isMobile).each([
  {
    width: 390,
    height: 720,
    applied: true,
    message: "Channel muted",
    option: "Unmute",
  },
  {
    width: 390,
    height: 720,
    applied: false,
    message: "Could not confirm the change.",
    option: "Mute",
  },
  {
    width: 844,
    height: 390,
    applied: true,
    message: "Channel muted",
    option: "Unmute",
  },
])(
  "mute feedback waits for the reopened sheet at $width × $height, applied=$applied",
  async ({ width, height, applied, message, option }) => {
    vi.stubGlobal("innerWidth", width);
    vi.stubGlobal("innerHeight", height);
    const { held } = startMute(width, applied);
    await draft();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const opener = screen.getByRole("button", { name: "Channel menu, Home" });
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("menuitem", { name: "Mute" }));
    fireEvent.click(opener);
    const reopened = screen.getByRole("dialog", { name: "Home" });
    expect(reopened.getAttribute("data-presentation")).toBe("actions");
    await act(async () => held.release());
    expect(screen.queryByText(message)).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(workspaceFeedbackDuration + 1);
    });
    expect(screen.getByRole("menuitem", { name: option })).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await act(async () => {});
    expect(
      screen.getByText(message).closest("[data-shown='true']"),
    ).toBeTruthy();
  },
);

test.each(["acknowledged", "dialog", "sidebar", "reopened"] as const)(
  "joining from Available opens the channel after leave verification failed, recovery via %s",
  async (path) => {
    const { account } = start();
    const changes = createChannelMembershipChanges();
    account.watchChannelLeave = changes.watchLeave;
    account.needsChannelJoinCheck.mockImplementation(changes.needsJoinCheck);
    let member = true;
    let locallyJoined = true;
    Object.assign(account, {
      reconcileChannelMembership: async () => {
        locallyJoined = member;
        return true;
      },
      readOwnChannelMembership: async () => (member ? "member" : "absent"),
    });
    account.readSavedTeamRoles.mockResolvedValue({
      systemRoles: "",
      definitions: [
        {
          name: "writer",
          permissions: [
            "create_post",
            "read_channel_content",
            "list_team_channels",
            "join_public_channels",
          ],
        },
      ],
    });
    account.readChannelDirectoryPage.mockResolvedValue({
      items: [
        {
          id: design,
          name: "design",
          displayName: "Design",
          kind: "O",
          deleteAt: 0,
          header: "",
          purpose: "",
        },
      ],
      hasMore: false,
    });
    account.changeOwnMembership.mockImplementation(async (target, action) => {
      member = action === "join";
      if (target.kind !== "channel") throw Error("Expected channel");
      const write = changes.beginWrite(target.teamId, target.id);
      if (member && path !== "acknowledged") {
        write.requireJoinCheck();
        write.finish();
        return { kind: "unconfirmed" };
      }
      locallyJoined = member;
      if (member) write.markJoined();
      write.finish();
      return { kind: "applied" };
    });
    const previousRead = account.readTeamSidebar.getMockImplementation();
    account.readTeamSidebar.mockImplementation(async (team) => {
      const saved = await previousRead?.(team);
      if (!saved || locallyJoined) return saved ?? null;
      return {
        ...saved,
        data: {
          ...saved.data,
          channels: saved.data.channels.filter((room) => room.id !== design),
        },
      };
    });
    await draft();
    const refresh = account.refreshTeamSidebar.getMockImplementation();
    account.refreshTeamSidebar.mockImplementation(async (...args) => {
      const checks = await changes.verifyPendingJoins(args[0], async () => {
        locallyJoined = member;
        return member ? "member" : "absent";
      });
      const publish = changes.beginCatalog(args[0], args[1]);
      if (args[2]?.state === "absent") throw Error("offline");
      const ok = await refresh?.(...args);
      const readStored = () => account.readTeamSidebar(args[0]);
      const snapshot = await readStored();
      if (ok && snapshot) {
        checks.validate(snapshot.data.channels);
        await checks.stored(readStored);
        if (locallyJoined) await publish(snapshot.data.channels, readStored);
      }
      return ok;
    });
    fireEvent.click(
      (await menu("Design")).getByRole("button", { name: "Leave channel" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    );
    await screen.findByRole("button", { name: "Check the list" });
    expect(
      screen.queryByRole("button", { name: "Actions for Design" }),
    ).toBeNull();
    if (path === "sidebar") {
      const before = account.refreshTeamSidebar.mock.calls.length;
      fireEvent.click(
        (await menu("Studio")).getByRole("button", { name: "Mute category" }),
      );
      await waitFor(() =>
        expect(account.refreshTeamSidebar.mock.calls.length).toBeGreaterThan(
          before,
        ),
      );
    }
    fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
    fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
    fireEvent.click(await screen.findByRole("tab", { name: "Available" }));
    fireEvent.click(await screen.findByRole("button", { name: "Design" }));
    fireEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", {
        name: "Join",
      }),
    );
    if (path === "sidebar") {
      await screen.findByRole("button", { name: "Check membership" });
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      fireEvent.click(
        await screen.findByRole("button", { name: "Check the list" }),
      );
      await screen.findByRole("button", { name: "Actions for Design" });
      const nav = within(
        screen.getByRole("region", { name: "Channel categories" }),
      );
      fireEvent.click(nav.getByRole("button", { name: "Design" }));
    } else if (path === "dialog" || path === "reopened") {
      if (path === "reopened") {
        await screen.findByRole("button", { name: "Check membership" });
        fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
        fireEvent.click(await screen.findByRole("button", { name: "Design" }));
        expect(
          within(await screen.findByRole("dialog")).queryByRole("button", {
            name: "Join",
          }),
        ).toBeNull();
      }
      fireEvent.click(
        await screen.findByRole("button", { name: "Check membership" }),
      );
    }
    await screen.findByRole("textbox", { name: "Message #Design…" });
    expect(
      screen.getByRole("button", { name: "Actions for Design" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Check the list" })).toBeNull();
    expect(
      account.changeOwnMembership.mock.calls.map(([, change]) => change),
    ).toEqual(["leave", "join"]);
  },
);

test("the directory and drafts share a confirmed leave while its local receipt is pending", async () => {
  const { account } = start();
  const openFiles = account.openDraftFileWorkspace;
  account.openDraftFileWorkspace = async () => {
    const files = await openFiles();
    files.readWorkingDrafts.mockResolvedValue({
      kind: "list",
      server: { kind: "available" },
      drafts: [home, design].map((channelId) => ({
        channelId,
        rootId: null,
        origin: "local" as const,
        message:
          channelId === design ? "Unsent Design draft" : "Unsent Home draft",
        editedAt: 100,
        fileCount: 0,
        serverAlternative: null,
      })),
    });
    return files;
  };
  account.changeOwnMembership.mockResolvedValue({
    kind: "localPending",
    release: vi.fn(),
    retryLocal: vi.fn().mockResolvedValue({ kind: "localPending" }),
  });
  Object.assign(account, {
    readOwnChannelMembership: vi.fn().mockResolvedValue("absent"),
  });
  await draft();
  const supportsDraftList = isAndroid || usesMacOSOverlay;
  if (supportsDraftList)
    await screen.findByRole("button", { name: /Drafts.*2/ });
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  await screen.findByRole("button", { name: "Check the list" });
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Channel directory" }));
  const joined = within(
    await screen.findByRole("list", { name: "My channels" }),
  );
  expect(joined.queryByRole("button", { name: /Design, / })).toBeNull();
  expect(joined.getByRole("button", { name: /Home, / })).toBeTruthy();
  if (supportsDraftList) {
    fireEvent.click(await screen.findByRole("button", { name: /Drafts.*1/ }));
    await screen.findByText("Unsent Home draft");
    expect(screen.queryByText("Unsent Design draft")).toBeNull();
  }
  expect(account.changeOwnMembership).toHaveBeenCalledOnce();
});

test("a refreshed read boundary preserves mentions received during mark-read", async () => {
  const { account } = start({ unreadHome: true });
  const held = deferred();
  let advanced = false;
  const snapshot = account.readTeamSidebar.getMockImplementation();
  account.readTeamSidebar.mockImplementation(async (team) => {
    const saved = await snapshot?.(team);
    if (!saved) return null;
    return {
      ...saved,
      data: {
        ...saved.data,
        channels: saved.data.channels.map((room) =>
          room.id === home
            ? {
                ...room,
                msgCount: advanced ? 10 : 9,
                msgCountRoot: advanced ? 10 : 9,
                totalMsgCount: advanced ? 11 : 10,
                totalMsgCountRoot: advanced ? 11 : 10,
              }
            : room,
        ),
      },
    };
  });
  Object.assign(account, {
    recordChannelsRead: vi.fn(async () => {
      await held.promise;
      return { order: "1", times: { [home]: 100 } };
    }),
    updateChannelNotifications: vi.fn(async () => {
      advanced = true;
    }),
  });
  await draft();
  await screen.findByRole("button", { name: /Home.*Mentions: 1/i });
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Mark as read" }),
  );
  expect(
    screen.queryByRole("button", { name: /Home.*Mentions: 1/i }),
  ).toBeNull();
  fireEvent.click((await menu("Design")).getByRole("button", { name: "Mute" }));
  await screen.findByRole("button", { name: /Home.*Mentions: 1/i });
  await act(async () => held.release());
});

test("rejecting an optimistic rename preserves a pending mute and the latest category data", async () => {
  const { account } = start();
  const rename = deferred(),
    mute = deferred();
  const change = vi.fn(
    async (_team: string, _id: string, patch: { field: string }) => {
      if (patch.field === "displayName") {
        await rename.promise;
        throw new ResponseError(new Response(null, { status: 403 }), "refused");
      }
      await mute.promise;
    },
  );
  Object.assign(account, { updateSidebarCategory: change });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Rename" }),
  );
  fireEvent.change(within(screen.getByRole("dialog")).getByRole("textbox"), {
    target: { value: "Project" },
  });
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Done" }),
  );
  expect(screen.getByRole("heading", { name: "Project" })).toBeTruthy();
  fireEvent.click(
    (await menu("Project")).getByRole("button", { name: "Mute category" }),
  );
  await act(async () => rename.release());
  await screen.findByText("Could not confirm the change.");
  expect(
    (await menu("Studio")).getByRole("button", { name: "Unmute category" }),
  ).toBeTruthy();
  await act(async () => mute.release());
});

test("marking a whole category read requests confirmation and muting a row addresses only that channel", async () => {
  const { account } = start({ unreadHome: true });
  const read = vi
    .fn()
    .mockResolvedValue({ order: "1", times: { [home]: 100 } });
  const mute = vi.fn().mockResolvedValue(undefined);
  Object.assign(account, {
    recordChannelsRead: read,
    updateChannelNotifications: mute,
  });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Mark all as read" }),
  );
  expect(read).not.toHaveBeenCalled();
  const confirmation = screen.getByRole("dialog");
  const confirm = within(confirmation).getByRole("button", {
    name: "Mark read",
  });
  if (isMobile) {
    expect(confirmation.dataset.presentation).toBe("task");
    expect(Boolean(confirm.closest("header"))).toBe(!isAndroid);
  }
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(read).toHaveBeenCalledExactlyOnceWith(
    [home],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  fireEvent.click((await menu("Home")).getByRole("button", { name: "Mute" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(mute).toHaveBeenCalledExactlyOnceWith(
    home,
    { markUnread: "mention" },
    expect.any(AbortSignal),
  );
});

test("marking a row read restores focus to its new action button outside Unreads", async () => {
  start({ unreadHome: true, separateUnreads: true });
  await draft();
  const opener = await screen.findByRole("button", {
    name: "Actions for Home",
  });
  expect(opener.closest("section")?.querySelector("h2")?.textContent).toBe(
    "Unreads",
  );
  fireEvent.click(opener);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Mark as read",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  const replacement = screen.getByRole("button", { name: "Actions for Home" });
  expect(replacement.closest("section")?.querySelector("h2")?.textContent).toBe(
    "Studio",
  );
  expect(document.activeElement).toBe(replacement);
});

test.each([true, false])(
  "read rollback restores only focus that stayed on the row, moved focus %s",
  async (moved) => {
    const { account } = start({ unreadHome: true, separateUnreads: true });
    const held = deferred();
    Object.assign(account, {
      recordChannelsRead: vi.fn(async () => {
        await held.promise;
        throw new ResponseError(new Response(null, { status: 403 }));
      }),
    });
    const input = await draft();
    fireEvent.click(
      (await menu("Home")).getByRole("button", { name: "Mark as read" }),
    );
    const optimistic = screen.getByRole("button", { name: "Actions for Home" });
    expect(
      optimistic.closest("section")?.querySelector("h2")?.textContent,
    ).toBe("Studio");
    expect(document.activeElement).toBe(optimistic);
    if (moved) input.focus();
    await act(async () => held.release());
    const restored = screen.getByRole("button", { name: "Actions for Home" });
    expect(restored.closest("section")?.querySelector("h2")?.textContent).toBe(
      "Unreads",
    );
    expect(document.activeElement).toBe(moved ? input : restored);
  },
);

test("retrying the list after marking a category read preserves later unreads", async () => {
  const { account } = start({ unreadHome: true });
  const read = vi
    .fn()
    .mockResolvedValue({ order: "1", times: { [home]: 100 } });
  Object.assign(account, { recordChannelsRead: read });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Mark all as read" }),
  );
  account.refreshTeamSidebar.mockClear().mockResolvedValueOnce(false);
  const dialog = () => within(screen.getByRole("dialog"));
  fireEvent.click(dialog().getByRole("button", { name: "Mark read" }));
  await screen.findByText("Could not read the list. Try checking again.");
  expect(screen.queryByRole("dialog")).toBeNull();
  const reopened = await menu("Studio");
  expect(
    reopened.queryByRole("button", { name: "Mark all as read" }),
  ).toBeNull();
  fireEvent.click(reopened.getByRole("button", { name: "Check the list" }));
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2),
  );
  expect(read).toHaveBeenCalledExactlyOnceWith(
    [home],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(2);
});

test("a signed privacy change replaces the selected channel icon and preserves the conversation", async () => {
  const { account } = start();
  const composer = await draft();
  fireEvent.change(composer, { target: { value: "An open draft" } });
  const row = () =>
    within(screen.getByRole("region", { name: "Studio" })).getByRole("button", {
      name: "Home",
    });
  const icon = () =>
    row()
      .querySelector(".sidebar-conversation-row__icon path")
      ?.getAttribute("d");
  expect(icon()).toBe(channelKindIconPaths.hash);
  expect(row().getAttribute("aria-current")).toBe("page");
  const readSidebar = account.readTeamSidebar.getMockImplementation();
  let confirmed = false;
  account.refreshTeamSidebar.mockImplementationOnce(async (team) => {
    expect(team).toBe(winter);
    confirmed = true;
    return true;
  });
  account.readTeamSidebar.mockImplementation(async (team) => {
    const stored = await readSidebar?.(team);
    if (!stored || team !== winter || !confirmed) return stored ?? null;
    return {
      ...stored,
      data: {
        ...stored.data,
        channels: stored.data.channels.map((channel) =>
          channel.id === home ? { ...channel, kind: "P" as const } : channel,
        ),
      },
    };
  });
  const [receive, delivery] = account.observeChannelEvents.mock.calls[0];
  await act(async () => {
    await receive(
      { kind: "channelPrivacyChanged", teamId: winter, channelId: home },
      delivery,
    );
  });
  await waitFor(() => expect(icon()).toBe(channelKindIconPaths.lock));
  expect(row().getAttribute("aria-description")).toBe("Private channel");
  expect(row().getAttribute("aria-current")).toBe("page");
  expect(await draft()).toBe(composer);
  expect(composer.value).toBe("An open draft");
});

test("a channel privacy refresh completes in its original team after switching teams", async () => {
  const { account } = start();
  await draft();
  const finish = deferred();
  onTestFinished(finish.release);
  const reread = deferred();
  const readSidebar = account.readTeamSidebar.getMockImplementation();
  const refresh = account.refreshTeamSidebar.getMockImplementation();
  let converted = false;
  account.refreshTeamSidebar.mockImplementation(async (team, signal) => {
    if (team !== winter || converted)
      return (await refresh?.(team, signal)) ?? true;
    await finish.promise;
    converted = true;
    return true;
  });
  account.readTeamSidebar.mockImplementation(async (team) => {
    const snapshot = await readSidebar?.(team);
    if (!snapshot) return null;
    if (team !== winter || !converted) return snapshot;
    reread.release();
    return {
      ...snapshot,
      data: {
        ...snapshot.data,
        channels: snapshot.data.channels.map((channel) =>
          channel.id === home
            ? { ...channel, kind: "P" as const, displayName: "Converted home" }
            : channel,
        ),
      },
    };
  });
  const [receive, delivery] = account.observeChannelEvents.mock.calls[0];
  await act(async () => {
    await receive(
      { kind: "channelPrivacyChanged", teamId: winter, channelId: home },
      delivery,
    );
  });
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenCalledWith(
      winter,
      expect.any(AbortSignal),
    ),
  );
  function selectTeam(from: string, to: string) {
    fireEvent.click(screen.getByRole("button", { name: `Team menu, ${from}` }));
    fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: to }),
    );
  }
  selectTeam("Winter", "Summer");
  await screen.findByRole("button", { name: "Team menu, Summer" });
  await act(async () => {
    finish.release();
    await reread.promise;
  });
  expect(
    screen.getByRole("button", { name: "Team menu, Summer" }),
  ).toBeTruthy();
  expect(screen.queryByText("Converted home")).toBeNull();
  selectTeam("Summer", "Winter");
  await screen.findByRole("button", { name: "Team menu, Winter" });
  await waitFor(() =>
    expect(screen.getAllByText("Converted home").length).toBeGreaterThan(0),
  );
});

test("switching teams checks a pending group read before allowing another write", async () => {
  const { account } = start({ group: true });
  const mark = vi
    .fn()
    .mockResolvedValue({ order: "1", times: { [design]: 100 } });
  Object.assign(account, { recordChannelsRead: mark });
  const base = account.readTeamSidebar.getMockImplementation();
  const original = await base?.(winter);
  const channel = original?.data.channels.find((room) => room.id === design);
  if (!channel) throw Error("Missing shared conversation");
  account.readTeamSidebar.mockImplementation(async (team) => {
    const saved = await base?.(team);
    if (!saved) return null;
    return {
      ...saved,
      data: {
        ...saved.data,
        channels: [
          ...saved.data.channels.filter((room) => room.id !== design),
          { ...channel, mentionCount: 1, mentionCountRoot: 1 },
        ],
      },
    };
  });
  await draft();
  const openRow = async () => {
    const trigger = await waitFor(() => {
      const row = document.querySelector<HTMLButtonElement>(
        `[data-sidebar-favorite="${design}"]`,
      );
      if (!row) throw Error("Waiting for shared conversation");
      return row;
    });
    fireEvent.click(trigger);
    return within(screen.getByRole("dialog"));
  };
  const action = (await openRow()).getByRole("button", {
    name: "Mark as read",
  });
  account.refreshTeamSidebar.mockResolvedValue(false);
  fireEvent.click(action);
  await screen.findByText("Could not read the list. Try checking again.");
  fireEvent.click(screen.getByRole("button", { name: "Team menu, Winter" }));
  fireEvent.click(screen.getByRole("button", { name: "Teams and servers" }));
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Summer" }),
  );
  await screen.findByRole("button", { name: "Team menu, Summer" });
  const reopened = await openRow();
  fireEvent.click(
    await reopened.findByRole("button", { name: "Check the list" }),
  );
  expect(mark).toHaveBeenCalledExactlyOnceWith(
    [design],
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await waitFor(() =>
    expect(account.refreshTeamSidebar).toHaveBeenLastCalledWith(
      summer,
      expect.any(AbortSignal),
    ),
  );
});

test("the direct message picker dismisses from the backdrop and restores the draft and opener", async () => {
  start({ group: true });
  const composer = await draft();
  fireEvent.change(composer, { target: { value: "Keep this draft" } });
  const opener = screen.getByRole("button", { name: "Direct message actions" });
  fireEvent.click(opener);
  fireEvent.click(screen.getByRole("button", { name: "Write a message" }));
  const dialog = await screen.findByRole("dialog", {
    name: "New direct message",
  });
  dialog.getBoundingClientRect = () => new DOMRect(200, 200, 500, 500);
  const inside = { clientX: 220, clientY: 220, isPrimary: true, detail: 1 };
  fireEvent.pointerDown(dialog, inside);
  fireEvent.pointerUp(dialog, inside);
  fireEvent.click(dialog, inside);
  expect(dialog.hasAttribute("open")).toBe(true);
  const backdrop = { ...inside, clientX: 190 };
  fireEvent.pointerDown(dialog, backdrop);
  fireEvent.pointerUp(dialog, backdrop);
  fireEvent.click(dialog, backdrop);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(composer.value).toBe("Keep this draft");
});

test("a team-menu recipient picker returns to its visible opener after resize", async () => {
  const { resize } = start();
  await draft();
  const team = screen.getByRole("button", { name: "Team menu, Winter" });
  fireEvent.click(team);
  fireEvent.click(screen.getByRole("button", { name: "Direct message" }));
  const dialog = within(
    await screen.findByRole("dialog", { name: "New direct message" }),
  );
  resize(700);
  expect(team.closest("[data-page]")?.getAttribute("data-page")).toBe(
    "navigation",
  );
  fireEvent.click(dialog.getByRole("button", { name: "Close" }));
  expect(document.activeElement).toBe(team);
});

test("denial reading team membership during leave retires its cached sidebar", async () => {
  const { account } = start();
  account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
  Object.assign(account, {
    readOwnChannelMembership: vi
      .fn()
      .mockRejectedValue(
        new ResponseError(new Response(null, { status: 403 })),
      ),
  });
  await draft();
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  await waitFor(() =>
    expect(
      screen.queryByRole("button", { name: "Actions for Studio" }),
    ).toBeNull(),
  );
  expect(screen.queryByRole("button", { name: "Check the list" })).toBeNull();
});

test("a catalog read started before membership denial cannot restore team controls", async () => {
  const { account } = start({ unreadHome: true });
  Object.assign(account, {
    readOwnChannelMembership: vi
      .fn()
      .mockRejectedValueOnce(
        new ResponseError(new Response(null, { status: 403 })),
      )
      .mockRejectedValue(new Error("offline")),
  });
  await draft();
  const reading = deferred(),
    held = deferred();
  account.refreshTeamSidebar.mockImplementationOnce(async () => {
    reading.release();
    await held.promise;
    return true;
  });
  account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
  fireEvent.click(
    (await menu("Home")).getByRole("button", { name: "Mark as read" }),
  );
  await reading.promise;
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  const controls = () =>
    screen.queryByRole("button", { name: "Actions for Studio" });
  await waitFor(() => expect(controls()).toBeNull());
  await act(async () => held.release());
  expect(controls()).toBeNull();
  expect(screen.queryByRole("button", { name: "Check the list" })).toBeNull();
  const network = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  try {
    await act(async () => onlineChange(false));
    expect(controls()).toBeNull();
    const refreshing = deferred(),
      restored = deferred();
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      refreshing.release();
      await restored.promise;
      return true;
    });
    network.mockReturnValue(true);
    onlineChange(true);
    await refreshing.promise;
    expect(controls()).toBeNull();
    await act(async () => restored.release());
    await screen.findByRole("button", { name: "Actions for Studio" });
  } finally {
    network.mockRestore();
  }
});

test.each([false, true])(
  "returning to a denied team hides its cache, denial after switch %s",
  async (afterSwitch) => {
    const { account } = start();
    const membershipRead = deferred(),
      deny = deferred();
    account.changeOwnMembership.mockResolvedValue({ kind: "applied" });
    Object.assign(account, {
      readOwnChannelMembership: vi
        .fn()
        .mockImplementationOnce(async () => {
          membershipRead.release();
          await deny.promise;
          throw new ResponseError(new Response(null, { status: 403 }));
        })
        .mockRejectedValue(new Error("offline")),
    });
    await draft();
    fireEvent.click(
      (await menu("Design")).getByRole("button", { name: "Leave channel" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    );
    await membershipRead.promise;
    if (afterSwitch) await switchTeam("Winter", "Summer");
    await act(async () => deny.release());
    if (!afterSwitch) {
      await waitFor(() =>
        expect(
          screen.queryByRole("button", { name: "Actions for Studio" }),
        ).toBeNull(),
      );
      await switchTeam("Winter", "Summer");
    }
    const returning = deferred(),
      response = deferred();
    account.refreshTeamSidebar.mockImplementationOnce(async () => {
      returning.release();
      await response.promise;
      throw new Error("offline");
    });
    await switchTeam("Summer", "Winter");
    await returning.promise;
    const studio = () =>
      screen.queryByRole("button", { name: "Actions for Studio" });
    expect(studio()).toBeNull();
    await act(async () => response.release());
    expect(studio()).toBeNull();
  },
);

test.each([false, true])(
  "a narrower desktop retains the team-menu return route, nested %s",
  async (nested) => {
    const { resize } = start();
    await draft();
    const opener = screen.getByRole("button", { name: "Team menu, Winter" });
    fireEvent.click(opener);
    if (nested)
      fireEvent.click(
        screen.getByRole("button", { name: "Teams and servers" }),
      );
    resize(700);
    expect(opener.closest("[data-page]")?.getAttribute("data-page")).toBe(
      "navigation",
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: nested ? "Close team picker" : "Close",
      }),
    );
    expect(document.activeElement).toBe(opener);
  },
);

test.each([403, 404])(
  "denial %s reading the team catalog after mark-read retires the sidebar",
  async (status) => {
    const { account } = start({ unreadHome: true });
    await draft();
    const action = (await menu("Home")).getByRole("button", {
      name: "Mark as read",
    });
    account.refreshTeamSidebar.mockRejectedValueOnce(
      new ResponseError(new Response(null, { status })),
    );
    fireEvent.click(action);
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Actions for Studio" }),
      ).toBeNull(),
    );
    expect(screen.queryByRole("button", { name: "Check the list" })).toBeNull();
  },
);

test.each([false, true])(
  "a proven rejoin repairs an applied native leave, rejoined during catalog refresh %s",
  async (duringRefresh) => {
    const { account } = start();
    let departed = false;
    const reconcile = vi.fn(async () => {
      departed = false;
      return true;
    });
    Object.assign(account, {
      readOwnChannelMembership: vi
        .fn()
        .mockResolvedValue(duringRefresh ? "absent" : "member"),
      reconcileChannelMembership: reconcile,
    });
    await draft();
    const snapshot = account.readTeamSidebar.getMockImplementation();
    account.readTeamSidebar.mockImplementation(async (team) => {
      const saved = await snapshot?.(team);
      if (!saved || !departed) return saved ?? null;
      return {
        ...saved,
        data: {
          ...saved.data,
          channels: saved.data.channels.filter((room) => room.id !== design),
        },
      };
    });
    const reading = deferred(),
      finishRead = deferred();
    if (duringRefresh) {
      const refresh = account.refreshTeamSidebar.getMockImplementation();
      account.refreshTeamSidebar.mockImplementationOnce(async (...args) => {
        reading.release();
        await finishRead.promise;
        if (args[2]?.state === "absent")
          throw new ChannelMembershipChanged("member");
        return refresh?.(...args);
      });
    }
    account.changeOwnMembership.mockImplementation(async () => {
      departed = true;
      return { kind: "applied" as const };
    });
    fireEvent.click(
      (await menu("Design")).getByRole("button", { name: "Leave channel" }),
    );
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Leave channel",
      }),
    );
    if (duringRefresh) {
      await reading.promise;
      await act(async () => finishRead.release());
    }
    await screen.findByText("You’re currently a member of this channel.");
    expect(account.refreshTeamSidebar).toHaveBeenLastCalledWith(
      winter,
      expect.any(AbortSignal),
      { channelId: design, state: "member" },
    );
    expect(reconcile).toHaveBeenCalledExactlyOnceWith(
      winter,
      design,
      "member",
      expect.any(AbortSignal),
    );
    expect(
      (await menu("Design")).getByRole("button", { name: "Leave channel" }),
    ).toBeTruthy();
    expect(account.changeOwnMembership).toHaveBeenCalledOnce();
  },
);

test("narrowing the desktop sidebar preserves the leave alert and its return route", async () => {
  const { resize, account } = start();
  await draft();
  const opener = await screen.findByRole("button", {
    name: "Actions for Design",
  });
  fireEvent.click(opener);
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  const prompt = screen.getByRole("dialog");
  resize(700);
  expect(screen.getByRole("dialog")).toBe(prompt);
  fireEvent.click(within(prompt).getByRole("button", { name: "Cancel" }));
  expect(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  ).toBe(document.activeElement);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("widening a compact header keeps its leave alert and a visible return button", async () => {
  const { resize, account } = start();
  await draft();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  resize(700);
  fireEvent.click(
    await screen.findByRole("button", { name: "Channel actions" }),
  );
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  const alert = screen.getByRole("dialog");
  resize(1180);
  expect(screen.getByRole("dialog")).toBe(alert);
  fireEvent.click(within(alert).getByRole("button", { name: "Cancel" }));
  const menu = within(screen.getByRole("dialog"));
  expect(document.activeElement).toBe(
    menu.getByRole("button", { name: "Leave channel" }),
  );
  fireEvent.click(menu.getByRole("button", { name: "Close" }));
  const opener = screen.getByRole("button", {
    name: isMobile ? "Channel actions" : "Channel menu, Design",
  });
  expect(document.activeElement).toBe(opener);
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
});

test("leave hides the channel immediately and restores it when the server refuses", async () => {
  const { account } = start();
  const reply = deferred();
  account.changeOwnMembership.mockImplementation(async () => {
    await reply.promise;
    return {
      kind: "refused" as const,
      refusal: { status: 403, code: "denied", message: null },
    };
  });
  await draft();
  fireEvent.click(await screen.findByRole("button", { name: "Design" }));
  const composer = await screen.findByRole<HTMLTextAreaElement>("textbox", {
    name: "Message #Design…",
  });
  fireEvent.change(composer, { target: { value: "Keep on refusal" } });
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  expect(
    screen.getByRole("button", { name: "Actions for Design" }),
  ).toBeTruthy();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.queryByRole("button", { name: "Actions for Design" }),
  ).toBeNull();
  await act(async () => reply.release());
  await screen.findByRole("button", { name: "Actions for Design" });
  expect(screen.getByRole("textbox", { name: "Message #Design…" })).toBe(
    composer,
  );
  expect(composer.value).toBe("Keep on refusal");
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
});

test("a newer membership closes the confirmed leave and refreshes the list without leaving again", async () => {
  const { account } = start();
  const receipt = {
    kind: "localPending" as const,
    release: vi.fn().mockResolvedValue(undefined),
    retryLocal: vi.fn(),
  };
  account.changeOwnMembership.mockResolvedValue(receipt);
  Object.assign(account, {
    reconcileChannelMembership: vi.fn().mockResolvedValue(true),
    readOwnChannelMembership: vi
      .fn()
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValue("member"),
  });
  await draft();
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  account.refreshTeamSidebar.mockClear();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  await screen.findByText("Could not read the list. Try checking again.");
  expect(receipt.release).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Actions for Design" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check the list" }));
  await screen.findByText("You’re currently a member of this channel.");
  expect(account.changeOwnMembership).toHaveBeenCalledTimes(1);
  expect(account.refreshTeamSidebar).toHaveBeenCalledTimes(1);
  expect(receipt.release).toHaveBeenCalledOnce();
  expect(receipt.retryLocal).not.toHaveBeenCalled();
});

test("rename rejects the localized heading of a built-in category", async () => {
  const { account } = start();
  const update = vi.fn();
  Object.assign(account, { updateSidebarCategory: update });
  await draft();
  fireEvent.click(
    (await menu("Studio")).getByRole("button", { name: "Rename" }),
  );
  const form = within(screen.getByRole("dialog"));
  fireEvent.change(form.getByRole("textbox"), {
    target: { value: "favorites" },
  });
  expect(form.getByRole("alert").textContent).toBe("Enter a unique name.");
  expect(
    form.getByRole<HTMLButtonElement>("button", { name: "Done" }).disabled,
  ).toBe(true);
  expect(update).not.toHaveBeenCalled();
});

test("a channel leave retries a confirmed local receipt without repeating the server write", async () => {
  const { account } = start();
  const local = {
    kind: "localPending" as const,
    release: vi.fn().mockResolvedValue(undefined),
    retryLocal: vi
      .fn()
      .mockResolvedValueOnce({ kind: "localPending" })
      .mockResolvedValue({ kind: "applied" }),
  };
  const membership = vi.fn().mockResolvedValue("absent");
  Object.assign(account, { readOwnChannelMembership: membership });
  account.changeOwnMembership.mockResolvedValue(local);
  await draft();
  fireEvent.click(
    (await menu("Design")).getByRole("button", { name: "Leave channel" }),
  );
  expect(account.changeOwnMembership).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", {
      name: "Leave channel",
    }),
  );
  await screen.findByText("Could not read the list. Try checking again.");
  expect(local.release).not.toHaveBeenCalled();
  expect(
    screen.queryByRole("button", { name: "Actions for Design" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Check the list" }));
  await waitFor(() => expect(local.release).toHaveBeenCalledOnce());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(account.changeOwnMembership).toHaveBeenCalledExactlyOnceWith(
    { kind: "channel", id: design, teamId: winter },
    "leave",
    expect.any(AbortSignal),
  );
  expect(local.retryLocal).toHaveBeenCalledTimes(2);
  expect(local.release).toHaveBeenCalledOnce();
  expect(membership).toHaveBeenCalledTimes(2);
  expect(membership).toHaveBeenLastCalledWith(
    winter,
    design,
    expect.any(AbortSignal),
  );
});

test("a personal category cannot mark a managed category's unread row as read", async () => {
  start({
    unreadHome: true,
    extra: [category("managed", "Managed", [home], "managed")],
  });
  await draft();
  expect(
    within(screen.getByRole("region", { name: "Managed" })).getByRole(
      "button",
      { name: /^Home/ },
    ),
  ).toBeTruthy();
  expect(
    (await menu("Studio")).getByRole<HTMLButtonElement>("button", {
      name: "Mark all as read",
    }).disabled,
  ).toBe(true);
});

test.each([root.id, null])(
  "mark unread addresses only the signed latest post (%s)",
  async (postId) => {
    const { account } = start();
    const mark = vi.fn().mockResolvedValue(undefined);
    const latest = vi.fn().mockResolvedValue(postId);
    Object.assign(account, {
      markPostUnread: mark,
      readLatestChannelPostId: latest,
    });
    await draft();
    const action = (await menu("Design")).getByRole("button", {
      name: "Mark as unread",
    });
    account.readChannelWindow.mockResolvedValue({
      posts: [root],
      older: { kind: "end" },
      newer: { kind: "end" },
      firstInaccessiblePostTime: 1,
    });
    account.readChannelWindow.mockClear();
    fireEvent.click(action);
    await waitFor(() =>
      expect(latest).toHaveBeenCalledExactlyOnceWith(
        design,
        expect.any(Boolean),
        expect.any(AbortSignal),
      ),
    );
    if (postId)
      await waitFor(() =>
        expect(mark).toHaveBeenCalledExactlyOnceWith(
          design,
          postId,
          expect.any(AbortSignal),
          latest.mock.calls[0][1],
        ),
      );
    else {
      await screen.findByText("Could not confirm the change.");
      expect(mark).not.toHaveBeenCalled();
    }
    expect(account.readChannelWindow).not.toHaveBeenCalled();
  },
);
