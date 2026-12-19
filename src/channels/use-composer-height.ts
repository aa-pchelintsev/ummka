import { type RefObject, useLayoutEffect, useRef } from "react";

// Older WKWebViews ignore field-sizing. Shrinking the live textarea to
// measure it also expands the timeline and can move the reader off the end.
function measureText(box: HTMLElement, field: HTMLTextAreaElement) {
  const copy = document.createElement("textarea");
  copy.rows = 1;
  copy.value = field.value;
  copy.style.cssText = "position:absolute;visibility:hidden;overflow:hidden";
  box.insertBefore(copy, field.nextSibling);
  const height = copy.scrollHeight;
  copy.remove();
  field.style.height = `${height}px`;
}

export function useComposerHeight(
  ref: RefObject<HTMLTextAreaElement | null>,
  message: string,
  preview: boolean,
) {
  const update = useRef<() => void>(undefined);
  useLayoutEffect(() => {
    const field = ref.current;
    const box = field?.parentElement;
    const wrap = box?.parentElement;
    const pane = box?.closest<HTMLElement>(
      ".channels-conversation, .channels-thread",
    );
    if (!field || !box || !wrap || !pane) return;
    const body = preview
      ? box.querySelector<HTMLElement>(".composer-preview")
      : field;
    if (!body) return;
    const nativeSize = CSS.supports?.("field-sizing: content");
    const content = pane.querySelector<HTMLElement>(
      ".channels-conversation-body, .channels-pane-body",
    );
    const thread = wrap.closest(".thread-window");
    const feed = thread?.querySelector(".timeline-frame");
    let width = 0;
    let text: string | undefined;
    let line = 0;
    let lastOverflow = 0;
    let lastThreadOverflow = 0;
    const fit = () => {
      if (!pane.clientHeight || !body.clientWidth) return;
      const nextLine = parseFloat(getComputedStyle(field).lineHeight);
      const changed =
        text !== field.value || width !== body.clientWidth || line !== nextLine;
      if (changed) {
        width = body.clientWidth;
        text = field.value;
        line = nextLine;
        if (!nativeSize && !preview) measureText(box, field);
      }
      const height =
        pane.clientHeight - parseFloat(getComputedStyle(pane).paddingBottom);
      // Count only space below the header and banners. In a short window
      // the send row takes priority over a second line of text.
      const top = content
        ? content.getBoundingClientRect().top - pane.getBoundingClientRect().top
        : 0;
      // In threads the read status and other fixed notices share the
      // pane body with the feed. Even a fully collapsed feed leaves a gap.
      const notices = feed
        ? Math.max(
            0,
            wrap.getBoundingClientRect().top -
              feed.getBoundingClientRect().bottom,
          )
        : 0;
      const panelHeight = Math.max(0, Math.floor(height - top));
      const space = panelHeight - notices;
      const room = height / 2 - (box.offsetHeight - body.offsetHeight);
      const available = space - (wrap.scrollHeight - body.offsetHeight);
      const lines = Math.min(
        Math.max(2, Math.round(room / line)),
        Math.max(1, Math.floor(available / line)),
      );
      const limit = `${Math.ceil(lines * line)}px`;
      const resized =
        box.style.getPropertyValue("--draft-text-limit") !== limit;
      if (resized) box.style.setProperty("--draft-text-limit", limit);
      // Keep a full file tile and its touch target. When the toolbar wraps,
      // scroll the whole composer rather than clipping the remove button.
      const overflow = Math.max(0, wrap.scrollHeight - panelHeight);
      wrap.style.maxHeight = overflow ? `${panelHeight}px` : "";
      wrap.style.overflowY = overflow ? "auto" : "";
      if (overflow && (overflow !== lastOverflow || changed)) {
        // Reveal Send unless the keyboard would push the active field out
        // of view. In that case the user can scroll down to the actions.
        const start =
          body.getBoundingClientRect().top -
          wrap.getBoundingClientRect().top +
          wrap.scrollTop;
        const focused = body === document.activeElement;
        const clipped =
          start < wrap.scrollTop ||
          start + body.offsetHeight > wrap.scrollTop + panelHeight;
        if (overflow !== lastOverflow || (focused && clipped))
          wrap.scrollTop = focused
            ? Math.min(overflow, Math.floor(start))
            : overflow;
      }
      lastOverflow = overflow;
      // Reveal the draft when the notice pushes it down. Allow scrolling
      // back to the notice while typing if the layout stays the same.
      if (thread && content) {
        const threadOverflow = Math.max(0, wrap.offsetHeight - space);
        // Formatting restores focus without native scrolling. The wrapper
        // can contain the field while the outer pane still clips it.
        if (
          threadOverflow > lastThreadOverflow ||
          (threadOverflow &&
            changed &&
            body === document.activeElement &&
            body.getBoundingClientRect().bottom >
              content.getBoundingClientRect().bottom)
        )
          content.scrollTop = content.scrollHeight;
        lastThreadOverflow = threadOverflow;
      }
      if (
        !preview &&
        (changed || resized) &&
        field.selectionStart === field.value.length
      )
        field.scrollTop = field.scrollHeight;
    };
    update.current = fit;
    fit();
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(schedule);
    // When the feed is already collapsed, a growing notice can move the
    // draft without resizing it. Track the fixed rows as they come and go.
    const watchRows = () => {
      if (!observer) return;
      observer.disconnect();
      observer.observe(pane);
      for (const row of pane.children) observer.observe(row);
      if (thread) {
        for (const row of thread.children) observer.observe(row);
      }
      observer.observe(wrap);
      observer.observe(box);
      observer.observe(body);
    };
    watchRows();
    const mutations = new MutationObserver(() => {
      watchRows();
      schedule();
    });
    if (observer) {
      mutations.observe(pane, { childList: true });
      if (thread) mutations.observe(thread, { childList: true });
    } else {
      window.addEventListener("resize", schedule);
      mutations.observe(pane, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    }
    return () => {
      mutations.disconnect();
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      cancelAnimationFrame(frame);
      update.current = undefined;
    };
  }, [ref, preview]);

  useLayoutEffect(() => {
    if (ref.current?.value === message) update.current?.();
  }, [ref, message]);
}
