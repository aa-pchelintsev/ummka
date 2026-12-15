import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { hasComposerFileDrop } from "../build-platform.ts";
import { currentZoom } from "../desktop/zoom.ts";

type FileDrop =
  | { kind: "hover"; x: number; y: number }
  | { kind: "drop"; x: number; y: number; token: string }
  | { kind: "leave" };

const dropArea = ".own-post-editor, .channels-conversation, .channels-thread";

type DropTarget = { pane: HTMLElement; top: number };

function dropTarget(
  box: HTMLElement,
  point: { x: number; y: number },
): DropTarget | null {
  // AppKit and GTK report window points. Hit testing uses zoomed CSS pixels.
  const scale = currentZoom().percent / 100;
  const x = point.x / scale;
  const y = point.y / scale;
  const hit = document.elementFromPoint(x, y);
  if (
    !hit ||
    hit.closest(
      'dialog, [role="dialog"], [role="menu"], [role="listbox"], .draft-command-popup, [inert], .channels-pane-head',
    )
  )
    return null;

  // The inline editor owns only its form. Elsewhere the column draft wins.
  const target = hit.closest<HTMLElement>(dropArea);
  if (!target || target !== box.closest(dropArea)) return null;

  const bounds = box.getBoundingClientRect();
  if (!bounds.width || !bounds.height) return null;
  const rect = target.getBoundingClientRect();
  const header = target.querySelector(":scope > .channels-pane-head");
  const top = header?.getBoundingClientRect().bottom ?? rect.top;
  if (x < rect.left || x >= rect.right || y < top || y >= rect.bottom)
    return null;
  return { pane: target, top: top - rect.top };
}

export function useComposerFileDrop<T extends HTMLElement = HTMLDivElement>(
  enabled: boolean,
  accept: (token: string) => void,
) {
  const box = useRef<T>(null);
  const [hover, setHover] = useState<DropTarget | null>(null);
  const receive = useEffectEvent((event: FileDrop) => {
    const target =
      enabled && event.kind !== "leave" && box.current
        ? dropTarget(box.current, event)
        : null;
    const next = event.kind === "hover" ? target : null;
    setHover((previous) =>
      previous?.pane === next?.pane && previous?.top === next?.top
        ? previous
        : next,
    );
    if (target && event.kind === "drop") accept(event.token);
  });

  useEffect(() => {
    if (!hasComposerFileDrop || !enabled || !isTauri()) return;
    let active = true;
    const subscription = listen<FileDrop>(
      "composer-file-drop",
      ({ payload }) => {
        if (active) receive(payload);
      },
      { target: { kind: "Webview", label: "main" } },
    );
    return () => {
      active = false;
      setHover(null);
      void subscription.then((unlisten) => unlisten());
    };
  }, [enabled]);

  return { box, hover: enabled ? hover : null };
}
