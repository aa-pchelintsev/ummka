import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useContext,
  useLayoutEffect,
  useRef,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { setTimelineScrollTop } from "./timeline-viewport.ts";
import "./reading-disclosure.css";

export const disclosureControls =
  "a[href], button, input, select, textarea, [tabindex]";

export type DisclosurePosition = {
  pane: HTMLElement;
  anchor: HTMLElement;
  top: number;
};

export function restoreDisclosurePosition(place: DisclosurePosition) {
  if (place.pane.contains(place.anchor))
    setTimelineScrollTop(
      place.pane,
      place.pane.scrollTop +
        place.anchor.getBoundingClientRect().top -
        place.top,
    );
}

export type TimelineLayoutScroll = {
  disclosure(place: DisclosurePosition): void;
};

export const TimelineLayoutScrollOwner = createContext<
  TimelineLayoutScroll | undefined
>(undefined);

export function useDisclosureTransition(
  expanded: boolean,
  setExpanded: (expanded: boolean) => void,
  clipping?: {
    viewport: RefObject<HTMLElement | null>;
    content: RefObject<HTMLElement | null>;
    clipped: string;
  },
) {
  const restore =
    useContext(TimelineLayoutScrollOwner)?.disclosure ??
    restoreDisclosurePosition;
  const next = useRef<HTMLElement | undefined>(undefined);
  const position = useRef<(DisclosurePosition & { expanded: boolean }) | null>(
    null,
  );

  useLayoutEffect(() => {
    const place = position.current;
    if (place?.expanded !== expanded) return;
    position.current = null;
    restore(place);
  }, [expanded, restore]);

  return {
    onClick(event: MouseEvent<HTMLButtonElement>) {
      event.stopPropagation();
      const action = event.currentTarget;
      const anchor = expanded ? action : (clipping?.viewport.current ?? action);
      const pane = action.closest<HTMLElement>(".timeline-scroll");
      position.current =
        anchor && pane
          ? {
              pane,
              anchor,
              top: anchor.getBoundingClientRect().top,
              expanded: !expanded,
            }
          : null;
      next.current =
        expanded || !clipping
          ? undefined
          : Array.from(
              clipping.content.current?.querySelectorAll<HTMLElement>(
                disclosureControls,
              ) ?? [],
            ).find(
              (control) =>
                control.closest(`[${clipping.clipped}]`) &&
                // Older WebViews hold clipped controls at -1 until expansion.
                (control.tabIndex >= 0 ||
                  Number(control.dataset.disclosureTab) >= 0) &&
                !control.matches(":disabled") &&
                !control.closest(
                  `[inert]:not([${clipping.clipped}]), [hidden]`,
                ),
            );
      action.focus({ preventScroll: true });
      setExpanded(!expanded);
    },
    onBlur() {
      next.current = undefined;
    },
    onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
      guardButtonActivation(event);
      if (event.key !== "Tab" || event.shiftKey) return;
      const target = next.current;
      next.current = undefined;
      if (!target?.isConnected || target.closest("[inert], [hidden]")) return;
      event.preventDefault();
      target.focus();
    },
  };
}
