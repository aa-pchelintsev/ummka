import {
  type CSSProperties,
  type FocusEvent,
  lazy,
  type ReactNode,
  type RefObject,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ResponseError } from "../../vendor/mattermost/index.js";
import { AppearanceMark } from "../appearance/AppearanceMark.tsx";
import {
  hasPrimaryShortcutModifier,
  isAndroid,
  isDesktop,
  isMobile,
} from "../build-platform.ts";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";
import { WorkspaceStatus } from "../desktop/DesktopStatus";
import { AccountSessionWindow } from "../entry/AccountSessionWindow.tsx";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { TeamSwitchDialog } from "../entry/TeamSwitchDialog.tsx";
import { teamChoiceText } from "../entry/team-choice-text.ts";
import {
  isClosingTeamAccess,
  type TeamSettingsVerifications,
} from "../entry/team-settings-verifications.ts";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type { ResultSource } from "../entry/use-result-browser.ts";
import type { SystemPostRequest } from "../entry/use-system-permalink.tsx";
import { resolveAccountDisplayTimezone } from "../mattermost/account-display-timezone.ts";
import type { WorkingPersonalChannel } from "../mattermost/account-draft-files.ts";
import { savedChannelPermissions } from "../mattermost/channel-permissions.ts";
import type { ChannelPostChange } from "../mattermost/channel-post-records.ts";
import {
  conversationName,
  directPartnerId,
  indexChannelProfiles,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { disclosureScope } from "../mattermost/image-disclosure.ts";
import { applyChannelReactionPublication } from "../mattermost/live-post-reactions.ts";
import type {
  LiveHistoryAccess,
  LocalPost,
} from "../mattermost/local-history.ts";
import { hidePost, isPostHidden } from "../mattermost/local-history.ts";
import { isMattermostId } from "../mattermost/model-fields.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import { reconcileReadScopes } from "../mattermost/read-reconciliation.ts";
import { reconcileTeamCatalog } from "../mattermost/reconcile-team-catalog.ts";
import { hasOpeningQuotes } from "../mattermost/saved-permalink-quotes.ts";
import { sidebarReadsFor } from "../mattermost/sidebar-read-queue.ts";
import {
  channelUnreadCounts,
  conversationRow,
  unreadVisitTime,
  visibleSidebar,
} from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  effectiveWorkspacePreferences,
  visibleConversationLimit,
} from "../mattermost/workspace-preferences.ts";
import { ArchiveTeamChannelDialog } from "./ArchiveTeamChannelDialog.tsx";
import { archiveTeamChannelCopy } from "./archive-team-channel-copy.ts";
import { AttachmentWindow } from "./attachment-window.ts";
import {
  BulkReadConfirmation,
  bulkReadCopy,
  bulkReadStatus,
} from "./BulkReadConfirmation.tsx";
import { ChannelBookmarksPanel } from "./ChannelBookmarksPanel.tsx";
import { useCompactChannelField } from "./ChannelFieldText.tsx";
import { ChannelFilesPanel } from "./ChannelFilesPanel.tsx";
import {
  ChannelInformationButton,
  ChannelInformationPanel,
  HeaderMembersButton,
} from "./ChannelInformationPanel.tsx";
import { ChannelMembersPanel } from "./ChannelMembersPanel.tsx";
import { ChannelNotificationsDialog } from "./ChannelNotificationsDialog.tsx";
import { ChannelsFrame, ThreadMark } from "./ChannelsFrame.tsx";
import { CloseConversationPrompt } from "./CloseConversation.tsx";
import {
  type ChannelMenu,
  ChannelQuickActionsButton,
  CollectionChannelMenu,
} from "./CollectionChannelMenu.tsx";
import { CollectionResultSteps } from "./CollectionResultSteps.tsx";
import {
  CollectionReturnBar,
  CollectionReturnButton,
} from "./CollectionReturnBar.tsx";
import {
  type CollectionReadingPlace,
  collectionReadingPlace,
} from "./CollectionScroll.tsx";
import { ComposerAccessNotice } from "./ComposerAccessNotice.tsx";
import {
  ConversationTimeline,
  useChannelSwitchFade,
} from "./ConversationTimeline.tsx";
import { CreateTeamChannelDialog } from "./CreateTeamChannelDialog.tsx";
import { cardCommandsFor } from "./card-commands.ts";
import type { ArchiveAction } from "./channel-archive-write.ts";
import { channelBookmarkAccess } from "./channel-bookmark-access.ts";
import { channelDraftActions } from "./channel-draft-actions.ts";
import {
  createListReadings,
  discardListReadings,
} from "./channel-list-reading.ts";
import { channelManagementAccess } from "./channel-management-access.ts";
import { channelMenuCommands } from "./channel-menu-commands.ts";
import { notificationCopy } from "./channel-notification-copy.ts";
import { channelUploadCapability } from "./channel-upload-policy.ts";
import {
  channelVisitsFor,
  useChannelVisit,
  useVisitedSidebar,
} from "./channel-visit.ts";
import {
  closeConversationCopy,
  reopenConversationCopy,
} from "./close-conversation-copy.ts";
import { collectionCopy } from "./collection-copy.ts";
import { channelComposerAccess } from "./composer-access.ts";
import {
  composerFileCopy,
  draftFileAnnouncement,
} from "./composer-file-copy.ts";
import { composerMentionSource } from "./composer-mention-source.ts";
import { createTeamChannelCopy } from "./create-team-channel-copy.ts";
import { DirectoryHeading, directoryCopy } from "./DirectorySurface.tsx";
import { DraftComposer, type DraftSelection } from "./DraftComposer.tsx";
import { DisplayPreferences, HideGuestTags } from "./display-preferences.ts";
import { draftCopy } from "./draft-copy.ts";
import { EditTeamChannelDialog } from "./EditTeamChannelDialog.tsx";
import { ComposerEmojiModal } from "./EmojiPaletteDialog.tsx";
import { editTeamChannelCopy } from "./edit-team-channel-copy.ts";
import { liveChannelAudience } from "./live-channel-audience.ts";
import {
  adoptPostOrder,
  createLiveUnread,
  unreadViewportPosition,
} from "./live-unread.ts";
import { MediaDownloads } from "./MediaViewer.tsx";
import { MentionMark, MentionsPane, mentionCopy } from "./MentionsPane.tsx";
import { PermalinkAccount } from "./MessageLinkPreview.tsx";
import { OwnPostDeleteUpdates, OwnPostDialogs } from "./OwnPublishedPost.tsx";
import { applyOpenChannelEvents } from "./open-channel-events.ts";
import { flushVisibleDrafts } from "./open-visible-draft.ts";
import { ownPublishedPostCopy } from "./own-published-post-copy.ts";
import { ReadingPaneLoading } from "./PanelState.tsx";
import { CollectionMark, PostCollectionPane } from "./PostCollectionPane.tsx";
import { MediaPreferences } from "./PostImageDisclosure.tsx";
import {
  PrivateMessages,
  PrivateMessagesWithoutHistory,
} from "./PrivateSystemMessages.tsx";
import { ProfileAvatars } from "./ProfileAvatar.tsx";
import { useAttachmentWindow } from "./PublishedAttachments.tsx";
import { CardImageConnection } from "./PublishedCardImages.tsx";
import { PublishedCodeReader } from "./PublishedCodeReader.tsx";
import { PublishedEmojiAccount } from "./PublishedCustomEmoji.tsx";
import { MarkdownMath } from "./PublishedFormula.tsx";
import { HashtagSearch } from "./PublishedHashtag.tsx";
import {
  type MentionProfiles,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { ReactionIcon } from "./PublishedPostReactions.tsx";
import {
  PublishedReaderWindow,
  PublishedTableScreen,
  usePublishedReaderWindow,
} from "./PublishedReaderWindow.tsx";
import {
  PublishedReadingReturn,
  PublishedReadingStatus,
} from "./PublishedReadingReturn.tsx";
import { workspaceWidthClass } from "./pane-widths.ts";
import {
  PostActionScope,
  type QuoteDraft,
  usePostActionScope,
} from "./post-action-scope.ts";
import { showPostArrival } from "./post-arrival.ts";
import { newestCollectionItems } from "./post-collection.ts";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { unclaimedGroupMentions } from "./published-mentions.ts";
import {
  capturePublishedReadingOrigin,
  type PublishedLinkLanding,
  type PublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";
import { ActivityTabs, ReactionsPane, reactionCopy } from "./ReactionsPane.tsx";
import { ResultTraversalBar } from "./ResultTraversalBar.tsx";
import type { ThreadOpeningResult } from "./read-saved-thread.ts";
import { SearchMark } from "./SearchMark.tsx";
import {
  SidebarActionIcon,
  SidebarActionMenu,
  SidebarMenuItem,
} from "./SidebarActionMenu.tsx";
import { SidebarCommands } from "./SidebarCommands.tsx";
import { StartConversationDialog } from "./StartConversationDialog.tsx";
import { searchCopy } from "./search-copy.ts";
import { SearchPostHighlight } from "./search-post-highlight.ts";
import { searchResultPatterns } from "./search-result-text.ts";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import {
  type DirectoryFocus,
  TeamChannelDirectory,
} from "./TeamChannelDirectory.tsx";
import {
  TeamInviteLinkDialog,
  teamInviteCopy,
} from "./TeamInviteLinkDialog.tsx";
import { TeamInvitePeopleDialog } from "./TeamInvitePeopleDialog.tsx";
import { TeamMembersDialog, teamMembersCopy } from "./TeamMembersDialog.tsx";
import { TeamProfileDialog } from "./TeamProfileDialog.tsx";
import { TeamSidebarIcon } from "./TeamSidebarIcon.tsx";
import { ThreadInboxPane } from "./ThreadInboxPane.tsx";
import { type OpenThreadSession, ThreadPane } from "./ThreadPane.tsx";
import { teamMemberChecksFor } from "./team-member-checks.ts";
import { teamProfileDialogCopy } from "./team-profile-dialog-copy.ts";
import type { ThreadInboxPlace } from "./thread-inbox.ts";
import { threadInboxCopy } from "./thread-inbox-copy.ts";
import type {
  openThreadReplyWindow,
  RemovedThreadRoot,
} from "./thread-reply-window.ts";
import {
  type ChannelHistoryAccess,
  confirmHistoryBodies,
  firstChannelUnread,
  type RetainedChannelWindow,
  type TimelineRequest,
} from "./timeline-reader.ts";
import {
  measureTimeline,
  setTimelineScrollTop,
  type TimelinePlace,
} from "./timeline-viewport.ts";
import { restrictedPage } from "./timeline-window-span.ts";
import {
  ChannelEventTargetContext,
  type OpenEventTarget,
} from "./use-account-post-observer.ts";
import { useChannelFavorites } from "./use-channel-favorites.ts";
import { useChannelTimeline } from "./use-channel-timeline.ts";
import { useCloseConversations } from "./use-close-conversations.ts";
import { useComposerFileWorkspace } from "./use-composer-file-workspace.ts";
import { useComposerLeave } from "./use-composer-leave.tsx";
import {
  categoryNameKey,
  useCustomSidebarCategories,
} from "./use-custom-sidebar-categories.ts";
import type { DraftSendContext } from "./use-draft-send.ts";
import { useLiveChannelAudience } from "./use-live-channel-audience.ts";
import {
  OwnPublishedPost,
  useOwnPublishedPost,
} from "./use-own-published-post.ts";
import {
  type PublishedGroupScope,
  usePublishedMentionGroups,
} from "./use-published-mention-groups.ts";
import {
  PublishedReactions,
  usePublishedReactions,
} from "./use-published-reactions.ts";
import {
  type ActivityTab,
  useReactionActivity,
} from "./use-reaction-activity.ts";
import { useRenderedMentions } from "./use-rendered-mentions.ts";
import { useReopenConversation } from "./use-reopen-conversation.ts";
import { useResultChannelIdentities } from "./use-result-channel-identities.ts";
import { useSidebarActions } from "./use-sidebar-actions.ts";
import { useSidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import { useTeamThreadRead } from "./use-team-thread-read.ts";
import {
  useObserveWorkingDrafts,
  useSidebarDrafts,
  useWorkingDraftList,
} from "./use-working-draft-list.ts";
import { useWorkspaceBack } from "./use-workspace-back.ts";
import { useWorkspaceCollections } from "./use-workspace-collections.ts";
import { useWorkspaceProfiles } from "./use-workspace-profiles.ts";
import { useTeamRoles, useWorkspaceRead } from "./use-workspace-read.ts";
import { useWorkspaceSearch } from "./use-workspace-search.tsx";
import { useWorkspaceThreadInbox } from "./use-workspace-thread-inbox.ts";
import {
  WorkingDraftMark,
  WorkingDraftsPane,
  workingDraftPaneCopy,
} from "./WorkingDraftsPane.tsx";
import {
  useWorkspaceFeedback,
  WorkspaceFeedback,
  workspaceFeedbackDuration,
} from "./WorkspaceFeedback.tsx";
import { useWorkspaceQuickSwitch } from "./WorkspaceQuickSwitch.tsx";
import { WorkspaceSidebar } from "./WorkspaceSidebar.tsx";
import { authorsFor } from "./warm-author-profiles.ts";
import type {
  WorkingDraftRow,
  WorkingDraftSelection,
} from "./working-draft-selection.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import {
  openingChannel,
  workspaceFailure,
  workspaceProfileQuery,
} from "./workspace-data.ts";
import "./workspace.css";

const WorkspaceSettings = lazy(() => import("./WorkspaceSettings.tsx"));

type AccountOverlay =
  | { kind: "account" }
  | { kind: "menu"; opener: HTMLButtonElement; focusTeamChoice?: boolean }
  | {
      kind: "team-invite-people";
      opener: HTMLButtonElement;
      showLink: boolean;
      showMembers: boolean;
    }
  | {
      kind:
        | "team"
        | "team-from-menu"
        | "create"
        | "team-members"
        | "team-profile"
        | "team-invite";
      opener: HTMLButtonElement;
    };

function ConversationRoute({
  hidden,
  className = "",
  style,
  children,
}: {
  hidden: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const mentions = useContext(PublishedMentionProfiles);
  return (
    <div
      hidden={hidden}
      className={("workspace-conversation-route " + className).trimEnd()}
      style={style}
    >
      <PublishedMentionProfiles value={hidden ? null : mentions}>
        {children}
      </PublishedMentionProfiles>
    </div>
  );
}

function roomHeading(name: string, kind?: string) {
  return kind === "O" || kind === "P" ? `# ${name}` : name;
}

function Notice({
  message,
  retry,
  label,
  alert = false,
  retryRef,
  retryDisabled = false,
  className = "",
}: {
  message: string;
  retry?: () => void;
  label: string;
  alert?: boolean;
  retryRef?: RefObject<HTMLButtonElement | null>;
  retryDisabled?: boolean;
  className?: string;
}) {
  return (
    <div
      className={
        className ? `workspace-notice ${className}` : "workspace-notice"
      }
      role={alert ? "alert" : "status"}
    >
      <span>{message}</span>
      {retry && (
        <button
          type="button"
          ref={retryRef}
          aria-disabled={retryDisabled || undefined}
          onClick={retryDisabled ? undefined : retry}
        >
          {label}
        </button>
      )}
    </div>
  );
}
function focusedPostRow(control: HTMLElement) {
  // A link in the destination can receive focus before its first visible frame.
  return control.matches("a[href]")
    ? control.closest<HTMLElement>("[data-post-id]")
    : control;
}

type LinkDestinationPosition = "absent" | "positioned" | "visible";

function targetPostRow(
  request: SystemPostRequest,
  scene: HTMLElement,
  control: HTMLElement,
  inThread: boolean,
) {
  const row = focusedPostRow(control);
  if (
    row?.dataset.postId === request.target.postId &&
    scene.contains(row) &&
    Boolean(row.closest(".thread-feed")) === inThread
  )
    return row;
}

function intersectsVisibleWindow(bounds: DOMRect[]) {
  return (
    Math.min(window.innerWidth, ...bounds.map((rect) => rect.right)) >
      Math.max(0, ...bounds.map((rect) => rect.left)) &&
    Math.min(window.innerHeight, ...bounds.map((rect) => rect.bottom)) >
      Math.max(0, ...bounds.map((rect) => rect.top))
  );
}

function postPositionVisible(row: HTMLElement, control = row) {
  const pane = row.closest(".timeline-scroll")?.getBoundingClientRect();
  const workspace = row.closest(".channels-panes")?.getBoundingClientRect();
  const frame = row.closest(".timeline-frame")?.getBoundingClientRect();
  if (!pane || !workspace || !frame) return false;
  const box = row.getBoundingClientRect();
  const focus = control === row ? box : control.getBoundingClientRect();
  return intersectsVisibleWindow([pane, frame, workspace, box, focus]);
}

function confirmVisiblePost(
  request: SystemPostRequest,
  scene: HTMLElement,
  control: HTMLElement,
  inThread: boolean,
  onVisible?: () => void,
) {
  if (
    request.signal.aborted ||
    document.visibilityState !== "visible" ||
    !document.hasFocus()
  )
    return;
  const row = targetPostRow(request, scene, control, inThread);
  if (row?.dataset.postId && postPositionVisible(row, control)) {
    onVisible?.();
    request.shown(row.dataset.postId);
  }
}

function channelPositionVisible(scene: HTMLElement, channelId: string) {
  if (document.querySelector("dialog[open]")) return false;
  const feed = scene.querySelector<HTMLElement>(
    ".channels-conversation .timeline-scroll",
  );
  if (
    feed?.dataset.channelId !== channelId ||
    feed.closest("[inert], [hidden]")
  )
    return false;
  const workspace = feed.closest(".channels-panes")?.getBoundingClientRect();
  return Boolean(
    workspace &&
      intersectsVisibleWindow([
        feed.getBoundingClientRect(),
        workspace,
        scene.getBoundingClientRect(),
      ]),
  );
}

function signedChannelPage(
  rows: readonly ChannelPostChange[],
  order?: readonly string[],
) {
  const removed: string[] = [];
  const saved = new Map<string, Extract<ChannelPostChange, { kind: "save" }>>();
  for (const row of rows) {
    if (row.kind === "remove") removed.push(row.id);
    else if (order) saved.set(row.id, row);
  }
  const forward = (order?.slice().reverse() ?? []).flatMap((id) => {
    const row = saved.get(id);
    return row ? [row] : [];
  });
  return { removed, forward };
}

const threadListFeedbackRoute = "thread-list";
const workingDraftsRoute = "working-drafts";

export function ChannelsWorkspace({
  workspace,
  desktopServers,
  teamVerifications,
  language,
}: {
  workspace: TeamWorkspace;
  desktopServers?: Parameters<typeof WorkspaceStatus>[0]["access"];
  teamVerifications: TeamSettingsVerifications;
  language: EntryLanguage;
}) {
  const { connection, team, userId, serverUrl, policy, online, sessionIssue } =
    workspace;
  const publishedLinks = useContext(PublishedLinkNavigation);
  const { publishedReading } = workspace.messages;
  const channelLink =
    workspace.systemPost?.target.postId === null
      ? workspace.systemPost
      : undefined;
  const readingReturn = workspace.messages.readingReturn;
  const text = workspaceCopy[language];
  const events = useContext(ChannelEventTargetContext);
  const workingDrafts = events?.workingDrafts;
  const eventSlot = events?.active;
  const catalogSlot = events?.catalog;
  const retryEvents = events?.retry;
  const eventThread = useRef<OpenThreadSession | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const linkDestination = useRef<{
    request: SystemPostRequest;
    position: LinkDestinationPosition;
  }>(null);
  const accountButton = useRef<HTMLButtonElement>(null);
  const bearButton = useRef<HTMLButtonElement>(null);
  const draftField = useRef<HTMLTextAreaElement>(null);
  const createdComposer = useRef<string | null>(null);
  const replyField = useRef<HTMLTextAreaElement>(null);
  const [channelQuote, setChannelQuote] = useState<QuoteDraft | null>(null);
  const [threadQuote, setThreadQuote] = useState<QuoteDraft | null>(null);
  const workingDraftsView = useWorkingDraftList(connection, team.id);
  const draftsText = workingDraftPaneCopy[language];
  const [draftSection, setDraftSection] = useState<
    | { kind: "list"; place?: CollectionReadingPlace }
    | {
        kind: "editor";
        address: DraftLocation;
        personalChannel?: WorkingPersonalChannel;
        place: CollectionReadingPlace;
      }
    | null
  >(null);
  const draftVisible = draftSection?.kind === "list";
  const openedDraft = draftSection?.kind === "editor" ? draftSection : null;
  const draftAddress = openedDraft?.address ?? null;
  const draftPlace = useRef<CollectionReadingPlace | undefined>(undefined);
  const draftViewport = useRef<HTMLDivElement>(null);
  const refreshMembers = useRef<((id: string) => void) | null>(null);
  const manageMembersBack = useRef<(() => void) | null>(null);
  const cancelDraftChoice = useRef<((mode?: "pending") => boolean) | null>(
    null,
  );
  const [threadActionStatus, setThreadActionStatus] = useState("");
  const [threadControls, setThreadControls] = useState<HTMLDivElement | null>(
    null,
  );
  const [sidebarMenuOpen, setSidebarMenuOpen] = useState(false);
  const [accountOverlay, setAccountOverlay] = useState<AccountOverlay | null>(
    null,
  );
  const [presenceAnnouncement, setPresenceAnnouncement] = useState<{
    rid: number;
    value: string;
  }>();
  const accountOverlayReturn = useRef<HTMLButtonElement | null>(null);
  const [recipientDialog, setRecipientDialog] = useState<{
    opener: HTMLButtonElement;
    group?: { channelId: string; scope: string };
  } | null>(null);
  const draftSelections = useRef(new Map<string, DraftSelection>());
  const [fileAnnouncement, setFileAnnouncement] = useState("");
  const composerFiles = useComposerFileWorkspace(
    connection,
    team.id,
    (place, name, files) => {
      const label = composerFileCopy[language].place(
        name,
        Boolean(place.rootId),
      );
      setFileAnnouncement(
        draftFileAnnouncement({ kind: "failed", files }, language, label),
      );
    },
  );
  const [conversationFocus, focusConversation] = useState(0);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const savedButton = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState<{
    returnFocus: HTMLElement | null;
  } | null>(null);
  const openSettingsFromFocus = useCallback(() => {
    const focused = document.activeElement;
    setSettingsOpen((current) => ({
      returnFocus: current
        ? current.returnFocus
        : focused instanceof HTMLElement
          ? focused
          : null,
    }));
  }, []);
  const settingsLabel = language === "ru" ? "Настройки" : "Settings";
  const archivePolicy = policy.server.value?.search?.archivedChannels;
  const browser = workspace.messages.browser;
  const { closeSavedSurface } = workspace.messages;
  const closeWorkspaceSaved = useCallback(
    () => closeSavedSurface(team.id),
    [closeSavedSurface, team.id],
  );
  const collections = useWorkspaceCollections(
    connection,
    online,
    archivePolicy,
    sessionIssue,
    closeWorkspaceSaved,
  );
  const mentionLabels = mentionCopy[language];
  const reactionLabels = reactionCopy[language];
  const { mentionOpener, reactionOpener } = collections;
  const reactionItems = collections.reactionState?.items;
  const allowChannelFiles = policy.server.value?.search?.files === true;
  const collectionLabels = collectionCopy[language];
  const channelMenuButton = useRef<HTMLButtonElement>(null);
  const quickActionsButton = useRef<HTMLButtonElement>(null);
  const directoryButton = useRef<HTMLButtonElement>(null);
  const directoryReturn = useRef<(focus: DirectoryFocus) => boolean>(null);
  const restoreDirectoryControl = useRef<DirectoryFocus | null>(null);
  const focusDirectory = useCallback(() => {
    const focus = restoreDirectoryControl.current;
    restoreDirectoryControl.current = null;
    return focus ? (directoryReturn.current?.(focus) ?? false) : false;
  }, []);
  const directoryScope = JSON.stringify([connection.rid, team.id]);
  const restoreDirectoryFocus = useRef(false);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  useLayoutEffect(() => {
    if (
      !accountOverlay &&
      directoryOpen &&
      restoreDirectoryControl.current === "filter"
    )
      focusDirectory();
  }, [accountOverlay, directoryOpen, focusDirectory]);
  const directoryTitle = directoryCopy[language].title;
  const teamName = team.displayName || team.name;
  const invalidatedInvitationUrls =
    teamVerifications.invalidatedInvitationLinks.get(team.id);
  const unverifiedInvitationUrl = teamVerifications.invitationLinks.get(
    team.id,
  )?.previous;
  const accessClosure = isClosingTeamAccess(
    teamVerifications.access.get(team.id),
  );
  useLayoutEffect(() => {
    if (!directoryOpen && restoreDirectoryFocus.current) {
      restoreDirectoryFocus.current = false;
      directoryButton.current?.focus();
    }
  }, [directoryOpen]);
  const [channelMenuOpen, setChannelMenuOpen] = useState<ChannelMenu>(null);
  const [infoChannel, setInfoChannel] = useState<{
    id: string;
    opener: HTMLButtonElement;
    direct?: "menu" | "memberCount";
    requestId?: number;
    stage: "overview" | "pins" | "members" | "files" | "bookmarks";
    fileOrigin?: { postId: string; button: HTMLButtonElement };
    returnedFrom?: "members" | "pins" | "files" | "bookmarks";
  } | null>(null);
  const fileNavigation = useRef<AbortController | null>(null);
  const fileReading = useRef<TimelinePlace | null>(null);
  const fileChannel =
    infoChannel?.stage === "files" && allowChannelFiles ? infoChannel.id : null;
  useLayoutEffect(() => {
    if (fileChannel) return () => fileNavigation.current?.abort();
  }, [fileChannel]);
  const infoButton = useRef<HTMLButtonElement>(null);
  const membersButton = useRef<HTMLButtonElement>(null);
  const [notification, setNotification] = useState<{
    room: string;
    source: "menu" | "info";
    opener: HTMLButtonElement;
  } | null>(null);
  const [notificationRevision, setNotificationRevision] = useState(0);
  const [propertyEditor, setPropertyEditor] = useState<{
    room: string;
    scope: string;
    opener: HTMLButtonElement;
  } | null>(null);
  const [editUnavailable, setEditUnavailable] = useState<string | null>(null);
  const [archiveDialog, setArchiveDialog] = useState<{
    channel: TeamSidebar["data"]["channels"][number];
    scope: string;
    selection: string | undefined;
    requestId: number | undefined;
    opener: HTMLButtonElement;
    action: ArchiveAction;
  } | null>(null);
  const [archiveNotice, setArchiveNotice] = useState<string | null>(null);
  const focusAfterClose = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const target = focusAfterClose.current;
    if (
      notification ||
      propertyEditor ||
      archiveDialog ||
      !target ||
      (infoChannel && target === infoButton.current)
    )
      return;
    focusAfterClose.current = null;
    (target.isConnected ? target : infoButton.current)?.focus({
      preventScroll: true,
    });
  }, [notification, infoChannel, propertyEditor, archiveDialog]);
  function closeInfo() {
    focusAfterClose.current = infoChannel?.opener ?? null;
    setInfoChannel(null);
  }
  function closeNotification(backToSource: boolean) {
    if (!notification) return;
    if (backToSource && notification.source === "menu")
      setChannelMenuOpen("title");
    else focusAfterClose.current = notification.opener;
    setNotification(null);
  }
  const [knownSaves, setKnownSaves] = useState<{
    ids: ReadonlySet<string>;
    complete: boolean;
  }>(() => ({ ids: new Set(), complete: false }));
  const savedValue =
    collections.view?.kind === "all" ? collections.state : null;
  const savedItems = savedValue?.value?.items;
  const hasSavedView = Boolean(savedValue);
  const complete =
    Boolean(savedValue?.value) && savedValue?.continuation === "none";
  useEffect(() => {
    if (hasSavedView)
      setKnownSaves({
        ids: new Set(savedItems?.map((post) => post.id)),
        complete,
      });
  }, [hasSavedView, savedItems, complete]);
  useLayoutEffect(() => {
    if (accountOverlay) return;
    accountOverlayReturn.current?.focus({ preventScroll: true });
    accountOverlayReturn.current = null;
  }, [accountOverlay]);
  useLayoutEffect(() => {
    host.current?.querySelector<HTMLButtonElement>(".channels-team")?.focus();
  }, []);
  const [widthClass, setWidthClass] =
    useState<ReturnType<typeof workspaceWidthClass>>("compact");
  const compact = widthClass === "compact";
  const currentActivity =
    collections.view?.kind === "reactions" ||
    collections.view?.kind === "mentions"
      ? collections.view
      : null;
  function showActivity(tab: ActivityTab, opener: HTMLButtonElement) {
    const standalone =
      currentActivity?.standalone ??
      (inbox.visible ? !inbox.selection : !chosen);
    if (tab === "reactions")
      showCollection(
        { kind: "reactions", teamId: team.id, standalone },
        opener,
      );
    else if (archivePolicy !== undefined)
      showCollection(
        {
          kind: "mentions",
          archivedChannels: archivePolicy,
          standalone,
        },
        opener,
      );
  }
  const mentionTitle = compact ? reactionLabels.both : mentionLabels.title;
  const hasQuickActions = compact || isMobile;
  const quickMenuReturn = hasQuickActions
    ? quickActionsButton
    : channelMenuButton;

  // Keep the visible page and its opener while a retained channel awaits SQLite.
  type ContentPage = "navigation" | "conversation";
  type MobilePage =
    | ContentPage
    | { opener: HTMLButtonElement; covering: ContentPage };
  type PageSelection =
    | MobilePage
    | { from: MobilePage; choice?: { editKey?: number; requestId: number } };
  const [mobilePage, renderPage] = useState<PageSelection>("conversation");
  // A later navigation can claim the page before React commits the pending selection.
  const latestPage = useRef<PageSelection>(mobilePage);
  const choicePreparation = useRef<AbortController | null>(null);
  const setPage = useCallback((page: PageSelection) => {
    const current = latestPage.current;
    if (
      current !== page &&
      typeof current !== "string" &&
      "from" in current &&
      current.choice
    )
      choicePreparation.current?.abort();
    latestPage.current = page;
    renderPage(page);
  }, []);
  function claimVisibleSource() {
    inbox.cancelPreparation();
    const current = latestPage.current;
    if (typeof current !== "string" && "from" in current && current.choice)
      setPage(current.from);
  }
  const switchingChannel =
    typeof mobilePage !== "string" && "from" in mobilePage;
  const visibleMobilePage = switchingChannel ? mobilePage.from : mobilePage;
  const drawerOpener =
    compact && typeof visibleMobilePage !== "string"
      ? visibleMobilePage.opener
      : null;
  const contentPage =
    typeof visibleMobilePage === "string"
      ? visibleMobilePage
      : visibleMobilePage.covering;
  const page =
    typeof visibleMobilePage === "string" ? visibleMobilePage : "navigation";
  const returnOpener =
    recipientDialog?.opener ??
    (accountOverlay && "opener" in accountOverlay
      ? accountOverlay.opener
      : null);
  const sidebarReturn =
    sidebarMenuOpen || Boolean(returnOpener?.closest(".channels-sidebar"));
  const restoreDrawerFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const opener = restoreDrawerFocus.current;
    restoreDrawerFocus.current = null;
    if (!drawerOpener && opener?.isConnected)
      opener.focus({ preventScroll: true });
  }, [drawerOpener]);
  function openChannelDrawer(opener: HTMLButtonElement) {
    rememberChannelReading();
    setPage({ opener, covering: contentPage });
  }
  function dismissDrawer() {
    restoreDrawerFocus.current = drawerOpener;
    setPage(contentPage);
  }
  const [selected, setSelected] = useState<{
    id: string;
    focus: boolean | "heading";
    switchRequest?: number;
  } | null>(null);
  const [explicitList, setExplicitList] = useState<string | null>(null);
  const [emptyConversationVisible, setEmptyConversationVisible] = useState<
    string | null
  >(null);
  const [confirmClose, setConfirmClose] = useState<{
    scope: string;
    id: string;
    requestId: number | undefined;
    back: () => void;
  } | null>(null);
  const closeRoute = useRef<object>(null);
  const closeFocus = useRef<HTMLButtonElement>(null);
  const selectedChannelId = selected?.id;
  const [channelThread, setThread] = useState<{
    post: LocalPost;
    opening?: ThreadOpeningResult;
  } | null>(null);
  const thread = channelThread?.post ?? null;
  const requestedPosition =
    workspace.messages.position?.request.teamId === team.id &&
    workspace.messages.position.request.rid === connection.rid &&
    !workspace.messages.position.system?.signal.aborted
      ? workspace.messages.position
      : null;
  const position = requestedPosition?.choosingChannel
    ? null
    : requestedPosition;
  const activity = useReactionActivity(
    connection,
    team.id,
    position || browser.handoff ? undefined : reactionItems,
    Boolean(drawerOpener),
  );
  const entryTab = compact ? activity.compactTab : "mentions";
  const entryPending =
    (compact && !activity.ready) ||
    (entryTab === "mentions" && archivePolicy === undefined);
  const activityTabs =
    compact && currentActivity
      ? (prefix: string) => (
          <ActivityTabs
            prefix={prefix}
            language={language}
            selected={currentActivity.kind}
            fresh={activity.hasNew}
            onSelect={(tab) => {
              if (tab === "mentions" && archivePolicy === undefined) return;
              activity.select(tab);
              showActivity(
                tab,
                mentionOpener.current ?? currentActivity.opener,
              );
            }}
          />
        )
      : null;
  const savedRevoked = position?.savedRevoked;
  const [readRevocation, setReadRevocation] = useState<typeof savedRevoked>();
  const revocationActive = savedRevoked && savedRevoked !== readRevocation;
  const resultRevocation = browser.revocation;
  const {
    notice: feedback,
    announcement: feedbackAnnouncement,
    deferred: feedbackDeferred,
    report: reportFeedback,
    setActiveRoutes,
  } = useWorkspaceFeedback(
    connection,
    team.id,
    Boolean(revocationActive || resultRevocation),
    language,
  );
  useLayoutEffect(() => {
    if (requestedPosition) setDraftSection(null);
  }, [requestedPosition]);
  const [confirmedThread, setConfirmedThread] =
    useState<TeamWorkspace["systemPost"]>();
  const [closedRequest, setClosedRequest] = useState<number | null>(null);
  const [deletedAddress, setDeletedAddress] = useState<{
    requestId: number;
    post: LocalPost;
    removedRoot?: RemovedThreadRoot;
  } | null>(null);
  const [choiceFailed, setChoiceFailed] = useState<{
    exclude?: string;
  } | null>(null);
  const suppressLatest = useRef(Boolean(workspace.systemPost));
  if (!workspace.systemPost || position?.system) suppressLatest.current = false;
  const choice = useRef(0);
  const invalidateChoice = useCallback(() => {
    choicePreparation.current?.abort();
    choicePreparation.current = null;
    return ++choice.current;
  }, []);
  const active = useRef<{ connection: typeof connection; teamId: string }>(
    null,
  );
  useLayoutEffect(() => {
    active.current = { connection, teamId: team.id };
    return () => {
      active.current = null;
      invalidateChoice();
    };
  }, [connection, team.id, invalidateChoice]);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    const size = () => setWidthClass(workspaceWidthClass(node.clientWidth));
    size();
    const observer = new ResizeObserver(size);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const read = useCallback(
    (): Promise<TeamSidebar | null> => connection.readTeamSidebar(team.id),
    [connection, team.id],
  );
  const orderSidebarRead = sidebarReadsFor(connection.lifetime, team.id);
  const sidebarReadAttempt = useRef(0);
  const beginSidebarRead = useCallback(() => {
    const attempt =
      workingDrafts?.beginCatalogRead() ?? sidebarReadAttempt.current + 1;
    sidebarReadAttempt.current = attempt;
    return attempt;
  }, [workingDrafts]);
  const refresh = useCallback(
    (owner: AbortSignal) =>
      orderSidebarRead.passive(owner, async (signal) => {
        signal.throwIfAborted();
        const attempt = beginSidebarRead();
        const stored = await connection.refreshTeamSidebar(team.id, signal);
        return stored ? attempt : undefined;
      }),
    [connection, team.id, beginSidebarRead, orderSidebarRead],
  );
  const storedDirectory = useWorkspaceRead(
    connection,
    directoryScope,
    online,
    read,
    refresh,
  );
  const roles = useTeamRoles(
    connection,
    team,
    online && storedDirectory.state.status === "ready",
  );
  const permission = useMemo(
    () => savedChannelPermissions(roles.state.value, team.roles),
    [roles.state.value, team.roles],
  );
  const { createPublic, createPrivate } = channelManagementAccess(permission);
  // The verified sidebar may contain a newly joined channel. Yield to the next
  // publication from the team's existing observer, including loss of access.
  const stored = storedDirectory.state.value;
  const status = storedDirectory.state.status;
  const directoryDenied = ["forbidden", "session", "unauthorized"].includes(
    status,
  );
  const canInvite =
    !directoryDenied && permission("team", "invite_user") === "allowed";
  const canEditTeamProfile =
    !directoryDenied && permission("team", "manage_team") === "allowed";
  const canAddTeamMember =
    !directoryDenied && permission("team", "add_user_to_team") === "allowed";
  const canInviteByEmail =
    canInvite && canAddTeamMember && policy.server.value
      ? policy.server.value.emailInvitationsEnabled === true
      : undefined;
  const hasGuestInvitePermission =
    !directoryDenied &&
    !team.groupConstrained &&
    permission("team", "invite_guest") === "allowed";
  const canInviteGuests =
    hasGuestInvitePermission &&
    policy.server.value?.guestInvitationsEnabled === true;
  const guestInvitePolicyUnconfirmed =
    hasGuestInvitePermission && policy.server.status !== "ready";
  const positionRequest = position?.request;
  const focusRequest =
    positionRequest?.kind === "focus" ? positionRequest : undefined;
  const channelRequest =
    positionRequest?.kind === "latest" ? positionRequest : undefined;
  const readingInbox = position?.readingReturn?.origin.inbox;
  const [handoff, setHandoff] = useState({
    positionRequest,
    stored,
    status,
  });
  if (positionRequest !== handoff.positionRequest) {
    setHandoff({ positionRequest, stored, status });
    if (positionRequest) {
      setDirectoryOpen(false);
      setPage("conversation");
      if (channelRequest) setThread(null);
    }
  }
  const storedSnapshot =
    position &&
    (positionRequest !== handoff.positionRequest ||
      (handoff.stored === stored && handoff.status === status)) &&
    !["forbidden", "unauthorized", "session"].includes(status)
      ? position.sidebar
      : stored;
  const favoriteFocus = useRef<{ channel: string; opener: HTMLElement } | null>(
    null,
  );
  const publishSidebar = storedDirectory.publish;
  const captureSidebarFocus = useCallback(() => {
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      host.current?.contains(active) &&
      active.dataset.sidebarFavorite
    )
      favoriteFocus.current = {
        channel: active.dataset.sidebarFavorite,
        opener: active,
      };
  }, []);
  const publishFavoriteSidebar = useCallback(
    (sidebar: TeamSidebar, confirmation: number) => {
      captureSidebarFocus();
      publishSidebar(sidebar, confirmation);
    },
    [publishSidebar, captureSidebarFocus],
  );
  const sidebarCatalog = useSidebarCategoryCatalog({
    orderRead: orderSidebarRead,
    beginRead: beginSidebarRead,
    connection,
    teamId: team.id,
    online,
    snapshot: storedSnapshot,
    unavailable: !["ready", "loading", "refreshing"].includes(status),
    publish: publishFavoriteSidebar,
    deny: storedDirectory.deny,
    access: storedDirectory.access,
    sessionIssue,
  });
  const visited = useVisitedSidebar(connection, storedSnapshot);
  const sidebarActions = useSidebarActions(
    connection,
    team.id,
    online && !directoryDenied,
    {
      catalog: sidebarCatalog,
      captureFocus: captureSidebarFocus,
      report: reportFeedback,
      language,
      reloadPreferences: policy.reloadUser,
    },
    visited,
  );
  const { available, departed } = sidebarActions;
  const snapshot = useMemo(() => available(visited), [available, visited]);
  const published = useMemo(() => available(stored), [available, stored]);
  const directory = {
    ...storedDirectory,
    state: useMemo(
      () =>
        published === stored
          ? storedDirectory.state
          : { ...storedDirectory.state, value: published },
      [published, stored, storedDirectory.state],
    ),
  };
  useObserveWorkingDrafts(
    connection,
    team.id,
    directoryDenied ? null : composerFiles,
    {
      online,
      catalog: published,
      departed,
      confirmedCatalog: directory.confirmation,
      installation:
        policy.server.status === "ready"
          ? (policy.server.value?.syncedDraftsAllowed ?? null)
          : policy.server.status === "loading" ||
              policy.server.status === "refreshing"
            ? undefined
            : null,
      recheckCatalog: directory.retry,
    },
  );
  const publishedChannels = published?.data.channels;
  const publishedChannelIds = useMemo(
    () => new Set(publishedChannels?.map(({ id }) => id)),
    [publishedChannels],
  );
  const confirmedChannelIds = useMemo(
    () =>
      directoryDenied
        ? new Set<string>()
        : status === "ready"
          ? publishedChannelIds
          : undefined,
    [directoryDenied, status, publishedChannelIds],
  );
  const displaySidebar = sidebarActions.display;
  const favorite = useChannelFavorites({
    connection,
    teamId: team.id,
    online,
    snapshot,
    catalog: sidebarCatalog,
    confirmedCatalog: status === "ready" ? published : null,
    language,
    reportFeedback,
  });
  const customCategories = useCustomSidebarCategories({
    connection,
    teamId: team.id,
    online,
    denied: directoryDenied,
    renamePending: (name) => !!sidebarActions.blocked([categoryNameKey(name)]),
    sidebar: published,
    confirmed: status === "ready" ? published : null,
    readRevision: directory.confirmation ?? 0,
    readAttempt: sidebarReadAttempt,
    catalog: sidebarCatalog,
    language,
    reportFeedback,
  });
  const reopenFavoriteMenu = () => {
    favorite.openMenu();
    if (status === "network" || status === "storage") directory.retry();
  };
  const closing = useCloseConversations({
    connection,
    teamId: team.id,
    online,
    language,
    sessionIssue,
    reloadVisibility: policy.reloadUser,
    prepare: prepareConversationClose,
    reportFeedback,
  });
  const requestedReturn = workspace.messages.savedReturn;
  const savedReturn =
    requestedReturn &&
    requestedReturn.rid === connection.rid &&
    requestedReturn.teamId === team.id
      ? requestedReturn
      : null;
  const excludedChannel =
    choiceFailed?.exclude ?? savedReturn?.unavailableChannel;
  const channel = useMemo(() => {
    if (!snapshot) return null;
    if (position && !readingInbox)
      return (
        snapshot.data.channels.find(
          (c) =>
            c.id ===
            (channelRequest?.channelId ?? focusRequest?.post.channelId),
        ) ?? null
      );
    if (draftAddress && !readingInbox)
      return (
        snapshot.data.channels.find(
          ({ id }) => id === draftAddress.channelId,
        ) ??
        openedDraft?.personalChannel ??
        null
      );
    if (
      !selectedChannelId &&
      !readingInbox &&
      (explicitList === directoryScope || snapshot.selection?.kind === "list")
    )
      return null;
    const sidebar = excludedChannel
      ? {
          ...snapshot,
          data: {
            ...snapshot.data,
            channels: snapshot.data.channels.filter(
              (c) => c.id !== excludedChannel,
            ),
          },
        }
      : snapshot;
    return (
      sidebar.data.channels.find(
        (c) =>
          c.id === (readingInbox ? readingInbox.channelId : selectedChannelId),
      ) ?? openingChannel(sidebar, language)
    );
  }, [
    snapshot,
    selectedChannelId,
    draftAddress,
    openedDraft,
    language,
    position,
    channelRequest,
    focusRequest,
    excludedChannel,
    readingInbox,
    directoryScope,
    explicitList,
  ]);
  // The native leave receipt already retired the selection and editors. Keep a
  // newer user choice, even if the signed catalog has not caught up yet.
  const addressedRoom =
    channelRequest?.channelId ?? focusRequest?.post.channelId;
  useLayoutEffect(() => {
    if (
      addressedRoom &&
      departed.has(addressedRoom) &&
      positionRequest?.requestId === workspace.messages.requestId
    )
      workspace.messages.clear();
    if (draftAddress && departed.has(draftAddress.channelId))
      setDraftSection(null);
    const previous = selectedChannelId ?? storedSnapshot?.selectedChannel;
    if (!snapshot || !previous || !departed.has(previous)) return;
    if (!selectedChannelId && explicitList === directoryScope) return;
    const next = openingChannel(snapshot, language);
    setSelected(next ? { id: next.id, focus: "heading" } : null);
    if (!next) setExplicitList(directoryScope);
  }, [
    addressedRoom,
    departed,
    directoryScope,
    draftAddress,
    explicitList,
    language,
    positionRequest,
    selectedChannelId,
    snapshot,
    storedSnapshot,
    workspace.messages,
  ]);
  const chosen = channel?.id ?? null;
  const intentionalList =
    !chosen &&
    !directoryOpen &&
    Boolean(
      explicitList === directoryScope || snapshot?.selection?.kind === "list",
    );
  const closeText = closeConversationCopy[language];
  const recent = useRef(new Set<string>());
  useEffect(() => {
    if (chosen && !draftAddress) {
      recent.current.delete(chosen);
      recent.current.add(chosen);
    }
  }, [chosen, draftAddress]);
  const projectPreferences = sidebarActions.projectPreferences;
  const userPreferences = useMemo(
    () => policy.user && projectPreferences(policy.user),
    [policy.user, projectPreferences],
  );
  const display = userPreferences?.display;
  const emojiPickerEnabled = policy.server.value?.emojiPickerEnabled === true;
  const settings = useMemo(
    () =>
      userPreferences && policy.server.value
        ? effectiveWorkspacePreferences(userPreferences, policy.server.value)
        : null,
    [userPreferences, policy.server.value],
  );
  const historyAccessScope = useMemo(
    () => ({
      connection,
      teamId: team.id,
      channels: new Map<string, ChannelHistoryAccess>(),
      listReadings: createListReadings(),
    }),
    [connection, team.id],
  );
  const historyWindowScope = useMemo(
    () => ({
      account: historyAccessScope,
      collapsedThreads: settings?.collapsedThreads ?? null,
      windows: new Map<string, RetainedChannelWindow>(),
    }),
    [historyAccessScope, settings?.collapsedThreads],
  );
  const channelHistoryAccess = historyAccessScope.channels;
  const infoReadings = historyAccessScope.listReadings;
  const retainedChannels = historyWindowScope.windows;
  useLayoutEffect(() => () => retainedChannels.clear(), [retainedChannels]);
  const inbox = useWorkspaceThreadInbox(
    connection,
    team.id,
    directoryDenied ? null : (settings?.collapsedThreads ?? null),
    online,
    sessionIssue,
  );
  const { cancelPreparation } = inbox;
  const closeThread = useCallback(() => {
    cancelPreparation();
    publishedReading?.interrupt();
    position?.system?.stop("paused");
    setThread(null);
    setClosedRequest(position?.request.requestId ?? null);
  }, [position, publishedReading, cancelPreparation]);
  const inboxRoute = useRef<number | undefined>(undefined);
  const inboxMain = useRef<
    Omit<NonNullable<PublishedReadingOrigin["inbox"]>, "list"> | undefined
  >(undefined);
  const inboxList = useRef<ThreadInboxPlace | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      inbox.paused &&
      !readingReturn?.previous &&
      readingReturn?.notice === "unavailable"
    )
      inbox.close();
    const next = position?.request.requestId;
    if (next === undefined || next === inboxRoute.current) {
      inboxRoute.current = next;
      return;
    }
    const root = position?.readingReturn?.threadRoot;
    if (readingInbox && root && !inbox.model) return;
    inboxRoute.current = next;
    inbox.cancelPreparation();
    if (readingInbox && root) {
      if (inbox.resume(root, readingInbox.list)) {
        inboxMain.current = readingInbox;
        inboxList.current = readingInbox.list;
        restoreConversation(readingInbox.channelId, readingInbox.reading);
      }
    } else if (inbox.visible) {
      if (position?.system?.publishedFromTeam === team.id) inbox.pause();
      else inbox.close();
    } else if (
      inbox.paused &&
      !position?.system?.publishedFromTeam &&
      !position?.readingReturn
    )
      inbox.close();
  });
  const bulk = useTeamThreadRead(connection, team.id, sessionIssue);
  const bulkText = bulkReadCopy[language];
  const [bulkPrompt, setBulkPrompt] = useState<{
    scope: typeof bulk.scope;
    opener: HTMLButtonElement;
    title: string;
    description: string;
    send: () => void;
  } | null>(null);
  if (bulkPrompt && (!online || bulkPrompt.scope !== bulk.scope))
    setBulkPrompt(null);
  const threadsAttempt = bulk.phase;
  const threadsStatus = bulkReadStatus(threadsAttempt, language);
  const checkThreads = threadsAttempt === "unknown";
  const busyThreads =
    threadsAttempt === "writing" || threadsAttempt === "checking";
  function markAllThreads(opener: HTMLButtonElement) {
    const model = inbox.model;
    if (
      !online ||
      !model ||
      busyThreads ||
      (!checkThreads && !inbox.state?.totals.value?.totalUnreadThreads)
    )
      return;
    const run = () => {
      void bulk.run(
        (signal) => connection.markTeamThreadsRead(team.id, signal),
        model.checkReadState,
      );
    };
    if (checkThreads) run();
    else
      setBulkPrompt({
        scope: bulk.scope,
        opener,
        title: bulkText.teamQuestion,
        description: bulkText.teamScope(teamName),
        send: run,
      });
  }
  const inboxText = threadInboxCopy[language];
  const counts = inbox.state?.totals.value;
  const inboxName = [
    inboxText.title,
    counts?.totalUnreadThreads &&
      `${inboxText.unreadDiscussions}: ${counts.totalUnreadThreads}`,
    counts?.totalUnreadMentions &&
      `${inboxText.mentions}: ${counts.totalUnreadMentions}`,
    counts?.totalUnreadUrgentMentions &&
      `${inboxText.urgent}: ${counts.totalUnreadUrgentMentions}`,
  ]
    .filter(Boolean)
    .join(", ");
  const inboxWasVisible = useRef(false);
  useLayoutEffect(() => {
    if (inboxWasVisible.current && !inbox.model) setPage("navigation");
    inboxWasVisible.current = inbox.visible;
  }, [inbox.visible, inbox.model, setPage]);
  const collectionReading = useRef<TimelinePlace | null>(null);
  const restoreVersion = useRef(0);
  const [restoredChannel, setRestoredChannel] = useState<{
    channelId: string;
    request: Extract<TimelineRequest, { kind: "restore" | "return" }>;
    place?: TimelinePlace;
    composerHeight?: number;
    owner?: typeof retainedChannels;
  } | null>(null);
  const appliedSavedReturn =
    useRef<TeamWorkspace["messages"]["savedReturn"]>(null);
  const waitingChannel = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (
      requestedPosition?.choosingChannel &&
      requestedPosition.request.kind === "focus" &&
      waitingChannel.current !== requestedPosition.request.requestId
    ) {
      const { request } = requestedPosition;
      waitingChannel.current = request.requestId;
      chooseChannel(request.post.channelId, (accepted) => {
        workspace.messages.completeChannelChoice(request.requestId, accepted);
      });
    }
    if (
      !savedReturn ||
      appliedSavedReturn.current === savedReturn ||
      position ||
      !savedButton.current
    )
      return;
    appliedSavedReturn.current = savedReturn;
    const place = savedReturn.place;
    collectionReading.current = null;
    if (place?.channelId)
      chooseChannel(place.channelId, (accepted) => {
        if (!accepted) return;
        restoreConversation(place.channelId, place.reading);
        collectionReading.current = place.reading;
      });
    collections.open({ kind: "all", returnRow: place }, savedButton.current);
  });
  const restoration =
    (!position || readingInbox) &&
    restoredChannel?.channelId === chosen &&
    (!restoredChannel.owner ||
      (restoredChannel.owner === retainedChannels &&
        !directoryDenied &&
        chosen &&
        publishedChannelIds.has(chosen)))
      ? restoredChannel
      : null;
  const returningComposerHeight = restoration?.composerHeight;
  const previousVisit = unreadVisitTime(
    channel,
    settings?.collapsedThreads ?? null,
  );
  const [conversationVisible, setConversationVisible] = useState(true);
  const onChannelPage = !directoryOpen && !inbox.visible && !draftVisible;
  const channelActive =
    onChannelPage &&
    !collections.view &&
    (!compact || page === "conversation") &&
    !switchingChannel;
  const timeline = useChannelTimeline(
    connection,
    team.id,
    suppressLatest.current ? null : chosen,
    settings?.collapsedThreads ?? null,
    online,
    sessionIssue,
    (!readingInbox ? position?.request : undefined) ?? restoration?.request,
    chosen ? channelHistoryAccess.get(chosen) : undefined,
    previousVisit == null ? undefined : { userId, lastViewedAt: previousVisit },
    channelActive && !directoryDenied,
  );
  useLayoutEffect(() => {
    // The reader has taken this snapshot. Keep the route and coordinates,
    // without holding another copy of the messages in navigation state.
    if (restoration?.request.kind !== "return" || !restoration.request.window)
      return;
    const request = { ...restoration.request, window: undefined };
    setRestoredChannel((current) =>
      current === restoration ? { ...current, request } : current,
    );
  }, [restoration]);
  const channelVisit = useChannelVisit(
    connection,
    team.id,
    channelActive &&
      !directoryDenied &&
      timeline.canRetry &&
      ![
        "forbidden",
        "session",
        "unauthorized",
        "unavailable",
        "inaccessible",
      ].includes(timeline.notice ?? timeline.status)
      ? chosen
      : null,
    timeline.status === "ready" && !!timeline.page,
    online,
    sessionIssue,
    settings?.collapsedThreads !== false,
    conversationVisible,
  );
  const draftRoom = draftAddress?.channelId === chosen ? channel : null;
  const draftRoomHidden =
    draftRoom &&
    (draftRoom.kind === "D"
      ? !settings?.directShown[directPartnerId(draftRoom.name, userId) ?? ""]
      : draftRoom.kind === "G" && !settings?.groupShown[draftRoom.id]);
  const current = useMemo(
    () =>
      snapshot
        ? {
            ...snapshot,
            selectedChannel:
              directoryOpen || inbox.visible || draftVisible || draftRoomHidden
                ? null
                : chosen,
          }
        : null,
    [
      snapshot,
      chosen,
      directoryOpen,
      inbox.visible,
      draftVisible,
      draftRoomHidden,
    ],
  );
  const search = useWorkspaceSearch(
    workspace,
    language,
    {
      format: settings?.nameFormat,
      roomName: (room) =>
        conversationName(
          room,
          userId,
          profiles,
          settings?.nameFormat ?? "username",
          language,
        ),
      channel: (id, allTeams) => {
        const room = resultRooms.get(id);
        if (!room?.title) return undefined;
        if (room.kind !== "O" && room.kind !== "P") return room.title;
        const teamLabel = allTeams
          ? room.team || (room.current ? team.displayName || team.name : "")
          : "";
        return [`# ${room.title}`, teamLabel].filter(Boolean).join(" · ");
      },
      author: (id) => author(id)?.name,
      authorProfile: (id) => profiles.byId.get(id),
      condition: (kind, value) => {
        if (kind === "channel") {
          return snapshot?.data.channels.find(
            (room) => room.name.toLowerCase() === value.toLowerCase(),
          )?.displayName;
        }
        const user = profiles.byUsername.get(value.toLowerCase());
        return user && settings
          ? teammateName(user, settings.nameFormat)
          : undefined;
      },
    },
    {
      clear: () => {
        channelLink?.stop("paused");
        workspace.messages.clear();
      },
      open: (source, id, origin, scroll) => {
        void browser.start(
          { ...source, reading: readChannelPlace() },
          id,
          chosen,
          scroll,
          (target, signal) =>
            openTraversalResult(source, target, signal, origin),
        );
      },
      release: browser.releaseSearch,
      cancelOpening: () => {
        inbox.cancelPreparation();
        browser.cancelOpening();
      },
      stop: (session) => {
        if (
          browser.source?.model === session ||
          browser.handoff?.source.model === session
        )
          browser.stop();
      },
      showResults: () => {
        if (drawerOpener) setPage("conversation");
      },
      beforeSearch: () => {
        setInfoChannel(null);
        collections.close(false);
        setChannelMenuOpen(null);
      },
    },
  );
  const mentionItems = collections.mentionState?.items;
  const collectionItems = savedItems ?? mentionItems ?? reactionItems;
  const resultItems = useMemo(
    () =>
      collectionItems && search.rows
        ? [...collectionItems, ...search.rows]
        : (collectionItems ?? search.rows),
    [collectionItems, search.rows],
  );
  const collectionModel = collections.view?.model;
  const resultOwner = useMemo(
    () =>
      collectionModel || search.session
        ? { collectionModel, search: search.session }
        : null,
    [collectionModel, search.session],
  );
  const resultChannelIds = useMemo(
    () =>
      new Set(resultItems?.map((row) => row.channelId).filter(isMattermostId)),
    [resultItems],
  );
  const channels = snapshot?.data.channels;
  const missingRooms = useMemo(() => {
    const ids = new Set(resultChannelIds);
    for (const room of channels ?? []) ids.delete(room.id);
    return ids;
  }, [resultChannelIds, channels]);
  const extraRooms = useResultChannelIdentities(
    connection,
    resultOwner,
    missingRooms,
    online,
    sessionIssue,
  );
  const visibleDraftRows = draftVisible
    ? workingDraftsView.state.value?.drafts
    : undefined;
  const mentions = useRenderedMentions(connection.lifetime);
  const profileQuery = useMemo(() => {
    const visibleRooms = new Set(resultChannelIds);
    for (const row of visibleDraftRows ?? []) visibleRooms.add(row.channelId);
    if (draftAddress) visibleRooms.add(draftAddress.channelId);
    const personal = openedDraft?.personalChannel;
    const profileSidebar =
      personal &&
      current &&
      !current.data.channels.some(({ id }) => id === personal.id)
        ? {
            ...current,
            data: {
              ...current.data,
              channels: [...current.data.channels, personal],
            },
          }
        : current;
    const query = workspaceProfileQuery(
      userId,
      profileSidebar,
      settings,
      timeline.page,
      visibleRooms,
    );
    const ids = new Set(query.ids);
    if (inbox.visible) {
      for (const row of inbox.state?.page.rows ?? []) {
        if (!row.post) continue;
        ids.add(row.post.userId);
        for (const person of row.participantIds.slice(0, 3)) ids.add(person);
      }
    }
    for (const post of collections.state?.value?.items ?? [])
      if (isMattermostId(post.userId)) ids.add(post.userId);
    for (const post of collections.mentionState?.items ?? [])
      if (isMattermostId(post.userId)) ids.add(post.userId);
    for (const post of reactionItems ?? [])
      for (const reaction of post.reactions ?? []) ids.add(reaction.userId);
    const usernames = new Set(query.usernames);
    for (const id of missingRooms) {
      const room = extraRooms.get(id);
      if (room?.kind === "D") {
        const peer = directPartnerId(room.name, userId);
        if (peer) ids.add(peer);
      }
      if (room?.kind === "G")
        for (const name of room.displayName.split(", "))
          if (name.trim()) usernames.add(name);
    }
    for (const post of resultItems ?? [])
      if (isMattermostId(post.userId)) ids.add(post.userId);
    return {
      ids: [...ids],
      usernames: [...usernames],
    };
  }, [
    userId,
    current,
    settings,
    timeline.page,
    inbox.visible,
    inbox.state?.page.rows,
    collections.state?.value,
    collections.mentionState?.items,
    reactionItems,
    resultChannelIds,
    resultItems,
    missingRooms,
    extraRooms,
    visibleDraftRows,
    draftAddress,
    openedDraft,
  ]);
  const authorsById = useWorkspaceProfiles(
    connection,
    { ids: profileQuery.ids, usernames: [] },
    online,
    sessionIssue,
  );
  const authorsByName = useWorkspaceProfiles(
    connection,
    {
      ids: [],
      usernames: profileQuery.usernames,
      mentions: mentions.usernames,
    },
    online,
    sessionIssue,
    true,
  );
  const saved = useMemo(
    () => ({
      ...authorsByName,
      profiles: { ...authorsByName.profiles, ...authorsById.profiles },
    }),
    [authorsById, authorsByName],
  );
  const profiles = useMemo(
    () => indexChannelProfiles(Object.values(saved.profiles), saved.usernames),
    [saved],
  );
  const inboxRooms = useMemo(
    () =>
      inbox.visible && snapshot
        ? new Map(snapshot.data.channels.map((room) => [room.id, room]))
        : null,
    [inbox.visible, snapshot],
  );
  const sections = useMemo(
    () =>
      current && settings && displaySidebar
        ? visibleSidebar(
            { ...current, data: displaySidebar.data },
            {
              userId,
              preferences: settings,
              profiles,
              locale: language,
              compact,
            },
          )
        : [],
    [current, displaySidebar, settings, userId, profiles, language, compact],
  );
  useLayoutEffect(() => {
    const pending = favoriteFocus.current;
    favoriteFocus.current = null;
    if (
      !pending ||
      pending.opener.isConnected ||
      document.activeElement !== document.body
    )
      return;
    const opener = host.current?.querySelector<HTMLButtonElement>(
      `[data-sidebar-favorite="${CSS.escape(pending.channel)}"]`,
    );
    const section = snapshot?.data.categories.find(({ channelIds }) =>
      channelIds.includes(pending.channel),
    );
    const heading =
      section &&
      host.current?.querySelector<HTMLElement>(
        `[data-sidebar-category-id="${CSS.escape(section.id)}"] > h2`,
      );
    (opener ?? heading)?.focus({ preventScroll: true });
  });
  useLayoutEffect(() => {
    closeRoute.current = {
      chosen,
      draftSection,
      page,
      thread: thread?.id,
      position: requestedPosition?.request.requestId,
      directoryOpen,
      inbox: inbox.visible,
      collection: collections.view?.kind,
      search: search.panel,
    };
  }, [
    chosen,
    draftSection,
    page,
    thread?.id,
    requestedPosition?.request.requestId,
    directoryOpen,
    inbox.visible,
    collections.view?.kind,
    search.panel,
  ]);
  useLayoutEffect(() => {
    const opener = closeFocus.current;
    if (!opener || (opener.isConnected && document.activeElement === opener))
      return;
    closeFocus.current = null;
    if (!opener.isConnected && document.activeElement === document.body)
      (
        host.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
        host.current?.querySelector<HTMLElement>(".channels-team")
      )?.focus({ preventScroll: true });
  });
  const resultRooms = useMemo(() => {
    const result = new Map<
      string,
      { title: string; kind: string; team?: string; current: boolean }
    >();
    if (!resultChannelIds.size) return result;
    for (const room of [...extraRooms.values(), ...(channels ?? [])]) {
      if (!resultChannelIds.has(room.id)) continue;
      const title = conversationName(
        room,
        userId,
        profiles,
        settings?.nameFormat ?? "username",
        language,
      );
      const other =
        "teamId" in room && room.teamId && room.teamId !== team.id
          ? workspace.teamChoice.teams.find(({ id }) => id === room.teamId)
          : undefined;
      result.set(room.id, {
        title,
        kind: room.kind,
        current: !("teamId" in room) || room.teamId === team.id,
        ...(other && { team: other.displayName || other.name }),
      });
    }
    return result;
  }, [
    channels,
    extraRooms,
    resultChannelIds,
    userId,
    profiles,
    settings?.nameFormat,
    language,
    team.id,
    workspace.teamChoice.teams,
  ]);
  const selectedRow =
    sections
      .flatMap((section) => section.rows)
      .find((row) => row.id === chosen) ??
    (channel && settings
      ? conversationRow(channel, chosen, {
          userId,
          preferences: settings,
          profiles,
          locale: language,
        })
      : undefined);
  const selectedLabel = selectedRow?.title;
  function inboxRoomName(id: string) {
    const room = inboxRooms?.get(id);
    if (!room || !settings) return undefined;
    const display = conversationName(
      room,
      userId,
      profiles,
      settings.nameFormat,
      language,
    );
    return (
      display &&
      (room.kind === "D" || room.kind === "G" ? display : `# ${display}`)
    );
  }
  const draftText = draftCopy[language];
  function draftLabel() {
    if (!channel) return draftText.generic;
    if (channel.kind !== "D" && channel.kind !== "G")
      return draftText.channel(channel.displayName || channel.name);
    if (
      channel.kind === "D" &&
      directPartnerId(channel.name, userId) === userId
    )
      return draftText.self;
    const name =
      settings &&
      conversationName(
        channel,
        userId,
        profiles,
        settings.nameFormat,
        language,
      );
    return name && (channel.kind !== "G" || name !== channel.name)
      ? draftText.direct(name)
      : draftText.generic;
  }
  useEffect(() => {
    for (const issue of [
      directory.state.status,
      policy.server.status,
      roles.state.status,
    ])
      if (issue === "session" || issue === "unauthorized") {
        sessionIssue(issue);
        return;
      }
  }, [
    sessionIssue,
    directory.state.status,
    policy.server.status,
    roles.state.status,
  ]);

  const reopenRetry = useRef<HTMLButtonElement>(null);
  const reopenFocus = useRef<{
    control: HTMLButtonElement;
    route: object | null;
  }>(null);
  const reopen = useReopenConversation(workspace, (channelId) => {
    const control = reopenRetry.current;
    if (chosen === channelId && control && document.activeElement === control)
      reopenFocus.current = { control, route: closeRoute.current };
  });
  useLayoutEffect(() => {
    const settled = reopenFocus.current;
    reopenFocus.current = null;
    if (
      settled &&
      settled.route === closeRoute.current &&
      !settled.control.isConnected &&
      document.activeElement === document.body
    ) {
      const heading = host.current?.querySelector<HTMLElement>(
        ".channels-conversation .channels-pane-head h1",
      );
      (compact ? heading : (draftField.current ?? heading))?.focus({
        preventScroll: true,
      });
    }
  });
  const reopenLandedConversation = useEffectEvent((id: string) => {
    void reopen.open(id);
  });
  function choose(
    id: string,
    returning = false,
    quick?: {
      origin: HTMLElement | null;
      afterSaved?: () => void;
      focusDestination?: boolean;
    },
  ) {
    const main = inbox.visible ? inboxMain.current : undefined;
    const switchingChannel = id !== chosen;
    const keepCurrentReading = !switchingChannel && !position && !inbox.visible;
    if (!returning && switchingChannel && !inbox.visible)
      rememberChannelReading();
    const { collapsedThreads } = historyWindowScope;
    const retained =
      !returning &&
      switchingChannel &&
      collapsedThreads !== null &&
      unreadVisitTime(
        snapshot?.data.channels.find((room) => room.id === id),
        collapsedThreads,
      ) === null &&
      retainedChannels.has(id);
    // A confirmed channel choice supersedes pending post reads even while
    // SQLite is saving it and the source pane still owns the screen.
    workspace.messages.cancelPending();
    inbox.cancelPreparation();
    cancelDraftChoice.current?.("pending");
    function leaveSource() {
      dismissDrafts();
      channelLink?.stop("paused");
      createdComposer.current = null;
      if (archiveNotice) setArchiveNotice(null);
      inbox.close();
      setInfoChannel(
        returning &&
          infoChannel?.id === id &&
          (infoChannel.stage === "pins" || infoChannel.stage === "files")
          ? { ...infoChannel, requestId: undefined }
          : null,
      );
      setDirectoryOpen(false);
      if (!returning) {
        collections.close(false);
        if (!retained && !keepCurrentReading)
          restoreConversation(id, main?.channelId === id ? main.reading : null);
      }
      setChannelMenuOpen(null);
      if (!returning && (position || search.panel)) search.dismiss();
      workspace.messages.clear();
      if (switchingChannel || drawerOpener) closeThread();
    }
    if (returning) leaveSource();
    const restoreRetained = retained
      ? (accepted: boolean) => {
          const window = retainedChannels.get(id);
          retainedChannels.delete(id);
          if (!accepted) return;
          setRestoredChannel(
            window
              ? {
                  channelId: id,
                  request: {
                    kind: "return",
                    requestId: ++restoreVersion.current,
                    rid: historyWindowScope.account.connection.rid,
                    teamId: historyWindowScope.account.teamId,
                    collapsedThreads,
                    window,
                  },
                  place: window.place,
                  composerHeight: window.composerHeight,
                  owner: retainedChannels,
                }
              : null,
          );
        }
      : undefined;
    chooseChannel(id, restoreRetained, {
      prepareRetained: retained
        ? async (signal) => {
            const window = retainedChannels.get(id);
            if (!window || !hasOpeningQuotes(window.page.posts)) return;
            const page = window.page;
            const prepared = await connection.prepareOpeningPosts(
              page.posts,
              signal,
            );
            signal.throwIfAborted();
            if (retainedChannels.get(id) !== window) return;
            if (window.page === page) {
              window.page = { ...page, posts: prepared };
              return;
            }
            // Reactions and access changes can update the retained page during
            // the SQLite read. Project only cards that still belong to its rows.
            const cards = new Map(
              page.posts.map((post, index) => [
                post.cards,
                prepared[index].cards,
              ]),
            );
            window.page = {
              ...window.page,
              posts: window.page.posts.map((post) => {
                const projected = cards.get(post.cards);
                return projected && projected !== post.cards
                  ? { ...post, cards: projected }
                  : post;
              }),
            };
          }
        : undefined,
      focusOnCommit: () =>
        quick?.focusDestination === true ||
        (quick?.origin != null && document.activeElement === quick.origin),
      afterSaved: quick?.afterSaved,
      leaveSource: returning ? undefined : leaveSource,
    });
  }
  function chooseCreated(id: string) {
    choose(id);
    createdComposer.current = id;
  }
  useLayoutEffect(() => {
    if (
      !createdComposer.current ||
      directoryOpen ||
      createdComposer.current !== chosen ||
      !draftField.current
    )
      return;
    draftField.current.focus({ preventScroll: true });
    if (document.activeElement === draftField.current)
      createdComposer.current = null;
  });
  function chooseChannel(
    id: string,
    outcome?: (accepted: boolean) => void,
    {
      focusOnCommit = () => true,
      afterSaved,
      leaveSource,
      prepareRetained,
    }: {
      focusOnCommit?: () => boolean;
      afterSaved?: () => void;
      leaveSource?: () => void;
      prepareRetained?: (signal: AbortSignal) => Promise<void>;
    } = {},
  ) {
    const version = invalidateChoice();
    const owner = active.current;
    const deferredSwitch =
      isAndroid && compact && outcome && chosen !== id
        ? {
            from: visibleMobilePage,
            choice: leaveSource
              ? {
                  editKey: ownPublished.form?.key,
                  requestId: workspace.messages.requestId,
                }
              : undefined,
          }
        : null;
    const switchRequest = leaveSource && chosen !== id ? version : undefined;
    if (!deferredSwitch) {
      setExplicitList(null);
      leaveSource?.();
    }
    if (!outcome) setSelected({ id, focus: true, switchRequest });
    setPage(deferredSwitch ?? "conversation");
    setChoiceFailed(null);
    function lostSource() {
      if (!deferredSwitch?.choice) return false;
      if (latestPage.current !== deferredSwitch) return true;
      if (workspace.messages.requestId === deferredSwitch.choice.requestId)
        return false;
      setPage(deferredSwitch.from);
      return true;
    }
    void workspace.messages.enqueue(async () => {
      if (
        !owner ||
        active.current !== owner ||
        version !== choice.current ||
        lostSource()
      )
        return false;
      let receipt: Awaited<ReturnType<typeof connection.selectSidebarChannel>> =
        null;
      const controller = prepareRetained ? new AbortController() : null;
      try {
        if (controller && prepareRetained) {
          choicePreparation.current = controller;
          await prepareRetained(controller.signal);
        }
        if (
          controller?.signal.aborted ||
          active.current !== owner ||
          version !== choice.current ||
          lostSource()
        )
          return false;
        receipt = await connection.selectSidebarChannel(team.id, id);
      } catch {
        if (controller?.signal.aborted) return false;
        /* The local choice is acknowledged only by SQLite. */
      } finally {
        if (choicePreparation.current === controller)
          choicePreparation.current = null;
      }
      const accepted = receipt !== null;
      if (lostSource()) {
        if (!receipt) return false;
        // Only undo this write. A subsequent choice, even of the same channel,
        // has a different SQLite version and must survive the old acknowledgement.
        try {
          await connection.replaceSidebarSelection(
            team.id,
            receipt.version,
            receipt.previous,
            "restorePrevious",
          );
        } catch {
          if (active.current === owner && version === choice.current)
            setChoiceFailed({});
        }
        return false;
      }
      if (accepted && active.current === owner) afterSaved?.();
      if (active.current === owner && version === choice.current) {
        const ownsPage =
          deferredSwitch && latestPage.current === deferredSwitch;
        if (!accepted) {
          if (!deferredSwitch) setSelected(null);
          setChoiceFailed(outcome ? { exclude: id } : {});
          if (outcome) directory.retry();
        } else if (outcome) {
          setExplicitList(null);
          if (ownsPage) leaveSource?.();
          setSelected({ id, focus: focusOnCommit(), switchRequest });
        }
        if (ownsPage) setPage(accepted ? "conversation" : deferredSwitch.from);
        outcome?.(accepted);
      }
      return accepted;
    });
  }
  function dismissDrafts() {
    if (draftViewport.current)
      draftPlace.current = collectionReadingPlace(draftViewport.current);
    cancelDraftChoice.current?.();
    setDraftSection(null);
  }

  function showDrafts() {
    if (draftSection?.kind === "editor") return returnToDrafts();
    if (draftVisible) {
      setPage("conversation");
      return;
    }
    rememberChannelReading();
    search.dismiss();
    workspace.messages.clear();
    collections.close(false);
    inbox.close();
    closeThread();
    setInfoChannel(null);
    setChannelMenuOpen(null);
    setDirectoryOpen(false);
    setDraftSection({ kind: "list", place: draftPlace.current });
    setPage("conversation");
    workingDraftsView.reopen();
  }

  function returnToDrafts() {
    if (draftSection?.kind !== "editor") return;
    closeThread();
    setDraftSection({ kind: "list", place: draftSection.place });
    setPage("conversation");
    workingDraftsView.reopen();
  }

  async function openWorkingDraft(
    prepared: Extract<WorkingDraftSelection, { kind: "ready" }>,
    place: CollectionReadingPlace,
  ) {
    const { signal, address } = prepared;
    if (prepared.teamId !== team.id || signal.aborted) return false;
    const owner = active.current;
    const personalChannel =
      prepared.personalChannel?.id === address.channelId &&
      (prepared.personalChannel.kind === "D" ||
        prepared.personalChannel.kind === "G")
        ? prepared.personalChannel
        : undefined;
    const room =
      snapshot?.data.channels.find(({ id }) => id === address.channelId) ??
      personalChannel;
    if (!owner || !room || room.deleteAt) return false;
    let root: LocalPost | null = null;
    if (address.rootId) {
      try {
        root = await connection.readSavedPost(room.id, address.rootId);
        if (!root && online && !signal.aborted)
          root = (await connection.readPostAnchor(address.rootId, signal)).post;
      } catch (error) {
        if (signal.aborted) return false;
        const issue = workspaceFailure(error, "storage");
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
        return false;
      }
      if (
        root?.id !== address.rootId ||
        root.channelId !== room.id ||
        root.rootId !== null
      )
        return false;
    }
    if (signal.aborted || active.current !== owner) return false;
    draftPlace.current = place;
    setDraftSection({ kind: "editor", address, personalChannel, place });
    if (root) setThread({ post: root });
    else focusConversation((turn) => turn + 1);
    return true;
  }

  async function prepareConversationClose(id: string) {
    const owner = active.current;
    const marker = closeRoute.current;
    const userChoice = choice.current;
    const wasSelected =
      chosen === id &&
      !directoryOpen &&
      !inbox.visible &&
      !collections.view &&
      !visibleSearchPanel;
    const current = () =>
      owner &&
      active.current === owner &&
      closeRoute.current === marker &&
      choice.current === userChoice;
    const fromDrafts = openedDraft?.address.channelId === id && wasSelected;
    const stored =
      wasSelected && owner
        ? await workspace.messages
            .enqueue(() => connection.readTeamSidebar(team.id))
            .catch(() => null)
        : null;
    const prior = stored?.selection;
    if (wasSelected && current() && !prior) return null;
    const commitSelection = async () => {
      const focus = document.activeElement;
      if (
        focus instanceof HTMLButtonElement &&
        focus.dataset.sidebarFavorite === id
      )
        closeFocus.current = focus;
      if (
        !current() ||
        !prior ||
        (fromDrafts && prior.kind === "initial") ||
        prior.kind === "list" ||
        (prior.kind === "channel" && prior.channelId !== id)
      )
        return true;
      const available =
        stored?.data.channels.filter(
          (room) => !room.deleteAt && room.id !== id,
        ) ?? [];
      const first =
        !compact &&
        stored &&
        openingChannel(
          {
            ...stored,
            selectedChannel: null,
            data: { ...stored.data, channels: available },
          },
          language,
        );
      let target = first ? first.id : null;
      if (!target && !compact) {
        const workspaceSettings = await connection
          .readWorkspaceSettings()
          .catch(() => null);
        if (!current()) return true;
        const recentPreferences = workspaceSettings?.preferences;
        const precise = workspaceSettings?.conversationVisibility;
        for (const room of available) {
          const peer = room.kind === "D" && directPartnerId(room.name, userId);
          const shown = peer
            ? (precise?.directShown[peer] ??
              recentPreferences?.directShown[peer])
            : room.kind === "G" &&
              (precise?.groupShown[room.id] ??
                recentPreferences?.groupShown[room.id]);
          if (!shown) continue;
          const saved = await connection
            .readChannelWindow({
              kind: "latest",
              channelId: room.id,
              limit: 1,
              collapsedThreads: settings?.collapsedThreads ?? false,
            })
            .catch(() => null);
          if (!current()) return true;
          if (saved) {
            target = room.id;
            break;
          }
        }
      }
      const destination = target
        ? { kind: "channel" as const, channelId: target }
        : { kind: "list" as const };
      return workspace.messages
        .enqueue(async () => {
          if (!current()) return true;
          const applied = await connection.replaceSidebarSelection(
            team.id,
            prior.version,
            destination,
          );
          if (!applied || !current()) return true;
          if (fromDrafts) {
            setSelected(target ? { id: target, focus: "heading" } : null);
            setExplicitList(target ? null : directoryScope);
            return true;
          }
          invalidateChoice();
          rememberChannelReading();
          closeThread();
          workspace.messages.clear();
          setInfoChannel(null);
          setChannelMenuOpen(null);
          setChoiceFailed(null);
          if (target) {
            setSelected({ id: target, focus: "heading" });
            setPage("conversation");
          } else {
            setSelected(null);
            setExplicitList(directoryScope);
            setEmptyConversationVisible(null);
            setPage("navigation");
            focusConversation((request) => request + 1);
          }
          return true;
        })
        .catch(() => !current());
    };
    return async () => {
      const kept = await commitSelection();
      if (fromDrafts && current()) returnToDrafts();
      return kept;
    };
  }
  function postingAccess(room: typeof channel | undefined) {
    return channelComposerAccess({
      channel: room ?? undefined,
      permission: permission(room ?? undefined, "create_post"),
      userId,
      profiles: profiles.byId,
      sharedChannelDMs: policy.server.value?.sharedChannelDMs,
    });
  }
  function closeChannel(
    opener: HTMLButtonElement,
    roomId = chosen,
    sidebar = snapshot,
  ) {
    if (!sidebar) return;
    const available = sidebar.data.channels.filter((room) => {
      if (room.id === roomId || room.deleteAt) return false;
      const peer = room.kind === "D" && directPartnerId(room.name, userId);
      return !peer || !profiles.byId.get(peer)?.deleteAt;
    });
    const ids = new Set(available.map((room) => room.id));
    const previous = [...recent.current].reverse().find((id) => ids.has(id));
    const canJoin = permission("team", "join_public_channels");
    const target =
      previous ??
      (canJoin === "denied"
        ? openingChannel(
            {
              selectedChannel: null,
              data: { ...sidebar.data, channels: available },
            },
            language,
          )?.id
        : available.find(
            (room) => room.kind === "O" && room.name === "town-square",
          )?.id);
    if (target) choose(target);
    else setAccountOverlay({ kind: "team", opener });
  }
  function retryPostingAccess() {
    if (
      !online ||
      (status === "ready" &&
        ["storage", "network", "forbidden"].includes(roles.state.status))
    )
      roles.retry();
    else directory.retry();
    if (
      !policy.server.value ||
      ((channel?.kind === "D" || channel?.kind === "G") &&
        policy.server.value.sharedChannelDMs === undefined)
    )
      policy.retry();
  }
  const errorKind = (kind: string) =>
    kind === "unconfirmed"
      ? "network"
      : kind === "forbidden" || kind === "storage" || kind === "network"
        ? kind
        : null;
  const error = (kind: string) => {
    const reason = errorKind(kind);
    return reason ? text[reason] : null;
  };
  const directoryProblem = errorKind(status);
  const directoryIssue = directoryProblem && text[directoryProblem];
  const policyStatus = policy.server.status;
  const policyProblem =
    policyStatus === "forbidden"
      ? "forbidden"
      : policy.userReadFailed
        ? "storage"
        : errorKind(policyStatus);
  const policyIssue = policyProblem && text[policyProblem];
  const retryBoth =
    directoryProblem !== null && directoryProblem === policyProblem;
  function retryDirectory() {
    directory.retry();
    if (retryBoth) policy.retry();
  }
  const missingPolicy =
    policyStatus === "ready" || policyStatus === "offline"
      ? text.noPolicy
      : text.policy;
  const policyFeedback = policyIssue ?? (!settings ? missingPolicy : null);
  function hiddenPreference(room: typeof channel | undefined) {
    if (!settings || !room) return false;
    if (room.kind === "G") return !settings.groupShown[room.id];
    if (room.kind !== "D") return false;
    const peer = directPartnerId(room.name, userId);
    return Boolean(peer && !settings.directShown[peer]);
  }
  const reopenStatus = chosen ? reopen.status(chosen) : undefined;
  const reopenText = reopenConversationCopy[language];
  const own = profiles.byId.get(userId);
  const cachedTimezone =
    own?.timeZoneAutomatic === undefined
      ? undefined
      : resolveAccountDisplayTimezone(
          own.timeZoneAutomatic,
          own.timeZoneAutomatic ? undefined : own.timeZone,
          workspace.displayTimezone?.deviceZone,
        );
  const timeZone =
    workspace.displayTimezone?.value?.timeZone ??
    cachedTimezone?.timeZone ??
    workspace.displayTimezone?.deviceZone;
  const displayPreferences = useMemo(
    () => ({
      ...display,
      oneClickReactionsEnabled:
        emojiPickerEnabled && display?.oneClickReactionsEnabled,
      timeZone,
    }),
    [display, emojiPickerEnabled, timeZone],
  );
  const statusProfiles = policy.server.value?.customUserStatusesEnabled
    ? authorsFor(connection)
    : undefined;
  const accountName = own
    ? teammateName(own, settings?.nameFormat ?? "full_name")
    : "";
  const serverAddress = workspace.serverUrl.slice(
    workspace.serverUrl.indexOf("://") + 3,
  );
  function author(id: string) {
    const profile = profiles.byId.get(id);
    return profile && settings
      ? {
          name: teammateName(profile, settings.nameFormat),
          profile,
          isBot: profile.isBot,
        }
      : undefined;
  }
  function showCollection(
    source: Parameters<typeof collections.open>[0],
    opener: HTMLButtonElement,
  ) {
    dismissDrafts();
    inbox.close();
    setInfoChannel(null);
    setChannelMenuOpen(null);
    if (
      source.kind !== "pins" &&
      collections.view?.kind === source.kind &&
      !position
    ) {
      collections.close();
      return;
    }
    if (drawerOpener) setPage("conversation");
    if (search.back) search.dismiss();
    workspace.messages.clear();
    setDirectoryOpen(false);
    collectionReading.current = readChannelPlace();
    collections.open(source, opener);
  }
  function rememberChannelReading() {
    if (
      !chosen ||
      !settings ||
      position ||
      directoryOpen ||
      !timeline.page?.posts.length ||
      (timeline.status !== "ready" &&
        timeline.status !== "offline" &&
        !(
          timeline.status === "loading" &&
          restoration?.request.kind === "return"
        )) ||
      timeline.notice === "forbidden"
    )
      return;
    const pane = timeline.viewport.current;
    if (!pane?.clientHeight) return;
    retainedChannels.delete(chosen);
    retainedChannels.set(chosen, {
      page: timeline.page,
      place: measureTimeline(pane, timeline.latest),
      composerHeight: draftField.current
        ?.closest(".draft-wrap")
        ?.getBoundingClientRect().height,
    });
    if (retainedChannels.size > 4) {
      const oldest = retainedChannels.keys().next();
      if (!oldest.done) retainedChannels.delete(oldest.value);
    }
  }
  function rememberInboxChannel() {
    const feed = timeline.viewport.current;
    if (feed?.clientHeight)
      inboxMain.current = {
        channelId: chosen,
        reading: measureTimeline(feed, timeline.latest),
      };
    else if (inboxMain.current?.channelId !== chosen)
      inboxMain.current = { channelId: chosen, reading: null };
  }
  function readChannelPlace() {
    const pane = timeline.viewport.current;
    return !position && pane?.clientHeight
      ? measureTimeline(pane, timeline.latest)
      : null;
  }
  const originalSelection = collections.origin.current;
  const collectionOrigin = useMemo(() => {
    if (!originalSelection || !reactionItems) return originalSelection;
    const available = new Set(reactionItems.map((post) => post.id));
    return {
      ...originalSelection,
      ids: originalSelection.ids.filter(
        (id) => id === focusRequest?.post.id || available.has(id),
      ),
    };
  }, [originalSelection, reactionItems, focusRequest?.post.id]);
  const browsingCollection = Boolean(
    browser.source &&
      browser.source.kind !== "search" &&
      collections.view?.model === browser.source.model,
  );
  const liveCollection = browsingCollection ? browser.position : null;
  const collectionIndex =
    focusRequest && position && !position.system && collectionOrigin
      ? liveCollection
        ? liveCollection.number - 1
        : currentActivity || position.readingReturn
          ? collectionOrigin.ids.indexOf(focusRequest.post.id)
          : -1
      : -1;
  const collectionDestination =
    position && (browsingCollection || collectionIndex >= 0)
      ? collections.view
      : null;
  const savedSource = position?.saved;
  const [savedReminder, setSavedReminder] = useState<{
    source: NonNullable<typeof savedSource>;
    sequence: number;
  }>();
  if (savedReminder && savedReminder.source !== savedSource)
    setSavedReminder(undefined);
  useEffect(() => {
    if (!savedReminder || feedbackDeferred) return;
    const timer = window.setTimeout(
      () => setSavedReminder(undefined),
      workspaceFeedbackDuration,
    );
    return () => window.clearTimeout(timer);
  }, [savedReminder, feedbackDeferred]);
  useEffect(() => {
    if (!savedRevoked || feedbackDeferred) return;
    const timeout = window.setTimeout(
      () => setReadRevocation(savedRevoked),
      workspaceFeedbackDuration,
    );
    return () => window.clearTimeout(timeout);
  }, [savedRevoked, feedbackDeferred]);
  const revocationFocused = useRef<typeof savedRevoked>(undefined);
  useLayoutEffect(() => {
    if (
      !savedRevoked?.focusPost ||
      revocationFocused.current === savedRevoked ||
      !focusRequest
    )
      return;
    const post = visibleResult(focusRequest.post.id);
    if (!post) return;
    revocationFocused.current = savedRevoked;
    post.focus({ preventScroll: true });
  });
  function restoreConversation(
    channelId: string | null,
    reading: TimelinePlace | null,
  ) {
    const anchors = reading?.anchors
      .filter(({ published }) => published)
      .map(({ id }) => id);
    if (channelId && reading && anchors?.length) {
      setRestoredChannel({
        channelId,
        request: {
          kind: "restore",
          requestId: ++restoreVersion.current,
          position: anchors,
        },
        place: reading,
      });
    } else setRestoredChannel(null);
  }
  function returnToCollection() {
    if (focusRequest) restoreCollection(focusRequest.post.id);
  }
  function restoreCollection(id: string) {
    // Back cancels the step before leaving the last confirmed row.
    const pending = collections.abort();
    if (pending && pending !== id) return;
    const source = collections.restoreRow(id);
    restoreConversation(source?.channelId ?? null, source?.reading ?? null);
    if (pinsFromInfo && search.panel) search.dismiss();
    if (source?.channelId) choose(source.channelId, true);
    else workspace.messages.clear();
  }
  function stepCollection(delta: -1 | 1, control: HTMLElement) {
    const postId = collectionOrigin?.ids[collectionIndex + delta];
    if (
      !online ||
      !collectionDestination ||
      !postId ||
      workspace.messages.dialogOpen
    )
      return;
    openCollectionPost(postId, control);
  }
  function openCollectionPost(id: string, control: HTMLElement) {
    void collections.activate(id, (signal) =>
      workspace.messages.open({ kind: "post", id }, signal, control),
    );
  }
  function openTraversalResult(
    source: Pick<ResultSource, "kind" | "model">,
    target: { kind: "post" | "file"; id: string },
    signal: AbortSignal,
    control: HTMLElement,
    result: NonNullable<
      Parameters<MessageNavigation["open"]>[0]["result"]
    > = {},
  ) {
    const from = collections.origin.current;
    const saved =
      source.kind === "saved" && from && collections.view?.kind === "all"
        ? {
            teamId: team.id,
            teamName,
            channelId: from.channelId,
            index: newestCollectionItems(
              collections.view.model.getSnapshot().value?.items ?? [],
            ).findIndex(({ id }) => id === target.id),
            scroll: from.scroll,
            offset: from.id === target.id ? from.offset : undefined,
            reading: from.reading,
          }
        : undefined;
    return new Promise<boolean>((resolve, reject) => {
      if (signal.aborted) return resolve(false);
      const cancel = () => resolve(false);
      signal.addEventListener("abort", cancel, { once: true });
      void workspace.messages
        .open(
          { ...target, result, onAccepted: () => resolve(true) },
          signal,
          control,
          saved,
        )
        .then(() => resolve(false), reject)
        .finally(() => signal.removeEventListener("abort", cancel));
    });
  }
  function returnToSaved() {
    const control = host.current?.querySelector<HTMLElement>(
      "[data-cross-team] .collection-step-back",
    );
    void workspace.messages.returnToSaved(control ?? null);
  }
  function endCollection(control: HTMLButtonElement) {
    const visible = visibleResult(focusRequest?.post.id);
    const heading = control
      .closest(".channels-conversation, .channels-thread")
      ?.querySelector<HTMLElement>(
        ":is(.channels-pane-head, .context-panel-header) :is(h1, h2)",
      );
    collections.close(false);
    if (savedSource) workspace.messages.endSaved();
    (visible ?? heading)?.focus({ preventScroll: true });
  }
  function endTraversal(control: HTMLButtonElement) {
    const visible = visibleResult(focusRequest?.post.id);
    browser.stop();
    if (browser.source?.kind === "search") search.leaveResults();
    else {
      collections.close(false);
      setInfoChannel(null);
    }
    (
      visible ??
      control
        .closest(".channels-conversation, .channels-thread")
        ?.querySelector<HTMLElement>(
          ":is(.channels-pane-head, .context-panel-header) :is(h1, h2)",
        )
    )?.focus({ preventScroll: true });
  }
  function visibleResult(id?: string) {
    if (!id) return;
    const posts = host.current?.querySelectorAll<HTMLElement>(
      `[data-post-id="${CSS.escape(id)}"]`,
    );
    return (
      posts && Array.from(posts).find((row) => row.getClientRects().length)
    );
  }

  const notice = (message: string, retry?: () => void, alert = false) => (
    <Notice message={message} label={text.retry} retry={retry} alert={alert} />
  );
  function chooseKnownConversation(
    id: string,
    origin: HTMLElement | null,
    room = current?.data.channels.find((row) => row.id === id),
    focusDestination = false,
  ) {
    if (id === chosen) {
      closeThread();
      focusConversation((request) => request + 1);
    }
    choose(id, false, {
      origin,
      focusDestination,
      afterSaved:
        online && hiddenPreference(room)
          ? () => void reopen.open(id)
          : undefined,
    });
  }
  const quickSwitch = useWorkspaceQuickSwitch(
    {
      connection,
      serverUrl: workspace.serverUrl,
      teamName: team.name,
      online,
      snapshot: current,
      preferences: settings,
      visible: saved,
      recent: recent.current,
      userId,
      language,
      sessionIssue,
      unavailable:
        directoryIssue ||
        policyIssue ||
        (snapshot ? missingPolicy : online ? text.loading : text.noCache),
    },
    chooseKnownConversation,
    (id, signal, origin) => {
      search.abortPending();
      collections.abort();
      return workspace.messages.open(
        {
          kind: "post",
          id,
          fromDialog: true,
          onAccepted: () => {
            search.leaveResults();
            collections.close(false);
            inbox.close();
            setInfoChannel(null);
            setChannelMenuOpen(null);
          },
        },
        signal,
        origin,
      );
    },
  );
  function showDirectory(focus: DirectoryFocus | null) {
    setPage("conversation");
    restoreDirectoryControl.current = focus;
    if (directoryOpen) return;
    dismissDrafts();
    if (position && chosen) setSelected({ id: chosen, focus: true });
    search.dismiss();
    workspace.messages.clear();
    collections.close(false);
    setChannelMenuOpen(null);
    closeThread();
    inbox.close();
    setDirectoryOpen(true);
  }
  const sidebarChannel =
    channel &&
    (displaySidebar?.data.channels.find((room) => room.id === channel.id) ??
      channel);
  const teamIcon = {
    account: connection,
    id: team.id,
    lastTeamIconUpdate: team.lastTeamIconUpdate,
    online,
    revision: workspace.teamChoice.iconRevision,
  };
  const sidebarContext = settings && {
    connection,
    sessionIssue,
    team,
    serverUrl,
    online: online && !directoryDenied,
    catalogReady: status === "ready",
    separateUnreads: settings?.separateUnreads ?? false,
    collapsedThreads: settings.collapsedThreads,
    snapshot: displaySidebar,
    actions: sidebarActions,
    categoryNameTaken: customCategories.nameTaken,
    limit: visibleConversationLimit(settings, compact),
    report: reportFeedback,
  };
  const headingCommands =
    sidebarContext &&
    sidebarChannel &&
    (sidebarChannel.kind === "O" || sidebarChannel.kind === "P") &&
    sidebarChannel.deleteAt === 0 &&
    publishedChannels?.some(
      (room) => room.id === sidebarChannel.id && room.deleteAt === 0,
    )
      ? channelMenuCommands(sidebarContext, sidebarChannel)
      : undefined;
  const leaveCommand = useComposerLeave(
    workspace,
    language,
    snapshot?.data.channels,
    openedDraft?.personalChannel,
    Boolean(
      roles.state.value?.systemRoles.split(" ").includes("system_guest") ||
        team.roles?.split(" ").includes("team_guest"),
    ),
    online && !directoryDenied,
    sidebarActions,
    closing,
    (message) => reportFeedback(message, { tone: "error" }),
  );
  const nav = (
    <>
      {workingDraftsView.state.status === "failed" &&
        !workingDraftsView.state.value?.drafts.length &&
        notice(draftsText.failed, workingDraftsView.reopen, true)}
      {!directoryDenied && sidebarActions.needsCheck && (
        <Notice
          message={sidebarCategoryCopy[language].checkFailed}
          label={sidebarCategoryCopy[language].check}
          alert
          retry={online ? sidebarActions.retryAll : undefined}
        />
      )}
      {directoryIssue && notice(directoryIssue, retryDirectory, true)}
      {status === "offline" && notice(snapshot ? text.offline : text.noCache)}
      {!snapshot &&
        (status === "loading" || status === "refreshing") &&
        notice(text.loading)}
      {snapshot && !snapshot.data.channels.length && notice(text.empty)}
      {!retryBoth &&
        snapshot &&
        snapshot.data.channels.length > 0 &&
        policyFeedback &&
        notice(
          policyFeedback,
          policyIssue ? policy.retry : undefined,
          !!policyIssue,
        )}
      {sidebarContext && (
        <WorkspaceSidebar
          key={directoryScope}
          {...sidebarContext}
          onMenuOpenChange={setSidebarMenuOpen}
          categories={customCategories}
          catalog={sidebarCatalog}
          sections={sections}
          language={language}
          choose={choose}
          compact={compact}
          currentRoomIn={(id) =>
            channel &&
            snapshot?.data.categories
              .find((category) => category.id === id)
              ?.channelIds.includes(channel.id)
              ? channelTitle
              : undefined
          }
          favorite={{ ...favorite, openMenu: reopenFavoriteMenu }}
          closeConversation={closing.action}
          startConversation={(opener) => setRecipientDialog({ opener })}
        />
      )}
      {choiceFailed && notice(text.selected, undefined, true)}
    </>
  );
  const closed = () => {
    accountOverlayReturn.current = accountButton.current;
    setAccountOverlay(null);
  };
  function closeTeamChoice() {
    if (
      accountOverlay?.kind !== "team" &&
      accountOverlay?.kind !== "team-from-menu"
    )
      return closed();
    accountOverlayReturn.current = accountOverlay.opener;
    setAccountOverlay(null);
  }
  const historyIssue =
    error(timeline.status) ||
    (timeline.notice
      ? (error(timeline.notice) ??
        (timeline.notice === "offline" ? text.offlineEmpty : text.edge))
      : null);
  const historyDenied =
    timeline.notice === "forbidden" ||
    ["forbidden", "session", "unauthorized"].includes(timeline.status);
  const showTimeline =
    Boolean(settings) && !historyDenied && timeline.status !== "positionLost";
  useChannelSwitchFade(
    chosen,
    showTimeline &&
      timeline.page !== null &&
      !directoryOpen &&
      !inbox.visible &&
      !draftVisible,
    timeline.viewport,
  );
  const privateReplies = useContext(PrivateMessages);
  const channelHistoryForbidden =
    timeline.status === "forbidden" || timeline.notice === "forbidden";
  const { invalidateChannel } = inbox;
  const { setChannelDenied } = collections;
  useLayoutEffect(() => {
    if (chosen && channelHistoryForbidden) {
      privateReplies?.discardPersonal(chosen);
      invalidateChannel(chosen);
      setChannelDenied(chosen, true);
    } else if (chosen && timeline.status === "ready")
      setChannelDenied(chosen, false);
  }, [
    chosen,
    channelHistoryForbidden,
    privateReplies,
    invalidateChannel,
    setChannelDenied,
    timeline.status,
  ]);
  useLayoutEffect(() => {
    if (directoryDenied) return;
    if (chosen && (historyDenied || timeline.status === "inaccessible")) {
      retainedChannels.delete(chosen);
      setRestoredChannel((current) =>
        current?.owner === retainedChannels &&
        current.channelId === chosen &&
        current.place
          ? { ...current, place: undefined, composerHeight: undefined }
          : current,
      );
    }
    if (chosen) {
      const previous = channelHistoryAccess.get(chosen);
      const cutoff = Math.max(
        previous?.cutoff ?? 0,
        timeline.firstInaccessiblePostTime,
      );
      const revoked =
        historyDenied ||
        (previous?.revoked === true && timeline.status !== "ready");
      if (revoked || cutoff || previous?.unavailablePosts?.size)
        channelHistoryAccess.set(chosen, {
          ...previous,
          revoked,
          cutoff,
        });
      else if (previous) channelHistoryAccess.delete(chosen);
    }
  }, [
    chosen,
    historyDenied,
    channelHistoryAccess,
    directoryDenied,
    retainedChannels,
    timeline.firstInaccessiblePostTime,
    timeline.status,
  ]);
  useLayoutEffect(() => {
    if (!confirmedChannelIds) return;
    inbox.windows?.keepChannelPlaces(confirmedChannelIds);
    for (const id of retainedChannels.keys())
      if (!confirmedChannelIds.has(id)) retainedChannels.delete(id);
    for (const id of channelHistoryAccess.keys())
      if (!confirmedChannelIds.has(id)) channelHistoryAccess.delete(id);
  }, [
    confirmedChannelIds,
    retainedChannels,
    channelHistoryAccess,
    inbox.windows,
  ]);
  const notificationKind =
    !historyDenied &&
    channel?.deleteAt === 0 &&
    (channel.kind === "O" || channel.kind === "P" || channel.kind === "G")
      ? channel.kind
      : null;
  const infoAvailable =
    channel !== null &&
    !historyDenied &&
    !directoryOpen &&
    !inbox.visible &&
    !["forbidden", "session", "unauthorized"].includes(directory.state.status);
  const sameInfoChannel =
    infoAvailable && infoChannel !== null && infoChannel.id === chosen;
  const sameInfoPosition =
    infoChannel?.requestId === position?.request.requestId;
  const pinsFromInfo =
    sameInfoChannel &&
    infoChannel.stage === "pins" &&
    collections.view?.kind === "pins" &&
    collections.view.channelId === chosen &&
    (sameInfoPosition || Boolean(collectionDestination));
  const fileDestination = Boolean(
    fileChannel &&
      sameInfoChannel &&
      position &&
      !position.system &&
      !sameInfoPosition &&
      focusRequest &&
      infoChannel?.fileOrigin?.postId === focusRequest.post.id,
  );
  const infoOpen =
    sameInfoChannel &&
    infoChannel.stage !== "pins" &&
    (infoChannel.stage !== "files" || allowChannelFiles) &&
    sameInfoPosition &&
    (Boolean(position) || (!search.panel && !collections.view));
  if (infoChannel !== null && !infoOpen && !pinsFromInfo && !fileDestination)
    setInfoChannel(null);
  const channelFavorite =
    infoAvailable && channel
      ? favorite.action(channel.id, channel.kind, channel.deleteAt > 0)
      : undefined;
  const headerMembers =
    widthClass === "wide" &&
    infoAvailable &&
    (channel.kind === "O" || channel.kind === "P" || channel.kind === "G");
  const memberCount = useLiveChannelAudience(
    connection,
    headerMembers || (infoOpen && infoChannel.stage === "overview")
      ? (channel?.id ?? null)
      : null,
    online,
    channel?.kind === "O" || channel?.kind === "P" ? team.id : null,
    sessionIssue,
    () => {
      if (infoOpen) closeInfo();
      directory.retry();
    },
  );
  const membersFromHeader =
    infoOpen &&
    infoChannel.stage === "members" &&
    infoChannel.direct === "memberCount";
  function openChannelInfo(
    opener: HTMLButtonElement,
    stage: "overview" | "members" | "files" | "bookmarks" = "overview",
    direct: "menu" | "memberCount" = "menu",
  ) {
    if (!channel || !infoAvailable || (stage === "files" && !allowChannelFiles))
      return;
    if (!position) {
      collections.close(false);
      search.dismiss();
    }
    setChannelMenuOpen(null);
    setInfoChannel({
      id: channel.id,
      opener,
      direct: stage === "overview" ? undefined : direct,
      requestId: position?.request.requestId,
      stage,
    });
  }
  function openFileMessage(postId: string, button: HTMLButtonElement) {
    if (infoChannel?.stage !== "files") return;
    fileNavigation.current?.abort();
    const controller = new AbortController();
    fileNavigation.current = controller;
    fileReading.current = readChannelPlace();
    setInfoChannel({ ...infoChannel, fileOrigin: { postId, button } });
    void workspace.messages.open(
      { kind: "post", id: postId, fromDialog: true },
      controller.signal,
      button,
    );
  }
  function returnToFiles(id: string) {
    restoreConversation(id, fileReading.current);
    choose(id, true);
  }
  function backToInfo(
    returnedFrom: "members" | "pins" | "files" | "bookmarks",
  ) {
    if (infoChannel?.direct) return closeInfo();
    if (infoChannel)
      setInfoChannel({
        ...infoChannel,
        stage: "overview",
        fileOrigin: undefined,
        returnedFrom,
      });
  }
  function backFromPins() {
    collections.close(false);
    backToInfo("pins");
  }
  function closeCollection() {
    if (pinsFromInfo) {
      collections.close(false);
      closeInfo();
    } else {
      setInfoChannel(null);
      collections.close();
    }
  }
  if (
    notification &&
    (notification.room !== chosen ||
      !notificationKind ||
      (notification.source === "info" && !infoOpen))
  )
    setNotification(null);
  // App keys this workspace by connection and team. Also discard a selection
  // when the directory refresh removes the channel or revokes access.
  const keptAddress =
    deletedAddress &&
    !historyDenied &&
    deletedAddress.requestId === position?.request.requestId &&
    deletedAddress.requestId !== closedRequest &&
    deletedAddress.post.channelId === chosen
      ? deletedAddress
      : null;
  if (deletedAddress && !keptAddress) setDeletedAddress(null);
  const activeThread =
    !historyDenied && settings
      ? position && closedRequest !== position.request.requestId
        ? (timeline.focus?.focusedReply ?? keptAddress?.post ?? null)
        : thread?.channelId === chosen
          ? thread
          : null
      : null;
  if (thread && !activeThread) setThread(null);
  const selection = inbox.selection;
  const selectionRow = selection?.row;
  const panePost = selection
    ? (selection.post ?? selection.removedRoot)
    : activeThread;
  const paneId = selection?.id ?? activeThread?.id;
  const threadPaneId = !draftVisible && settings ? paneId : undefined;
  const sidebarDrafts = useSidebarDrafts(
    workingDraftsView.state.value?.drafts,
    onChannelPage && conversationVisible ? chosen : null,
    compact && drawerOpener ? undefined : threadPaneId,
  );
  const navigationHeader = (
    <>
      {quickSwitch.trigger}
      <div className="panel-navigation">
        {inbox.model && (
          <button
            type="button"
            className="workspace-row panel-navigation__item inbox-trigger"
            aria-label={inboxName}
            data-surface={inbox.visible ? "selected-navigation" : undefined}
            aria-current={inbox.visible ? "page" : undefined}
            onClick={() => {
              claimVisibleSource();
              if (inbox.visible) {
                setPage("conversation");
                return;
              }
              if (
                !inbox.show(() => {
                  dismissDrafts();
                  search.dismiss();
                  workspace.messages.clear();
                  collections.close(false);
                  setDirectoryOpen(false);
                  closeThread();
                  rememberInboxChannel();
                  setPage("conversation");
                })
              )
                inboxList.current = undefined;
            }}
          >
            <ThreadMark />
            <span className="panel-navigation__label">{inboxText.title}</span>
            {counts && counts.totalUnreadMentions > 0 ? (
              <span className="workspace-count" aria-hidden="true">
                {counts.totalUnreadUrgentMentions > 0 ? "!" : ""}
                {counts.totalUnreadMentions}
              </span>
            ) : counts && counts.totalUnreadThreads > 0 ? (
              <span className="workspace-unread" aria-hidden="true" />
            ) : null}
          </button>
        )}
        {sidebarDrafts.count > 0 && (
          <button
            type="button"
            className="workspace-row panel-navigation__item working-drafts-trigger"
            aria-current={draftVisible ? "page" : undefined}
            data-surface={draftVisible ? "selected-navigation" : undefined}
            onClick={showDrafts}
          >
            <WorkingDraftMark />
            <span className="panel-navigation__label">{draftsText.title}</span>

            <span className="workspace-count">{sidebarDrafts.count}</span>
          </button>
        )}
      </div>
    </>
  );
  useLayoutEffect(() => {
    if (!compact || !sidebarReturn || drawerOpener) return;
    const opener = bearButton.current ?? returnOpener;
    if (threadPaneId && opener) {
      setPage({ opener, covering: contentPage });
    } else if (page === "conversation") {
      setPage("navigation");
    }
  }, [
    compact,
    sidebarReturn,
    drawerOpener,
    returnOpener,
    threadPaneId,
    contentPage,
    page,
    setPage,
  ]);
  function closeInboxThread() {
    publishedReading?.interrupt();
    position?.readingReturn?.thread?.close();
    setClosedRequest(position?.request.requestId ?? null);
    inbox.closeThread();
  }
  const pinsSource =
    collections.view?.kind === "pins" ? collections.view.channelId : null;
  const pinsRoom = pinsSource
    ? channels?.find((room) => room.id === pinsSource)
    : undefined;
  const pinsAvailable =
    !pinsSource ||
    (!directoryDenied &&
      !(chosen === pinsSource && historyDenied) &&
      pinsRoom !== undefined);
  const deniedPinsChannel = historyDenied ? chosen : null;
  const rememberedInfo =
    chosen && channelHistoryAccess.get(chosen)?.revoked
      ? undefined
      : infoReadings;
  useLayoutEffect(() => {
    discardListReadings(infoReadings, {
      allowed: confirmedChannelIds,
      deniedChannel: deniedPinsChannel,
      filesAllowed: allowChannelFiles,
    });
  }, [infoReadings, confirmedChannelIds, deniedPinsChannel, allowChannelFiles]);
  const { retainPins, close: dismissCollection } = collections;
  useLayoutEffect(() => {
    retainPins(confirmedChannelIds, deniedPinsChannel);
  }, [retainPins, confirmedChannelIds, deniedPinsChannel]);
  useLayoutEffect(() => {
    if (!pinsAvailable) dismissCollection(false);
  }, [pinsAvailable, dismissCollection]);
  const mentionPolicyChanged =
    collections.view?.kind === "mentions" &&
    collections.view.archivedChannels !== archivePolicy;
  function openCollectionRow(
    id: string,
    origin: HTMLButtonElement,
    scroll: number,
    offset?: number,
  ) {
    const view = collections.view;
    if (!view) return;
    const ids =
      view.kind === "mentions" || view.kind === "reactions"
        ? ((collections.mentionState?.items ?? reactionItems)?.map(
            (row) => row.id,
          ) ?? [])
        : view.kind === "all"
          ? newestCollectionItems(collections.state?.value?.items ?? []).map(
              (row) => row.id,
            )
          : [id];
    const from = {
      id,
      channelId: chosen,
      scroll,
      offset:
        view.kind === "all" || view.kind === "reactions" ? offset : undefined,
      ids,
      partial:
        view.kind === "reactions"
          ? Boolean(collections.reactionState?.next)
          : view.kind === "mentions"
            ? collections.mentionState?.nextPage != null
            : view.kind === "all" && collections.state?.continuation !== "none",
      reading:
        view.kind === "pins"
          ? null
          : (readChannelPlace() ?? collectionReading.current),
    };
    collections.origin.current = from;
    if (view.kind === "reactions") view.model.retainTraversal(ids);
    if (view.kind === "mentions" || view.kind === "reactions") {
      openCollectionPost(id, origin);
      return;
    }
    const source = {
      kind: view.kind === "all" ? ("saved" as const) : ("pins" as const),
      model: view.model,
      ...(view.kind === "pins" && { title: `# ${channelTitle}` }),
      reading: from.reading,
    };
    void browser.start(source, id, chosen, scroll, (target, signal) =>
      openTraversalResult(source, target, signal, origin),
    );
  }
  const visibleSearchPanel = position || browser.handoff ? null : search.panel;
  const traversalSource = browser.source;
  const traversal =
    position && !position.system && !savedSource ? browser.position : null;
  const canReturnToResults = Boolean(traversal);
  const traversedRow = traversal?.rowId;
  const traversedFile = position?.resultFile;
  const traversedPost = focusRequest?.post.id;
  const traversedMatches =
    traversedRow &&
    traversalSource?.kind === "search" &&
    traversalSource.tab === "posts"
      ? traversalSource.model.getSnapshot().posts.matches?.[traversedRow]
      : undefined;
  const searchHighlight = useMemo(() => {
    if (
      traversalSource?.kind !== "search" ||
      !traversedPost ||
      !traversedRow ||
      traversedRow !==
        (traversalSource.tab === "files" ? traversedFile : traversedPost)
    )
      return null;
    const pattern = searchResultPatterns(traversalSource.query.terms).post(
      traversedMatches,
    );
    return pattern ? { pattern, postId: traversedPost } : null;
  }, [
    traversalSource,
    traversedRow,
    traversedFile,
    traversedPost,
    traversedMatches,
  ]);
  const focusRevokedResult = useEffectEvent(() =>
    visibleResult(focusRequest?.post.id)?.focus({ preventScroll: true }),
  );
  useEffect(() => {
    if (!resultRevocation || feedbackDeferred) return;
    const timer = window.setTimeout(
      browser.dismissRevocation,
      workspaceFeedbackDuration,
    );
    return () => window.clearTimeout(timer);
  }, [resultRevocation, browser.dismissRevocation, feedbackDeferred]);
  useLayoutEffect(() => {
    if (resultRevocation?.focus) focusRevokedResult();
  }, [resultRevocation]);
  function returnToResults(control?: HTMLButtonElement) {
    const back =
      control ??
      host.current?.querySelector<HTMLButtonElement>(
        ".result-traversal .collection-step-back",
      );
    if (browser.attempt && !browser.attempt.failure) browser.cancelPending();
    else if (back) void browser.back(back);
  }
  const returnedStepControl = useRef<number>(0);
  function retainResultControl(event: FocusEvent) {
    const request = focusRequest;
    const arrow = position?.resultArrow;
    const post = event.target;
    if (
      !request ||
      !arrow ||
      returnedStepControl.current === request.requestId ||
      !(post instanceof HTMLElement) ||
      post.dataset.postId !== request.post.id ||
      !post.hasAttribute("data-navigation-target")
    )
      return;
    returnedStepControl.current = request.requestId;
    requestAnimationFrame(() => {
      if (document.activeElement !== post || !post.isConnected) return;
      const bar = host.current?.querySelector(".result-traversal");
      const target = bar?.querySelector<HTMLButtonElement>(
        `[data-result-action="${arrow}"]:enabled:not([aria-disabled="true"])`,
      );
      (
        target ??
        bar?.querySelector<HTMLButtonElement>(
          '[data-result-action]:enabled:not([aria-disabled="true"]):not([data-result-action="end"])',
        )
      )?.focus({ preventScroll: true });
    });
  }
  useLayoutEffect(() => {
    const ticket = browser.handoff;
    if (!ticket || ticket.teamId !== team.id || ticket.rid !== connection.rid)
      return;
    const { source, initial, rowId, scroll, channelId, index } = ticket;
    if (source.kind === "search" && source.policy !== search.policyKey) {
      browser.revoke();
      return;
    }
    if (!browser.accept(ticket)) return;
    if (source.kind === "search")
      search.restoreSource(source, {
        id: rowId,
        scroll,
        reveal: initial !== rowId,
        index,
      });
    else collections.restoreRow(rowId, index);
    if (channelId) {
      setSelected({ id: channelId, focus: false });
      restoreConversation(channelId, source.reading);
    }
    setPage("conversation");
  });
  useLayoutEffect(() => {
    if (
      traversalSource?.kind === "search" &&
      traversalSource.policy !== search.policyKey
    )
      browser.revoke();
  }, [traversalSource, search.policyKey, browser.revoke]);
  const manualThread =
    activeThread && closedRequest === position?.request.requestId;
  const currentMode = settings?.collapsedThreads;
  const eventChannel = inbox.visible
    ? panePost?.channelId
    : !directoryOpen && !historyDenied && (!isMobile || page === "conversation")
      ? chosen
      : null;
  const eventRoot = panePost?.rootId ?? panePost?.id;
  const eventLocation =
    eventChannel && currentMode !== undefined
      ? JSON.stringify([
          connection.rid,
          team.id,
          eventChannel,
          currentMode,
          paneId,
          inbox.visible,
        ])
      : settings &&
          (published ||
            inbox.visible ||
            directoryOpen ||
            (isMobile && page !== "conversation"))
        ? team.id
        : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: A new timeline reader or sidebar surface starts a different reading visit.
  const channelUnread = useMemo(createLiveUnread, [
    timeline.viewport,
    eventChannel,
    inbox.visible,
  ]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Unread replies belong to this open thread visit.
  const threadUnread = useMemo(
    () => createLiveUnread(eventRoot),
    [connection, team.id, paneId, eventRoot, currentMode, inbox.visible],
  );
  const reserveSignedChannelPage = useEffectEvent(
    (rows: readonly ChannelPostChange[], order?: readonly string[]) => {
      channelVisit.confirmPosts(rows, userId);
      const before = timeline.getSnapshot().page;
      if (!before) return;
      const { removed, forward } = signedChannelPage(rows, order);
      if (order === undefined && !removed.length) return;
      channelUnread.record(
        { kind: "signed-page", removed },
        forward,
        before.posts,
        userId,
        unreadViewportPosition(timeline.viewport.current, "channel"),
        order !== undefined,
      );
    },
  );
  const restrictOpenHistory = useEffectEvent(
    (channelId: string, access: LiveHistoryAccess) => {
      if (access.kind === "cutoff" && access.rootId) {
        if (channelId === eventChannel && access.rootId === eventRoot)
          threadUnread.restrict(access);
        return;
      }
      const previous = channelHistoryAccess.get(channelId);
      const unavailablePosts = new Map(previous?.unavailablePosts);
      if (access.kind !== "cutoff") {
        privateReplies?.discardPersonal(channelId, access.postId);
        hidePost(unavailablePosts, access);
      }
      channelHistoryAccess.set(channelId, {
        revoked: previous?.revoked ?? false,
        cutoff:
          access.kind === "cutoff"
            ? Math.max(access.time, previous?.cutoff ?? 0)
            : (previous?.cutoff ?? 0),
        unavailablePosts,
      });
      const retained = retainedChannels.get(channelId);
      if (retained) {
        retained.page = restrictedPage(
          retained.page,
          access.kind === "cutoff" ? access.time : 0,
          (post) => isPostHidden(unavailablePosts, post.id, post.rootId),
        );
      }
      if (channelId === chosen) timeline.restrictHistory(access);
      if (channelId !== eventChannel) return;
      channelUnread.restrict(access);
      threadUnread.restrict(access);
      const reader = eventThread.current?.reader;
      if (reader?.channelId === channelId)
        reader.restrictHistory(
          access,
          panePost?.rootId ? undefined : panePost?.createAt,
        );
      if (access.kind === "cutoff") {
        if (
          selection?.removedRoot &&
          selection.removedRoot.createAt <= access.time
        )
          inbox.hideRoot(selection.id, "limited");
        inbox.model?.restrictRemovedRoots(channelId, access.time);
      } else if (inbox.model?.removedRoot(access.postId))
        inbox.hideRoot(access.postId, "forbidden");
    },
  );
  const showDeletedRoot = useEffectEvent(
    (eventChannel: string, rootId: string, removedRoot?: RemovedThreadRoot) => {
      privateReplies?.discardPersonal(eventChannel, rootId);
      const focus = timeline.focus;
      if (selection && panePost?.id === rootId)
        inbox.removeOpenedRoot({
          id: rootId,
          channelId: eventChannel,
          createAt: panePost.createAt,
          rootId: null,
          deleted: true,
        });
      if (
        !selection &&
        focus?.focusedReply &&
        focus.focusedReply === panePost &&
        focus.requestId === position?.request.requestId
      )
        setDeletedAddress({
          requestId: focus.requestId,
          post: panePost,
          removedRoot,
        });
      if (eventChannel === chosen)
        timeline.restrictHistory({
          kind: "unavailable",
          postId: rootId,
        });
    },
  );
  const receiveSourceDeletion = useEffectEvent(
    (channelId: string, postId: string) => {
      if (connection.lifetime.aborted) return;
      if (channelId !== panePost?.channelId || postId !== eventRoot) return;
      const reader = eventThread.current?.reader;
      if (
        !reader ||
        reader.channelId !== channelId ||
        reader.rootId !== postId
      ) {
        const focus = timeline.focus;
        const created =
          focus?.detachedRootAt ??
          timeline.page?.posts.find((row) => row.id === postId)?.createAt;
        if (
          focus?.focusedReply &&
          focus.anchorId === postId &&
          created !== undefined
        )
          showDeletedRoot(channelId, postId, {
            id: postId,
            channelId,
            rootId: null,
            createAt: created,
            deleted: true,
          });
        return;
      }
      if (
        reader.deleteRoot({ kind: "deleted", channelId, postId, rootId: null })
      )
        showDeletedRoot(channelId, postId);
    },
  );
  const cardCommands = cardCommandsFor(connection, sessionIssue);
  useLayoutEffect(() => {
    if (chosen) return cardCommands.openingChannel(chosen);
  }, [cardCommands, chosen]);
  useLayoutEffect(() => {
    if (eventChannel && eventChannel !== chosen)
      return cardCommands.openingChannel(eventChannel);
  }, [cardCommands, chosen, eventChannel]);
  const watchedHistoryChannels = JSON.stringify([
    ...new Set([
      ...retainedChannels.keys(),
      ...(chosen ? [chosen] : []),
      ...(eventLocation && eventChannel ? [eventChannel] : []),
    ]),
  ]);
  useLayoutEffect(() => {
    const channels: string[] = JSON.parse(watchedHistoryChannels);
    const subscriptions = channels.map((channelId) =>
      connection.subscribeToChannelHistory(
        channelId,
        (source, rows, order, _dispatch, reaction, access) => {
          for (const restriction of access ?? [])
            restrictOpenHistory(channelId, restriction);
          for (const change of rows ?? []) {
            cardCommands.committed(channelId, change);
            if (change.kind === "remove")
              receiveSourceDeletion(channelId, change.id);
          }
          const retained = retainedChannels.get(channelId);
          if (retained && reaction)
            retained.page = applyChannelReactionPublication(
              retained.page,
              reaction,
            );
          const previous = channelHistoryAccess.get(channelId);
          if (previous && rows?.length) {
            const unavailablePosts = new Map(previous.unavailablePosts);
            const cutoff = confirmHistoryBodies(
              rows,
              unavailablePosts,
              previous.cutoff,
            );
            if (
              cutoff !== previous.cutoff ||
              unavailablePosts.size !== (previous.unavailablePosts?.size ?? 0)
            )
              channelHistoryAccess.set(channelId, {
                ...previous,
                cutoff,
                unavailablePosts,
              });
          }
          if (
            channelId === eventChannel &&
            !inbox.visible &&
            source &&
            !source.aborted &&
            rows &&
            !connection.lifetime.aborted
          )
            reserveSignedChannelPage(rows, order);
        },
        undefined,
        (change) => {
          if (change.kind === "deleted" && change.rootId === null)
            receiveSourceDeletion(channelId, change.postId);
        },
      ),
    );
    return () => {
      for (const unsubscribe of subscriptions) unsubscribe();
    };
  }, [
    watchedHistoryChannels,
    cardCommands,
    eventChannel,
    inbox.visible,
    connection,
    channelHistoryAccess,
    retainedChannels,
  ]);
  const visibleReactionPosts = useEffectEvent(() => {
    if (!eventChannel) return [];
    const visible = new Set<string>();
    const find = (pane: HTMLElement | null | undefined) => {
      if (!pane?.clientHeight) return;
      for (const row of measureTimeline(pane).anchors)
        if (row.published) visible.add(row.id);
    };
    if (!inbox.visible) find(timeline.viewport.current);
    if (eventThread.current?.reader.channelId === eventChannel)
      find(host.current?.querySelector<HTMLElement>(".thread-feed"));
    return Array.from(visible, (postId) => ({
      channelId: eventChannel,
      postId,
    }));
  });
  const reactionViewportChanged =
    useRef<(recheckVisible?: boolean) => void>(undefined);
  useLayoutEffect(() => {
    if (timeline.page) reactionViewportChanged.current?.();
  }, [timeline.page]);
  const receiveHistory = useEffectEvent(
    async (
      notice: Exclude<
        Parameters<OpenEventTarget["apply"]>[0],
        {
          kind:
            | "ownReadChange"
            | "followedThreadsChanged"
            | "postActivity"
            | "channelReadIntent";
        }
      >,
      signal: AbortSignal,
    ) => {
      if (!eventChannel || !settings) return;
      const thread = eventThread.current?.reader;
      const activeReader =
        thread?.channelId === eventChannel && thread.rootId === eventRoot
          ? thread
          : null;
      if (inbox.visible && !activeReader) return;
      const pane = inbox.visible ? null : timeline.viewport.current;
      const place = pane ? measureTimeline(pane) : undefined;
      const visibleIds =
        place?.anchors.filter((row) => row.published).map((row) => row.id) ??
        [];
      const replies = host.current?.querySelector<HTMLElement>(".thread-feed");
      const replyAnchors = replies?.clientHeight
        ? measureTimeline(replies).anchors
        : [];
      if (notice.kind === "reactions") {
        const visible = new Set(
          visibleReactionPosts().map(({ postId }) => postId),
        );
        connection.refreshLivePostReactions(
          notice.addresses.filter(
            ({ channelId, postId }) =>
              channelId === eventChannel && visible.has(postId),
          ),
          signal,
        );
        return;
      }

      const firstVisibleReply = replyAnchors.find(
        (row) => row.published && row.id !== activeReader?.rootId,
      )?.id;
      const channelBefore = inbox.visible ? null : timeline.getSnapshot().page;
      let channelBaseline = channelBefore;
      const threadBefore = activeReader?.getSnapshot();
      const reconcile = notice.kind === "reconcile";
      const recovered =
        reconcile && notice.recoverUnreadChannel === eventChannel;
      const addresses = notice.kind === "posts" ? notice.changes : [];
      const channelChanges = addresses.filter(
        (row) =>
          row.channelId === eventChannel &&
          (!settings.collapsedThreads || !row.rootId),
      );
      const threadChanges = addresses.filter(
        (row) =>
          activeReader &&
          row.channelId === eventChannel &&
          (row.rootId === activeReader.rootId ||
            (row.kind === "deleted" && row.postId === activeReader.rootId)),
      );
      const threadAtEnd = threadBefore?.down.status === "end";
      const committed = new Map<
        string,
        Extract<ChannelPostChange, { kind: "save" }>
      >();
      let threadPageCommitted = false;
      // The same history read that refreshes the open timeline provides the
      // author and timestamp. Only use commits from this delivery attempt.
      const unwatch = !inbox.visible
        ? connection.subscribeToChannelHistory(
            eventChannel,
            (source, rows, order) => {
              if (source !== signal || signal.aborted || !rows) return;
              const { removed, forward } = signedChannelPage(rows, order);
              for (const id of removed) committed.delete(id);
              for (const row of forward) committed.set(row.id, row);
              adoptPostOrder(committed, forward);
              // A saved window can appear while the signed delivery is held.
              channelBaseline ??= timeline.getSnapshot().page;
            },
          )
        : undefined;
      let outcome: Awaited<ReturnType<typeof applyOpenChannelEvents>>;
      try {
        outcome = await applyOpenChannelEvents(
          connection,
          {
            channelId: eventChannel,
            collapsedThreads: settings.collapsedThreads,
            page: channelBefore,
            visibleIds,
            firstVisibleReply,
            thread: activeReader,
            threadOnly: inbox.visible,
            onThreadPage(before, received, extendsKnownTail, removed) {
              threadPageCommitted = true;
              threadUnread.record(
                reconcile
                  ? {
                      kind: recovered ? "recovered-page" : "signed-page",
                      removed,
                    }
                  : threadChanges,
                received,
                before,
                userId,
                unreadViewportPosition(replies, "thread"),
                extendsKnownTail,
              );
            },
            onThreadDeleted: (rootId) => showDeletedRoot(eventChannel, rootId),
            onHistoryAccess(access) {
              signal.throwIfAborted();
              inbox.windows?.restrictWindows(eventChannel, access);
              restrictOpenHistory(eventChannel, access);
            },
          },
          notice,
          signal,
        );
      } finally {
        unwatch?.();
      }
      signal.throwIfAborted();
      if (reconcile && !outcome) reactionViewportChanged.current?.(true);
      if (!outcome && channelBaseline && (channelChanges.length || recovered))
        channelUnread.record(
          recovered ? { kind: "recovered-page" } : channelChanges,
          [...committed.values()]
            .filter((row) => !settings.collapsedThreads || !row.rootId)
            .sort((first, second) => first.createAt - second.createAt),
          channelBaseline.posts,
          userId,
          unreadViewportPosition(timeline.viewport.current, "channel"),
          committed.size > 0,
        );
      if (
        !outcome &&
        !threadPageCommitted &&
        threadBefore &&
        activeReader &&
        threadChanges.length
      )
        threadUnread.record(
          threadChanges,
          activeReader.getSnapshot().replies,
          threadBefore.replies,
          userId,
          unreadViewportPosition(replies, "thread"),
          threadAtEnd && threadBefore.savedAuthorsPrepared === true,
        );
      if (outcome === "forbidden") {
        privateReplies?.discardPersonal(eventChannel);
        channelUnread.denyAccess();
        threadUnread.denyAccess();
        if (inbox.visible) {
          const previous = channelHistoryAccess.get(eventChannel);
          channelHistoryAccess.set(eventChannel, {
            ...previous,
            cutoff: previous?.cutoff ?? 0,
            revoked: true,
          });
          activeReader?.unavailable("forbidden");
          invalidateChannel(eventChannel);
          setChannelDenied(eventChannel, true);
        }
        if (eventChannel === chosen) timeline.denyAccess();
      }
    },
  );
  const receive = useEffectEvent<OpenEventTarget["apply"]>(
    async (notice, signal) => {
      if (
        notice.kind === "followedThreadsChanged" ||
        notice.kind === "postActivity"
      ) {
        if (
          notice.kind === "followedThreadsChanged" &&
          notice.change === "following"
        )
          eventThread.current?.following?.confirmMembership(
            notice.threadId,
            notice.following,
          );
        if (
          notice.kind === "postActivity" &&
          notice.post &&
          !inbox.visible &&
          settings
        ) {
          const post = notice.post;
          if (post.kind === "deleted")
            channelVisit.cancelPost(post.channelId, post.postId);
          else
            channelVisit.awaitPost(
              post.channelId,
              post.postId,
              post.rootId,
              post.visit,
            );
        }
        if (notice.kind === "followedThreadsChanged" || notice.deletedReply)
          inbox.refreshAfterActivity();
        return;
      }
      if (notice.kind === "channelReadIntent") {
        if (notice.scope === "channelUnread")
          channelVisit.remoteUnread(notice.channelId, notice.lastViewedAt);
        else channelVisit.remoteViews(notice.channelTimes);
        return;
      }
      if (notice.kind === "ownReadChange") {
        if (
          notice.scope !== "channelViews" &&
          notice.scope !== "channelUnread"
        ) {
          // A shared D/G thread can be marked from any team. Read this team's
          // signed list and totals even when the event names another team.
          await inbox.model?.refreshReadState(signal);
        }
        return;
      }
      const history = receiveHistory(notice, signal);
      if (notice.kind === "reconcile") {
        eventThread.current?.following?.reconcile();
        await reconcileReadScopes(signal, [
          history,
          inbox.model?.refreshReadState(signal),
        ]);
      } else await history;
    },
  );
  const recheckRemoteUnread = useEffectEvent(() =>
    channelVisit.recheckRemoteUnread(),
  );
  const beginMemberRead = useEffectEvent(() => channelVisit.beginMemberRead());
  const recheckOnReturn = useEffectEvent((signal: AbortSignal) => {
    void reconcileTeamCatalog(
      connection,
      team.id,
      connection.lifetime,
      workspace.checkPersonalRead,
      channelVisitsFor(connection).publishMany,
      () =>
        signal.aborted
          ? undefined
          : {
              begin: sidebarCatalog.beginReconciliation,
              denied: (error, active) =>
                sidebarCatalog.failure(error, active, true),
            },
    ).catch((error) => {
      if (connection.lifetime.aborted) return;
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      else if (!signal.aborted)
        reportFeedback(text.unreadUnknown, { tone: "error" });
    });
    void inbox.model?.refreshReadState();
  });
  useEffect(() => {
    if (!online) return;
    const owner = new AbortController();
    let away = document.visibilityState === "hidden" || !document.hasFocus();
    const leave = () => {
      away = true;
    };
    const check = () => {
      if (document.visibilityState === "hidden") leave();
      else if (away && document.hasFocus()) {
        away = false;
        recheckOnReturn(owner.signal);
      }
    };
    window.addEventListener("blur", leave);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      owner.abort();
      window.removeEventListener("blur", leave);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [online]);
  const beginCatalog = useEffectEvent(() =>
    sidebarCatalog.beginReconciliation(),
  );
  const denyCatalog = useEffectEvent(
    (error: ResponseError, signal: AbortSignal) => {
      sidebarCatalog.failure(error, signal, true);
    },
  );
  useLayoutEffect(() => {
    if (!catalogSlot) return;
    const target = {
      teamId: team.id,
      view: { begin: beginCatalog, denied: denyCatalog },
    };
    catalogSlot.current = target;
    return () => {
      if (catalogSlot.current === target) catalogSlot.current = null;
    };
  }, [catalogSlot, team.id]);
  const suppressDesktopNotification = useEffectEvent<
    OpenEventTarget["suppressDesktopNotification"]
  >(({ account, teamId, channelId, rootId, force }) => {
    if (
      force ||
      isMobile ||
      account !== connection ||
      account.lifetime.aborted ||
      (teamId !== "" && teamId !== team.id) ||
      draftVisible ||
      directoryOpen ||
      document.visibilityState !== "visible" ||
      document.querySelector("dialog[open]") ||
      !document.hasFocus()
    )
      return false;
    const scene = host.current;
    if (!scene) return false;
    const thread = rootId !== null && settings?.collapsedThreads !== false;
    if (
      thread &&
      (settings?.collapsedThreads !== true ||
        panePost?.channelId !== channelId ||
        (panePost.rootId ?? panePost.id) !== rootId)
    )
      return false;
    const feeds = scene.querySelectorAll<HTMLElement>(
      thread
        ? ".channels-thread .thread-feed"
        : ".channels-conversation .timeline-scroll[data-channel-id]",
    );
    return Array.from(feeds).some((feed) => {
      if (
        (!thread && feed.dataset.channelId !== channelId) ||
        feed.closest("[hidden], [inert]")
      )
        return false;
      const bounds = feed.getBoundingClientRect();
      return (
        Math.min(window.innerWidth, bounds.right) > Math.max(0, bounds.left) &&
        Math.min(window.innerHeight, bounds.bottom) > Math.max(0, bounds.top)
      );
    });
  });
  useLayoutEffect(() => {
    if (!eventSlot || !eventLocation) return;
    const owner = new AbortController();
    const target: OpenEventTarget = {
      channelId: eventChannel,
      beginMemberRead: () => beginMemberRead(),
      recheckRemoteUnread: () => recheckRemoteUnread(),
      signal: owner.signal,
      apply: (...args: Parameters<OpenEventTarget["apply"]>) =>
        receive(...args),
      suppressDesktopNotification: (address) =>
        !owner.signal.aborted && suppressDesktopNotification(address),
    };
    eventSlot.current = target;
    retryEvents?.();
    // An event can mark a cached row while it is outside both open feeds.
    // Check it once when it enters a viewport, including return to a channel.
    const pane = host.current;
    let previous = new Set<string>();
    let frame: number | undefined;
    function schedule() {
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      frame ??= window.requestAnimationFrame(() => {
        frame = undefined;
        if (document.visibilityState === "hidden" || !navigator.onLine) return;
        const visible = visibleReactionPosts();
        const entered = visible.filter(({ postId }) => !previous.has(postId));
        previous = new Set(visible.map(({ postId }) => postId));
        if (entered.length)
          connection.refreshLivePostReactions(entered, owner.signal);
      });
    }
    function scroll(event: Event) {
      if (
        event.target === timeline.viewport.current ||
        event.target === pane?.querySelector(".thread-feed")
      )
        schedule();
    }
    function foreground() {
      previous = new Set();
      schedule();
    }
    const checkViewport = (recheckVisible?: boolean) =>
      recheckVisible ? foreground() : schedule();
    reactionViewportChanged.current = checkViewport;
    pane?.addEventListener("scroll", scroll, { capture: true, passive: true });
    window.addEventListener("online", foreground);
    document.addEventListener("visibilitychange", foreground);
    const unsubscribe = eventThread.current?.reader.subscribe(schedule);
    schedule();
    return () => {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      unsubscribe?.();
      pane?.removeEventListener("scroll", scroll, true);
      window.removeEventListener("online", foreground);
      document.removeEventListener("visibilitychange", foreground);
      if (reactionViewportChanged.current === checkViewport)
        reactionViewportChanged.current = undefined;
      if (eventSlot.current === target) eventSlot.current = null;
      owner.abort();
    };
  }, [
    eventSlot,
    eventLocation,
    eventChannel,
    retryEvents,
    connection,
    timeline.viewport,
  ]);

  const readingBackVisible =
    page === "conversation" &&
    !directoryOpen &&
    Boolean(readingReturn?.previous);
  const manageableChannel =
    channel &&
    !directoryOpen &&
    !inbox.visible &&
    !historyDenied &&
    (!confirmedChannelIds || confirmedChannelIds.has(channel.id))
      ? channel
      : null;
  const channelManagement = channelManagementAccess(
    permission,
    manageableChannel ?? undefined,
  );
  const editableChannel =
    channelManagement.editProperties === "allowed" ? manageableChannel : null;
  type TeamChannel = TeamSidebar["data"]["channels"][number];
  function currentArchiveMember(room: TeamChannel | null) {
    if (!room || directoryDenied || historyDenied) return undefined;
    return publishedChannels?.find(
      ({ id, kind }) => id === room.id && kind === room.kind,
    );
  }
  function availableArchiveAction(
    member: TeamChannel | undefined,
    originalDeleteAt?: number,
  ): ArchiveAction | null {
    if (!member) return null;
    const access = channelManagementAccess(permission, {
      ...member,
      deleteAt: originalDeleteAt ?? member.deleteAt,
    });
    if (access.archive === "allowed") return "archive";
    if (access.restore === "allowed" && archivePolicy !== false)
      return "restore";
    return null;
  }
  // The transient reading handoff can open the channel before this team's
  // signed membership is published. Both controls use the published row.
  const archiveMember = currentArchiveMember(manageableChannel);
  const archiveAction = availableArchiveAction(archiveMember);
  const requestId = position?.request.requestId;
  const ownedArchive =
    archiveDialog &&
    archiveDialog.scope === directoryScope &&
    archiveDialog.selection === selectedChannelId &&
    archiveDialog.requestId === requestId &&
    !directoryOpen &&
    !inbox.visible
      ? archiveDialog
      : null;
  // The member can already have the new archive state while the dialog
  // confirms the action that was shown when it opened.
  const archiveAllowed =
    ownedArchive !== null &&
    availableArchiveAction(
      currentArchiveMember(ownedArchive.channel),
      ownedArchive.channel.deleteAt,
    ) === ownedArchive.action;
  useLayoutEffect(() => {
    if (archiveDialog && !ownedArchive) setArchiveDialog(null);
  }, [archiveDialog, ownedArchive]);
  useLayoutEffect(() => {
    if (archiveNotice && (directoryOpen || inbox.visible))
      setArchiveNotice(null);
  }, [archiveNotice, directoryOpen, inbox.visible]);
  function openChannelArchive(opener: HTMLButtonElement) {
    if (!archiveAction || !archiveMember) return;
    setArchiveNotice(null);
    setChannelMenuOpen(null);
    setArchiveDialog({
      channel: archiveMember,
      scope: directoryScope,
      selection: selectedChannelId,
      requestId,
      opener,
      action: archiveAction,
    });
  }
  function closeChannelArchive(reason: "cancel" | "missing" | "changed") {
    if (!ownedArchive) return;
    const words = archiveTeamChannelCopy[language];
    const hide =
      reason === "changed" &&
      ownedArchive.action === "archive" &&
      archivePolicy === false;
    setArchiveDialog(null);
    if (reason === "missing" || hide) {
      closeChannel(
        ownedArchive.opener,
        ownedArchive.channel.id,
        directory.state.value,
      );
      if (hide) reportFeedback(words.archived, { tone: "success" });
      else setArchiveNotice(words.missing);
    } else focusAfterClose.current = ownedArchive.opener;
  }
  const editingChannel =
    propertyEditor?.scope === directoryScope &&
    editableChannel?.id === propertyEditor.room
      ? editableChannel
      : null;
  function closePropertyEditor(reason: "closed" | "unavailable") {
    focusAfterClose.current = propertyEditor?.opener ?? null;
    setEditUnavailable(reason === "unavailable" ? chosen : null);
    setPropertyEditor(null);
  }
  useLayoutEffect(() => {
    if (!propertyEditor || editingChannel) return;
    if (
      propertyEditor.scope === directoryScope &&
      propertyEditor.room === chosen &&
      !directoryOpen &&
      !inbox.visible
    ) {
      const issue = directory.state.status;
      if (issue !== "session" && issue !== "unauthorized") {
        focusAfterClose.current = propertyEditor.opener;
        setEditUnavailable(chosen);
      }
    }
    setPropertyEditor(null);
  }, [
    propertyEditor,
    editingChannel,
    directoryScope,
    directory.state.status,
    chosen,
    directoryOpen,
    inbox.visible,
  ]);
  useLayoutEffect(() => {
    if (
      editUnavailable &&
      (editUnavailable !== chosen || directoryOpen || inbox.visible)
    )
      setEditUnavailable(null);
  }, [editUnavailable, chosen, directoryOpen, inbox.visible]);
  const filesBack =
    fileDestination && chosen
      ? {
          label:
            language === "ru"
              ? "Назад к файлам канала"
              : "Back to channel files",
          run: () => returnToFiles(chosen),
        }
      : undefined;
  function workspaceBack() {
    if (settingsOpen) return () => setSettingsOpen(null);
    if (channelMenuOpen)
      return () => {
        setChannelMenuOpen(null);
        (channelMenuOpen === "quick"
          ? quickMenuReturn
          : channelMenuButton
        ).current?.focus();
      };
    if (search.dialog || visibleSearchPanel) return search.back;
    if (drawerOpener) return dismissDrawer;
    if (ownPublished.form?.kind === "edit")
      return () => {
        ownPublished.close();
      };
    if (draftVisible && page === "conversation")
      return () => {
        if (cancelDraftChoice.current?.()) return;
        dismissDrafts();
        if (compact || !chosen) setPage("navigation");
      };
    if (directoryOpen)
      return () => {
        restoreDirectoryFocus.current = true;
        setDirectoryOpen(false);
        if (compact || !chosen) setPage("navigation");
      };
    if (infoOpen) {
      const stage = infoChannel.stage;
      return stage === "members" || stage === "files" || stage === "bookmarks"
        ? () => {
            if (stage === "members" && manageMembersBack.current)
              manageMembersBack.current();
            else backToInfo(stage);
          }
        : closeInfo;
    }
    if (filesBack) return filesBack;
    if (pinsFromInfo && !collectionDestination) return backFromPins;
    if (selection) return closeInboxThread;
    if (inbox.visible && compact && page !== "navigation")
      return () => setPage("navigation");
    if (readingBackVisible && !activeThread) return null;
    if (readingBackVisible) return closeThread;
    const traversalLabel =
      traversalSource?.kind === "search"
        ? searchCopy[language].back
        : traversalSource?.kind === "pins"
          ? collectionLabels.pinsBack
          : collectionLabels.savedBack;
    if (browser.attempt && !browser.attempt.failure)
      return { label: traversalLabel, run: browser.cancelPending };
    if (draftAddress) return returnToDrafts;
    if (manualThread) return closeThread;
    if (savedSource)
      return { label: collectionLabels.savedBack, run: returnToSaved };
    if (canReturnToResults)
      return { label: traversalLabel, run: returnToResults };
    if (collectionDestination) {
      const label =
        collectionDestination.kind === "reactions"
          ? reactionLabels.back
          : collectionDestination.kind === "mentions"
            ? mentionLabels.back
            : collectionDestination.kind === "pins"
              ? collectionLabels.pinsBack
              : collectionLabels.savedBack;
      return { label, run: returnToCollection };
    }
    if (collections.view && !position) return () => collections.close();
    return activeThread ? closeThread : null;
  }
  function workingDraftTitle(row: WorkingDraftRow) {
    const room = snapshot?.data.channels.find(({ id }) => id === row.channelId);
    if (row.rootId && row.channelId === chosen) {
      const root = timeline.page?.posts.find(({ id }) => id === row.rootId);
      const heading = root?.message
        .split("\n")
        .find((line) => line.trim())
        ?.trim();
      if (heading) return heading;
    }
    if (!room) return row.rootId ? draftsText.thread : draftsText.title;
    const title = roomHeading(knownRoomName(room), room.kind);
    return row.rootId ? `${draftsText.thread} · ${title}` : title;
  }
  function knownRoomName(room: NonNullable<typeof channel>) {
    return conversationName(
      room,
      userId,
      profiles,
      settings?.nameFormat ?? "username",
      language,
    );
  }
  const currentRoomName = channel
    ? (selectedRow?.displayName ?? knownRoomName(channel))
    : "";
  const channelTitle = channel
    ? selectedLabel ||
      currentRoomName ||
      (channel.kind === "D" ? text.conversation.D : text.nav)
    : text.choose;
  const directPartner =
    channel?.kind === "D" && channel.deleteAt === 0
      ? directPartnerId(channel.name, userId)
      : null;
  const directProfile = directPartner
    ? profiles.byId.get(directPartner)
    : undefined;
  const channelInfoId = useId();
  const topicSource = channel?.deleteAt === 0 ? channel.header : undefined;
  const channelTopic = useCompactChannelField(topicSource);
  let channelDescription = "";
  if (channel) {
    const { kind } = channel;
    if (channel.deleteAt > 0) channelDescription = text.conversation.archived;
    else if (kind === "D" && directPartnerId(channel.name, userId) === userId)
      channelDescription = text.conversation.self;
    else if (kind === "O" || kind === "P" || kind === "D" || kind === "G")
      channelDescription = text.conversation[kind];
  }
  const roomTitle = roomHeading(channelTitle, channel?.kind);
  const pinsInCurrentRoom = pinsSource === channel?.id;
  const pinsName = pinsRoom
    ? pinsInCurrentRoom
      ? currentRoomName
      : knownRoomName(pinsRoom)
    : "";
  const pinsTitle =
    pinsRoom && pinsName.trim()
      ? pinsInCurrentRoom
        ? roomTitle
        : roomHeading(pinsName, pinsRoom.kind)
      : undefined;
  const inboxRoom =
    selection && panePost ? inboxRooms?.get(panePost.channelId) : undefined;
  const displayedRoom = inbox.visible ? inboxRoom : channel;
  const searchableRoom = inbox.visible
    ? (inboxRoom ?? null)
    : (channelActive || collectionDestination) &&
        !directoryDenied &&
        !historyDenied &&
        !draftRoomHidden
      ? channel
      : null;
  const searchShortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      !event.defaultPrevented &&
      !event.repeat &&
      !event.isComposing &&
      event.key === "," &&
      !event.altKey &&
      !event.shiftKey &&
      hasPrimaryShortcutModifier(event) &&
      !document.querySelector("dialog[open]")
    ) {
      event.preventDefault();
      openSettingsFromFocus();
      return;
    }
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.altKey ||
      (!event.shiftKey && !isDesktop) ||
      !hasPrimaryShortcutModifier(event) ||
      event.code !== "KeyF"
    )
      return;
    if (document.querySelector("dialog[open]:not(.search-query-editor)"))
      return;
    event.preventDefault();
    if (event.repeat) return;
    search.openInConversation(
      searchableRoom,
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null,
    );
  });
  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => searchShortcut(event);
    document.addEventListener("keydown", keyDown);
    return () => document.removeEventListener("keydown", keyDown);
  }, []);
  const displayedTitle = inbox.visible
    ? (inboxRoom && inboxRoomName(inboxRoom.id)) || ""
    : roomTitle;
  const presentationScope = JSON.stringify([
    connection.rid,
    team.id,
    chosen,
    paneId,
    selection?.post?.id,
    inbox.visible,
    position?.request.requestId,
    contentPage,
    directoryOpen,
    historyDenied,
    collections.view?.key,
  ]);
  const regroupChannel =
    manageableChannel?.kind === "G" && manageableChannel.deleteAt === 0
      ? manageableChannel.id
      : null;
  const activeRecipient =
    recipientDialog &&
    (!recipientDialog.group ||
      (recipientDialog.group.channelId === regroupChannel &&
        recipientDialog.group.scope === presentationScope))
      ? recipientDialog
      : null;
  useLayoutEffect(() => {
    if (recipientDialog && !activeRecipient) setRecipientDialog(null);
  }, [recipientDialog, activeRecipient]);
  const attachments = useAttachmentWindow(
    workspace,
    visibleSearchPanel ? "search:" + presentationScope : presentationScope,
    displayedTitle,
    browser.position ? position?.resultFile : undefined,
  );
  const [cardViewer, setCardViewer] = useState<HTMLDialogElement | null>(null);
  const permalinkAccount = useMemo(
    () => ({
      connection,
      online,
      nameFormat: settings?.nameFormat ?? ("username" as const),
      team: team.name,
      timeZone,
    }),
    [connection, online, settings?.nameFormat, team.name, timeZone],
  );
  const mediaPreferences = useMemo(
    () => ({
      scope: disclosureScope(serverUrl, userId),
      collapsed: settings?.display?.collapsePreviews ?? false,
      linkPreviews: settings?.display?.linkPreviews ?? true,
    }),
    [serverUrl, userId, settings?.display],
  );
  const [cardPickerOpen, setCardPickerOpen] = useState(false);
  const cardImages = useMemo(
    () => ({ connection, modal: setCardViewer }),
    [connection],
  );
  const reader = usePublishedReaderWindow(
    presentationScope,
    inbox.visible || channel ? displayedTitle : (selectedLabel ?? ""),
  );
  useLayoutEffect(() => {
    setActiveRoutes(
      inbox.visible
        ? [presentationScope, threadListFeedbackRoute]
        : [presentationScope],
    );
  }, [setActiveRoutes, presentationScope, inbox.visible]);
  const actions = usePostActionScope(
    presentationScope,
    workspace.serverUrl,
    team.name,
    userId,
    language,
    postingAccess(displayedRoom) === "writable",
    connection,
    online,
    sessionIssue,
    reportFeedback,
    claimVisibleSource,
    channelActive && channel?.deleteAt === 0 && !historyDenied
      ? {
          channelId: channel.id,
          surface: "channel",
          busy: ["writing", "unknown", "checking"].includes(
            channelVisit.manual?.status ?? "",
          ),
          mark(post) {
            if (!online) {
              reportFeedback(text.unreadOffline, { tone: "error" });
              return;
            }
            void channelVisit
              .markUnread(post, settings?.collapsedThreads === true)
              .then(
                (applied) => {
                  if (applied)
                    reportFeedback(text.unreadConfirmed, {
                      tone: "success",
                      announcementOnly: true,
                      route: presentationScope,
                    });
                },
                (error: unknown) => {
                  if (workspaceFailure(error, "network") === "forbidden")
                    reportFeedback(text.unreadRefused, {
                      tone: "error",
                      route: presentationScope,
                    });
                },
              );
          },
        }
      : undefined,
  );
  const [composerEmoji, setComposerEmoji] = useState<HTMLDialogElement | null>(
    null,
  );
  const ownText = ownPublishedPostCopy[language];
  const [ownNotice, setOwnNotice] = useState("");
  function ownPostRoom(id: string) {
    if (
      directoryDenied ||
      (id === chosen && historyDenied) ||
      channelHistoryAccess.get(id)?.revoked
    )
      return undefined;
    if (id === channel?.id) return channel;
    return id === inboxRoom?.id ? inboxRoom : undefined;
  }
  const profileDestination: MentionProfiles["destination"] = {
    format: settings?.nameFormat ?? "username",
    directory: directory.state,
    refresh: directory.retry,
    choose: (room, origin) => chooseKnownConversation(room.id, origin, room),
    sessionIssue,
  };
  function groupScope(channelId: string): PublishedGroupScope | null {
    const room = ownPostRoom(channelId);
    const { ldapGroups, customGroups } = policy.server.value?.mentions ?? {};
    if (
      !room ||
      (!ldapGroups && !customGroups) ||
      permission(room, "use_group_mentions") !== "allowed"
    )
      return null;
    const personal = room.kind === "D" || room.kind === "G";
    return {
      channel: { id: room.id, groupConstrained: room.groupConstrained },
      team: personal
        ? null
        : { id: team.id, groupConstrained: team.groupConstrained },
      policy: {
        canMentionGroups: true,
        ldapGroups: Boolean(ldapGroups),
        customGroups: Boolean(customGroups),
      },
    };
  }
  const unmatched = (name: string) =>
    saved.unmatchedMentions?.has(name) === true;
  function requestsFor(channelId: string | undefined) {
    return channelId
      ? unclaimedGroupMentions(
          mentions.channels.get(channelId) ?? [],
          unmatched,
        )
      : [];
  }
  const groups = usePublishedMentionGroups(
    connection,
    chosen ? groupScope(chosen) : null,
    requestsFor(chosen ?? undefined),
  );
  const otherRoom =
    panePost?.channelId !== chosen ? panePost?.channelId : undefined;
  const threadGroups = usePublishedMentionGroups(
    connection,
    otherRoom ? groupScope(otherRoom) : null,
    requestsFor(otherRoom),
  );
  const [mentionDialog, setMentionDialog] = useState<HTMLDialogElement | null>(
    null,
  );
  const mentionProfiles: MentionProfiles = {
    account: connection,
    route: presentationScope,
    userId,
    online,
    invitationChannel: (id) => {
      const room = ownPostRoom(id);
      if (
        !room ||
        (room.kind !== "O" && room.kind !== "P") ||
        room.deleteAt ||
        (confirmedChannelIds && !confirmedChannelIds.has(id))
      )
        return;
      return {
        name: room.displayName || room.name,
        private: room.kind === "P",
        permission: channelManagementAccess(permission, room).members,
        changed: () => {
          infoReadings.members.delete(id);
          refreshMembers.current?.(id);
          liveChannelAudience(connection).membership(id);
        },
      };
    },
    register: mentions.register,
    unmatched,
    groupChannel: chosen ?? undefined,
    person: (name) =>
      authorsByName.profiles[authorsByName.mentionUsernames?.[name] ?? ""],
    group: (name, room) =>
      room && room === chosen
        ? groups.get(name)
        : room && room === otherRoom
          ? threadGroups.get(name)
          : undefined,
    destination: profileDestination,
    dialog: setMentionDialog,
  };
  const publishedReactions = usePublishedReactions({
    account: connection,
    online,
    userId,
    language,
    route: presentationScope,
    threadRootId: panePost?.rootId ?? panePost?.id,
    preferThread: compact || inbox.visible,
    getAccess(id) {
      const room = ownPostRoom(id);
      const limit = policy.server.value?.uniqueReactionLimit;
      return (
        room && {
          online,
          archived: room.deleteAt !== 0,
          add: permission(room, "add_reaction"),
          remove: permission(room, "remove_reaction"),
          uniqueLimit: limit === undefined ? undefined : BigInt(limit),
        }
      );
    },
    participant(id) {
      const profile = profiles.byId.get(id);
      const name = author(id)?.name;
      return name && profile
        ? { name, username: profile.username, profile }
        : undefined;
    },
    profileDestination,
    sessionIssue,
  });
  const ownPublished = useOwnPublishedPost({
    claimSource: claimVisibleSource,
    route: presentationScope,
    connection,
    userId,
    server: policy.server.value,
    keys: userPreferences?.composerKeys,
    online,
    files: composerFiles,
    upload: (id) =>
      channelUploadCapability(policy.server.value, permission, ownPostRoom(id)),
    channelIds: [chosen, panePost?.channelId].filter((id): id is string =>
      Boolean(id),
    ),
    threadRootId: panePost?.rootId ?? panePost?.id,
    getChannel(id) {
      const room = ownPostRoom(id);
      return (
        room && {
          archived: room.deleteAt !== 0,
          canPost:
            permission(room, "create_post") === "allowed" ||
            (room.kind === "O" &&
              permission("team", "create_post_public") === "allowed"),
          edit: permission(room, "edit_post"),
          remove: permission(room, "delete_post"),
          editOthers: permission(room, "edit_others_posts"),
          removeOthers: permission(room, "delete_others_posts"),
        }
      );
    },
    mentions(id) {
      const room = ownPostRoom(id);
      return (
        room &&
        composerMentionSource(
          workspace,
          room,
          permission,
          snapshot?.data.channels ?? [],
        )
      );
    },
    sessionIssue,
    composerField: (surface) =>
      surface === "thread" ? replyField.current : draftField.current,
    channelRoot: (id) => timeline.page?.posts.find((post) => post.id === id),
    threadReader: () => eventThread.current?.reader,
    visiblePost(id) {
      const frame = host.current;
      const selector = `article[data-post-id="${CSS.escape(id)}"]`;
      const threadRow = frame?.querySelector<HTMLElement>(
        `.channels-thread ${selector}`,
      );
      const channelRow = frame?.querySelector<HTMLElement>(
        `.channels-conversation ${selector}`,
      );
      const root = eventThread.current?.reader.getSnapshot();
      const inThread =
        root?.root?.id === id
          ? root.root
          : root?.replies.find((row) => row.id === id);
      if (inThread?.userId === userId && threadRow)
        return { post: inThread, origin: threadRow, surface: "thread" };
      const inChannel = timeline.page?.posts.find((row) => row.id === id);
      if (inChannel?.userId === userId && channelRow)
        return { post: inChannel, origin: channelRow, surface: "channel" };
      return undefined;
    },
    onDeleteRoot(post) {
      if ((panePost?.rootId ?? panePost?.id) !== post.id) return;
      if (selection) closeInboxThread();
      else closeThread();
    },
    notify: (notice) =>
      setOwnNotice(notice === "edited" ? ownText.saved : ownText[notice]),
  });
  function editLast(
    field: HTMLTextAreaElement,
    rootId?: string,
    reader?: ReturnType<typeof openThreadReplyWindow>,
  ) {
    const visible = rootId
      ? [...(reader?.getSnapshot().replies ?? [])].reverse()
      : timeline.page?.posts;
    const post = visible?.find(
      (candidate) =>
        candidate.userId === userId &&
        !candidate.type.startsWith("system_") &&
        ownPublished.availablePost(candidate),
    );
    if (!post) return false;
    const pane = field.closest(
      rootId ? ".channels-thread" : ".channels-conversation",
    );
    const row = pane?.querySelector<HTMLElement>(
      `article[data-post-id="${CSS.escape(post.id)}"] .timeline-post-actions`,
    );
    return row
      ? ownPublished.start("edit", {
          post,
          origin: row,
          surface: rootId ? "thread" : "channel",
          field,
        })
      : false;
  }
  const closePrompt =
    confirmClose?.scope === directoryScope &&
    confirmClose.id === chosen &&
    confirmClose.requestId === requestId &&
    page === "conversation" &&
    !directoryOpen &&
    !inbox.visible
      ? confirmClose
      : null;
  useLayoutEffect(() => {
    if (confirmClose && !closePrompt) setConfirmClose(null);
  }, [confirmClose, closePrompt]);
  const overlayOpen =
    Boolean(leaveCommand.dialog) ||
    Boolean(closePrompt) ||
    accountOverlay !== null ||
    sidebarMenuOpen ||
    activeRecipient !== null ||
    Boolean(quickSwitch.dialog) ||
    Boolean(editingChannel) ||
    Boolean(ownedArchive) ||
    notification !== null ||
    Boolean(customCategories.editor) ||
    workspace.messages.dialogOpen ||
    Boolean(attachments.selected) ||
    cardViewer !== null ||
    cardPickerOpen ||
    Boolean(reader.opening) ||
    Boolean(actions.anchor) ||
    composerEmoji !== null ||
    mentionDialog !== null ||
    Boolean(ownPublished.form && ownPublished.form.kind !== "edit");
  // A new message request or dialog keeps its source while a prior channel write finishes.
  if (
    switchingChannel &&
    ((mobilePage.choice &&
      mobilePage.choice.requestId !== workspace.messages.requestId) ||
      overlayOpen ||
      search.dialog ||
      settingsOpen ||
      channelMenuOpen ||
      (ownPublished.form?.kind === "edit" &&
        ownPublished.form.key !== mobilePage.choice?.editKey))
  )
    setPage(visibleMobilePage);
  const readingBlocked = overlayOpen || Boolean(workspace.systemPost);
  function backToReading() {
    if (settings && !readingBlocked)
      readingReturn?.back(settings.collapsedThreads);
  }
  const back = workspaceBack();
  const backWorkspace = typeof back === "function" ? back : (back?.run ?? null);
  const backToChannelDrawer =
    isAndroid && compact && page === "conversation" && chosen && !inbox.visible
      ? () => {
          const opener = bearButton.current;
          if (opener) openChannelDrawer(opener);
        }
      : null;
  useWorkspaceBack(
    attachments.backOwner ?? overlayOpen,
    backWorkspace,
    readingBackVisible &&
      !drawerOpener &&
      !ownPublished.form &&
      !settingsOpen &&
      !channelMenuOpen &&
      !search.dialog &&
      !infoOpen &&
      !pinsFromInfo &&
      !fileDestination
      ? backToReading
      : (backWorkspace ?? backToChannelDrawer),
  );
  useEffect(() => {
    const request = position?.system;
    if (
      !request ||
      request !== workspace.systemPost ||
      request.signal.aborted
    ) {
      const previous = linkDestination.current;
      if (previous && previous.request === workspace.systemPost)
        previous.request.showPendingActions();
      linkDestination.current = null;
      return;
    }
    const destination =
      linkDestination.current?.request === request
        ? linkDestination.current
        : { request, position: "absent" as LinkDestinationPosition };
    linkDestination.current = destination;
    if (
      ["unavailable", "forbidden", "inaccessible"].includes(timeline.status)
    ) {
      request.stop(
        timeline.status === "inaccessible" ? "archived" : "unavailable",
      );
      return;
    }
    if (
      ["offline", "network", "storage", "superseded", "positionLost"].includes(
        timeline.status,
      )
    ) {
      request.stop("failed");
      return;
    }
    if (
      !settings &&
      (policyIssue || (channelRequest && status === "network"))
    ) {
      request.stop("failed");
      return;
    }
    if (channelRequest) {
      if (directoryDenied || (status === "ready" && !chosen)) {
        request.stop("unavailable");
        return;
      }
      if (
        (timeline.status === "ready" && !timeline.page) ||
        status === "storage"
      ) {
        request.stop("failed");
        return;
      }
    }
    const scene = host.current;
    const panes = scene?.querySelector<HTMLElement>(".channels-panes");
    if (!scene || !panes) return;
    const inThread = Boolean(timeline.focus?.focusedReply);
    const expectsThread =
      inThread ||
      (settings?.collapsedThreads &&
        position.request.kind === "focus" &&
        Boolean(position.request.post.rootId));
    const targetChannel =
      channelRequest?.channelId ??
      (position.request.kind === "focus"
        ? position.request.post.channelId
        : null);
    const destinationId = channelRequest?.channelId ?? request.target.postId;
    if (!destinationId) return;

    const destinationPosition = (): LinkDestinationPosition => {
      if (channelRequest) {
        return timeline.status === "ready" &&
          chosen === channelRequest.channelId &&
          (!compact || panes.dataset.page === "conversation") &&
          !overlayOpen &&
          !search.dialog &&
          !settingsOpen &&
          channelPositionVisible(scene, channelRequest.channelId)
          ? "visible"
          : "absent";
      }
      if (
        !timeline.focus ||
        timeline.focus.requestId !== position.request.requestId
      )
        return "absent";
      // Focus can move to the composer before the thread check finishes.
      if (!request.published) {
        if (
          chosen !== targetChannel ||
          (inThread && timeline.focus.focusedReply !== panePost)
        )
          return "absent";
        const pane = inThread
          ? ".channels-thread .thread-feed"
          : ".channels-conversation .timeline-scroll";
        const row = scene.querySelector<HTMLElement>(
          `${pane} [data-post-id="${CSS.escape(destinationId)}"]`,
        );
        if (
          !row ||
          row.closest("[inert], [hidden]") ||
          getComputedStyle(row).visibility !== "visible"
        )
          return "absent";
        return postPositionVisible(row) ? "visible" : "positioned";
      }
      const focused = document.activeElement;
      if (!(focused instanceof HTMLElement)) return "absent";
      const row = targetPostRow(request, scene, focused, inThread);
      if (!row) return "absent";
      return postPositionVisible(row, focused) ? "visible" : "positioned";
    };
    const check = () => {
      if (
        request.signal.aborted ||
        document.visibilityState !== "visible" ||
        !document.hasFocus() ||
        document.querySelector("dialog[open]")
      )
        return;
      const page = panes.dataset.page;
      const covered =
        (page === "details" && (compact || expectsThread)) ||
        (compact &&
          (page === "navigation" || (channelRequest && page === "thread")));
      if (covered && chosen && chosen === targetChannel) {
        request.showPendingActions();
        return;
      }
      const location = destinationPosition();
      if (location === "visible") {
        if (inThread && confirmedThread !== request) return;
        if (position.reopenConversation && chosen)
          reopenLandedConversation(chosen);
        request.shown(destinationId);
        return;
      }
      if (
        destination.position === "visible" ||
        (destination.position === "positioned" && location === "absent")
      )
        request.showPendingActions();
    };
    let frame: number | null = null;
    function cancel() {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
    }
    const schedule = () => {
      if (request.signal.aborted) {
        cancel();
        return;
      }
      // The WebView can position the destination before its window has focus.
      const location = destinationPosition();
      if (location === "visible") destination.position = location;
      else if (destination.position === "absent") {
        // A modal can have intercepted the ready row's only focus attempt.
        destination.position =
          timeline.focus && document.querySelector("dialog[open]")
            ? "positioned"
            : location;
      }
      if (document.visibilityState !== "visible" || !document.hasFocus()) {
        cancel();
        return;
      }
      if (frame === null)
        frame = requestAnimationFrame(() => {
          frame = null;
          check();
        });
    };
    window.addEventListener("focus", schedule);
    window.addEventListener("blur", cancel);
    document.addEventListener("visibilitychange", schedule);
    document.addEventListener("close", schedule, true);
    scene.addEventListener("focusin", schedule);
    scene.addEventListener("focusout", schedule);
    scene.addEventListener("scroll", schedule, true);
    const observer = new ResizeObserver(schedule);
    observer.observe(scene);
    for (const viewport of panes.querySelectorAll(".timeline-frame"))
      observer.observe(viewport);
    const pageObserver = new MutationObserver(schedule);
    pageObserver.observe(panes, { attributeFilter: ["data-page"] });
    schedule();
    return () => {
      window.removeEventListener("focus", schedule);
      window.removeEventListener("blur", cancel);
      document.removeEventListener("visibilitychange", schedule);
      document.removeEventListener("close", schedule, true);
      scene.removeEventListener("focusin", schedule);
      scene.removeEventListener("focusout", schedule);
      scene.removeEventListener("scroll", schedule, true);
      observer.disconnect();
      pageObserver.disconnect();
      cancel();
    };
  }, [
    position,
    workspace.systemPost,
    timeline.focus,
    panePost,
    timeline.status,
    confirmedThread,
    channelRequest,
    compact,
    chosen,
    directoryDenied,
    status,
    timeline.page,
    settings,
    policyIssue,
    overlayOpen,
    search.dialog,
    settingsOpen,
  ]);
  const threadRootId = panePost?.rootId ?? panePost?.id ?? null;
  const threadRoom = snapshot?.data.channels.find(
    (room) => room.id === panePost?.channelId,
  );
  const threadLabel =
    threadRoom && (selection ? inboxRoomName(threadRoom.id) : roomTitle);
  const linkNavigation = useMemo(() => {
    if (!publishedLinks || !publishedReading) return publishedLinks;
    return {
      serverUrl: publishedLinks.serverUrl,
      openBookmark: publishedLinks.openBookmark,
      open(href: string, anchor: HTMLAnchorElement) {
        const scene = host.current;
        const request = position?.system;
        if (
          scene &&
          request?.publishedFromTeam &&
          timeline.focus &&
          (!timeline.focus.focusedReply || confirmedThread === request)
        )
          confirmVisiblePost(
            request,
            scene,
            anchor,
            Boolean(timeline.focus.focusedReply),
          );
        let collection: PublishedReadingOrigin["collection"];
        if (position?.saved && focusRequest) {
          collection = {
            kind: "saved-team",
            postId: focusRequest.post.id,
            source: position.saved,
          };
        } else if (collectionDestination && collectionOrigin) {
          const source = collectionDestination;
          collection = {
            kind: "workspace",
            row: {
              ...collectionOrigin,
              id: focusRequest?.post.id ?? collectionOrigin.id,
            },
            source:
              source.kind === "all"
                ? { kind: "all" }
                : source.kind === "pins"
                  ? { kind: "pins", channelId: source.channelId }
                  : source.kind === "reactions"
                    ? {
                        kind: "reactions",
                        standalone: source.standalone,
                        teamId: team.id,
                      }
                    : {
                        kind: "mentions",
                        archivedChannels: source.archivedChannels,
                        standalone: source.standalone,
                      },
          };
        }
        const origin = scene?.contains(anchor)
          ? capturePublishedReadingOrigin(anchor, {
              teamId: team.id,
              channelId: chosen ?? undefined,
              threadRootId,
              threadChannelId: panePost?.channelId,
              label: roomTitle,
              threadLabel,
              collection,
              inbox:
                selection && inboxMain.current && inboxList.current
                  ? { ...inboxMain.current, list: inboxList.current }
                  : undefined,
            })
          : null;
        publishedLinks.open(
          href,
          anchor,
          origin
            ? publishedReading.capture(origin, { serverUrl, userId })
            : undefined,
        );
      },
    };
  }, [
    publishedLinks,
    publishedReading,
    chosen,
    team.id,
    threadRootId,
    panePost?.channelId,
    selection,
    roomTitle,
    threadLabel,
    position,
    focusRequest,
    timeline.focus,
    confirmedThread,
    collectionDestination,
    collectionOrigin,
    serverUrl,
    userId,
  ]);
  const landedReading = useRef<number | undefined>(undefined);
  const linkPlacement = position?.readingReturn;
  const visibleLinkPlacement =
    focusRequest?.requestId !== closedRequest &&
    linkPlacement?.threadRoot?.id === threadRootId
      ? linkPlacement
      : undefined;
  const readingReady = readingInbox
    ? inbox.visible && selection?.post?.id === linkPlacement?.origin.rootId
    : timeline.focus?.requestId === focusRequest?.requestId;
  const reportReadingLanding = useEffectEvent(
    (id: number, notice?: PublishedLinkLanding) =>
      readingReturn?.landed(id, notice),
  );
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      !focusRequest ||
      !readingReady ||
      landedReading.current === focusRequest.requestId
    )
      return;
    const id = focusRequest.requestId;
    const origin = linkPlacement.origin;
    let frame: number;
    let revealed = false;
    let checkedResize = false;
    let clear: (() => void) | undefined;
    const focus = () => {
      const pane = host.current?.querySelector<HTMLElement>(
        origin.rootId
          ? ".thread-feed"
          : ".channels-conversation .timeline-scroll",
      );
      const row = pane?.querySelector<HTMLElement>(
        `[data-post-id="${CSS.escape(origin.postId)}"]`,
      );
      if (!pane || !row || row.closest("[inert], [hidden]")) return;
      const destination = publishedOriginLink(row, origin.link);
      const link = "link" in destination ? destination.link : undefined;
      const disclosure =
        !revealed &&
        link &&
        (origin.link.expanded ||
          link.closest(
            "[data-post-disclosure-clipped], [data-card-disclosure-clipped]",
          )) &&
        link
          .closest("[data-published-disclosure]")
          ?.querySelector<HTMLButtonElement>(
            "[data-published-disclosure-action][aria-expanded=false]",
          );
      if (disclosure) {
        revealed = true;
        disclosure.click();
        frame = requestAnimationFrame(focus);
        return;
      }
      const offset = origin.reading.anchors[0]?.offset;
      if (offset !== undefined)
        setTimelineScrollTop(
          pane,
          pane.scrollTop +
            row.getBoundingClientRect().top -
            pane.getBoundingClientRect().top -
            offset,
        );
      const visibleLink =
        link && !link.closest("[inert], [hidden]") ? link : null;
      if (visibleLink) {
        const linkBounds = visibleLink.getBoundingClientRect();
        const paneBounds = pane.getBoundingClientRect();
        const shift =
          origin.link.offsetInPost === undefined
            ? 0
            : linkBounds.top -
              row.getBoundingClientRect().top -
              origin.link.offsetInPost;
        // The thread viewport is clipped by its frame while its ResizeObserver
        // is still applying the new height after the return bar changes.
        const frameBounds = pane
          .closest(".timeline-frame")
          ?.getBoundingClientRect();
        const top = Math.max(
          paneBounds.top,
          frameBounds?.top ?? paneBounds.top,
        );
        const bottom = Math.min(
          paneBounds.bottom,
          frameBounds?.bottom ?? paneBounds.bottom,
        );
        const outside = linkBounds.bottom <= top || linkBounds.top >= bottom;
        const partlyHidden = linkBounds.top < top || linkBounds.bottom > bottom;
        if (outside || (partlyHidden && Math.abs(shift) > 1)) {
          const targetTop =
            pane.scrollTop +
            (linkBounds.top < top
              ? Math.floor(linkBounds.top - top)
              : Math.ceil(linkBounds.bottom - bottom));
          setTimelineScrollTop(pane, targetTop);
          if (
            !checkedResize &&
            paneBounds.bottom > bottom + 1 &&
            pane.scrollTop < targetTop - 1
          ) {
            // At the end of a thread, the previous feed height can still limit
            // the scroll range. Give its size observer one rendering step.
            checkedResize = true;
            frame = requestAnimationFrame(focus);
            return;
          }
        }
      } else {
        row.tabIndex = -1;
      }
      (visibleLink ?? row).focus({ preventScroll: true });
      landedReading.current = id;
      clear = showPostArrival(row);
      reportReadingLanding(
        id,
        "notice" in destination
          ? destination.notice
          : visibleLink
            ? undefined
            : "unmatchedLink",
      );
    };
    frame = requestAnimationFrame(focus);
    return () => {
      cancelAnimationFrame(frame);
      clear?.();
    };
  }, [focusRequest, linkPlacement, readingReady]);
  const restoredReadingCollection = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      !focusRequest ||
      restoredReadingCollection.current === focusRequest.requestId
    )
      return;
    restoredReadingCollection.current = focusRequest.requestId;
    setPage("conversation");
    const collection = linkPlacement.origin.collection;
    if (collection?.kind !== "workspace" || !savedButton.current) return;
    if (collections.view?.kind !== collection.source.kind)
      collections.open(collection.source, savedButton.current);
    collections.origin.current = collection.row;
  });
  const lastReadingNotice = useRef(readingReturn?.notice);
  useLayoutEffect(() => {
    const notice = readingReturn?.notice;
    if (lastReadingNotice.current === notice) return;
    lastReadingNotice.current = notice;
    if (notice !== "offline" && notice !== "failed" && notice !== "unavailable")
      return;
    const root = host.current;
    (
      root?.querySelector<HTMLElement>(".published-reading-back") ??
      root?.querySelector<HTMLElement>(".published-reading-status")
    )?.focus({ preventScroll: true });
  }, [readingReturn?.notice]);
  function composer(
    rootId?: string,
    reader?: ReturnType<typeof openThreadReplyWindow>,
    acceptedReply?: DraftSendContext["acceptedReply"],
    deletedRoot?: true,
    typingAuthor: import("./TimelinePost.tsx").TimelineAuthor = author,
  ) {
    const target = rootId && selection ? inboxRoom : channel;
    if ((!selection || !rootId) && historyDenied) return null;
    if (deletedRoot && rootId && target)
      return (
        <DraftComposer
          connection={connection}
          channelId={target.id}
          rootId={rootId}
          language={language}
          sessionIssue={sessionIssue}
          deletedRoot
        />
      );
    const access = postingAccess(target);
    if (access !== "writable" || !target) {
      return (
        <ComposerAccessNotice
          access={access}
          language={language}
          online={online}
          statuses={[status, roles.state.status, policy.server.status]}
          close={rootId ? undefined : closeChannel}
          retry={retryPostingAccess}
        />
      );
    }
    return (
      <DraftComposer
        connection={connection}
        channelId={target.id}
        rootId={rootId}
        onStartDraft={sidebarDrafts.start}
        typing={connection}
        typingAuthor={typingAuthor}
        formattingKey={rootId && !selection ? "comment" : "post"}
        commands={{
          teamId: team.id,
          catalog: workspace.commandCatalog,
          read: connection.readCommandSuggestions,
        }}
        mentions={composerMentionSource(
          workspace,
          target,
          permission,
          snapshot?.data.channels ?? [],
        )}
        attachments={composerFiles?.draft({ channelId: target.id, rootId })}
        upload={channelUploadCapability(
          policy.server.value,
          permission,
          target,
        )}
        conversation={{
          name:
            (target.id === chosen ? selectedLabel : knownRoomName(target)) ||
            target.displayName ||
            target.name,
          direct: target.kind === "D" || target.kind === "G",
        }}
        maxPostSize={policy.server.value?.maxPostSize}
        keys={userPreferences?.composerKeys}
        sendContext={channelDraftActions(
          workspace,
          target,
          permission,
          settings?.collapsedThreads ?? null,
          search.fromCommand,
          leaveCommand.submit,
          reader,
          acceptedReply,
        )}
        label={rootId ? draftText.reply : draftLabel()}
        language={language}
        online={online}
        sessionIssue={sessionIssue}
        fieldRef={rootId ? replyField : draftField}
        onQuoteDraft={rootId ? setThreadQuote : setChannelQuote}
        focusWhenReady={
          Boolean(rootId) ||
          selected?.id !== target.id ||
          selected.focus !== "heading"
        }
        selections={rootId ? undefined : draftSelections.current}
        editLast={(field) => editLast(field, rootId, reader)}
      />
    );
  }
  const readingShown = Boolean(
    (readingReturn?.previous || readingReturn?.notice) &&
      !directoryOpen &&
      page === "conversation",
  );
  const readingSource = readingReturn?.previous;
  const readingLabel =
    readingSource &&
    readingSource.teamId === team.id &&
    snapshot?.data.channels.some(({ id }) => id === readingSource.channelId)
      ? readingSource.label
      : undefined;
  const statusInCollection =
    readingShown &&
    !readingSource &&
    (savedSource ||
      (collectionOrigin &&
        collectionDestination &&
        collectionDestination.kind !== "pins"));
  const collectionReadingStatus = statusInCollection && (
    <PublishedReadingStatus
      notice={readingReturn?.notice}
      language={language}
    />
  );
  const savedLinkReturn = readingSource && readingReturn?.saved;
  const readingInThread = readingShown && Boolean(panePost);
  const savedLinkButton = savedLinkReturn && (
    <CollectionReturnButton
      data-result-action="saved"
      onClick={(event) => {
        if (
          savedLinkReturn.source.teamId === team.id &&
          collections.view?.kind === "all" &&
          collections.origin.current
        )
          restoreCollection(savedLinkReturn.postId);
        else void workspace.messages.returnToSaved(event.currentTarget);
      }}
    >
      {collectionLabels.savedBack}
    </CollectionReturnButton>
  );
  const readingBar = (includeSaved: boolean) => (
    <PublishedReadingReturn
      previous={Boolean(readingSource)}
      source={readingLabel}
      notice={readingReturn?.notice}
      language={language}
      blocked={readingBlocked || !settings}
      back={backToReading}
    >
      {includeSaved && savedLinkButton}
    </PublishedReadingReturn>
  );
  const readingMainBar =
    readingInThread && !compact && savedLinkButton ? (
      <CollectionReturnBar>
        <span className="collection-step-source" aria-hidden="true">
          <CollectionMark kind="all" />
          <span>{collectionLabels.saved}</span>
        </span>
        {savedLinkButton}
      </CollectionReturnBar>
    ) : null;
  async function saveUpdateDrafts(): Promise<"editing" | "files" | "ready"> {
    if (ownPublished.form?.kind === "edit") return "editing";
    await flushVisibleDrafts(connection);
    return composerFiles?.hasUnsentAttachments() ? "files" : "ready";
  }
  const content = (
    <div
      ref={host}
      className="workspace-window"
      data-width-class={widthClass}
      onFocusCapture={retainResultControl}
      onClickCapture={(event) => {
        if (
          !inbox.visible &&
          event.target instanceof Element &&
          event.target.closest(
            "button, a[href], input, textarea, select, label, summary, [contenteditable=true], [role=button], [role=option]",
          )
        )
          inbox.cancelPreparation();
      }}
    >
      <ChannelsFrame
        compact={compact}
        onConversationVisibilityChange={setConversationVisible}
        saveDrafts={saveUpdateDrafts}
        language={language}
        standalonePanel={Boolean(
          currentActivity?.standalone && !mentionPolicyChanged,
        )}
        labels={{
          navigation: text.nav,
          account: text.account,
          chooseTeam: text.switchTeam,
          closeThread: text.closeThread,
        }}
        searchTrigger={
          <>
            {search.trigger}
            {!position && !browser.handoff && search.returnTrigger}
          </>
        }
        toolbar={
          <>
            <button
              type="button"
              ref={mentionOpener}
              className="channels-icon-action mentions-trigger"
              aria-label={
                mentionTitle +
                (compact && activity.hasNew ? ", " + reactionLabels.fresh : "")
              }
              data-tooltip={mentionTitle}
              disabled={!compact && entryPending}
              aria-disabled={(compact && entryPending) || undefined}
              onClick={(event) => {
                if (!entryPending) showActivity(entryTab, event.currentTarget);
              }}
            >
              <MentionMark />
              {compact && activity.hasNew && <span className="reaction-new" />}
            </button>
            {!compact && (
              <button
                type="button"
                ref={reactionOpener}
                className="channels-icon-action reactions-trigger"
                aria-label={
                  reactionLabels.button +
                  (activity.hasNew ? ", " + reactionLabels.fresh : "")
                }
                data-tooltip={reactionLabels.button}
                onClick={(event) =>
                  showActivity("reactions", event.currentTarget)
                }
              >
                <ReactionIcon />
                {activity.hasNew && <span className="reaction-new" />}
              </button>
            )}
            <button
              type="button"
              className="channels-icon-action collection-saved-trigger"
              ref={savedButton}
              aria-label={collectionLabels.saved}
              data-tooltip={collectionLabels.saved}
              onClick={(event) =>
                showCollection({ kind: "all" }, event.currentTarget)
              }
            >
              <CollectionMark kind="all" />
              {knownSaves.complete && knownSaves.ids.size > 0 && (
                <small aria-hidden="true">{knownSaves.ids.size}</small>
              )}
            </button>
            <button
              ref={settingsButton}
              type="button"
              className="channels-icon-action settings-trigger"
              data-tooltip={settingsLabel}
              aria-label={settingsLabel}
              aria-haspopup="dialog"
              onClick={() => setSettingsOpen({ returnFocus: null })}
            >
              <AppearanceMark name="settings" />
            </button>
          </>
        }
        informationButton={
          inbox.visible ? (
            <button
              type="button"
              className="channels-icon-action pane-header-action"
              aria-label={checkThreads ? bulkText.check : bulkText.team}
              data-tooltip={checkThreads ? bulkText.check : bulkText.team}
              aria-haspopup={checkThreads ? undefined : "dialog"}
              aria-disabled={
                !online ||
                busyThreads ||
                (!checkThreads && !counts?.totalUnreadThreads) ||
                undefined
              }
              onClick={(event) => markAllThreads(event.currentTarget)}
            >
              <SidebarActionIcon name="checks" />
            </button>
          ) : (
            !draftVisible &&
            channel &&
            infoAvailable && (
              <>
                {headerMembers && (
                  <HeaderMembersButton
                    language={language}
                    expanded={membersFromHeader}
                    control={membersButton}
                    count={
                      memberCount.value.status === "ready"
                        ? memberCount.value.value
                        : null
                    }
                    onClick={() => {
                      if (membersFromHeader) return closeInfo();
                      if (membersButton.current)
                        openChannelInfo(
                          membersButton.current,
                          "members",
                          "memberCount",
                        );
                    }}
                  />
                )}
                {searchableRoom && (
                  <button
                    type="button"
                    className="channels-icon-action pane-header-action conversation-search-action"
                    aria-haspopup="dialog"
                    aria-label={searchCopy[language].conversation}
                    data-tooltip={searchCopy[language].conversation}
                    onClick={(event) =>
                      search.openInConversation(
                        searchableRoom,
                        event.currentTarget,
                      )
                    }
                  >
                    <SearchMark />
                  </button>
                )}
                <ChannelInformationButton
                  language={language}
                  expanded={pinsFromInfo || (infoOpen && !infoChannel.direct)}
                  control={infoButton}
                  onClick={() => {
                    if (infoOpen && !infoChannel.direct) return closeInfo();
                    if (pinsFromInfo && !collectionDestination)
                      return closeCollection();
                    if (infoButton.current) openChannelInfo(infoButton.current);
                  }}
                />
                {hasQuickActions && (
                  <ChannelQuickActionsButton
                    kind={channel.kind}
                    language={language}
                    button={quickActionsButton}
                    open={channelMenuOpen === "quick"}
                    show={() => {
                      if (channelFavorite) reopenFavoriteMenu();
                      setChannelMenuOpen("quick");
                    }}
                  />
                )}
              </>
            )
          )
        }
        channelHeading={
          draftVisible
            ? (id, ref) => (
                <div className="inbox-heading panel-heading">
                  <div>
                    <WorkingDraftMark />
                    <h1
                      className="panel-heading__title"
                      id={id}
                      ref={ref}
                      tabIndex={-1}
                    >
                      {draftsText.title}
                    </h1>
                  </div>
                  <span className="panel-heading__detail">
                    {draftsText.caption}
                  </span>
                </div>
              )
            : inbox.visible
              ? (id, ref) => (
                  <div className="inbox-heading panel-heading">
                    <div>
                      <ThreadMark />
                      <h1
                        className="panel-heading__title"
                        id={id}
                        ref={ref}
                        tabIndex={-1}
                      >
                        {inboxText.title}
                      </h1>
                    </div>
                    <span className="panel-heading__detail">
                      <span role="status" aria-atomic="true">
                        {threadsStatus}
                      </span>
                      {!threadsStatus && inboxText.description}
                    </span>
                  </div>
                )
              : !directoryOpen && channel && !historyDenied
                ? (id, ref) => (
                    <CollectionChannelMenu
                      headingId={id}
                      headingRef={ref}
                      title={channelTitle}
                      description={channelDescription}
                      directProfile={directProfile}
                      topic={channelTopic}
                      openedTopic={
                        infoOpen && infoChannel.stage === "overview"
                          ? { id: channelInfoId, close: closeInfo }
                          : undefined
                      }
                      kind={channel.kind}
                      archived={channel.deleteAt > 0}
                      language={language}
                      compact={compact}
                      trigger={channelMenuButton}
                      renderQuick={
                        sidebarContext &&
                        sidebarChannel &&
                        channel.deleteAt === 0
                          ? (quickActions) => (
                              <SidebarCommands
                                key={channel.id}
                                quickActions={quickActions}
                                context={sidebarContext}
                                channel={sidebarChannel}
                                unread={
                                  channelUnreadCounts(
                                    sidebarChannel,
                                    sidebarContext.collapsedThreads,
                                  ).unread
                                }
                                id="workspace-quick-actions"
                                title={channelTitle}
                                language={language}
                                icon="chat"
                                compact={compact}
                                anchor={() => quickMenuReturn.current}
                                dismiss={() => setChannelMenuOpen(null)}
                              />
                            )
                          : undefined
                      }
                      quickTrigger={quickMenuReturn}
                      favorite={channelFavorite}
                      closeConversation={closing.action(
                        channel.id,
                        channel.kind,
                        channel.deleteAt > 0,
                        true,
                      )}
                      onCloseConversation={(back) =>
                        setConfirmClose({
                          id: channel.id,
                          scope: directoryScope,
                          requestId,
                          back,
                        })
                      }
                      onInfo={infoAvailable ? openChannelInfo : undefined}
                      onMembers={
                        infoAvailable
                          ? (opener) => openChannelInfo(opener, "members")
                          : undefined
                      }
                      open={channelMenuOpen}
                      setOpen={setChannelMenuOpen}
                      onFiles={
                        infoAvailable && allowChannelFiles
                          ? (opener) => openChannelInfo(opener, "files")
                          : undefined
                      }
                      onBookmarks={
                        infoAvailable
                          ? (opener) => openChannelInfo(opener, "bookmarks")
                          : undefined
                      }
                      onNotifications={
                        notificationKind
                          ? () => {
                              setChannelMenuOpen(null);
                              const opener = channelMenuButton.current;
                              if (opener)
                                setNotification({
                                  room: channel.id,
                                  source: "menu",
                                  opener,
                                });
                            }
                          : undefined
                      }
                      commands={headingCommands}
                      onMuteResult={(muted) =>
                        reportFeedback(
                          muted
                            ? notificationCopy[language].muted
                            : notificationCopy[language].unmuted,
                          { tone: "success", scope: "account" },
                        )
                      }
                      onEdit={
                        editableChannel
                          ? (opener) => {
                              setChannelMenuOpen(null);
                              setEditUnavailable(null);
                              setPropertyEditor({
                                room: editableChannel.id,
                                scope: directoryScope,
                                opener,
                              });
                            }
                          : undefined
                      }
                      onArchive={
                        archiveAction === "archive"
                          ? openChannelArchive
                          : undefined
                      }
                      onRegroup={
                        regroupChannel
                          ? (opener) => {
                              setChannelMenuOpen(null);
                              setRecipientDialog({
                                opener,
                                group: {
                                  channelId: regroupChannel,
                                  scope: presentationScope,
                                },
                              });
                            }
                          : undefined
                      }
                      onRestore={
                        archiveAction === "restore"
                          ? openChannelArchive
                          : undefined
                      }
                      onPins={(opener) =>
                        showCollection(
                          { kind: "pins", channelId: channel.id },
                          opener,
                        )
                      }
                    />
                  )
                : directoryOpen
                  ? (id, ref) => (
                      <DirectoryHeading
                        id={id}
                        heading={ref}
                        title={directoryTitle}
                        teamName={teamName}
                      />
                    )
                  : undefined
        }
        searchDrawer={
          visibleSearchPanel
            ? {
                queryKey: search.panelKey,
                content: visibleSearchPanel,
                collapse: search.collapseOutside,
              }
            : undefined
        }
        sidePanelHidden={fileDestination}
        sidePanel={
          draftVisible ? null : (infoOpen || fileDestination) &&
            infoChannel?.stage === "files" &&
            channel ? (
            <ChannelFilesPanel
              key={channel.id}
              history={rememberedInfo?.files}
              channelDenied={() => {
                if (
                  active.current?.connection === connection &&
                  active.current.teamId === team.id
                ) {
                  privateReplies?.discardPersonal(channel.id);
                  setChannelDenied(channel.id, true);
                  discardListReadings(infoReadings, {
                    deniedChannel: channel.id,
                  });
                }
              }}
              account={connection}
              teamId={team.id}
              channelId={channel.id}
              hidden={fileDestination}
              restoreButton={infoChannel.fileOrigin?.button}
              name={
                channel.kind === "O" || channel.kind === "P"
                  ? "# " + channelTitle
                  : channelTitle
              }
              language={language}
              online={online}
              back={() => backToInfo("files")}
              direct={Boolean(infoChannel.direct)}
              close={closeInfo}
              sessionIssue={sessionIssue}
              cancelNavigation={() => {
                fileNavigation.current?.abort();
                if (infoChannel.fileOrigin)
                  setInfoChannel({ ...infoChannel, fileOrigin: undefined });
              }}
              showMessage={openFileMessage}
            />
          ) : infoOpen && channel && infoChannel.stage === "members" ? (
            <ChannelMembersPanel
              compact={compact}
              key={channel.id}
              history={rememberedInfo?.members}
              account={connection}
              management={{
                account: connection,
                teamId: team.id,
                viewer: userId,
                members: channelManagement.members === "allowed",
                roles: channelManagement.memberRoles === "allowed",
                report: reportFeedback,
                membershipChanged: () =>
                  liveChannelAudience(connection).membership(channel.id),
                defaultChannel: channel.name === "town-square",
                groupConstrained: channel.groupConstrained,
              }}
              channelId={channel.id}
              name={
                channel.kind === "O" || channel.kind === "P"
                  ? "# " + channelTitle
                  : channelTitle
              }
              language={language}
              online={online}
              nameFormat={settings?.nameFormat ?? "username"}
              back={membersFromHeader ? undefined : () => backToInfo("members")}
              refreshMembers={refreshMembers}
              manageBack={manageMembersBack}
              direct={Boolean(infoChannel.direct)}
              close={closeInfo}
              sessionIssue={sessionIssue}
            />
          ) : infoOpen && channel && infoChannel.stage === "bookmarks" ? (
            <ChannelBookmarksPanel
              key={`${serverUrl}:${userId}:${channel.id}`}
              history={rememberedInfo?.bookmarks}
              account={connection}
              writes={workspace.bookmarkWrites}
              channelId={channel.id}
              can={(action, kind) =>
                channelBookmarkAccess(
                  permission,
                  roles.state.value?.systemRoles,
                  channel,
                  action,
                  kind,
                ) === "allowed"
              }
              name={roomTitle}
              serverUrl={workspace.serverUrl}
              online={online}
              language={language}
              sessionIssue={sessionIssue}
              direct={Boolean(infoChannel.direct)}
              back={() => backToInfo("bookmarks")}
              close={closeInfo}
            />
          ) : infoOpen && channel ? (
            <ChannelInformationPanel
              panelId={channelInfoId}
              count={memberCount}
              key={channel.id}
              account={connection}
              channel={channel}
              directProfile={directProfile}
              name={channelTitle}
              language={language}
              online={online}
              sessionIssue={sessionIssue}
              denied={() => {
                closeInfo();
                directory.retry();
              }}
              close={closeInfo}
              focusRow={infoChannel.returnedFrom}
              openBookmarks={() =>
                setInfoChannel({ ...infoChannel, stage: "bookmarks" })
              }
              openFiles={
                allowChannelFiles
                  ? () => setInfoChannel({ ...infoChannel, stage: "files" })
                  : undefined
              }
              openMembers={() =>
                setInfoChannel({ ...infoChannel, stage: "members" })
              }
              openPins={() => {
                setInfoChannel({ ...infoChannel, stage: "pins" });
                collectionReading.current = readChannelPlace();
                collections.open(
                  { kind: "pins", channelId: channel.id },
                  infoChannel.opener,
                );
              }}
              notificationRevision={notificationRevision}
              notifications={
                notificationKind
                  ? (opener) =>
                      setNotification({
                        room: channel.id,
                        source: "info",
                        opener,
                      })
                  : undefined
              }
            />
          ) : browser.handoff ||
            (position &&
              (!pinsFromInfo || collectionDestination)) ? null : collections
              .view?.kind === "reactions" && collections.reactionState ? (
            <ReactionsPane
              key={collections.view.key}
              compact={compact}
              state={collections.reactionState}
              model={collections.view.model}
              team={team.displayName || team.name}
              standalone={collections.view.standalone}
              language={language}
              online={online}
              author={author}
              channelName={(id) => {
                const room = resultRooms.get(id);
                if (!room) return undefined;
                return room.kind === "D"
                  ? reactionLabels.dm
                  : room.kind === "G"
                    ? room.title
                    : "# " + room.title;
              }}
              seenThrough={activity.seenThrough}
              tabs={activityTabs}
              reading={collections.reading}
              restore={collections.restore}
              openRow={openCollectionRow}
              close={() => collections.close()}
            />
          ) : collections.view &&
            collections.mentionState &&
            !mentionPolicyChanged &&
            collections.view.kind === "mentions" ? (
            <MentionsPane
              tabs={activityTabs}
              activityTitle={mentionTitle}
              compact={compact}
              key={collections.view.key}
              state={collections.mentionState}
              model={collections.view.model}
              language={language}
              team={team.displayName || team.name}
              online={online}
              standalone={collections.view.standalone}
              authorName={(id) => author(id)?.name}
              authorProfile={(id) => profiles.byId.get(id)}
              channelName={(id) => {
                const room = resultRooms.get(id);
                if (!room) return undefined;
                return room.kind === "O" || room.kind === "P"
                  ? `# ${room.title}`
                  : room.title;
              }}
              openRow={openCollectionRow}
              restore={collections.restore}
              reading={collections.reading}
              close={() => collections.close()}
            />
          ) : collections.view &&
            collections.view.kind !== "mentions" &&
            collections.view.kind !== "reactions" &&
            collections.state &&
            pinsAvailable ? (
            <PostCollectionPane
              compact={compact}
              key={collections.view.key}
              model={collections.view.model}
              state={collections.state}
              kind={collections.view.kind}
              roomTitle={pinsTitle}
              language={language}
              online={online}
              canRemove={
                collections.view.kind === "all" ||
                Boolean(
                  channel &&
                    !channel.deleteAt &&
                    !historyDenied &&
                    (permission(channel, "read_channel_content") ===
                      "allowed" ||
                      (channel.kind === "O" &&
                        permission("team", "read_public_channel") ===
                          "allowed")),
                )
              }
              channelInfo={(id) => resultRooms.get(id)}
              authorName={(id) => author(id)?.name}
              authorProfile={(id) => profiles.byId.get(id)}
              savedIds={knownSaves.ids}
              restore={collections.restore}
              reading={collections.reading}
              openRow={openCollectionRow}
              back={pinsFromInfo ? backFromPins : undefined}
              close={closeCollection}
            />
          ) : null
        }
        threadReturn={
          readingInThread && !statusInCollection ? readingBar : undefined
        }
        resultReturn={
          draftSection?.kind === "editor" ? (
            <CollectionReturnBar className="collection-result-steps--wide">
              <CollectionReturnButton onClick={returnToDrafts}>
                {draftsText.back}
              </CollectionReturnButton>
            </CollectionReturnBar>
          ) : filesBack ? (
            <CollectionReturnBar>
              <CollectionReturnButton onClick={filesBack.run}>
                {filesBack.label}
              </CollectionReturnButton>
            </CollectionReturnBar>
          ) : readingShown && !statusInCollection ? (
            readingInThread ? (
              readingMainBar
            ) : (
              readingBar(true)
            )
          ) : (
            position && (
              <>
                {position.membership && (
                  <span className="search-membership" role="status">
                    {position.membership}
                  </span>
                )}
                {savedSource && (
                  <CollectionResultSteps
                    name={collectionLabels.saved}
                    icon={<CollectionMark kind="all" />}
                    backLabel={collectionLabels.savedBack}
                    language={language}
                    sourceTeam={savedSource.teamName}
                    remind={() =>
                      setSavedReminder((previous) => ({
                        source: savedSource,
                        sequence: (previous?.sequence ?? 0) + 1,
                      }))
                    }
                    blocked={!online || workspace.messages.dialogOpen}
                    back={returnToSaved}
                    end={endCollection}
                  >
                    {collectionReadingStatus}
                  </CollectionResultSteps>
                )}
                {traversal && traversalSource && (
                  <ResultTraversalBar
                    source={traversalSource}
                    position={traversal}
                    language={language}
                    team={teamName}
                    attempt={browser.attempt}
                    open={(delta, control, fromButton) => {
                      void browser.step(delta, (target, signal, refuse) =>
                        openTraversalResult(
                          traversalSource,
                          target,
                          signal,
                          control,
                          traversalSource.kind === "search"
                            ? { refuse, arrow: fromButton ? delta : undefined }
                            : {},
                        ),
                      );
                    }}
                    blocked={
                      !online ||
                      workspace.messages.dialogOpen ||
                      Boolean(attachments.selected) ||
                      cardViewer !== null ||
                      Boolean(reader.opening) ||
                      Boolean(actions.anchor)
                    }
                    back={returnToResults}
                    end={endTraversal}
                  >
                    {collectionReadingStatus}
                  </ResultTraversalBar>
                )}
                {!browsingCollection &&
                  collectionOrigin &&
                  collectionDestination &&
                  (collectionDestination.kind === "pins" ? (
                    <CollectionReturnBar>
                      <CollectionReturnButton onClick={returnToCollection}>
                        {collectionLabels.pinsBack}
                      </CollectionReturnButton>
                    </CollectionReturnBar>
                  ) : (
                    <CollectionResultSteps
                      name={
                        collectionDestination.kind === "reactions"
                          ? reactionLabels.title
                          : collectionDestination.kind === "mentions"
                            ? mentionLabels.title
                            : collectionLabels.saved
                      }
                      icon={
                        collectionDestination.kind === "reactions" ? (
                          <ReactionIcon />
                        ) : collectionDestination.kind === "mentions" ? (
                          <MentionMark />
                        ) : (
                          <CollectionMark kind="all" />
                        )
                      }
                      backLabel={
                        collectionDestination.kind === "reactions"
                          ? reactionLabels.back
                          : collectionDestination.kind === "mentions"
                            ? mentionLabels.back
                            : collectionLabels.savedBack
                      }
                      language={language}
                      steps={{
                        index: collectionIndex,
                        count: collectionOrigin.ids.length,
                        partial: collectionOrigin.partial,
                        open: stepCollection,
                      }}
                      blocked={
                        !online ||
                        workspace.messages.dialogOpen ||
                        Boolean(attachments.selected) ||
                        cardViewer !== null ||
                        Boolean(reader.opening) ||
                        Boolean(actions.anchor)
                      }
                      back={returnToCollection}
                      end={endCollection}
                    >
                      {collectionReadingStatus}
                    </CollectionResultSteps>
                  ))}
              </>
            )
          )
        }
        accountRef={accountButton}
        bearRef={bearButton}
        draftRef={
          inbox.visible || directoryOpen || draftVisible
            ? undefined
            : draftField
        }
        focusConversation={
          draftVisible
            ? () =>
                Boolean(draftViewport.current?.contains(document.activeElement))
            : directoryOpen
              ? focusDirectory
              : inbox.visible && inbox.returnPlace
                ? () =>
                    Boolean(
                      host.current
                        ?.querySelector(".thread-inbox")
                        ?.contains(document.activeElement),
                    )
                : undefined
        }
        conversationFocus={conversationFocus}
        focusChannelChange={
          directoryOpen || selected?.id !== chosen || selected?.focus !== false
        }
        focusChannelHeading={
          selected?.id === chosen && selected.focus === "heading"
        }
        conversationNotice={
          chosen &&
          !directoryOpen &&
          !draftVisible &&
          !inbox.visible &&
          reopenStatus && (
            <Notice
              className="conversation-visibility-notice"
              message={reopenText[reopenStatus.step]}
              retry={
                reopenStatus.action ? () => reopen.retry(chosen) : undefined
              }
              label={reopenStatus.action ? reopenText[reopenStatus.action] : ""}
              retryRef={reopenRetry}
              retryDisabled={
                !online ||
                reopenStatus.step === "writing" ||
                reopenStatus.step === "checking"
              }
            />
          )
        }
        accountName={accountName}
        accountProfile={own}
        accountMenu={
          accountOverlay?.kind === "account"
            ? (currentPresence) => (
                <DisplayPreferences value={displayPreferences}>
                  <AccountSessionWindow
                    key={connection.rid}
                    workspace={workspace}
                    language={language}
                    accountName={accountName}
                    ownProfile={own}
                    address={serverAddress}
                    anchor={() => accountButton.current}
                    compact={compact}
                    onDismiss={closed}
                    currentPresence={currentPresence}
                    onAccountAnnouncement={(value, tone) => {
                      if (tone)
                        reportFeedback(value, {
                          tone,
                          scope: "account",
                        });
                      else
                        setPresenceAnnouncement({ rid: connection.rid, value });
                    }}
                  />
                </DisplayPreferences>
              )
            : undefined
        }
        accountPresence={{
          observer: connection.presence,
          userId,
          enabled: online && policy.server.value?.userStatusesEnabled === true,
          sessionIssue,
        }}
        accountDescription={
          accountName ? undefined : teamChoiceText[language].profilePending
        }
        teamName={teamName}
        teamIcon={teamIcon}
        channel={
          draftVisible
            ? { id: workingDraftsRoute, title: draftsText.title }
            : inbox.visible
              ? { id: "team-threads", title: inboxText.title }
              : directoryOpen
                ? { id: "team-directory", title: directoryTitle }
                : channel
                  ? {
                      id: channel.id,
                      title: historyDenied ? text.forbidden : channelTitle,
                    }
                  : null
        }
        emptyTitle={
          canReturnToResults
            ? (directoryIssue ?? (snapshot ? text.forbidden : text.noCache))
            : intentionalList
              ? closeText.none
              : text.choose
        }
        page={
          draftVisible
            ? page
            : collectionDestination
              ? "conversation"
              : intentionalList && !inbox.visible
                ? compact && emptyConversationVisible !== directoryScope
                  ? "navigation"
                  : "conversation"
                : inbox.visible || chosen || directoryOpen || canReturnToResults
                  ? page
                  : "navigation"
        }
        workspaceSection={draftVisible || inbox.visible || directoryOpen}
        drawerOpen={Boolean(drawerOpener)}
        channelSwitchRequest={
          selected?.id === chosen ? selected.switchRequest : undefined
        }
        onSourceRouteChange={claimVisibleSource}
        routePending={
          switchingChannel ||
          Boolean(browser.handoff) ||
          Boolean(focusRequest && timeline.status === "loading")
        }
        addressRequestId={focusRequest?.requestId}
        addressFromDialog={position?.fromDialog}
        returningToAddress={Boolean(position?.readingReturn)}
        returningToPanel={
          infoOpen
            ? (infoChannel.stage === "overview" &&
                Boolean(infoChannel.returnedFrom)) ||
              (infoChannel.stage === "files" && Boolean(infoChannel.fileOrigin))
            : Boolean(collections.view && collections.restore)
        }
        panelRoute={infoOpen ? infoChannel.stage : collections.view?.key}
        dismissNavigation={
          drawerOpener
            ? { label: closeText.closeList, run: dismissDrawer }
            : compact &&
                intentionalList &&
                !inbox.visible &&
                emptyConversationVisible !== directoryScope
              ? {
                  label: closeText.closeList,
                  run: () => setEmptyConversationVisible(directoryScope),
                }
              : undefined
        }
        conversationBack={
          draftSection?.kind === "editor"
            ? {
                destinationId: workingDraftsRoute,
                label: draftsText.back,
                run: returnToDrafts,
              }
            : undefined
        }
        onNavigation={(opener) => {
          if (drawerOpener) {
            dismissDrawer();
            return;
          }
          if (isAndroid && compact) {
            openChannelDrawer(opener);
            return;
          }
          if (draftVisible) {
            cancelDraftChoice.current?.();
            setPage("navigation");
            return;
          }
          setEmptyConversationVisible(null);
          if (!inbox.visible && !inbox.paused) {
            rememberChannelReading();
            rememberInboxChannel();
          }
          publishedReading?.interrupt();
          workspace.systemPost?.stop("paused");
          setInfoChannel(null);
          restoreDirectoryFocus.current = directoryOpen;
          setDirectoryOpen(false);
          search.abortPending();
          collections.close(false);
          setPage("navigation");
        }}
        onAccount={() => {
          setPresenceAnnouncement(undefined);
          workspace.systemPost?.stop("paused");
          search.abortPending();
          collections.abort();
          setAccountOverlay({ kind: "account" });
        }}
        onTeam={(opener) => {
          directoryButton.current = opener;
          setAccountOverlay({ kind: "menu", opener });
        }}
        navigationHeader={navigationHeader}
        navigation={nav}
        inboxPlaceholder={
          inbox.visible
            ? {
                title: inboxText.discussion,
                message: inboxText.pick,
              }
            : undefined
        }
        thread={
          threadPaneId && settings
            ? {
                id: threadPaneId,
                title: text.thread,
                status:
                  threadActionStatus ||
                  (inbox.slow ? inboxText.refreshingWindow : undefined),
                subtitle:
                  selection && panePost
                    ? inboxRoomName(panePost.channelId)
                    : channel?.id === panePost?.channelId
                      ? roomTitle
                      : undefined,
                openChannel:
                  threadRoom &&
                  threadLabel &&
                  selection?.issue !== "forbidden" &&
                  !channelHistoryAccess.get(threadRoom.id)?.revoked
                    ? (origin) =>
                        chooseKnownConversation(
                          threadRoom.id,
                          origin,
                          threadRoom,
                        )
                    : undefined,
                unavailable:
                  selection?.issue === "forbidden" ||
                  selection?.issue === "limited",
                retainOpener: Boolean(selection),
                back: back && typeof back !== "function" ? back : undefined,
                close:
                  draftSection?.kind === "editor"
                    ? returnToDrafts
                    : selection
                      ? closeInboxThread
                      : closeThread,
                replyRef:
                  selection || panePost?.rootId || isMobile
                    ? undefined
                    : replyField,
                controlsRef: panePost ? setThreadControls : undefined,
                content: panePost ? (
                  <ThreadPane
                    key={JSON.stringify([
                      connection.rid,
                      selection ? "inbox" : "channel",
                      panePost.channelId,
                      panePost.id,
                      position?.system ? position.request.requestId : null,
                      settings.collapsedThreads,
                    ])}
                    connection={connection}
                    userId={userId}
                    post={(!selection && keptAddress?.removedRoot) || panePost}
                    teamId={team.id}
                    controlsHost={threadControls}
                    confirmFollowing={inbox.confirmFollowing}
                    prepared={
                      keptAddress?.removedRoot && !selection
                        ? undefined
                        : visibleLinkPlacement?.thread
                    }
                    preparedRoot={visibleLinkPlacement?.threadRoot}
                    returningToLink={Boolean(visibleLinkPlacement)}
                    arrivalRequest={
                      timeline.focus?.focusedReply === panePost &&
                      closedRequest !== timeline.focus.requestId
                        ? timeline.focus.requestId
                        : undefined
                    }
                    collapsedThreads={settings.collapsedThreads}
                    locale={language}
                    nameFormat={settings.nameFormat}
                    author={author}
                    online={online}
                    sessionIssue={sessionIssue}
                    localOpening={
                      selection?.localOpening ??
                      (panePost === thread ? channelThread?.opening : undefined)
                    }
                    readingWindow={
                      inbox.windows
                        ? {
                            retained: selection?.parked,
                            take: selection
                              ? undefined
                              : inbox.windows.readingPlace,
                            park: inbox.windows.rememberPlace,
                            register: inbox.registerWindow,
                          }
                        : undefined
                    }
                    inboxWindow={
                      selection
                        ? {
                            confirmedRoot: selection.confirmedRoot,
                            replyCount: selectionRow?.replyCount,
                            opening: selection.opening,
                            restoreFocus: selection.restoreFocus,
                            selectionOffset: selection.selectionOffset,
                          }
                        : undefined
                    }
                    reading={{
                      compact,
                      status: setThreadActionStatus,
                      account: workspace.threadReads,
                      inbox: inbox.model,
                      initial: selectionRow,
                      messageActions: threadRoom?.deleteAt === 0,
                      visible:
                        (!selection || Boolean(selection.confirmedRoot)) &&
                        !overlayOpen &&
                        !settingsOpen &&
                        !channelMenuOpen &&
                        !search.dialog &&
                        !visibleSearchPanel &&
                        !collections.view,
                    }}
                    onLocalRead={
                      selection
                        ? (ready) => inbox.localRead(selection.id, ready)
                        : undefined
                    }
                    onOpened={
                      selection
                        ? () => inbox.finishOpening(selection.id)
                        : position?.system
                          ? () => setConfirmedThread(position.system)
                          : undefined
                    }
                    onUnavailable={
                      selection
                        ? (reason) => {
                            inbox.finishOpening(selection.id);
                            if (reason === "forbidden")
                              inbox.hideRoot(selection.id, reason);
                          }
                        : position?.system
                          ? (reason) =>
                              position.system?.stop(
                                reason === "limited"
                                  ? "archived"
                                  : reason === "failed"
                                    ? "failed"
                                    : "unavailable",
                              )
                          : undefined
                    }
                    eventReader={eventThread}
                    historyByChannel={channelHistoryAccess}
                    liveUnread={threadUnread}
                    renderComposer={composer}
                  />
                ) : selection?.issue ? (
                  <div className="inbox-status" role="alert">
                    {selection.issue === "limited"
                      ? inboxText.limited
                      : selection.retainedAccessRevoked &&
                          selection.issue === "forbidden"
                        ? inboxText.accessRevoked
                        : selection.issue !== "network" &&
                            selection.issue !== "storage"
                          ? inboxText.unavailable
                          : selection.issue === "storage"
                            ? text.storage
                            : text.network}
                    {selectionRow &&
                      (selection.issue === "network" ||
                        selection.issue === "storage") && (
                        <button
                          type="button"
                          onClick={() => void inbox.choose(selectionRow)}
                        >
                          {text.retry}
                        </button>
                      )}
                  </div>
                ) : (
                  <ReadingPaneLoading message={inboxText.opening} />
                ),
              }
            : undefined
        }
        composer={
          !draftVisible && (
            <ConversationRoute
              className="channel-composer"
              hidden={directoryOpen || inbox.visible}
              style={
                returningComposerHeight
                  ? ({
                      "--retained-channel-composer-height": `${returningComposerHeight}px`,
                    } as CSSProperties)
                  : undefined
              }
            >
              <OwnPostDeleteUpdates
                channelId={chosen ?? undefined}
                language={language}
              />
              {composer()}
            </ConversationRoute>
          )
        }
      >
        {inbox.opened && inbox.model && inbox.state && (
          <ConversationRoute hidden={!inbox.visible}>
            <ThreadInboxPane
              compact={compact}
              readCommands={{
                report: (message, options) =>
                  reportFeedback(message, {
                    ...options,
                    route: threadListFeedbackRoute,
                  }),
                account: connection,
                reads: workspace.threadReads,
                teamId: team.id,
                sessionIssue,
              }}
              online={online}
              visible={inbox.visible}
              model={inbox.model}
              state={inbox.state}
              selected={inbox.selectedId}
              selectionOffset={inbox.selection?.selectionOffset}
              threadOpen={Boolean(inbox.selection)}
              choose={(row, offset, onOpen) =>
                inbox.choose(
                  row,
                  compact && !inbox.selectedId ? undefined : offset,
                  onOpen,
                )
              }
              place={inbox.returnPlace}
              finishListReturn={inbox.finishListReturn}
              didRestoreViewport={inbox.didRestoreViewport}
              returnViewport={inbox.returnViewport}
              capture={(place) => {
                inboxList.current = place;
              }}
              locale={language}
              author={author}
              channel={inboxRoomName}
            />
          </ConversationRoute>
        )}
        {draftVisible && (
          <WorkingDraftsPane
            source={workingDraftsView}
            language={language}
            reading={draftSection.place}
            viewport={draftViewport}
            cancelChoice={cancelDraftChoice}
            onNavigate={claimVisibleSource}
            rowTitle={workingDraftTitle}
            open={openWorkingDraft}
          />
        )}
        <ConversationRoute hidden={!directoryOpen}>
          <TeamChannelDirectory
            key={directoryScope}
            ref={directoryReturn}
            visible={directoryOpen}
            account={connection}
            teamId={team.id}
            language={language}
            state={directory.state}
            canBrowse={
              permission("team", "list_team_channels") === "allowed" &&
              permission("team", "join_public_channels") === "allowed"
            }
            creation={{
              account: connection,
              createPublic: createPublic === "allowed",
              createPrivate: createPrivate === "allowed",
              choose: chooseCreated,
            }}
            online={online}
            choose={choose}
            refresh={directory.retry}
            sessionIssue={sessionIssue}
          />
        </ConversationRoute>
        <ConversationRoute
          hidden={directoryOpen || inbox.visible || draftVisible}
        >
          {intentionalList && !inbox.visible && (
            <section className="close-conversation-empty">
              <button
                type="button"
                className="workspace-quick-trigger"
                aria-haspopup="dialog"
                onClick={(event) => quickSwitch.show(event.currentTarget)}
              >
                {closeText.find}
              </button>
            </section>
          )}
          {timeline.status === "positionLost" && (
            <Notice
              message={text.positionLost}
              label={text.latest}
              retry={timeline.showLatest}
            />
          )}
          {timeline.status === "positionLost" && chosen && !historyDenied && (
            <PrivateMessagesWithoutHistory
              key={chosen}
              channelId={chosen}
              locale={language}
            />
          )}
          {channelVisit.retry &&
            notice(text.visitFailed, channelVisit.retry, true)}
          {(channelVisit.manual?.status === "unknown" ||
            channelVisit.manual?.status === "checking") && (
            <p role="status">
              {text.unreadUnknown}{" "}
              <button
                type="button"
                disabled={!online || channelVisit.manual.status === "checking"}
                onClick={() => {
                  void channelVisit
                    .checkUnread(settings?.collapsedThreads ?? false)
                    .catch(() =>
                      reportFeedback(text.unreadUnknown, { tone: "error" }),
                    );
                }}
              >
                {text.checkUnread}
              </button>
            </p>
          )}
          {historyIssue &&
            notice(
              historyIssue,
              timeline.canRetry
                ? () => {
                    timeline.retry();
                    retryEvents?.();
                  }
                : undefined,
              true,
            )}
          {chosen && settings && showTimeline && (
            <ConversationTimeline
              initialUnreadId={timeline.initialUnreadId}
              manualUnreadId={
                channelVisit.manual?.checkedAt === undefined
                  ? channelVisit.manual?.postId
                  : firstChannelUnread(
                      timeline.page,
                      channelVisit.manual.checkedAt === null
                        ? null
                        : {
                            userId,
                            lastViewedAt: channelVisit.manual.checkedAt,
                          },
                    )
              }
              visible={channelActive}
              viewport={timeline.viewport}
              unread={channelUnread}
              onOpenUnread={timeline.loadUnread}
              onLoadLatest={timeline.loadLatest}
              onLatestError={(message) =>
                reportFeedback(message, {
                  tone: "error",
                  route: presentationScope,
                })
              }
              savedNewer={timeline.savedNewer}
              savedNewerEdge={timeline.savedNewerEdge}
              channelId={chosen}
              connection={connection}
              latest={timeline.latest}
              userId={userId}
              sessionIssue={sessionIssue}
              page={timeline.page}
              restoredPosition={
                restoration?.place && timeline.page
                  ? {
                      requestId: restoration.request.requestId,
                      place: restoration.place,
                    }
                  : undefined
              }
              inaccessibleBefore={timeline.firstInaccessiblePostTime}
              waitingMessage={
                !timeline.page &&
                (timeline.status === "loading" ||
                  timeline.status === "refreshing")
                  ? text.loadingHistory
                  : undefined
              }
              offline={!online}
              locale={language}
              author={author}
              edgeReads={timeline.edges}
              onPrepareEdge={timeline.prepareEdge}
              onReadEdge={timeline.loadEdge}
              address={
                !linkPlacement &&
                timeline.focus &&
                timeline.focus.detachedRootAt === undefined
                  ? {
                      ...timeline.focus,
                      threadContext: Boolean(timeline.focus.focusedReply),
                    }
                  : undefined
              }
              onOpenThread={(post) => {
                inbox.cancelPreparation();
                if (activeThread?.id === post.id) return;
                const show = (opening?: ThreadOpeningResult) => {
                  channelLink?.stop("paused");
                  position?.system?.showPendingActions();
                  publishedReading?.interrupt();
                  setClosedRequest(position?.request.requestId ?? null);
                  collections.close(false);
                  setInfoChannel(null);
                  setThread({ post, opening });
                };
                if (
                  !post.rootId &&
                  (activeThread ||
                    inbox.model?.currentMembership(post.id)?.unreadReplies)
                ) {
                  void inbox.prepareChannelThread(post, show);
                } else show();
              }}
              openThreadPostId={activeThread?.id}
              collapsedThreads={settings.collapsedThreads}
            />
          )}
        </ConversationRoute>
      </ChannelsFrame>
      {online && bulkPrompt?.scope === bulk.scope && (
        <BulkReadConfirmation
          language={language}
          opener={bulkPrompt.opener}
          title={bulkPrompt.title}
          description={bulkPrompt.description}
          cancel={() => setBulkPrompt(null)}
          confirm={() => {
            setBulkPrompt(null);
            bulkPrompt.send();
          }}
        />
      )}
      {quickSwitch.dialog}
      {activeRecipient && settings && (
        <StartConversationDialog
          key={activeRecipient.group?.scope ?? "new"}
          account={connection}
          origin={
            activeRecipient.group && {
              id: activeRecipient.group.channelId,
              read: connection.readPrivateConversationRoster,
            }
          }
          teamId={team.id}
          userId={userId}
          language={language}
          format={settings.nameFormat}
          online={online}
          directory={directory.state}
          refresh={directory.retry}
          sessionIssue={sessionIssue}
          dismiss={() => {
            setRecipientDialog(null);
            activeRecipient.opener.focus({ preventScroll: true });
          }}
          choose={(room) => {
            setRecipientDialog(null);
            chooseKnownConversation(room.id, activeRecipient.opener, room);
          }}
        />
      )}
      {search.dialog}
      {ownedArchive && (
        <ArchiveTeamChannelDialog
          account={connection}
          teamId={team.id}
          language={language}
          channel={ownedArchive.channel}
          action={ownedArchive.action}
          archiveVisible={archivePolicy}
          allowed={archiveAllowed}
          state={directory.state}
          online={online}
          refresh={directory.retry}
          dismiss={closeChannelArchive}
          sessionIssue={sessionIssue}
        />
      )}
      {editingChannel && (
        <EditTeamChannelDialog
          account={connection}
          teamId={team.id}
          channel={editingChannel}
          state={directory.state}
          language={language}
          online={online}
          refresh={directory.retry}
          dismiss={closePropertyEditor}
          sessionIssue={sessionIssue}
        />
      )}
      {notification && notification.room === chosen && notificationKind && (
        <ChannelNotificationsDialog
          account={connection}
          channelId={notification.room}
          kind={notificationKind}
          name={channelTitle}
          language={language}
          online={online}
          collapsed={settings?.collapsedThreads === true}
          saved={() => {
            setNotificationRevision((revision) => revision + 1);
            directory.retry();
          }}
          sessionIssue={sessionIssue}
          fromInfo={notification.source === "info"}
          back={() => closeNotification(true)}
          dismiss={() => closeNotification(false)}
        />
      )}
      {settingsOpen && (
        <Suspense fallback={null}>
          <WorkspaceSettings
            key={connection.rid}
            compact={compact}
            returnFocus={settingsOpen.returnFocus}
            server={policy.server.value}
            saveDrafts={saveUpdateDrafts}
            sidebar={sidebarContext}
            preferenceContext={{
              connection,
              sessionIssue: workspace.sessionIssue,
              online: online && !directoryDenied,
              actions: sidebarActions,
            }}
            workspace={workspace}
            cachedTimezone={cachedTimezone}
            preferences={settings}
            language={language}
            close={() => setSettingsOpen(null)}
            opener={settingsButton}
          />
        </Suspense>
      )}
      {accountOverlay?.kind === "menu" && (
        <SidebarActionMenu
          id="workspace-team-menu"
          focus={accountOverlay.focusTeamChoice ? "teams" : undefined}
          title={teamName}
          subtitle={serverAddress}
          icon="teams"
          mark={<TeamSidebarIcon name={teamName} source={teamIcon} />}
          anchor={() => accountOverlay.opener}
          compact={compact}
          language={language}
          dismiss={() => setAccountOverlay(null)}
        >
          <SidebarMenuItem
            icon="compass"
            label={text.channelDirectory}
            onClick={(keyboard) => {
              setAccountOverlay(null);
              showDirectory(keyboard ? "previous" : null);
            }}
          />
          {!directoryDenied && (
            <SidebarMenuItem
              icon="teams"
              label={teamMembersCopy[language].title}
              onClick={() =>
                setAccountOverlay({ ...accountOverlay, kind: "team-members" })
              }
            />
          )}
          {canEditTeamProfile && (
            <SidebarMenuItem
              icon={<AppearanceMark name="settings" />}
              label={teamProfileDialogCopy[language].title}
              onClick={() =>
                setAccountOverlay({ ...accountOverlay, kind: "team-profile" })
              }
            />
          )}
          {(canInvite || canAddTeamMember || canInviteGuests) && (
            <SidebarMenuItem
              icon="send"
              label={teamInviteCopy[language].title}
              onClick={() =>
                setAccountOverlay(
                  canAddTeamMember ||
                    canInviteGuests ||
                    guestInvitePolicyUnconfirmed
                    ? {
                        kind: "team-invite-people",
                        opener: accountOverlay.opener,
                        showLink: canInvite,
                        showMembers: canInvite || canAddTeamMember,
                      }
                    : { kind: "team-invite", opener: accountOverlay.opener },
                )
              }
            />
          )}
          {!directoryDenied &&
            (createPublic === "allowed" || createPrivate === "allowed") && (
              <SidebarMenuItem
                icon="plus"
                label={createTeamChannelCopy[language].create}
                onClick={() =>
                  setAccountOverlay({ ...accountOverlay, kind: "create" })
                }
              />
            )}
          <SidebarMenuItem
            icon="chat"
            label={text.directMessage}
            onClick={() => {
              setAccountOverlay(null);
              setRecipientDialog({ opener: accountOverlay.opener });
            }}
          />
          <SidebarMenuItem
            icon="teams"
            option="teams"
            label={teamChoiceText[language].title}
            onClick={() =>
              setAccountOverlay({
                kind: "team-from-menu",
                opener: accountOverlay.opener,
              })
            }
          />
        </SidebarActionMenu>
      )}
      {accountOverlay?.kind === "team-members" && (
        <TeamMembersDialog
          key={team.id}
          account={connection}
          management={{
            account: connection,
            viewer: userId,
            roles: permission("team", "manage_team_roles") === "allowed",
            removal: permission("team", "remove_user_from_team") === "allowed",
            groupConstrained: team.groupConstrained,
            checks: teamMemberChecksFor(connection.lifetime, team.id),
          }}
          teamId={team.id}
          name={teamName}
          nameFormat={settings?.nameFormat ?? "username"}
          language={language}
          compact={compact || isMobile}
          online={online && !directoryDenied}
          opener={accountOverlay.opener}
          close={() => setAccountOverlay(null)}
          chooseConversation={(room, origin) =>
            chooseKnownConversation(room.id, origin, room, true)
          }
          sessionIssue={sessionIssue}
        />
      )}
      {accountOverlay?.kind === "team-profile" && (
        <TeamProfileDialog
          key={`${connection.rid}:${team.id}`}
          account={connection}
          teamId={team.id}
          menuName={teamName}
          allowed={canEditTeamProfile}
          compact={compact || isMobile}
          language={language}
          online={online}
          icon={{
            account: connection,
            name: teamName,
            version: team.lastTeamIconUpdate,
            revision: workspace.teamChoice.iconRevision,
            verifications: teamVerifications.icons,
          }}
          inviteRotation={
            canInvite && !team.groupConstrained
              ? {
                  account: connection,
                  verifications: teamVerifications.invitationLinks,
                  invalidatedLinks:
                    teamVerifications.invalidatedInvitationLinks,
                }
              : undefined
          }
          access={
            canInvite
              ? {
                  account: connection,
                  verifications: teamVerifications.access,
                  invalidatedLinks:
                    teamVerifications.invalidatedInvitationLinks,
                }
              : undefined
          }
          opener={accountOverlay.opener}
          refresh={workspace.teamChoice.refresh}
          close={() => setAccountOverlay(null)}
          sessionIssue={sessionIssue}
        />
      )}
      {accountOverlay?.kind === "team-invite" && (
        <TeamInviteLinkDialog
          account={connection}
          teamId={team.id}
          name={teamName}
          language={language}
          allowed={canInvite}
          online={online}
          accessClosure={accessClosure}
          invalidatedUrls={invalidatedInvitationUrls}
          unverifiedUrl={unverifiedInvitationUrl}
          opener={accountOverlay.opener}
          close={() => setAccountOverlay(null)}
          sessionIssue={sessionIssue}
        />
      )}
      {accountOverlay?.kind === "team-invite-people" && (
        <TeamInvitePeopleDialog
          key={`${connection.rid}:${team.id}`}
          account={connection}
          teamId={team.id}
          name={teamName}
          nameFormat={settings?.nameFormat ?? "username"}
          language={language}
          allowed={canAddTeamMember}
          showLink={accountOverlay.showLink}
          linkAllowed={canInvite}
          accessClosure={accessClosure}
          invalidatedUrls={invalidatedInvitationUrls}
          unverifiedUrl={unverifiedInvitationUrl}
          emailAllowed={canInviteByEmail}
          confirmedEmailPolicy={policy.confirmedServerPolicy}
          showMembers={accountOverlay.showMembers}
          guest={{
            allowed: canInviteGuests,
            channels: canInviteGuests
              ? (stored?.data.channels
                  .filter(
                    (room) =>
                      room.deleteAt === 0 &&
                      (room.kind === "O" || room.kind === "P") &&
                      permission(
                        room,
                        room.kind === "P"
                          ? "manage_private_channel_members"
                          : "manage_public_channel_members",
                      ) === "allowed",
                  )
                  .sort((a, b) =>
                    a.displayName.localeCompare(b.displayName, language),
                  ) ?? [])
              : [],
            currentChannel: chosen,
            publicSearchAllowed:
              permission("team", "manage_public_channel_members") === "allowed",
            status,
            retry: storedDirectory.retry,
          }}
          online={online}
          opener={accountOverlay.opener}
          close={() => setAccountOverlay(null)}
          report={(message, confirmed) =>
            reportFeedback(message, {
              tone: confirmed ? "success" : "info",
              scope: "account",
            })
          }
          sessionIssue={sessionIssue}
        />
      )}
      {accountOverlay?.kind === "create" && (
        <CreateTeamChannelDialog
          account={connection}
          teamId={team.id}
          language={language}
          online={online}
          createPublic={!directoryDenied && createPublic === "allowed"}
          createPrivate={!directoryDenied && createPrivate === "allowed"}
          state={directory.state}
          refresh={directory.retry}
          sessionIssue={sessionIssue}
          choose={(id) => {
            setAccountOverlay(null);
            chooseCreated(id);
          }}
          dismiss={(reason) => {
            setAccountOverlay(null);
            if (reason === "cancel") {
              accountOverlayReturn.current = accountOverlay.opener;
            } else {
              showDirectory("filter");
              if (reason === "revoked")
                reportFeedback(createTeamChannelCopy[language].revoked, {
                  tone: "error",
                });
            }
          }}
        />
      )}
      {(accountOverlay?.kind === "team" ||
        accountOverlay?.kind === "team-from-menu") && (
        <TeamSwitchDialog
          workspace={workspace}
          language={language}
          address={serverAddress}
          accountName={accountName}
          onBack={
            accountOverlay.kind === "team-from-menu"
              ? () =>
                  setAccountOverlay({
                    kind: "menu",
                    opener: accountOverlay.opener,
                    focusTeamChoice: true,
                  })
              : undefined
          }
          onClose={closeTeamChoice}
        />
      )}
      <span
        className="workspace-announcement"
        aria-live="polite"
        aria-atomic="true"
      >
        {presenceAnnouncement && presenceAnnouncement.rid === connection.rid
          ? presenceAnnouncement.value
          : undefined}
      </span>
      {leaveCommand.dialog}
      <WorkspaceFeedback
        notice={feedback}
        announcement={feedbackAnnouncement}
      />
      {resultRevocation && (
        <FeedbackNotice role="status">
          {resultRevocation.team
            ? searchCopy[language].revokedOrigin(resultRevocation.team)
            : resultRevocation.row
              ? searchCopy[language].rowUnavailable
              : searchCopy[language].returnUnavailable}
        </FeedbackNotice>
      )}
      {closePrompt && channel && (
        <CloseConversationPrompt
          language={language}
          unread={Boolean(
            sections
              .flatMap(({ rows }) => rows)
              .find(({ id }) => id === channel.id)?.unread,
          )}
          dismiss={() => {
            setConfirmClose(null);
            quickMenuReturn.current?.focus({ preventScroll: true });
          }}
          cancel={() => {
            setConfirmClose(null);
            closePrompt.back();
          }}
          submit={() => {
            setConfirmClose(null);
            quickMenuReturn.current?.focus({ preventScroll: true });
            closing
              .action(channel.id, channel.kind, channel.deleteAt > 0)
              ?.activate();
          }}
        />
      )}
      {editUnavailable && (
        <FeedbackNotice role="status">
          {editTeamChannelCopy[language].unavailable}
        </FeedbackNotice>
      )}
      {archiveNotice && (
        <FeedbackNotice role="status">{archiveNotice}</FeedbackNotice>
      )}
      {(savedSource || savedRevoked) && (
        <div role="status">
          {savedReminder && savedReminder.source === savedSource && (
            <FeedbackNotice key={savedReminder.sequence}>
              {collectionLabels.savedIn(savedReminder.source.teamName)}
            </FeedbackNotice>
          )}
          {revocationActive && (
            <FeedbackNotice>
              {collectionLabels.revokedSource(savedRevoked.name)}
            </FeedbackNotice>
          )}
        </div>
      )}
    </div>
  );
  const view = (
    <ProfileAvatars account={connection} online={online}>
      <ProfileCardSettings
        value={{ workspace, readerZone: timeZone, statusProfiles }}
      >
        <PublishedMentionProfiles value={mentionProfiles}>
          <PublishedLinkNavigation.Provider value={linkNavigation}>
            <PublishedEmojiAccount value={connection}>
              <AttachmentWindow value={attachments}>
                <PublishedReaderWindow value={reader.value}>
                  <SearchPostHighlight value={searchHighlight}>
                    <ComposerEmojiModal value={setComposerEmoji}>
                      <DisplayPreferences value={displayPreferences}>
                        <MarkdownMath value={policy.server.value?.latex}>
                          <OwnPublishedPost value={ownPublished}>
                            <PublishedReactions value={publishedReactions}>
                              <MediaDownloads
                                value={
                                  !isAndroid ||
                                  (online &&
                                    policy.server.value?.mobileFileDownload ===
                                      true)
                                }
                              >
                                <MediaPreferences value={mediaPreferences}>
                                  <PermalinkAccount value={permalinkAccount}>
                                    <CardImageConnection value={cardImages}>
                                      <PostActionScope
                                        value={{
                                          ...actions,
                                          cardCommands,
                                          cardDirectory: {
                                            account: connection,
                                            teamId: team.id,
                                            format:
                                              settings?.nameFormat ??
                                              "username",
                                            sessionIssue,
                                          },
                                          setCardPickerOpen,
                                          quoteDrafts: {
                                            channel: channelQuote,
                                            thread: threadQuote,
                                          },
                                        }}
                                      >
                                        <HideGuestTags
                                          value={
                                            policy.server.value
                                              ?.hideGuestTags === true
                                          }
                                        >
                                          {content}
                                        </HideGuestTags>
                                      </PostActionScope>
                                    </CardImageConnection>
                                  </PermalinkAccount>
                                </MediaPreferences>
                              </MediaDownloads>
                              <div role="status">
                                {publishedReactions.notice && (
                                  <FeedbackNotice
                                    key={publishedReactions.notice.sequence}
                                  >
                                    {publishedReactions.notice.text}
                                  </FeedbackNotice>
                                )}
                              </div>
                            </PublishedReactions>
                            <OwnPostDialogs
                              language={language}
                              connection={connection}
                              hasDraftFiles={(post) =>
                                composerFiles?.hasDraftFiles({
                                  channelId: post.channelId,
                                  rootId: post.id,
                                }) ?? false
                              }
                            />
                            <span className="draft-announcement" role="status">
                              {ownNotice}
                            </span>
                          </OwnPublishedPost>
                          <PublishedTableScreen reader={reader} />
                        </MarkdownMath>
                      </DisplayPreferences>
                    </ComposerEmojiModal>
                  </SearchPostHighlight>
                  {composerFiles && (
                    <span className="draft-announcement" role="status">
                      {fileAnnouncement}
                    </span>
                  )}
                  <PublishedCodeReader reader={reader} />
                </PublishedReaderWindow>
              </AttachmentWindow>
            </PublishedEmojiAccount>
          </PublishedLinkNavigation.Provider>
        </PublishedMentionProfiles>
      </ProfileCardSettings>
    </ProfileAvatars>
  );
  return (
    <HashtagSearch
      value={{
        minimumLength: policy.server.value?.minimumHashtagLength,
        open: search.fromHashtag,
      }}
    >
      <WorkspaceStatus
        access={desktopServers}
        current={serverUrl}
        settings={openSettingsFromFocus}
        language={language}
        saveDrafts={saveUpdateDrafts}
      />
      {view}
    </HashtagSearch>
  );
}
