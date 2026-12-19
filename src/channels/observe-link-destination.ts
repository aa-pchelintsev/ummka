export function observeLinkDestination(
  scene: HTMLElement,
  panes: HTMLElement,
  signal: AbortSignal,
  sample: () => void,
  check: () => void,
) {
  const active = () =>
    document.visibilityState === "visible" && document.hasFocus();
  let frame: number | null = null;
  function cancel() {
    if (frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
  }
  const schedule = () => {
    if (signal.aborted) {
      cancel();
      return;
    }
    sample();
    if (!active()) {
      cancel();
      return;
    }
    if (frame === null)
      frame = requestAnimationFrame(() => {
        frame = null;
        if (
          !signal.aborted &&
          active() &&
          !document.querySelector("dialog[open]")
        )
          check();
      });
  };
  signal.addEventListener("abort", cancel, { once: true });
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
    signal.removeEventListener("abort", cancel);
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
}
