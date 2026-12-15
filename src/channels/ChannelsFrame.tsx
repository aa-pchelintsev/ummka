import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import smallMark from "../../src-tauri/icons/symbols/ummka-small.svg?no-inline";
import {
  animateAndroidScreen,
  visibleAndroidPane,
} from "../appearance/android-screen-motion.ts";
import {
  isAndroid,
  isMobile,
  targetPlatform,
  usesMacOSOverlay,
} from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { hasOpenScreenDialog, watchDialogs } from "../controls/open-dialog.ts";
import { useDeviceSpelling } from "../device/spelling";
import compactLockup from "../entry/brand/lockup-small.svg?no-inline";
import type { EntryLanguage } from "../entry/language.ts";
import type { SaveUpdateDrafts } from "../updates/AppUpdates";
import { UpdateNotice, useUpdateInteractionLock } from "../updates/AppUpdates";
import { CustomStatusMark, useCustomUserStatus } from "./CustomUserStatus.tsx";
import { PaneActionIcon } from "./PaneActionIcon.tsx";
import { PanelState } from "./PanelState.tsx";
import {
  PaneExpansion,
  PaneResizer,
  PaneSizeToggle,
  PaneWidthNotice,
} from "./PaneWidthControls.tsx";
import { AvatarPortrait, ProfileAvatar } from "./ProfileAvatar.tsx";
import { PublishedMentionProfiles } from "./PublishedMention.tsx";
import type { ProfileAvatarIdentity } from "./profile-avatar-store.ts";
import { SearchDrawerLayer } from "./SearchDrawerLayer.tsx";
import { fullScreenSearch, watchSearchLayout } from "./search-layout.ts";
import { type TeamIconSource, TeamSidebarIcon } from "./TeamSidebarIcon.tsx";
import { useDesktopWindowChrome } from "./use-desktop-window-chrome.ts";
import {
  type OwnPresence,
  type OwnPresenceSource,
  useOwnPresence,
} from "./use-own-presence.ts";
import { usePaneWidths } from "./use-pane-widths.ts";
import { AvatarPresenceScope } from "./use-visible-avatar-presence.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./frame.css";
import "./message-metadata-link.css";

export const ConversationPaneVisible = createContext(true);
const uncoveredReadingAreas: readonly HTMLElement[] = [];

type FrameLabels = {
  navigation: string;
  chooseTeam: string;
  account: string;
  closeThread: string;
};

type FrameProps = {
  compact?: boolean;
  onConversationVisibilityChange?: (visible: boolean) => void;
  saveDrafts?: SaveUpdateDrafts;
  labels: FrameLabels;
  teamName: string;
  teamIcon?: TeamIconSource;
  accountName: string;
  accountProfile?: ProfileAvatarIdentity;
  accountDescription?: string;
  accountPresence?: OwnPresenceSource;
  accountMenu?: (status: OwnPresence | undefined) => ReactNode;
  accountRef?: RefObject<HTMLButtonElement | null>;
  bearRef?: RefObject<HTMLButtonElement | null>;
  channel: { id: string; title: string } | null;
  workspaceSection?: boolean;
  emptyTitle: string;
  page: "navigation" | "conversation";
  onNavigation: (opener: HTMLButtonElement) => void;
  drawerOpen?: boolean;
  routePending?: boolean;
  onSourceRouteChange?: () => void;
  channelSwitchRequest?: number;
  addressRequestId?: number;
  addressFromDialog?: boolean;
  returningToAddress?: boolean;
  panelRoute?: string | number;
  returningToPanel?: boolean;
  conversationBack?: { destinationId: string; label: string; run: () => void };
  dismissNavigation?: { label: string; run: () => void };
  onTeam: (opener: HTMLButtonElement) => void;
  onAccount: () => void;
  navigationHeader?: ReactNode;
  navigation: ReactNode;
  children: ReactNode;
  searchTrigger?: ReactNode;
  toolbar?: ReactNode;
  channelHeading?: (
    id: string,
    ref: RefObject<HTMLHeadingElement | null>,
  ) => ReactNode;
  searchDrawer?: {
    queryKey: string | undefined;
    content: ReactNode;
    collapse: () => void;
  };
  sidePanel?: ReactNode;
  standalonePanel?: boolean;
  language?: EntryLanguage;
  sidePanelHidden?: boolean;
  informationButton?: ReactNode;
  conversationNotice?: ReactNode;
  resultReturn?: ReactNode;
  threadReturn?: (single: boolean) => ReactNode;
  composer?: ReactNode;
  draftRef?: RefObject<HTMLElement | null>;
  focusConversation?: () => boolean;
  focusChannelChange?: boolean;
  focusChannelHeading?: boolean;
  inboxPlaceholder?: { title: string; message: string };
  conversationFocus?: number;
  thread?: {
    id: string;
    title: string;
    subtitle?: string;
    status?: string;
    openChannel?: (origin: HTMLButtonElement) => void;
    unavailable?: boolean;
    controlsRef?: (node: HTMLDivElement | null) => void;
    retainOpener?: boolean;
    back?: { label: string; run: () => void };
    content: ReactNode;
    replyRef?: RefObject<HTMLElement | null>;
    close: () => void;
  };
};

export function ThreadMark() {
  return (
    <svg
      width="21"
      height="21"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 14l-3 -3h-7a1 1 0 0 1 -1 -1v-6a1 1 0 0 1 1 -1h9a1 1 0 0 1 1 1v10 M14 15v2a1 1 0 0 1 -1 1h-7l-3 3v-10a1 1 0 0 1 1 -1h2" />
    </svg>
  );
}

export function Chevron({ direction }: { direction: "back" | "down" }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={direction === "back" ? "m14 5-7 7 7 7" : "m6 9 6 6 6-6"} />
    </svg>
  );
}

function ChannelListIcon() {
  return (
    <svg
      aria-hidden="true"
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 6a2 2 0 0 1 2 -2h12a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-12 M9 4v16" />
    </svg>
  );
}

export function ChannelsFrame({
  compact = false,
  onConversationVisibilityChange,
  saveDrafts,
  labels,
  teamName,
  teamIcon,
  accountName,
  accountProfile,
  accountDescription,
  accountPresence,
  accountMenu,
  accountRef,
  bearRef,
  channel,
  workspaceSection,
  emptyTitle,
  page,
  onNavigation,
  drawerOpen,
  routePending,
  onSourceRouteChange,
  channelSwitchRequest,
  addressRequestId,
  addressFromDialog,
  returningToAddress,
  panelRoute,
  returningToPanel,
  conversationBack,
  dismissNavigation,
  onTeam,
  onAccount,
  navigationHeader,
  navigation,
  children,
  searchTrigger,
  toolbar,
  channelHeading,
  sidePanel,
  searchDrawer,
  standalonePanel,
  language = "en",
  sidePanelHidden,
  informationButton,
  conversationNotice,
  resultReturn,
  threadReturn,
  composer,
  draftRef,
  focusConversation,
  focusChannelChange = true,
  focusChannelHeading,
  conversationFocus,
  thread,
  inboxPlaceholder,
}: FrameProps) {
  const presence = useOwnPresence(accountPresence);
  const accountReady = accountName.trim();
  const status = accountReady ? presence : undefined;
  const statusLabel = status && workspaceCopy[language].presence[status];
  const statusDescription = useId();
  const profileDescription = accountDescription ?? labels.account;
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const documentRoot = root.current?.ownerDocument.documentElement;
    documentRoot?.setAttribute("data-channels-workspace", "");
    return () => documentRoot?.removeAttribute("data-channels-workspace");
  }, []);
  const sidebar = useRef<HTMLElement>(null);
  const dismissList = useRef<HTMLButtonElement>(null);
  const team = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const customStatus = useCustomUserStatus(accountProfile, language);
  const hasStatusDescription = Boolean(statusLabel || customStatus);
  const threadHeading = useRef<HTMLHeadingElement>(null);
  const lastConversationControl = useRef<HTMLElement>(null);
  const threadOpener = useRef<HTMLElement>(null);
  const lastFocus = useRef<HTMLElement>(null);
  const interactionLock = useUpdateInteractionLock();
  const screenSearch = useSyncExternalStore(
    watchSearchLayout,
    fullScreenSearch,
  );
  const searchOpen = Boolean(searchDrawer);
  const covered = searchOpen && screenSearch;
  const readingObscured = useSyncExternalStore(
    watchDialogs,
    hasOpenScreenDialog,
  );
  const presenceVisible = !readingObscured && !covered;
  const [searchCoveredAreas, setSearchCoveredAreas] = useState<
    readonly HTMLElement[]
  >(uncoveredReadingAreas);
  const workspaceLock = covered
    ? { ...interactionLock, inert: true, "aria-hidden": true as const }
    : interactionLock;
  const headingId = useId();
  const navigationId = useId();
  const threadId = useId();
  const threadContextId =
    thread?.status || thread?.subtitle ? `${threadId}-context` : undefined;
  const overlay = usesMacOSOverlay;
  const chrome = useDesktopWindowChrome();
  const channelId = channel?.id;
  const openThread = thread?.id;
  const replyRef = thread?.replyRef;
  const retainOpener = thread?.retainOpener;
  const showingPanel = Boolean(sidePanel) && !sidePanelHidden;
  const contentPage = showingPanel
    ? "details"
    : openThread
      ? "thread"
      : "conversation";
  const visiblePage = drawerOpen
    ? "navigation"
    : contentPage === "conversation"
      ? page
      : contentPage;
  const routeId =
    contentPage === "details"
      ? panelRoute
      : contentPage === "thread"
        ? openThread
        : channelId;
  const backDestinationId = conversationBack?.destinationId;
  const sourceRouteChanged = useEffectEvent(() => onSourceRouteChange?.());
  const priorRoute = useRef({
    page: visiblePage,
    contentPage,
    id: routeId,
    backDestinationId,
    addressRequestId,
    channelSwitchRequest,
    channelId,
    drawerOpen,
  });
  useLayoutEffect(() => {
    const old = priorRoute.current;
    // Keep the drawer's original destination until it closes.
    if (old.drawerOpen && drawerOpen) return;
    const enteringAddress =
      addressRequestId !== undefined &&
      addressRequestId !== old.addressRequestId;
    const paneChanged = old.page !== visiblePage || old.id !== routeId;
    // A route chosen in the still-interactive source supersedes any deferred destination.
    if (paneChanged || enteringAddress) sourceRouteChanged();
    if (routePending) return;
    priorRoute.current = {
      page: visiblePage,
      contentPage,
      id: routeId,
      backDestinationId,
      addressRequestId,
      channelSwitchRequest,
      channelId,
      drawerOpen,
    };
    if (
      !isAndroid ||
      searchDrawer ||
      (!paneChanged && !(enteringAddress && addressFromDialog)) ||
      !root.current ||
      root.current.clientWidth > 740
    )
      return;
    const panes = root.current.querySelector(".channels-panes");
    if (!panes) return;
    const openingEditor =
      backDestinationId !== undefined && old.id === backDestinationId;
    const restoringEditorSource =
      old.backDestinationId !== undefined && routeId === old.backDestinationId;
    const channelSwitch =
      !enteringAddress &&
      !openingEditor &&
      !restoringEditorSource &&
      Boolean(channelId) &&
      !workspaceSection &&
      visiblePage === "conversation" &&
      (old.page === "navigation" ||
        old.page === "conversation" ||
        (channelSwitchRequest !== undefined &&
          channelSwitchRequest !== old.channelSwitchRequest)) &&
      old.channelId !== channelId;
    const returning = enteringAddress
      ? returningToAddress
      : old.drawerOpen
        ? old.contentPage === contentPage &&
          old.id === routeId &&
          old.channelId === channelId
        : restoringEditorSource ||
          (visiblePage === "navigation" && !drawerOpen) ||
          (visiblePage === "conversation" && old.page !== "conversation") ||
          (old.page === "details" && visiblePage === "thread") ||
          (visiblePage === "details" && returningToPanel);
    const direction = channelSwitch ? "switch" : returning ? "back" : "forward";
    let cancel: (() => void) | undefined;
    const enterVisiblePane = () => {
      const destination = visibleAndroidPane(panes);
      if (!destination) return false;
      const target = channelSwitch
        ? destination.querySelector<HTMLElement>(".channel-timeline")
        : null;
      cancel = animateAndroidScreen(target ?? destination, direction);
      return true;
    };
    if (enterVisiblePane()) return cancel;
    // The search results pane mounts after its lazy module resolves.
    const mounted = new MutationObserver(() => {
      if (enterVisiblePane()) mounted.disconnect();
    });
    mounted.observe(panes, { childList: true });
    return () => {
      mounted.disconnect();
      cancel?.();
    };
  }, [
    searchDrawer,
    visiblePage,
    contentPage,
    workspaceSection,
    backDestinationId,
    routeId,
    channelId,
    drawerOpen,
    returningToPanel,
    channelSwitchRequest,
    routePending,
    addressRequestId,
    addressFromDialog,
    returningToAddress,
  ]);
  const inboxSplit = !showingPanel && Boolean(inboxPlaceholder);
  const paneMode = inboxSplit
    ? "thread"
    : contentPage === "thread"
      ? "channelThread"
      : showingPanel && !standalonePanel
        ? "right"
        : "closed";
  const panes = usePaneWidths(root, paneMode);
  const geometry = panes.geometry;
  const singleThread = Boolean(geometry?.single);
  const mentions = useContext(PublishedMentionProfiles);
  const conversationVisible =
    !(showingPanel && standalonePanel) &&
    (compact
      ? visiblePage === "conversation"
      : !(singleThread && visiblePage === "thread"));
  useLayoutEffect(() => {
    onConversationVisibilityChange?.(conversationVisible);
  }, [conversationVisible, onConversationVisibilityChange]);
  const returnInThread =
    Boolean(openThread) && (compact || singleThread) && !conversationBack;
  const adjustable =
    paneMode !== "closed" &&
    geometry &&
    !singleThread &&
    (!inboxSplit || geometry.right.min !== geometry.right.max);
  const canTogglePane =
    adjustable &&
    (inboxSplit ||
      panes.expanded ||
      geometry.right.expanded > geometry.right.max);
  const threadBack = singleThread
    ? (thread?.back ?? conversationBack)
    : compact
      ? conversationBack
      : undefined;
  const threadCloseLabel =
    threadBack?.label ??
    (!singleThread
      ? labels.closeThread
      : inboxSplit
        ? workspaceCopy[language].backToThreads
        : workspaceCopy[language].backToChannel);
  const widthStyles =
    geometry &&
    ({
      "--navigation-choice": `${geometry.navigation.width}px`,
      "--right-choice": `${panes.expanded ? geometry.right.expanded : geometry.right.width}px`,
    } as CSSProperties);
  const previous = useRef({
    page,
    channelId,
    openThread,
    conversationFocus,
    showingPanel,
    singleThread,
    returnInThread,
  });
  const unavailableThread = thread?.unavailable;

  useLayoutEffect(() => {
    if (
      unavailableThread &&
      lastFocus.current &&
      !lastFocus.current.isConnected &&
      document.activeElement === document.body
    )
      threadHeading.current?.focus({ preventScroll: true });
  }, [unavailableThread]);

  useLayoutEffect(() => {
    const control = lastFocus.current;
    if (
      !control?.dataset.paneWidthControl ||
      control.isConnected ||
      document.activeElement !== document.body
    )
      return;
    const toNavigation =
      (!geometry && !showingPanel && !openThread && page === "navigation") ||
      (geometry && control.dataset.paneWidthControl === "navigation");
    const target = toNavigation
      ? (sidebar.current?.querySelector<HTMLElement>('[aria-current="page"]') ??
        team.current)
      : (root.current?.querySelector<HTMLElement>(
          ".channels-panes > aside:not([hidden]) :is(.channels-pane-head, .context-panel-header) h2",
        ) ?? heading.current);
    target?.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = {
      page,
      channelId,
      openThread,
      conversationFocus,
      showingPanel,
      singleThread,
      returnInThread,
    };
    // The results heading owns focus when search replaces a collection or channel details.
    if (searchOpen || (showingPanel && !drawerOpen)) return;
    function focusNavigation() {
      const current = sidebar.current?.querySelector<HTMLElement>(
        '[aria-current="page"]',
      );
      (dismissList.current ?? current ?? team.current)?.focus();
    }
    function focusVisiblePane() {
      if (drawerOpen || (!openThread && page === "navigation")) {
        focusNavigation();
        return;
      }
      if (openThread && singleThread && inboxSplit) {
        threadHeading.current?.focus({ preventScroll: true });
        return;
      }
      if (
        openThread &&
        retainOpener &&
        (root.current?.clientWidth ?? 0) > 740 &&
        lastConversationControl.current?.isConnected
      ) {
        lastConversationControl.current.focus({ preventScroll: true });
        return;
      }
      if (!openThread && focusConversation?.()) return;
      const field = openThread
        ? replyRef?.current
        : focusChannelHeading
          ? null
          : draftRef?.current;
      // Compact layouts focus the title so navigating never raises the on-screen keyboard.
      if (field && (root.current?.clientWidth ?? 0) > 740) {
        field.focus();
        if (document.activeElement === field) return;
      }
      (openThread ? threadHeading : heading).current?.focus();
    }
    if (channelId !== old.channelId) {
      lastConversationControl.current = null;
      threadOpener.current = null;
    }
    if (
      openThread &&
      openThread !== old.openThread &&
      (!retainOpener || !old.openThread)
    )
      threadOpener.current = lastConversationControl.current;
    if (
      conversationFocus !== undefined &&
      conversationFocus !== old.conversationFocus
    )
      focusVisiblePane();
    else if (
      openThread !== old.openThread ||
      page !== old.page ||
      (channelId !== old.channelId &&
        (focusChannelChange || document.activeElement === document.body))
    ) {
      const opener = threadOpener.current;
      if (!openThread) threadOpener.current = null;
      if (
        old.openThread &&
        !openThread &&
        page === "conversation" &&
        channelId === old.channelId
      ) {
        // The timeline restores its reading position after fitting the wider pane.
        if (!focusConversation?.()) {
          if (opener?.isConnected) opener.focus({ preventScroll: true });
          if (!opener?.isConnected || document.activeElement !== opener)
            heading.current?.focus();
        }
      } else focusVisiblePane();
    } else if (
      old.showingPanel &&
      document.activeElement === document.body &&
      lastFocus.current &&
      !lastFocus.current.isConnected
    ) {
      // A revoked panel can disappear together with the button that opened it.
      focusVisiblePane();
    }
    const scene = root.current;
    if (!scene) return;
    const focused = lastFocus.current;
    const action = focused?.dataset.resultAction;
    if (
      action &&
      old.returnInThread !== returnInThread &&
      old.openThread === openThread &&
      !focused.isConnected &&
      document.activeElement === document.body
    ) {
      scene
        .querySelector<HTMLButtonElement>(
          `button[data-result-action="${action}"]`,
        )
        ?.focus({ preventScroll: true });
    } else if (
      singleThread &&
      !old.singleThread &&
      openThread &&
      focused &&
      focused.getClientRects().length === 0 &&
      (document.activeElement === document.body ||
        document.activeElement === focused)
    )
      threadHeading.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(() => {
      const el = lastFocus.current;
      if (!el?.isConnected || el.getClientRects().length > 0) return;
      const active = document.activeElement;
      if (active === document.body || scene.contains(active))
        focusVisiblePane();
    });
    observer.observe(scene);
    return () => observer.disconnect();
  }, [
    conversationFocus,
    page,
    channelId,
    openThread,
    draftRef,
    focusConversation,
    drawerOpen,
    focusChannelChange,
    focusChannelHeading,
    replyRef,
    searchOpen,
    showingPanel,
    retainOpener,
    inboxSplit,
    singleThread,
    returnInThread,
  ]);

  // Keep the focused button mounted when it moves between Back and Close.
  const threadClose = thread && (
    <button
      key="thread-close"
      className="channels-icon-action pane-header-action thread-close"
      type="button"
      aria-label={threadCloseLabel}
      onClick={threadBack ? () => threadBack.run() : thread.close}
    >
      <span className="thread-back-icon">
        {singleThread ? (
          <PaneActionIcon name="back" />
        ) : (
          <Chevron direction="back" />
        )}
      </span>
      <PaneActionIcon name="close" className="thread-close-icon" />
    </button>
  );
  const spelling = useDeviceSpelling();
  return (
    <div
      ref={root}
      className="channels-frame"
      spellCheck={isMobile ? undefined : (spelling ?? undefined)}
      data-android={isAndroid || undefined}
      data-mobile={isMobile || undefined}
      style={widthStyles || undefined}
      data-macos-overlay={overlay || undefined}
      data-window-chrome={overlay ? chrome : undefined}
      onFocusCapture={(event) => {
        lastFocus.current = event.target;
      }}
    >
      {panes.storageFailure !== undefined && (
        <PaneWidthNotice key={panes.storageFailure} language={language} />
      )}
      <header
        {...workspaceLock}
        className="channels-bar"
        data-surface="topbar"
        data-tauri-drag-region={overlay || undefined}
      >
        {overlay && (
          <img
            className="channels-fullscreen-brand"
            data-visible={chrome === "fullscreen" || undefined}
            src={compactLockup}
            alt=""
            width="74"
            height="22"
          />
        )}
        <div
          className="channels-bar-brand"
          data-tauri-drag-region={overlay || undefined}
        >
          {targetPlatform === "linux" && (
            <img
              className="channels-linux-lockup"
              src={compactLockup}
              alt=""
              width="74"
              height="22"
            />
          )}
          {isAndroid && (
            <button
              ref={bearRef}
              type="button"
              className="channels-bear-menu"
              aria-label={
                language === "ru" ? "Открыть каналы" : "Open channels"
              }
              aria-controls={navigationId}
              aria-expanded={visiblePage === "navigation"}
              onClick={(event) => {
                if (drawerOpen || visiblePage !== "navigation")
                  onNavigation(event.currentTarget);
              }}
            />
          )}
          {(isMobile || targetPlatform === "linux") && (
            <img
              className="channels-brand-mark"
              src={smallMark}
              alt={isMobile ? "Ummka" : ""}
              width="24"
              height="24"
            />
          )}
        </div>
        {searchTrigger}
        <div className="channels-bar-tools">
          {toolbar}
          <button
            ref={accountRef}
            aria-haspopup={accountRef ? "dialog" : undefined}
            className="channels-account"
            data-custom-status={customStatus ? "" : undefined}
            data-window-focus-target
            data-profile={accountReady ? "ready" : "pending"}
            type="button"
            onClick={onAccount}
            aria-label={labels.account}
            aria-description={
              hasStatusDescription ? undefined : accountDescription
            }
            aria-describedby={
              hasStatusDescription ? statusDescription : undefined
            }
            data-tooltip={[
              profileDescription,
              statusLabel,
              customStatus?.text,
              customStatus?.until,
            ]
              .filter(Boolean)
              .join(" · ")}
          >
            <CustomStatusMark status={customStatus} inControl />
            <AvatarPortrait
              className="channels-account-glyph"
              presence={status}
              aria-hidden="true"
            >
              <ProfileAvatar profile={accountProfile}>
                {Array.from(accountReady)[0]?.toLocaleUpperCase()}
              </ProfileAvatar>
            </AvatarPortrait>
            {hasStatusDescription && (
              <span id={statusDescription} hidden>
                {[accountDescription, statusLabel, customStatus?.description]
                  .filter(Boolean)
                  .join(". ")}
              </span>
            )}
          </button>
        </div>
      </header>
      <UpdateNotice
        searchLayout={
          searchDrawer && !interactionLock.inert
            ? screenSearch
              ? "screen"
              : "anchored"
            : undefined
        }
        saveDrafts={saveDrafts}
        anchor={
          compact || isAndroid
            ? {
                navigation: ".channels-sidebar > .channels-pane-body",
                conversation:
                  ".channels-conversation > .channels-conversation-body",
                thread: ".channels-thread:not([hidden]) > .channels-pane-body",
                details:
                  ".channels-panes > aside:not([hidden]) [data-update-content]",
              }[visiblePage]
            : undefined
        }
      />
      <div
        {...workspaceLock}
        className="channels-panes"
        data-page={visiblePage}
        data-android-route={
          isAndroid
            ? JSON.stringify(
                searchDrawer
                  ? ["search", searchDrawer.queryKey]
                  : [routePending ? "pending" : visiblePage, routeId],
              )
            : undefined
        }
        data-drawer-open={drawerOpen || undefined}
        data-thread-single={
          singleThread ? (inboxSplit ? "inbox" : "channel") : undefined
        }
      >
        <nav
          ref={sidebar}
          id={navigationId}
          className="channels-sidebar"
          data-surface="navigation"
          aria-label={labels.navigation}
        >
          <button
            ref={team}
            className="channels-team"
            type="button"
            onKeyDown={(event) => guardButtonActivation(event)}
            onClick={(event) => onTeam(event.currentTarget)}
            aria-label={`${labels.chooseTeam}, ${teamName}`}
            aria-haspopup="dialog"
            data-tooltip={teamName}
          >
            <TeamSidebarIcon name={teamName} source={teamIcon} />
            <span className="channels-team__name">{teamName}</span>
            <Chevron direction="down" />
          </button>
          {dismissNavigation && (
            <button
              ref={dismissList}
              type="button"
              className="channels-icon-action close-conversation-dismiss-list"
              aria-label={dismissNavigation.label}
              onClick={dismissNavigation.run}
            >
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                aria-hidden="true"
              >
                <path d="m3 3 10 10M13 3 3 13" />
              </svg>
            </button>
          )}
          {navigationHeader}
          <div className="channels-pane-body">
            <AvatarPresenceScope
              value={
                presenceVisible && (!compact || visiblePage === "navigation")
                  ? uncoveredReadingAreas
                  : false
              }
            >
              {navigation}
            </AvatarPresenceScope>
          </div>
        </nav>
        {geometry && (
          <PaneResizer
            pane="navigation"
            range={geometry.navigation}
            language={language}
            preview={panes.setPreview}
            save={panes.save}
          />
        )}
        <PublishedMentionProfiles value={conversationVisible ? mentions : null}>
          <main
            className="channels-conversation"
            data-surface="message"
            aria-labelledby={headingId}
            onFocusCapture={(event) => {
              if (event.currentTarget.contains(event.target))
                lastConversationControl.current = event.target;
            }}
            onClickCapture={(event) => {
              if (event.target instanceof Element) {
                const control = event.target.closest<HTMLElement>(
                  "button, a[href], [tabindex]",
                );
                // A dialog portaled from the feed bubbles here in React.
                if (control && event.currentTarget.contains(control))
                  lastConversationControl.current = control;
              }
            }}
          >
            <header className="channels-pane-head">
              <button
                type="button"
                className="channels-mobile-back channels-icon-action"
                aria-label={conversationBack?.label ?? labels.navigation}
                onClick={(event) =>
                  conversationBack
                    ? conversationBack.run()
                    : onNavigation(event.currentTarget)
                }
              >
                {conversationBack ? (
                  <Chevron direction="back" />
                ) : (
                  <ChannelListIcon />
                )}
              </button>
              {channelHeading ? (
                channelHeading(headingId, heading)
              ) : (
                <h1 id={headingId} ref={heading} tabIndex={-1}>
                  {channel?.title ?? emptyTitle}
                </h1>
              )}
              {informationButton && (
                <div className="pane-header-actions">{informationButton}</div>
              )}
            </header>
            {conversationNotice}
            {!returnInThread && resultReturn}
            <div className="channels-conversation-body">
              <ConversationPaneVisible value={conversationVisible}>
                <AvatarPresenceScope
                  value={
                    presenceVisible && conversationVisible
                      ? searchCoveredAreas
                      : false
                  }
                >
                  {children}
                </AvatarPresenceScope>
              </ConversationPaneVisible>
            </div>
            {composer}
          </main>
        </PublishedMentionProfiles>
        {adjustable &&
          !panes.expanded &&
          geometry.right.min !== geometry.right.max && (
            <PaneResizer
              key={panes.panelKey}
              pane={panes.panelKey}
              range={geometry.right}
              language={language}
              preview={panes.setPreview}
              save={panes.save}
            />
          )}
        <PaneExpansion.Provider
          value={
            canTogglePane
              ? {
                  language,
                  expanded: panes.expanded,
                  toggle: panes.toggleExpanded,
                }
              : null
          }
        >
          <PublishedMentionProfiles
            value={
              !sidePanelHidden && (!compact || visiblePage === "details")
                ? mentions
                : null
            }
          >
            <AvatarPresenceScope
              value={
                presenceVisible &&
                !sidePanelHidden &&
                (!compact || visiblePage === "details")
                  ? searchCoveredAreas
                  : false
              }
            >
              {sidePanel}
            </AvatarPresenceScope>
          </PublishedMentionProfiles>
          {inboxPlaceholder && !showingPanel && !thread && (
            <aside
              className="channels-thread inbox-placeholder"
              aria-labelledby={threadId}
            >
              <header className="channels-pane-head">
                <ThreadMark />
                <h2 id={threadId}>{inboxPlaceholder.title}</h2>
              </header>
              <PanelState variant="empty" message={inboxPlaceholder.message} />
            </aside>
          )}
          {!showingPanel && thread && (
            <aside className="channels-thread" aria-labelledby={threadId}>
              <header className="channels-pane-head channels-thread-head">
                {singleThread && threadClose}
                <div className="thread-heading">
                  <div className="thread-heading-title">
                    {!singleThread && <ThreadMark />}
                    <h2
                      id={threadId}
                      ref={threadHeading}
                      tabIndex={-1}
                      aria-describedby={threadContextId}
                    >
                      {thread.title}
                    </h2>
                  </div>
                  {threadContextId && (
                    <p
                      id={threadContextId}
                      className="thread-heading-context"
                      data-status={thread.status ? true : undefined}
                    >
                      {thread.status ? (
                        <bdi>{thread.status}</bdi>
                      ) : thread.openChannel ? (
                        <button
                          className="message-metadata-link"
                          type="button"
                          data-tooltip={thread.subtitle}
                          data-tooltip-overflow=""
                          onClick={(event) =>
                            thread.openChannel?.(event.currentTarget)
                          }
                        >
                          <bdi>{thread.subtitle}</bdi>
                        </button>
                      ) : (
                        <bdi>{thread.subtitle}</bdi>
                      )}
                    </p>
                  )}
                </div>
                {thread.controlsRef && (
                  <div
                    className="thread-follow-slot"
                    ref={thread.controlsRef}
                  />
                )}
                <PaneSizeToggle />
                {!singleThread && threadClose}
              </header>
              {threadReturn
                ? threadReturn(returnInThread)
                : returnInThread && resultReturn}
              <div className="channels-pane-body">
                <PublishedMentionProfiles
                  value={!compact || visiblePage === "thread" ? mentions : null}
                >
                  <AvatarPresenceScope
                    value={
                      presenceVisible && (!compact || visiblePage === "thread")
                        ? searchCoveredAreas
                        : false
                    }
                  >
                    {thread.content}
                  </AvatarPresenceScope>
                </PublishedMentionProfiles>
              </div>
            </aside>
          )}
        </PaneExpansion.Provider>
      </div>
      {searchDrawer && (
        <SearchDrawerLayer
          screen={screenSearch}
          interactionLock={interactionLock}
          onCovered={setSearchCoveredAreas}
          surface={
            showingPanel && standalonePanel
              ? "details"
              : !showingPanel &&
                  (thread || (singleThread && !conversationVisible))
                ? "thread"
                : "conversation"
          }
          collapse={searchDrawer.collapse}
        >
          <PublishedMentionProfiles value={mentions}>
            <AvatarPresenceScope
              value={readingObscured ? false : uncoveredReadingAreas}
            >
              {searchDrawer.content}
            </AvatarPresenceScope>
          </PublishedMentionProfiles>
        </SearchDrawerLayer>
      )}
      {accountMenu?.(status)}
    </div>
  );
}
