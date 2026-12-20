import { act } from "@testing-library/react";
import { afterEach, beforeEach, onTestFinished, vi } from "vitest";
import { usesCommandKey } from "../build-platform.ts";
import * as clipboardPolicy from "../device/clipboard-policy.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import {
  ForbiddenProfileBatch,
  type ObserveProfileAliases,
  type VisibleProfileQuery,
} from "../mattermost/visible-profiles.ts";

export function resizeWorkspace(
  initialWidth: number,
  target = ".workspace-window",
) {
  let width = initialWidth;
  const observers = new Set<() => void>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: () => void) {}
      observe(node: HTMLElement) {
        if (!node.matches(target)) return;
        Object.defineProperty(node, "clientWidth", {
          configurable: true,
          get: () => width,
        });
        observers.add(this.callback);
        this.callback();
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.callback);
      }
    },
  );
  return (nextWidth: number) => {
    width = nextWidth;
    act(() => {
      for (const resize of [...observers]) resize();
    });
  };
}

export function workspaceCommandModifier() {
  return { metaKey: usesCommandKey, ctrlKey: !usesCommandKey };
}

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no top layer. The two native WebViews exercise real modal focus and dismissal.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.setAttribute("open", "");
      },
    },
    close: {
      configurable: true,
      value: function (this: HTMLDialogElement) {
        this.removeAttribute("open");
      },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal");
  Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

export function mockedProfileRefresh(initial: ChannelProfile[] = []) {
  const mock = vi
    .fn<
      (
        query: VisibleProfileQuery,
        signal?: AbortSignal,
      ) => Promise<ChannelProfile[]>
    >()
    .mockResolvedValue(initial);
  return {
    mock,
    async read(
      query: VisibleProfileQuery,
      signal?: AbortSignal,
      observe?: ObserveProfileAliases,
    ) {
      const observation = observe?.();
      const profiles = await mock(query, signal).catch((error: unknown) => {
        if (error instanceof ForbiddenProfileBatch && !signal?.aborted)
          observation?.refused(error.usernames);
        throw error;
      });
      if (observation && !signal?.aborted) {
        const matched = new Map(
          profiles.map(({ username, id }) => [username, id]),
        );
        observation.matched(
          new Map(
            query.usernames.map((name) => [name, matched.get(name) ?? null]),
          ),
        );
      }
      return profiles;
    },
  };
}

export function observePageMarkers() {
  const intersections = new Map<
    Element,
    (visible?: boolean, ratio?: number) => void
  >();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private target?: Element;
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.target = target;
        intersections.set(
          target,
          (isIntersecting = true, intersectionRatio = isIntersecting ? 1 : 0) =>
            this.callback(
              [
                {
                  target,
                  isIntersecting,
                  intersectionRatio,
                } as IntersectionObserverEntry,
              ],
              this as unknown as IntersectionObserver,
            ),
        );
      }
      disconnect() {
        if (this.target) intersections.delete(this.target);
      }
    },
  );
  return intersections;
}

export function watchEditSizes() {
  type Resize = (
    entries?: Pick<ResizeObserverEntry, "target" | "contentRect">[],
  ) => void;
  const fits = new Map<Element, Resize>();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private callback: Resize) {}
      observe(node: Element) {
        fits.set(node, this.callback);
      }
      unobserve(node: Element) {
        fits.delete(node);
      }
      disconnect() {
        for (const [node, callback] of fits) {
          if (callback === this.callback) fits.delete(node);
        }
      }
    },
  );
  return fits;
}

export function allowClipboard() {
  vi.spyOn(clipboardPolicy, "observeClipboardAllowed").mockImplementation(
    (report) => {
      report(true);
      return () => {};
    },
  );
  return vi
    .spyOn(clipboardPolicy, "readClipboardAllowed")
    .mockResolvedValue(true);
}

export function fixtureClipboard() {
  const writeText = vi
    .fn<(text: string) => Promise<void>>()
    .mockResolvedValue(undefined);
  const target = navigator;
  const previous = Object.getOwnPropertyDescriptor(target, "clipboard");
  Object.defineProperty(target, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  onTestFinished(() => {
    if (previous) Object.defineProperty(target, "clipboard", previous);
    else Reflect.deleteProperty(target, "clipboard");
  });
  return writeText;
}
