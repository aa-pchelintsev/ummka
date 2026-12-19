import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import { useReopenConversation } from "./use-reopen-conversation.ts";

// Check the opener when the write completes. The user may have moved focus meanwhile.
export function shouldFocusChannel(quick?: {
  origin: HTMLElement | null;
  focusDestination?: boolean;
}) {
  return (
    quick?.focusDestination === true ||
    (quick?.origin != null && document.activeElement === quick.origin)
  );
}

export function useChannelFocus(
  workspace: TeamWorkspace,
  {
    chosen,
    directoryOpen,
    compact,
    host,
    draftField,
    closeRoute,
  }: {
    chosen: string | null;
    directoryOpen: boolean;
    compact: boolean;
    host: RefObject<HTMLElement | null>;
    draftField: RefObject<HTMLTextAreaElement | null>;
    closeRoute: RefObject<object | null>;
  },
) {
  const [conversationFocus, setConversationFocus] = useState(0);
  function focusConversation() {
    setConversationFocus((request) => request + 1);
  }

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

  const createdComposer = useRef<string | null>(null);
  function focusCreatedChannel(id: string | null) {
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

  return {
    reopen,
    reopenRetry,
    conversationFocus,
    focusConversation,
    focusCreatedChannel,
  };
}

export function useClosedFavoriteFocus(host: RefObject<HTMLElement | null>) {
  const closeFocus = useRef<HTMLButtonElement>(null);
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
  return (id: string) => {
    const focus = document.activeElement;
    if (
      focus instanceof HTMLButtonElement &&
      focus.dataset.sidebarFavorite === id
    )
      closeFocus.current = focus;
  };
}
