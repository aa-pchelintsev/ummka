import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { createOriginalObservations } from "../mattermost/observed-original.ts";
import type { watchSystemChannelsLinks } from "../mattermost/system-channels-links.ts";
import type { fixture } from "./navigation-app.test-utils.tsx";
import { pdfViewportFixture } from "./pdf-viewport.test-utils.ts";
import { workspaceCommandModifier } from "./workspace-dom.test-utils.ts";

vi.mock("../mattermost/device-launch.ts", () => ({
  getDeviceLaunchContext: vi.fn(),
}));
vi.mock("../mattermost/installation-registry.ts", () => ({
  listInstallations: vi.fn(),
  readInstallationSelection: vi.fn(),
}));
vi.mock("../mattermost/native-rest.ts", () => ({
  getCurrentAccountId: vi.fn(),
  openAccountRestConnection: vi.fn(),
}));
vi.mock("../mattermost/system-channels-links.ts", () => ({
  watchSystemChannelsLinks: vi.fn<typeof watchSystemChannelsLinks>(
    async (_start, _error, _signal, observers) => {
      observers?.onEmpty?.();
      return { retry: vi.fn(), dismiss: vi.fn() };
    },
  ),
}));
export let nativeBack: (() => void) | undefined;
vi.mock("@tauri-apps/api/app", () => ({
  onBackButtonPress: vi.fn(async (pressed: () => void) => {
    nativeBack = pressed;
    return {
      unregister() {
        if (nativeBack === pressed) nativeBack = undefined;
      },
    };
  }),
}));

export function provideCachedPdf(
  account: ReturnType<typeof fixture>["account"],
) {
  Object.assign(account, {
    observeOriginal: createOriginalObservations(async () => true, vi.fn())
      .observe,
    openCachedPdf: vi.fn().mockResolvedValue(pdfViewportFixture()),
  });
}

export function holdNextPostRead(
  account: ReturnType<typeof fixture>["account"],
) {
  const read = account.readPostAnchor.getMockImplementation();
  if (!read) throw Error("Missing signed post fixture");
  let release!: () => void;
  let interrupted: AbortSignal | undefined;
  account.readPostAnchor.mockImplementationOnce(async (id, signal) => {
    interrupted = signal;
    await new Promise<void>((done) => {
      release = done;
    });
    return read(id, signal);
  });
  return { signal: () => interrupted, release: () => release() };
}

export async function openPins(room: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: `Channel menu, ${room}` }),
  );
  fireEvent.click(screen.getByRole("menuitem", { name: "Pinned messages" }));
  return within(screen.getByRole("complementary", { name: "Pinned messages" }));
}

export function pendingResult<T>() {
  let resolve!: (result: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, refuse) => {
    resolve = accept;
    reject = refuse;
  });
  return { promise, resolve, reject };
}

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

export const findChannelShortcut = {
  code: "KeyK",
  key: "k",
  ...workspaceCommandModifier(),
};
