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
      const space = height - top - notices;
      const files = box.querySelector<HTMLElement>(".draft-attachments");
      if (files) {
        const minimum = Math.max(
          line,
          parseFloat(getComputedStyle(field).minHeight),
        );
        const controls =
          wrap.offsetHeight - body.offsetHeight - files.offsetHeight;
        // Older Android WebViews cannot combine these caps with CSS min().
        const preferred =
          window.innerHeight <= 360
            ? 58
            : Math.min(
                window.innerHeight / 5,
                12 *
                  parseFloat(
                    getComputedStyle(document.documentElement).fontSize,
                  ),
              );
        // The outer thread pane can scroll past a tall notice. Keep at
        // least one line of the file list visible next to the draft.
        const cap = Math.max(
          thread && content && notices ? Math.ceil(line) : 0,
          Math.floor(Math.min(preferred, space - controls - minimum)),
        );
        files.style.maxHeight = `${cap}px`;
      }
      const room = height / 2 - (box.offsetHeight - body.offsetHeight);
      const available = space - (wrap.offsetHeight - body.offsetHeight);
      const lines = Math.min(
        Math.max(2, Math.round(room / line)),
        Math.max(1, Math.floor(available / line)),
      );
      const limit = `${Math.ceil(lines * line)}px`;
      const resized =
        box.style.getPropertyValue("--draft-text-limit") !== limit;
      if (resized) box.style.setProperty("--draft-text-limit", limit);
      // The toolbar can wrap on narrow phones. If even one line no longer
      // fits below the notice, reveal Send in the outer pane, not the feed.
      if (thread && content && wrap.offsetHeight > space)
        content.scrollTop = content.scrollHeight;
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
