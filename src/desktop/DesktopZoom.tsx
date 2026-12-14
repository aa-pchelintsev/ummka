import { useSyncExternalStore } from "react";
import { guardButtonActivation } from "../controls/button-activation";
import type { EntryLanguage } from "../entry/language";
import { changeZoom, currentZoom, nextZoom, subscribeZoom } from "./zoom";
import type { ZoomAction } from "./zoom-key";

export function zoomLabels(ru: boolean) {
  return {
    "zoom-in": ru ? "Увеличить масштаб" : "Zoom in",
    "zoom-out": ru ? "Уменьшить масштаб" : "Zoom out",
    "zoom-reset": ru ? "Сбросить масштаб" : "Reset zoom",
  };
}

export function DesktopZoom({ language }: { language: EntryLanguage }) {
  const { percent: value, saved } = useSyncExternalStore(
    subscribeZoom,
    currentZoom,
  );
  const ru = language === "ru";
  const labels = zoomLabels(ru);
  function button(action: ZoomAction, text: string) {
    const disabled = saved && nextZoom(action, value) === value;
    return (
      <button
        type="button"
        className={action === "zoom-reset" ? "appearance-reset" : "zoom-step"}
        data-zoom={action}
        aria-label={labels[action]}
        aria-disabled={disabled}
        onKeyDown={(event) => guardButtonActivation(event, disabled)}
        onClick={() => {
          if (!disabled) void changeZoom(action);
        }}
      >
        {text}
      </button>
    );
  }
  return (
    <div className="desktop-zoom">
      <h3>{ru ? "Масштаб интерфейса" : "Interface zoom"}</h3>
      <div>
        {button("zoom-out", "")}
        <span aria-live="polite">{value}%</span>
        {button("zoom-in", "")}
        {button("zoom-reset", ru ? "Сбросить" : "Reset")}
      </div>
    </div>
  );
}
