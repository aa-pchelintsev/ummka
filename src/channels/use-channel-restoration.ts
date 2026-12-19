import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasOpeningQuotes } from "../mattermost/saved-permalink-quotes.ts";
import type {
  RetainedChannelWindow,
  TimelineRequest,
} from "./timeline-reader.ts";
import { measureTimeline, type TimelinePlace } from "./timeline-viewport.ts";
import type { useChannelTimeline } from "./use-channel-timeline.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

export function useChannelRestoration(
  connection: WorkspaceConnection,
  teamId: string,
  collapsedThreads: boolean | null,
) {
  // The map also identifies which account, team and thread mode own a return.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing the reading scope retires its cached windows.
  const retainedChannels = useMemo(
    () => new Map<string, RetainedChannelWindow>(),
    [connection, teamId, collapsedThreads],
  );
  useLayoutEffect(() => () => retainedChannels.clear(), [retainedChannels]);
  const restoreVersion = useRef(0);
  const [restoredChannel, setRestoredChannel] = useState<{
    channelId: string;
    request: Extract<TimelineRequest, { kind: "restore" | "return" }>;
    place?: TimelinePlace;
    composerHeight?: number;
    owner?: typeof retainedChannels;
  } | null>(null);

  function restorationFor(id: string | null, canReuse: boolean) {
    if (restoredChannel?.channelId !== id) return null;
    const owner = restoredChannel.owner;
    return !owner || (owner === retainedChannels && canReuse)
      ? restoredChannel
      : null;
  }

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
  function retainChannel(
    chosen: string,
    timeline: ReturnType<typeof useChannelTimeline>,
    composer: HTMLElement | null,
    returning: boolean,
  ) {
    if (
      collapsedThreads === null ||
      !timeline.page?.posts.length ||
      (timeline.status !== "ready" &&
        timeline.status !== "offline" &&
        !(timeline.status === "loading" && returning)) ||
      timeline.notice === "forbidden"
    )
      return;
    const pane = timeline.viewport.current;
    if (!pane?.clientHeight) return;
    retainedChannels.delete(chosen);
    retainedChannels.set(chosen, {
      page: timeline.page,
      place: measureTimeline(pane, timeline.latest),
      composerHeight: composer?.closest(".draft-wrap")?.getBoundingClientRect()
        .height,
    });
    if (retainedChannels.size > 4) {
      const oldest = retainedChannels.keys().next();
      if (!oldest.done) retainedChannels.delete(oldest.value);
    }
  }

  function retainedReturn(id: string) {
    if (collapsedThreads === null || !retainedChannels.has(id)) return;
    return {
      commit: (accepted: boolean) => {
        if (!accepted) {
          retainedChannels.delete(id);
          return;
        }
        const window = retainedChannels.get(id);
        setRestoredChannel(
          window
            ? {
                channelId: id,
                request: {
                  kind: "return",
                  requestId: ++restoreVersion.current,
                  rid: connection.rid,
                  teamId,
                  collapsedThreads,
                  window,
                },
                place: window.place,
                composerHeight: window.composerHeight,
                owner: retainedChannels,
              }
            : null,
        );
      },
      async prepare(signal: AbortSignal) {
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
        // Committed observations can update the retained page during
        // the SQLite read. Project only cards that still belong to its rows.
        const cards = new Map(
          page.posts.map((post, index) => [post.cards, prepared[index].cards]),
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
      },
    };
  }
  const forgetChannel = useCallback(
    (chosen: string) => {
      retainedChannels.delete(chosen);
      setRestoredChannel((current) =>
        current?.owner === retainedChannels &&
        current.channelId === chosen &&
        current.place
          ? { ...current, place: undefined, composerHeight: undefined }
          : current,
      );
    },
    [retainedChannels],
  );
  const releaseWindow = useCallback(
    (restoration: typeof restoredChannel) => {
      // The reader has taken this snapshot. Keep the route and coordinates,
      // without holding another copy of the messages in navigation state.
      if (restoration?.request.kind !== "return" || !restoration.request.window)
        return;
      // Keep accepting history commits until the new reader has subscribed.
      if (
        retainedChannels.get(restoration.channelId) ===
        restoration.request.window
      )
        retainedChannels.delete(restoration.channelId);
      const request = { ...restoration.request, window: undefined };
      setRestoredChannel((current) =>
        current === restoration ? { ...current, request } : current,
      );
    },
    [retainedChannels],
  );
  return {
    retainedChannels,
    restorationFor,
    restoreConversation,
    retainChannel,
    retainedReturn,
    forgetChannel,
    releaseWindow,
  };
}
