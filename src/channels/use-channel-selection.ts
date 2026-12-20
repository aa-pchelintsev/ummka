import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { isAndroid } from "../build-platform.ts";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";

// Keep the visible page and its opener while a retained channel awaits SQLite.
type ContentPage = "navigation" | "conversation";
type MobilePage =
  | ContentPage
  | { opener: HTMLButtonElement; covering: ContentPage };
type PageSelection =
  | MobilePage
  | { from: MobilePage; choice?: { editKey?: number; requestId: number } };

export function useChannelSelection(
  workspace: TeamWorkspace,
  compact: boolean,
  readSource: () => {
    channelId: string | null;
    editKey?: number;
    retry: () => void;
  },
) {
  const { connection, team } = workspace;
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
  const restoreDrawerFocus = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    const opener = restoreDrawerFocus.current;
    restoreDrawerFocus.current = null;
    if (!drawerOpener && opener?.isConnected)
      opener.focus({ preventScroll: true });
  }, [drawerOpener]);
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
  const [choiceFailed, setChoiceFailed] = useState<{
    exclude?: string;
  } | null>(null);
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

  function captureChoice() {
    const owner = active.current;
    const version = choice.current;
    return () =>
      owner !== null && active.current === owner && version === choice.current;
  }

  function selectAfterClose(
    target: string | null,
    directoryScope: string,
    fromDrafts: boolean,
  ) {
    if (!fromDrafts) {
      invalidateChoice();
      setChoiceFailed(null);
      setPage(target ? "conversation" : "navigation");
    }
    setSelected(target ? { id: target, focus: "heading" } : null);
    if (fromDrafts || !target) setExplicitList(target ? null : directoryScope);
  }

  const claimPage = useCallback(() => {
    const current = latestPage.current;
    if (typeof current !== "string" && "from" in current && current.choice)
      setPage(current.from);
  }, [setPage]);

  function keepSourceForDialog(
    dialogOpen: boolean,
    form: { kind: string; key: number } | null | undefined,
  ) {
    // A new message request or dialog keeps its source while a prior channel write finishes.
    if (
      switchingChannel &&
      ((mobilePage.choice &&
        mobilePage.choice.requestId !== workspace.messages.requestId) ||
        dialogOpen ||
        (form?.kind === "edit" && form.key !== mobilePage.choice?.editKey))
    )
      setPage(visibleMobilePage);
  }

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
    const { channelId, editKey, retry } = readSource();
    const version = invalidateChoice();
    const owner = active.current;
    const isCurrent = captureChoice();
    const deferredSwitch =
      isAndroid && compact && outcome && channelId !== id
        ? {
            from: visibleMobilePage,
            choice: leaveSource
              ? {
                  editKey,
                  requestId: workspace.messages.requestId,
                }
              : undefined,
          }
        : null;
    const switchRequest = leaveSource && channelId !== id ? version : undefined;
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
      if (!isCurrent() || lostSource()) return false;
      let receipt: Awaited<ReturnType<typeof connection.selectSidebarChannel>> =
        null;
      const controller = prepareRetained ? new AbortController() : null;
      try {
        if (controller && prepareRetained) {
          choicePreparation.current = controller;
          await prepareRetained(controller.signal);
        }
        if (controller?.signal.aborted || !isCurrent() || lostSource())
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
          if (isCurrent()) setChoiceFailed({});
        }
        return false;
      }
      if (accepted && active.current === owner) afterSaved?.();
      if (isCurrent()) {
        const ownsPage =
          deferredSwitch && latestPage.current === deferredSwitch;
        if (!accepted) {
          if (!deferredSwitch) setSelected(null);
          setChoiceFailed(outcome ? { exclude: id } : {});
          if (outcome) retry();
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

  return {
    page,
    contentPage,
    setPage,
    drawerOpener,
    dismissDrawer,
    switchingChannel,
    claimPage,
    keepSourceForDialog,
    selected,
    setSelected,
    explicitList,
    setExplicitList,
    choiceFailed,
    active,
    captureChoice,
    selectAfterClose,
    chooseChannel,
  };
}
