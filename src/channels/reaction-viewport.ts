import { measureTimeline, type TimelineViewport } from "./timeline-viewport.ts";

export function visibleReactionPostIds(
  channel: HTMLElement | null,
  thread: HTMLElement | null | undefined,
) {
  const visible = new Set<string>();
  for (const pane of [channel, thread]) {
    if (!pane?.clientHeight) continue;
    for (const row of measureTimeline(pane).anchors)
      if (row.published) visible.add(row.id);
  }
  return visible;
}

// Events may invalidate posts outside either feed. Refresh them once on entry,
// and recheck the whole visible set after reconnecting or returning to the app.
export function watchReactionViewport({
  host,
  timeline,
  reader,
  visible,
  refresh,
}: {
  host: HTMLElement | null;
  timeline: TimelineViewport;
  reader?: { subscribe(listener: () => void): () => void };
  visible: () => ReadonlySet<string>;
  refresh: (postIds: string[]) => void;
}) {
  let previous: ReadonlySet<string> = new Set();
  let frame: number | undefined;
  function schedule() {
    if (document.visibilityState === "hidden" || !navigator.onLine) return;
    frame ??= window.requestAnimationFrame(() => {
      frame = undefined;
      if (document.visibilityState === "hidden" || !navigator.onLine) return;
      const current = visible();
      const entered = [...current].filter((id) => !previous.has(id));
      previous = current;
      if (entered.length) refresh(entered);
    });
  }
  function scroll(event: Event) {
    if (
      event.target === timeline.current ||
      event.target === host?.querySelector(".thread-feed")
    )
      schedule();
  }
  function foreground() {
    previous = new Set();
    schedule();
  }

  host?.addEventListener("scroll", scroll, { capture: true, passive: true });
  window.addEventListener("online", foreground);
  document.addEventListener("visibilitychange", foreground);
  const unsubscribe = reader?.subscribe(schedule);
  schedule();
  return {
    check: (recheckVisible?: boolean) =>
      recheckVisible ? foreground() : schedule(),
    stop() {
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      unsubscribe?.();
      host?.removeEventListener("scroll", scroll, true);
      window.removeEventListener("online", foreground);
      document.removeEventListener("visibilitychange", foreground);
    },
  };
}
