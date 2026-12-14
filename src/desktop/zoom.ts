import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { usesCommandKey } from "../build-platform";
import { placeFeedback } from "../controls/FeedbackNotice";
import { type ZoomAction, zoomKey } from "./zoom-key";
import "./zoom.css";

const steps = [80, 90, 100, 110, 125];
const key = "ummka.appearance.zoom";
let percent = 100;
let pending = Promise.resolve();
const listeners = new Set<() => void>();

export function subscribeZoom(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const currentZoom = () => percent;

export function nextZoom(action: ZoomAction, value: number) {
  if (action === "zoom-reset") return 100;
  const delta = action === "zoom-in" ? 1 : -1;
  return steps[steps.indexOf(value) + delta] ?? value;
}

const errors = {
  apply: ["Could not change zoom", "Не удалось изменить масштаб"],
  save: ["Could not save zoom", "Не удалось сохранить масштаб"],
  read: ["Could not load zoom", "Не удалось загрузить масштаб"],
  menu: ["Zoom menu unavailable", "Меню масштаба недоступно"],
};

// Mount inside the active modal so its Reset stays reachable on older WebKit too.
function createNotice(host: Element) {
  const bar = document.createElement("div");
  bar.className = "workspace-feedback zoom-notice";
  bar.dataset.registering = "";
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  const button = document.createElement("button");
  button.type = "button";
  button.className = "appearance-reset";
  button.onclick = () => changeZoom("zoom-reset");
  let previous = document.activeElement;
  button.onfocus = (event) => {
    if (event.relatedTarget instanceof HTMLElement)
      previous = event.relatedTarget;
  };
  bar.append(message, button);
  host.append(bar);
  let timer: number;
  let closed = false;
  let visible = false;
  button.disabled = true;
  const release = placeFeedback(bar, (state) => {
    if (state === "retired") {
      queueMicrotask(close);
      return;
    }
    const shown = state === "visible";
    if (visible === shown) return;
    visible = shown;
    if (!shown) restoreFocus();
    schedule();
  });
  // Let the accessibility tree see the empty live region for a frame before
  // announcing the first result. Coalesce commands during registration.
  let pendingText = "";
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      delete bar.dataset.registering;
      message.textContent = pendingText;
      schedule();
    });
  });
  function restoreFocus() {
    if (document.activeElement !== button) return;
    if (previous instanceof HTMLElement && previous.isConnected)
      previous.focus({ preventScroll: true });
    // The opener can disappear when zoom switches the dialog layout.
    if (document.activeElement === button && host instanceof HTMLDialogElement)
      host.focus({ preventScroll: true });
  }
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    release?.();
    restoreFocus();
    bar.remove();
    if (activeNotice?.bar === bar) activeNotice = undefined;
  }
  function expire() {
    if (visible && !bar.matches(":hover, :focus-within")) close();
  }
  function update(text: string, reset: string | null) {
    schedule();
    if (!reset) restoreFocus();
    button.hidden = !reset;
    button.textContent = reset;
    pendingText = text;
    if (!bar.hasAttribute("data-registering")) message.textContent = text;
  }
  function schedule() {
    clearTimeout(timer);
    bar.onmouseleave = null;
    button.onblur = null;
    button.disabled = !visible || bar.hasAttribute("data-registering");
    if (button.disabled) return;
    timer = window.setTimeout(() => {
      bar.onmouseleave = expire;
      button.onblur = () => queueMicrotask(expire);
      expire();
    }, 2400);
  }
  return { bar, button, close, update };
}

let activeNotice: ReturnType<typeof createNotice> | undefined;

function notice(error?: keyof typeof errors) {
  const dialogs = document.querySelectorAll("dialog[open]");
  const host =
    document.activeElement?.closest("dialog[open]") ??
    dialogs[dialogs.length - 1] ??
    document.body;
  if (activeNotice?.bar.parentElement !== host) activeNotice?.close();
  if (!error && host.querySelector(".desktop-zoom")) {
    activeNotice?.close();
    return;
  }
  const ru = document.documentElement.lang === "ru";
  activeNotice ??= createNotice(host);
  activeNotice.update(
    error
      ? errors[error][ru ? 1 : 0]
      : (ru ? "Масштаб " : "Zoom ") + percent + "%",
    error || percent === 100 ? null : ru ? "Сбросить" : "Reset",
  );
}

async function apply(value: number, restore = false) {
  if (value !== percent) {
    try {
      await getCurrentWebview().setZoom(value / 100);
    } catch {
      notice("apply");
      return;
    }
    percent = value;
    document.documentElement.style.setProperty(
      "--desktop-zoom",
      String(value / 100),
    );
    for (const listener of listeners) listener();
  }
  // An explicit command can retry persistence even at the current level.
  if (restore) return;
  try {
    localStorage.setItem(key, String(value));
  } catch {
    notice("save");
    return;
  }
  notice();
}

export function changeZoom(action: ZoomAction) {
  const run = () => apply(nextZoom(action, percent));
  pending = pending.then(run, run);
  return pending;
}

function route(action: ZoomAction) {
  if (
    document.dispatchEvent(
      new CustomEvent("ummka-zoom", { cancelable: true, detail: action }),
    )
  )
    void changeZoom(action);
}

export async function startZoom(signal: AbortSignal) {
  try {
    const value = Number(localStorage.getItem(key));
    if (steps.includes(value)) await apply(value, true);
  } catch {
    notice("read");
  }
  if (signal.aborted) return;
  // Reset restores focus on keydown. Its repeats must not reach the opener.
  const held = new Set<string>();
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const reset = event.target === activeNotice?.button;
      if (!event.repeat) {
        if (reset) held.add(event.key);
        else held.delete(event.key);
      } else if (reset || held.has(event.key)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    { capture: true, signal },
  );
  window.addEventListener("keyup", (event) => held.delete(event.key), {
    capture: true,
    signal,
  });
  window.addEventListener(
    "keydown",
    (event) => {
      const action = zoomKey(event);
      if (!action) return;
      event.preventDefault();
      route(action);
    },
    { signal },
  );
  signal.addEventListener("abort", () => activeNotice?.close(), { once: true });
  if (usesCommandKey) {
    try {
      const stop = await listen<ZoomAction>("ummka-zoom", ({ payload }) =>
        route(payload),
      );
      if (signal.aborted) stop();
      else signal.addEventListener("abort", stop, { once: true });
    } catch {
      notice("menu");
    }
  }
}
