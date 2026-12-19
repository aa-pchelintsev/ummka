import { type ComponentProps, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { observeKeyboardNavigation } from "../../src/appearance/keyboard-navigation.ts";
import { applyPalette, resolvePalette } from "../../src/appearance/palette.ts";
import { ChannelBookmarksPanel } from "../../src/channels/ChannelBookmarksPanel.tsx";
import { useCompactChannelField } from "../../src/channels/ChannelFieldText.tsx";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { CollectionChannelMenu } from "../../src/channels/CollectionChannelMenu.tsx";
import { createChannelBookmarkWrites } from "../../src/channels/channel-bookmark-writes.ts";
import { DisplayPreferences } from "../../src/channels/display-preferences.ts";
import { PublishedMentionProfiles } from "../../src/channels/PublishedMention.tsx";
import { PublishedLinkNavigation } from "../../src/channels/PublishedPostLink.tsx";
import { workspaceWidthClass } from "../../src/channels/pane-widths.ts";
import {
  PostActionScope,
  usePostActionScope,
} from "../../src/channels/post-action-scope.ts";
import { ProfileCardSettings } from "../../src/channels/profile-card-settings.ts";
import {
  type SidebarCommandContext,
  SidebarCommands,
} from "../../src/channels/SidebarCommands.tsx";
import { SidebarConversationRow } from "../../src/channels/SidebarConversationRow.tsx";
import { ThreadPane } from "../../src/channels/ThreadPane.tsx";
import {
  PublishedReactions,
  usePublishedReactions,
} from "../../src/channels/use-published-reactions.ts";
import type { WorkspaceConnection } from "../../src/channels/use-workspace-read.ts";
import { observeTextTooltips } from "../../src/controls/text-tooltip.ts";
import type { TeamWorkspace } from "../../src/entry/AccountTeamWindow.tsx";
import { accountPresence } from "../../src/mattermost/account-presence.ts";
import { channelProfile } from "../../src/mattermost/channel-profiles.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import { sidebarPreferences } from "../../src/mattermost/workspace-preferences.ts";
import { Configuration } from "../../vendor/mattermost/index.js";
import "../../src/appearance/base.css";
import "../../src/channels/sidebar-custom-categories.css";
import "../../src/controls/text-tooltip.css";

const params = new URLSearchParams(location.search);
const userId = "a".repeat(26);
const authorId = "b".repeat(26);
const bot =
  params.get("profile") === "bot"
    ? {
        firstName: "AlertmanagerRelay",
        username: "alertmanager-relay",
        isBot: true,
      }
    : undefined;
function fixtureProfile(id: string) {
  return channelProfile({
    id,
    username: id === "0".repeat(26) ? "selected" : "reader",
    ...(id === authorId && bot),
  });
}
const channelId = "c".repeat(26);
const postId = "d".repeat(26);
const customId = "e".repeat(26);
const customImage =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="24"><rect width="48" height="24" fill="teal"/></svg>',
  );
const createAt = Date.UTC(2026, 10, 30, 12);
const title = "Release readiness and test assignments";
const post = {
  id: postId,
  channelId,
  userId: authorId,
  createAt,
  updateAt: createAt,
  editAt: 0,
  isPinned: false,
  type: "",
  hashtags: "",
  message: title,
  messageSource: null,
  rootId: null,
  fromWebhook: false,
  displayPriority: "standard",
  aiAttribution: { kind: "none" },
  reactions: [
    {
      channelId,
      postId,
      userId: authorId,
      emojiName: "tada",
      createAt,
      updateAt: createAt,
      deleteAt: 0,
      remoteId: null,
    },
    {
      channelId,
      postId,
      userId,
      emojiName: "eyes",
      createAt,
      updateAt: createAt,
      deleteAt: 0,
      remoteId: null,
    },
  ],
} satisfies LocalPost;
if (params.has("profile")) {
  for (let index = 0; index < 20; index++) {
    post.reactions.push({
      ...post.reactions[1],
      userId: String(index).padStart(26, "0"),
    });
  }
}
const continuation: LocalPost = {
  ...post,
  id: "f".repeat(26),
  createAt: createAt + 1_000,
  updateAt: createAt + 1_000,
  message: "Following up on the same release.",
  reactions: [],
};
const noChange = () => {};
// Only account data is synthetic. Opening the reply uses the production
// ChannelTimeline control and ThreadPane loading and rendering path.
let revealEmail: Promise<void> | undefined;
if (params.has("profile")) {
  window.addEventListener("hide-contact", () => {
    revealEmail = undefined;
  });
  window.addEventListener("hold-contact", () => {
    revealEmail = new Promise((resolve) => {
      window.addEventListener("show-contact", () => resolve(), { once: true });
    });
  });
}
const fixtureAccount: Partial<WorkspaceConnection> = {
  rid: 42,
  lifetime: new AbortController().signal,
  subscribeToChannelHistory: () => noChange,
  subscribeToPostActivity: () => noChange,
  readChannelBookmarks: async () => ({
    kind: "available",
    bookmarks: [
      {
        id: "bookmark",
        name: "Инструкция по выпуску и координации дежурства",
        destination: { kind: "link", href: "https://example.test/guide" },
      },
    ],
  }),
  readPendingPosts: async () => [],
  retireDeliveredPosts: async () => 0,
  readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
  refreshSavedProfiles: async () => [],
  refreshVisiblePerson: async (id) => {
    if (revealEmail) await revealEmail;
    return {
      ...fixtureProfile(id),
      cardDetails: {
        systemAdmin: false,
        showLastActive: false,
        email: revealEmail
          ? "release.infrastructure.customer.operations@internal.notifications.example.org"
          : undefined,
      },
    };
  },
  completeThreadHistory: async () => {},
  readThreadWindow: async () => ({
    kind: "ready",
    root: post,
    replies: [],
    up: { kind: "end" },
    down: { kind: "end" },
  }),
  readThreadPage: async () => ({
    kind: "page" as const,
    root: {
      ...post,
      rootId: "",
      deleteAt: 0,
      originalId: "",
      messageSource: undefined,
      props: {},
    },
    replies: [],
    next: null,
  }),
  readRecentEmoji: async () => [
    { kind: "standard", name: "eyes" },
    { kind: "custom", name: "aurora", id: customId },
    { kind: "standard", name: "wave" },
  ],
  imageSources: {
    peek: () => undefined,
    acquire: async () => ({ url: customImage, result: async () => null }),
  },
  getSavedPostPresentation: () => "unsaved",
  subscribeToSavedPostState: () => noChange,
};
const account = fixtureAccount as WorkspaceConnection;
const display = sidebarPreferences(userId, []).display;
const author = () => ({
  profile: params.has("profile") ? fixtureProfile(authorId) : undefined,
  name: params.has("longAuthor")
    ? "Infrastructure Release Coordination and Incident Response"
    : (bot?.firstName ?? "Fixture author"),
});
const end = { kind: "end" as const };
const initialPage = {
  posts: [continuation, post],
  older: end,
  newer: end,
  firstInaccessiblePostTime: 0,
};

function Fixture() {
  const [page, setPage] = useState(initialPage);
  useLayoutEffect(() => {
    if (!params.has("profile")) return;
    const removeReaction = (event: Event) => {
      const removed = event instanceof CustomEvent ? event.detail : userId;
      setPage((current) => ({
        ...current,
        posts: current.posts.map((item) =>
          item.id === post.id
            ? {
                ...item,
                reactions:
                  item.reactions?.filter((r) => r.userId !== removed) ?? [],
              }
            : item,
        ),
      }));
    };
    const edit = () =>
      setPage((current) => ({
        ...current,
        posts: current.posts.map((item) =>
          item.id === continuation.id
            ? {
                ...item,
                message: "Edited line.\n".repeat(18),
                editAt: createAt + 2000,
                updateAt: createAt + 2000,
              }
            : item,
        ),
      }));
    window.addEventListener("edit-following-message", edit);
    window.addEventListener("remove-reaction", removeReaction);
    return () => {
      window.removeEventListener("edit-following-message", edit);
      window.removeEventListener("remove-reaction", removeReaction);
    };
  }, []);
  const [root, openThread] = useState<LocalPost>();
  const eventReader =
    useRef<ComponentProps<typeof ThreadPane>["eventReader"]["current"]>(null);
  const reactions = usePublishedReactions({
    account,
    online: true,
    userId,
    language: "en",
    route: channelId,
    threadRootId: root?.id,
    preferThread: Boolean(root),
    getAccess: () => ({
      online: true,
      archived: false,
      add: "allowed",
      remove: "allowed",
      uniqueLimit: 50,
    }),
    participant: () =>
      params.has("profile")
        ? { name: "Fixture reader", username: "reader" }
        : undefined,
    profileDestination: {
      format: bot ? "full_name" : "username",
      directory: { status: "loading", value: null },
      refresh: noChange,
      choose: noChange,
    },
    sessionIssue: noChange,
  });
  const actions = usePostActionScope(
    channelId,
    "https://example.test",
    "fixture",
    userId,
    "en",
    true,
    account,
    true,
    noChange,
    noChange,
  );
  return (
    <DisplayPreferences value={display}>
      <PublishedReactions value={reactions}>
        <PostActionScope value={actions}>
          <PublishedMentionProfiles
            value={
              params.has("profile")
                ? {
                    account,
                    userId,
                    route: channelId,
                    online: true,
                    destination: reactions.profileDestination,
                    dialog: noChange,
                    register: () => undefined,
                    unmatched: () => false,
                    groupChannel: undefined,
                    person: () => undefined,
                    group: () => undefined,
                  }
                : null
            }
          >
            <main
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(0, 3fr) minmax(0, 2fr)",
                height: "100vh",
              }}
            >
              <ChannelTimeline
                channelId={channelId}
                page={page}
                locale="en"
                offline={false}
                author={author}
                onOpenThread={openThread}
              />
              {root && (
                <ThreadPane
                  connection={account}
                  userId={userId}
                  post={root}
                  collapsedThreads={false}
                  teamId=""
                  controlsHost={null}
                  confirmFollowing={noChange}
                  locale="en"
                  online
                  author={author}
                  nameFormat="username"
                  sessionIssue={noChange}
                  eventReader={eventReader}
                  renderComposer={() => null}
                />
              )}
            </main>
          </PublishedMentionProfiles>
        </PostActionScope>
      </PublishedReactions>
    </DisplayPreferences>
  );
}

const commandContext: SidebarCommandContext = {
  connection: account,
  team: {
    id: "team",
    name: "fixture",
    displayName: "Север",
    preferenceRank: null,
  },
  serverUrl: "https://example.test",
  online: true,
  catalogReady: true,
  collapsedThreads: false,
  separateUnreads: true,
  actions: {
    run: () => false,
    blocked: () => undefined,
    retry: noChange,
    retryAll: noChange,
    display: null,
    available: (source) => source,
    departed: new Set(),
    needsCheck: false,
    projectPreferences: (current) => current,
  },
  categoryNameTaken: () => false,
  snapshot: null,
  limit: 40,
  report: noChange,
  sessionIssue: noChange,
};

function DirectRows() {
  const peerId = "e".repeat(26);
  const [current, setCurrent] = useState("");
  const [picked, setPicked] = useState(false);
  const [workspace] = useState(() => {
    const presence = accountPresence(
      new Configuration({
        fetchApi: async (_, init) =>
          Response.json(
            (JSON.parse(String(init?.body)) as string[]).map((id) => ({
              user_id: id,
              status: id === authorId ? "online" : "offline",
              manual: false,
              last_activity_at: 0,
              dnd_end_time: 0,
            })),
          ),
      }),
      userId,
    );
    return {
      online: true,
      userId,
      connection: { ...account, presence },
      policy: { server: { value: { userStatusesEnabled: true } } },
    } as TeamWorkspace;
  });
  useLayoutEffect(() => {
    const presence = workspace.connection.presence;
    presence?.setActive(true);
    return () => presence?.setActive(false);
  }, [workspace]);
  return (
    <ProfileCardSettings value={{ workspace }}>
      <div style={{ background: "var(--navigation)", width: 240 }}>
        {[authorId, peerId].map((id) => {
          const title = id === authorId ? "Vera" : "Egor";
          return (
            <SidebarConversationRow
              key={id}
              language="en"
              row={{
                id,
                kind: "D",
                title,
                displayName: title,
                profile: channelProfile({ id, username: title.toLowerCase() }),
                current: current === id,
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
              }}
              picked={picked}
              choose={(id, event) => {
                setPicked(event.shiftKey);
                if (!event.shiftKey) setCurrent(id);
              }}
            />
          );
        })}
      </div>
    </ProfileCardSettings>
  );
}

function Menus({ menu }: { menu: string }) {
  const topic = useCompactChannelField(
    menu === "topic"
      ? `${"Release notes ".repeat(30)}[Guide](https://example.test/guide)`
      : undefined,
  );
  const [sidebar, setSidebar] = useState(false);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const workspace = document.getElementById("root");
    if (!workspace) return;
    const size = () =>
      setCompact(workspaceWidthClass(workspace.clientWidth) === "compact");
    size();
    const observer = new ResizeObserver(size);
    observer.observe(workspace);
    return () => observer.disconnect();
  }, []);
  const [channel, setChannel] =
    useState<ComponentProps<typeof CollectionChannelMenu>["open"]>(null);
  const categoryTrigger = useRef<HTMLButtonElement>(null);
  const channelTitle = useRef<HTMLHeadingElement>(null);
  const channelTrigger = useRef<HTMLButtonElement>(null);
  const quickTrigger = useRef<HTMLButtonElement>(null);
  const [writes] = useState(createChannelBookmarkWrites);

  if (menu === "presence") return <DirectRows />;
  if (menu === "category")
    return (
      <>
        <button
          ref={categoryTrigger}
          id="category-menu-trigger"
          type="button"
          onClick={() => setSidebar(true)}
        >
          Личные сообщения
        </button>
        {sidebar && (
          <SidebarCommands
            id="dm-menu"
            title="Инструкция по выпуску и координации дежурства"
            subtitle="Уведомления и сортировка по последней активности дежурной команды"
            icon="folder"
            language="ru"
            compact={compact}
            anchor={() => categoryTrigger.current}
            dismiss={() => setSidebar(false)}
            context={commandContext}
            category={{
              id: "studio",
              kind: "custom",
              displayName: "Студия",
              sorting: "alpha",
              collapsed: false,
              muted: false,
              channelIds: [],
            }}
            unread={false}
          />
        )}
      </>
    );
  if (menu === "bookmark")
    return (
      <ChannelBookmarksPanel
        account={account}
        writes={writes}
        can={() => true}
        channelId={channelId}
        name="релизы"
        serverUrl="https://example.test"
        online
        language="ru"
        back={noChange}
        close={noChange}
        sessionIssue={noChange}
      />
    );
  return (
    <CollectionChannelMenu
      headingId="channel-name"
      headingRef={channelTitle}
      title="Инструкция по выпуску и координации дежурства"
      description="Канал"
      topic={topic}
      kind="O"
      archived={false}
      language="ru"
      compact={compact}
      trigger={channelTrigger}
      quickTrigger={quickTrigger}
      open={channel}
      setOpen={setChannel}
      onInfo={noChange}
      onMembers={noChange}
      onPins={noChange}
      onFiles={noChange}
      onBookmarks={noChange}
      onEdit={noChange}
      onNotifications={noChange}
      onArchive={noChange}
    />
  );
}

const mode = params.get("theme") === "dark" ? "dark" : "light";
applyPalette(document.documentElement, mode, resolvePalette(mode));
observeKeyboardNavigation(window);
const mount = document.getElementById("root");
if (!mount) throw Error("Missing browser fixture mount");
const menu = params.get("menu");
if (menu || params.has("profile")) observeTextTooltips(window);
createRoot(mount).render(
  menu ? (
    <PublishedLinkNavigation
      value={{ serverUrl: "https://chat.test", open: noChange }}
    >
      <Menus menu={menu} />
    </PublishedLinkNavigation>
  ) : (
    <Fixture />
  ),
);
