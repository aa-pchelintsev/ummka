import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FeedbackNotice } from "../controls/FeedbackNotice";
import { measureFeedbackSafeArea } from "../controls/feedback-notice.test-utils";
import { DesktopZoom } from "./DesktopZoom";
import { changeZoom, currentZoom, startZoom } from "./zoom";
import { onDocumentZoom, type ZoomAction } from "./zoom-key";

const host = vi.hoisted(() => ({
  mac: false,
  setZoom: vi.fn(),
  unlisten: vi.fn(),
  menu: (_event: { payload: ZoomAction }) => {},
}));
vi.mock("../build-platform", () => ({
  get usesCommandKey() {
    return host.mac;
  },
  hasPrimaryShortcutModifier: (event: KeyboardEvent) =>
    event.metaKey !== event.ctrlKey &&
    (host.mac ? event.metaKey : event.ctrlKey),
}));
vi.mock("@tauri-apps/api/webview", () => ({ getCurrentWebview: () => host }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: typeof host.menu) => {
    expect(name).toBe("ummka-zoom");
    host.menu = listener;
    return host.unlisten;
  },
}));

let session: AbortController;
beforeEach(() => {
  session = new AbortController();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  host.mac = false;
  document.documentElement.lang = "en";
});
afterEach(async () => {
  cleanup();
  await changeZoom("zoom-reset");
  session.abort();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

test("restores device zoom and applies ordered, bounded changes without stealing focus", async () => {
  localStorage.setItem("ummka.appearance.zoom", "110");
  await startZoom(session.signal);
  expect(host.setZoom).toHaveBeenCalledWith(1.1);
  expect(document.querySelector(".zoom-notice")).toBeNull();
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  render(<DesktopZoom language="en" />, { container: dialog });
  const more = screen.getByRole("button", { name: "Zoom in" });
  more.focus();
  await act(async () => {
    more.click();
    more.click();
  });
  expect(document.activeElement).toBe(more);
  expect(more.getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("125%")).toBeTruthy();
  await act(async () => {
    for (let i = 0; i < 6; i++)
      fireEvent.keyDown(more, { ctrlKey: true, key: "-" });
  });
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1.25, 1.1, 1, 0.9, 0.8]);
  expect(
    document.documentElement.style.getPropertyValue("--desktop-zoom"),
  ).toBe("0.8");
  expect(localStorage.getItem("ummka.appearance.zoom")).toBe("80");
  expect(document.querySelector(".zoom-notice")).toBeNull();
  dialog.remove();
});

test.each([true, false])(
  "desktop shortcuts and indicator reset (Mac %s)",
  async (mac) => {
    host.mac = mac;
    await startZoom(session.signal);
    const primary = mac ? { metaKey: true } : { ctrlKey: true };
    for (const other of [
      { altKey: true },
      { isComposing: true },
      { ctrlKey: true, metaKey: true },
    ])
      expect(
        fireEvent.keyDown(window, { key: "=", ...primary, ...other }),
      ).toBe(true);
    expect(fireEvent.keyDown(window, { key: "+", ...primary })).toBe(false);
    await screen.findByText("Zoom 110%");
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await screen.findByText("Zoom 100%");
    expect(screen.queryByRole("button")).toBeNull();
    expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1]);
    session.abort();
    expect(document.querySelector(".zoom-notice")).toBeNull();
  },
);

test("the open document owns the Mac menu until closed", async () => {
  host.mac = true;
  await startZoom(session.signal);
  const pdf = vi.fn();
  const stop = onDocumentZoom(pdf);
  host.menu({ payload: "zoom-in" });
  expect(pdf).toHaveBeenCalledWith("zoom-in");
  stop();
  host.menu({ payload: "zoom-out" });
  await waitFor(() => expect(currentZoom().percent).toBe(90));
  expect(host.setZoom.mock.calls.flat()).toEqual([0.9]);
  session.abort();
  expect(host.unlisten).toHaveBeenCalledOnce();
});

test("rejects invalid stored zoom and never persists a failed request", async () => {
  localStorage.setItem("ummka.appearance.zoom", "1500");
  await startZoom(session.signal);
  expect(host.setZoom).not.toHaveBeenCalled();
  host.setZoom.mockRejectedValueOnce(new Error("host"));
  await changeZoom("zoom-in");
  expect(currentZoom().percent).toBe(100);
  expect(localStorage.getItem("ummka.appearance.zoom")).toBe("1500");
  expect(await screen.findByText("Could not change zoom")).toBeTruthy();
  await changeZoom("zoom-in");
  expect(currentZoom().percent).toBe(110);
});

test("repeat commands announce the boundary, keep Reset focused and return to the editor", async () => {
  await startZoom(session.signal);
  const input = document.createElement("input");
  document.body.append(input);
  input.focus();
  await changeZoom("zoom-reset");
  expect(await screen.findByText("Zoom 100%")).toBeTruthy();
  await changeZoom("zoom-in");
  const reset = screen.getByRole("button", { name: "Reset" });
  reset.focus();
  await changeZoom("zoom-in");
  expect(document.activeElement).toBe(reset);
  await changeZoom("zoom-in");
  expect(screen.getByText("Zoom 125%")).toBeTruthy();
  expect(document.activeElement).toBe(reset);
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1.25]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await changeZoom("zoom-in");
    await vi.advanceTimersByTimeAsync(2500);
    expect(document.activeElement).toBe(reset);
    await changeZoom("zoom-reset");
    expect(screen.getByText("Zoom 100%")).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
  expect(document.activeElement).toBe(input);
  expect(screen.queryByRole("button")).toBeNull();
  input.remove();
});

test("a feedback failure cannot poison later commands", async () => {
  await startZoom(session.signal);
  vi.spyOn(document.body, "append").mockImplementationOnce(() => {
    throw Error("detached");
  });
  await expect(changeZoom("zoom-in")).rejects.toThrow("detached");
  await changeZoom("zoom-reset");
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1]);
});

test("registers an empty status in the active dialog before the first result", async () => {
  await startZoom(session.signal);
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  await changeZoom("zoom-in");
  const region = dialog.querySelector('[role="status"]');
  expect(region?.textContent).toBe("");
  await waitFor(() => expect(region?.textContent).toBe("Zoom 110%"));
  await changeZoom("zoom-in");
  expect(region?.textContent).toBe("Zoom 125%");
  session.abort();
  dialog.remove();
});

test("uses the available space above a 320 CSS pixel composer", async () => {
  await startZoom(session.signal);
  const root = document.documentElement;
  vi.spyOn(root, "clientHeight", "get").mockReturnValue(632);
  render(
    <main className="channels-panes">
      <div data-testid="draft" className="draft-wrap">
        <button type="button">Preview</button>
      </div>
    </main>,
  );
  vi.spyOn(
    screen.getByTestId("draft"),
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(0, 491, 320, 141));
  await changeZoom("zoom-in");
  measureFeedbackSafeArea();
  const bar = document.querySelector<HTMLElement>(".zoom-notice");
  if (!bar) throw Error("missing notice");
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(
    new DOMRect(65, 437, 190, 46),
  );
  await screen.findByText("Zoom 110%");
  await waitFor(() =>
    expect(root.style.getPropertyValue("--feedback-inset")).toBe("149px"),
  );
});

test("a covered zoom action leaves the tab order and restores focus", async () => {
  await startZoom(session.signal);
  render(<input />);
  const input = screen.getByRole("textbox");
  input.focus();
  const error = (
    <FeedbackNotice tone="error" role="alert">
      Offline
    </FeedbackNotice>
  );
  const first = render(error);
  await changeZoom("zoom-in");
  await screen.findByText("Zoom 110%");
  const reset = screen.getByText<HTMLButtonElement>("Reset");
  expect(reset.disabled).toBe(true);
  first.unmount();
  await waitFor(() => expect(reset.disabled).toBe(false));
  reset.focus();
  expect(document.activeElement).toBe(reset);
  const second = render(error);
  await waitFor(() => expect(document.activeElement).toBe(input));
  second.unmount();
  await waitFor(() => expect(reset.isConnected).toBe(false));
  await changeZoom("zoom-in");
  await screen.findByText("Zoom 125%");
  const next = screen.getByText<HTMLButtonElement>("Reset");
  expect(next.disabled).toBe(false);
  const bar = next.parentElement;
  if (!bar) throw Error("missing notice");
  vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 190, 46),
  );
  fireEvent.scroll(document);
  await waitFor(() => expect(next.disabled).toBe(true));
});

test("a waiting zoom result gets its full display interval after the error clears", async () => {
  await startZoom(session.signal);
  vi.useFakeTimers();
  try {
    const error = render(
      <FeedbackNotice tone="error" role="alert">
        Offline
      </FeedbackNotice>,
    );
    await changeZoom("zoom-in");
    await vi.advanceTimersByTimeAsync(2600);
    expect(screen.getByText("Zoom 110%")).toBeTruthy();
    error.unmount();
    await vi.advanceTimersByTimeAsync(2399);
    expect(screen.getByText<HTMLButtonElement>("Reset").disabled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(screen.queryByText("Zoom 110%")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test.each(["Enter", " "])(
  "a held %s cannot activate another button after Reset",
  async (key) => {
    await startZoom(session.signal);
    const settings = render(<DesktopZoom language="en" />);
    const more = screen.getByRole("button", { name: "Zoom in" });
    const repeat = { key, repeat: true };
    expect(fireEvent.keyDown(more, repeat)).toBe(false);
    expect(fireEvent.keyDown(more, { key })).toBe(true);
    fireEvent.keyUp(more, { key });
    settings.unmount();
    render(<button type="button">Continue</button>);
    const opener = screen.getByText("Continue");
    opener.focus();
    await changeZoom("zoom-in");
    await screen.findByText("Zoom 110%");
    const reset = screen.getByRole("button", { name: "Reset" });
    reset.focus();
    expect(fireEvent.keyDown(reset, { key })).toBe(true);
    await act(async () => reset.click());
    expect(document.activeElement).toBe(opener);
    expect(fireEvent.keyDown(opener, repeat)).toBe(false);
    fireEvent.keyUp(opener, { key });
    expect(fireEvent.keyDown(opener, { key })).toBe(true);
    expect(fireEvent.keyDown(opener, repeat)).toBe(true);
  },
);

test("repeating Reset retries a failed write without applying the scale twice", async () => {
  const key = "ummka.appearance.zoom";
  localStorage.setItem(key, "110");
  await startZoom(session.signal);
  const write = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementationOnce(() => {
      throw Error("storage");
    });
  await changeZoom("zoom-reset");
  await screen.findByText("Could not save zoom");
  expect(currentZoom().percent).toBe(100);
  expect(localStorage.getItem(key)).toBe("110");
  await changeZoom("zoom-reset");
  expect(screen.getByText("Zoom 100%")).toBeTruthy();
  expect(localStorage.getItem(key)).toBe("100");
  expect(write).toHaveBeenCalledTimes(2);
  session.abort();
  session = new AbortController();
  await startZoom(session.signal);
  expect(currentZoom().percent).toBe(100);
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1]);
});

test.each(["removed", "disabled"])(
  "returns focus to the dialog when the opener is %s",
  async (reason) => {
    await startZoom(session.signal);
    const dialog = document.createElement("dialog");
    dialog.open = true;
    dialog.tabIndex = -1;
    const back = document.createElement("button");
    dialog.append(back);
    document.body.append(dialog);
    try {
      back.focus();
      await changeZoom("zoom-in");
      await screen.findByText("Zoom 110%");
      screen.getByRole("button", { name: "Reset" }).focus();
      if (reason === "removed") back.remove();
      else back.disabled = true;
      await changeZoom("zoom-reset");
      expect(document.activeElement).toBe(dialog);
    } finally {
      session.abort();
      dialog.remove();
    }
  },
);

test("a workspace error returns focus to navigation when zoom hides the sidebar", async () => {
  await startZoom(session.signal);
  render(
    <>
      <button type="button">Switch team</button>
      <button type="button" data-window-focus-target>
        Account
      </button>
    </>,
  );
  const team = screen.getByText("Switch team");
  team.focus();
  await changeZoom("zoom-out");
  await screen.findByText("Zoom 90%");
  screen.getByRole("button", { name: "Reset" }).focus();
  team.hidden = true;
  // JSDOM cannot model a display:none layout transition.
  vi.spyOn(team, "focus").mockImplementation(() => {});
  render(
    <FeedbackNotice tone="error" role="alert">
      Offline
    </FeedbackNotice>,
  );
  await waitFor(() =>
    expect(document.activeElement).toBe(screen.getByText("Account")),
  );
});

test("Appearance Reset stays available until the visible level is saved", async () => {
  const key = "ummka.appearance.zoom";
  localStorage.setItem(key, "110");
  await startZoom(session.signal);
  render(<DesktopZoom language="en" />);
  vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
    throw Error("storage");
  });
  const reset = screen.getByRole("button", { name: "Reset zoom" });
  await act(async () => reset.click());
  expect(await screen.findByText("Could not save zoom")).toBeTruthy();
  expect(screen.getByText("100%")).toBeTruthy();
  expect(reset.getAttribute("aria-disabled")).toBe("false");
  await act(async () => reset.click());
  expect(reset.getAttribute("aria-disabled")).toBe("true");
  expect(localStorage.getItem(key)).toBe("100");
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1, 1]);
});

test("an early error takes the visual slot without cancelling the zoom announcement", async () => {
  await startZoom(session.signal);
  await changeZoom("zoom-in");
  const region = screen.getByRole("status");
  expect(region.textContent).toBe("");
  const error = render(
    <FeedbackNotice tone="error" role="alert">
      Offline
    </FeedbackNotice>,
  );
  await waitFor(() => expect(region.textContent).toBe("Zoom 110%"));
  expect(region.isConnected).toBe(true);
  expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  expect(screen.getByRole("alert").hasAttribute("data-feedback-covered")).toBe(
    false,
  );
  error.unmount();
  await changeZoom("zoom-in");
  expect(await screen.findByText("Zoom 125%")).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Reset" }).disabled,
  ).toBe(false);
});

test("Appearance can save the actual 100% after native restoration fails", async () => {
  const key = "ummka.appearance.zoom";
  localStorage.setItem(key, "110");
  host.setZoom.mockRejectedValueOnce(new Error("host"));
  await startZoom(session.signal);
  render(<DesktopZoom language="en" />);
  expect(await screen.findByText("Could not change zoom")).toBeTruthy();
  expect(screen.getByText("100%")).toBeTruthy();
  expect(localStorage.getItem(key)).toBe("110");
  const reset = screen.getByRole("button", { name: "Reset zoom" });
  expect(reset.getAttribute("aria-disabled")).toBe("false");
  await act(async () => reset.click());
  expect(reset.getAttribute("aria-disabled")).toBe("true");
  expect(localStorage.getItem(key)).toBe("100");
  expect(host.setZoom.mock.calls.flat()).toEqual([1.1]);
});
