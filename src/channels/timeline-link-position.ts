export type LinkDestinationPosition = "absent" | "positioned" | "visible";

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

export function focusedPostPosition(
  scene: HTMLElement,
  postId: string,
  inThread: boolean,
  control: Element | null = document.activeElement,
): LinkDestinationPosition {
  if (!(control instanceof HTMLElement)) return "absent";
  // A link in the destination can receive focus before its first visible frame.
  const row = control.matches("a[href]")
    ? control.closest<HTMLElement>("[data-post-id]")
    : control;
  if (
    row?.dataset.postId !== postId ||
    !scene.contains(row) ||
    Boolean(row.closest(".thread-feed")) !== inThread
  )
    return "absent";
  return postPositionVisible(row, control) ? "visible" : "positioned";
}

export function timelinePostPosition(
  scene: HTMLElement,
  postId: string,
  inThread: boolean,
): LinkDestinationPosition {
  const pane = inThread
    ? ".channels-thread .thread-feed"
    : ".channels-conversation .timeline-scroll";
  const row = scene.querySelector<HTMLElement>(
    `${pane} [data-post-id="${CSS.escape(postId)}"]`,
  );
  if (
    !row ||
    row.closest("[inert], [hidden]") ||
    getComputedStyle(row).visibility !== "visible"
  )
    return "absent";
  return postPositionVisible(row) ? "visible" : "positioned";
}

export function channelPositionVisible(scene: HTMLElement, channelId: string) {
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
