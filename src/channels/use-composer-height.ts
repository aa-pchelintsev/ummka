import { type RefObject, useLayoutEffect, useRef } from "react";

// Older WKWebViews ignore field-sizing. Shrinking the live textarea to
// measure it also expands the timeline and can move the reader off the end.
function measureText(field: HTMLTextAreaElement) {
  const copy = document.createElement("textarea");
  copy.rows = 1;
  copy.value = field.value;
  copy.style.cssText = "position:absolute;visibility:hidden;overflow:hidden";
  field.after(copy);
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
        if (!nativeSize && !preview) measureText(field);
      }
      const height =
        pane.clientHeight - parseFloat(getComputedStyle(pane).paddingBottom);
      const room = height / 2 - (box.offsetHeight - body.offsetHeight);
      // Count only space below the header and banners. In a short window
      // the send row takes priority over a second line of text.
      const top = content
        ? content.getBoundingClientRect().top - pane.getBoundingClientRect().top
        : 0;
      const available = height - top - (wrap.offsetHeight - body.offsetHeight);
      const files = box.querySelector<HTMLElement>(".draft-attachments");
      if (files) {
        const minimum = Math.max(
          line,
          parseFloat(getComputedStyle(field).minHeight),
        );
        const cap = Math.max(
          0,
          Math.floor(available + files.offsetHeight - minimum),
        );
        files.style.setProperty("--draft-files-limit", `${cap}px`);
      }
      const lines = Math.min(
        Math.max(2, Math.round(room / line)),
        Math.max(1, Math.floor(available / line)),
      );
      const limit = `${Math.ceil(lines * line)}px`;
      const resized =
        box.style.getPropertyValue("--draft-text-limit") !== limit;
      if (resized) box.style.setProperty("--draft-text-limit", limit);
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
    if (!observer) window.addEventListener("resize", schedule);
    observer?.observe(pane);
    observer?.observe(wrap);
    observer?.observe(box);
    observer?.observe(body);
    if (content) observer?.observe(content);
    return () => {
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
