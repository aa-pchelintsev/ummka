import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { usesCommandKey } from "../build-platform";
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

let dismiss: (() => void) | undefined;

const errors = {
  apply: ["Could not change zoom", "Не удалось изменить масштаб"],
  save: ["Could not save zoom", "Не удалось сохранить масштаб"],
  read: ["Could not load zoom", "Не удалось загрузить масштаб"],
  menu: ["Zoom menu unavailable", "Меню масштаба недоступно"],
};

function notice(error?: keyof typeof errors) {
  dismiss?.();
  const host =
    Array.from(document.querySelectorAll("dialog[open]")).at(-1) ??
    document.body;
  if (!error && host.querySelector(".desktop-zoom")) return;
  const ru = document.documentElement.lang === "ru";
  const bar = document.createElement("div");
  bar.className = "zoom-notice";
  bar.popover = "manual";
  const message = document.createElement("span");
  message.setAttribute("role", "status");
  bar.append(message);
  if (!error && percent !== 100) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "appearance-reset";
    button.textContent = ru ? "Сбросить" : "Reset";
    button.onclick = () => changeZoom("zoom-reset");
    bar.append(button);
  }
  host.append(bar);
  bar.showPopover();
  message.textContent = error
    ? errors[error][ru ? 1 : 0]
    : (ru ? "Масштаб " : "Zoom ") + percent + "%";
  const close = () => {
    clearTimeout(timer);
    bar.remove();
    if (dismiss === close) dismiss = undefined;
  };
  const timer = window.setTimeout(() => {
    if (!bar.matches(":hover, :focus-within")) close();
    else {
      const leave = () => {
        if (!bar.matches(":hover, :focus-within")) close();
      };
      bar.onmouseleave = leave;
      bar.addEventListener("focusout", () => queueMicrotask(leave));
    }
  }, 2400);
  dismiss = close;
}

async function apply(value: number, restore = false) {
  if (value === percent) return;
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
  pending = pending.then(() => apply(nextZoom(action, percent)));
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
  signal.addEventListener("abort", () => dismiss?.(), { once: true });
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
