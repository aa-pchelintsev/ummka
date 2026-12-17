import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { type ReactNode, useRef, useState } from "react";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { Configuration } from "../../vendor/mattermost/index.js";
import * as platform from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { accountPresence } from "../mattermost/account-presence.ts";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { pictureFormats } from "../mattermost/picture-formats.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import { ChannelsFrame } from "./ChannelsFrame.tsx";
import { DisplayPreferences } from "./display-preferences.ts";
import {
  PublishedAttachments,
  useAttachmentWindow,
} from "./PublishedAttachments.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import {
  type SearchAccount,
  SearchDialog,
  type SearchDraft,
} from "./SearchDialog.tsx";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";
import { useWorkspaceQuickSwitch } from "./WorkspaceQuickSwitch.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const team = {
  id: "t".repeat(26),
  name: "aurora",
  displayName: "Aurora",
  preferenceRank: null,
};
const searchAccount: SearchAccount = {
  readRecentTeamSearches: vi.fn().mockResolvedValue([]),
  readSearchAuthors: vi.fn(),
  readSearchChannels: vi.fn(),
  readJoinedTeams: vi.fn(),
  forgetTeamSearch: vi.fn(),
  rememberTeamSearch: vi.fn(),
  readSearchTimezone: vi.fn(),
  readPostSearchPage: vi.fn(),
  readChannelFile: vi.fn(),
  readFileSearchPage: vi.fn(),
};
const note = {
  id: "f".repeat(26),
  name: "notes.md",
  mimeType: "text/markdown",
};
const attachmentPost: LocalPost = {
  id: "a".repeat(26),
  channelId: "c".repeat(26),
  userId: "p".repeat(26),
  rootId: null,
  createAt: 1,
  updateAt: 1,
  editAt: 0,
  message: "",
  messageSource: null,
  hashtags: "",
  isPinned: false,
  type: "",
  attachments: { fileIds: [note.id], files: [note] },
};
const attachmentOwner = {
  online: true,
  sessionIssue: vi.fn(),
  connection: {
    canReadImagePreviews: true,
    draftImageFormats: pictureFormats,
    canInferPublishedImagePreview: true,
    canReadPdf: true,
    readPostFiles: vi.fn(),
    observeOriginal: vi.fn(),
    openCachedPdf: vi.fn(),
    readMessageDocument: vi.fn().mockResolvedValue("# Notes"),
  },
};

function Sidebar({
  userId,
  children,
}: {
  userId: string;
  children: ReactNode;
}) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [results, setResults] = useState<string>();
  const anchor = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const closeChoices = useRef<(() => boolean) | null>(null);
  const retainedDraft = useRef<SearchDraft | null>(null);
  const attachments = useAttachmentWindow(
    attachmentOwner,
    "channel",
    "General",
  );
  const finder = useWorkspaceQuickSwitch(
    {
      connection: {
        readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
      },
      serverUrl: "https://chat.example.test",
      teamName: "aurora",
      online: true,
      snapshot: null,
      preferences: null,
      visible: { profiles: {}, usernames: {} },
      userId,
      language: "en",
      recent: new Set(),
      unavailable: "No channel list",
      sessionIssue: () => {},
    },
    () => {},
    async () => {},
  );
  return (
    <>
      <ChannelsFrame
        compact={platform.isMobile}
        labels={{
          navigation: "Channels",
          chooseTeam: "Switch team",
          account: "Account",
          closeThread: "Close thread",
        }}
        teamName="Aurora"
        accountName="Alex"
        channel={null}
        emptyTitle="Choose a channel"
        page="navigation"
        onNavigation={() => {}}
        onTeam={() => {}}
        onAccount={() => {}}
        searchTrigger={
          <button
            type="button"
            ref={anchor}
            onClick={() => setSearchOpen(true)}
          >
            Search
          </button>
        }
        searchDrawer={
          results
            ? {
                queryKey: results,
                content: <aside aria-label="Search results">{results}</aside>,
                collapse: () => setResults(undefined),
              }
            : undefined
        }
        navigation={
          <>
            {finder.trigger}
            {children}
          </>
        }
      >
        <AttachmentWindow value={attachments}>
          <PublishedAttachments
            post={attachmentPost}
            language="en"
            authorName="Vera"
          />
        </AttachmentWindow>
      </ChannelsFrame>
      {finder.dialog}
      {searchOpen && (
        <SearchDialog
          account={searchAccount}
          team={team}
          allTeams={false}
          teams={[team]}
          directoryError={false}
          directoryKnown
          files
          initial={{ terms: "", scope: team, kind: "posts" }}
          language="en"
          close={() => setSearchOpen(false)}
          submit={({ terms }) => {
            setResults(terms);
            setSearchOpen(false);
          }}
          retainedDraft={retainedDraft}
          anchor={anchor}
          input={input}
          closeChoices={closeChoices}
          nameFormat="username"
          roomName={() => ""}
          pending={false}
          issue={null}
        />
      )}
    </>
  );
}

test("shares the avatar setting and pauses a visible peer behind full-screen navigation overlays", async () => {
  const mobile = vi.spyOn(platform, "isMobile", "get").mockReturnValue(true);
  const nativeDialog = HTMLDialogElement.prototype;
  nativeDialog.showModal = function () {
    this.open = true;
  };
  nativeDialog.close = function () {
    this.open = false;
  };
  onTestFinished(() => {
    mobile.mockRestore();
    Reflect.deleteProperty(nativeDialog, "showModal");
    Reflect.deleteProperty(nativeDialog, "close");
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const visibility = new Map<Element, (visible: boolean) => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        visibility.set(target, (isIntersecting) =>
          this.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      unobserve(target: Element) {
        visibility.delete(target);
      }
    },
  );
  const peer = "p".repeat(26);
  const own = "u".repeat(26);
  const transport = vi.fn(async () =>
    Response.json([
      {
        user_id: peer,
        status: "away",
        manual: true,
        last_activity_at: 0,
        dnd_end_time: 0,
      },
    ]),
  );
  const presence = accountPresence(
    new Configuration({ fetchApi: transport }),
    own,
  );
  const subscribe = presence.watch;
  const stop = vi.fn();
  const watch = vi
    .spyOn(presence, "watch")
    .mockImplementation((ids, listener) => {
      const unsubscribe = subscribe(ids, listener);
      return () => {
        stop(ids);
        unsubscribe();
      };
    });
  const workspace = {
    online: true,
    userId: own,
    connection: { presence },
    policy: { server: { value: { userStatusesEnabled: true } } },
  } as TeamWorkspace;
  const direct = {
    id: "direct",
    kind: "D" as const,
    displayName: "Vera",
    title: "Vera",
    profile: channelProfile({ id: peer, username: "vera" }),
    current: true,
    archived: false,
    muted: false,
    messages: 0,
    mentions: 0,
    unread: false,
    urgent: false,
    self: false,
    bot: false,
    guest: false,
    deactivated: false,
  };
  const choose = vi.fn();
  const sidebar = (showPostPresence?: false) => (
    <ProfileCardSettings value={{ workspace }}>
      <DisplayPreferences
        value={{
          useMilitaryTime: false,
          oneClickReactionsEnabled: true,
          showPostPresence,
        }}
      >
        <Sidebar userId={own}>
          <SidebarConversationRow row={direct} language="en" choose={choose} />
          <SidebarConversationRow
            row={{ ...direct, kind: "G", title: "Group" }}
            language="en"
            choose={choose}
          />
          <SidebarConversationRow
            row={{
              ...direct,
              title: "Bot",
              profile: { ...direct.profile, id: "b".repeat(26), isBot: true },
            }}
            language="en"
            choose={choose}
          />
          <SidebarConversationRow
            row={{
              ...direct,
              title: "Deleted",
              profile: { ...direct.profile, id: "d".repeat(26), deleteAt: 123 },
            }}
            language="en"
            choose={choose}
          />
        </Sidebar>
      </DisplayPreferences>
    </ProfileCardSettings>
  );
  const view = render(sidebar(false));
  presence.setActive(true);
  try {
    const row = view.getByRole("button", { name: "Vera" });
    const avatar = row.querySelector(".sidebar-conversation-row__initial");
    if (!avatar) throw Error("Missing direct avatar");
    expect(visibility.size).toBe(0);
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    view.rerender(sidebar());
    expect([...visibility.keys()]).toEqual([avatar]);
    expect(watch).not.toHaveBeenCalled();
    await act(async () => visibility.get(avatar)?.(true));
    await waitFor(() =>
      expect(avatar.getAttribute("data-presence")).toBe("away"),
    );
    expect(row.getAttribute("aria-description")).toBe("Away");
    expect(watch).toHaveBeenCalledExactlyOnceWith([peer], expect.any(Function));
    expect(transport).toHaveBeenCalledTimes(1);
    const finder = view.getByRole("button", { name: "Find a channel" });
    fireEvent.click(finder);
    const dialog = view.getByRole("dialog", { name: "Find a channel" });
    expect(dialog.dataset.presentation).toBe("screen");
    await waitFor(() => expect(stop).toHaveBeenCalledExactlyOnceWith([peer]));
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(document.activeElement).toBe(finder);
    await waitFor(() => expect(visibility.has(avatar)).toBe(true));
    await act(async () => visibility.get(avatar)?.(true));
    expect(watch).toHaveBeenCalledTimes(2);
    expect(avatar.getAttribute("data-presence")).toBe("away");

    mobile.mockReturnValue(false);
    const resize = (width: number) => {
      vi.stubGlobal("innerWidth", width);
      act(() => window.dispatchEvent(new Event("resize")));
    };
    resize(660);
    fireEvent.click(view.getByRole("button", { name: "Search" }));
    const search = view.getByRole("dialog", {
      name: "What are you looking for?",
    });
    expect(search.hasAttribute("data-presentation")).toBe(false);
    expect(search.dataset.layout).toBe("screen");
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    resize(960);
    expect(search.dataset.layout).toBe("anchored");
    await waitFor(() => expect(visibility.has(avatar)).toBe(true));
    await act(async () => visibility.get(avatar)?.(true));
    expect(avatar.getAttribute("data-presence")).toBe("away");
    resize(660);
    expect(search.dataset.layout).toBe("screen");
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(3));
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    fireEvent.click(
      within(search).getByRole("button", { name: "Close search" }),
    );
    await waitFor(() => expect(visibility.has(avatar)).toBe(true));
    await act(async () => visibility.get(avatar)?.(true));
    expect(avatar.getAttribute("data-presence")).toBe("away");

    resize(960);
    fireEvent.click(view.getByRole("button", { name: "Search" }));
    const query = within(view.getByRole("dialog"));
    fireEvent.change(query.getByRole("combobox"), {
      target: { value: "Find a message" },
    });
    fireEvent.click(query.getByRole("button", { name: "Search" }));
    const results = view.getByRole("complementary", { name: "Search results" });
    expect(results.closest('[data-layout="anchored"]')).not.toBeNull();
    expect(avatar.getAttribute("data-presence")).toBe("away");
    expect(stop).toHaveBeenCalledTimes(3);
    fireEvent.pointerDown(row);
    expect(results.isConnected).toBe(false);
    expect(avatar.getAttribute("data-presence")).toBe("away");
    expect(watch).toHaveBeenCalledTimes(4);
    expect(stop).toHaveBeenCalledTimes(3);

    const attachment = view.getByRole("button", {
      name: /Open attachment notes\.md/,
    });
    fireEvent.click(attachment);
    const preview = await view.findByRole("dialog", { name: "notes.md" });
    await within(preview).findByRole("heading", { name: "Notes" });
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    expect(stop).toHaveBeenCalledTimes(4);
    fireEvent.click(within(preview).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(visibility.has(avatar)).toBe(true));
    await act(async () => visibility.get(avatar)?.(true));
    expect(watch).toHaveBeenCalledTimes(5);
    expect(avatar.getAttribute("data-presence")).toBe("away");

    view.rerender(sidebar(false));
    expect(stop).toHaveBeenNthCalledWith(5, [peer]);
    expect(visibility.size).toBe(0);
    expect(avatar.hasAttribute("data-presence")).toBe(false);
    expect(row.hasAttribute("aria-description")).toBe(false);
  } finally {
    view.unmount();
    presence.close();
  }
});
