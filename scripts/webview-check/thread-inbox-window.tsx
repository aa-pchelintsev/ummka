import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { isAndroid } from "../../src/build-platform.ts";
import { clampedTimelineOffset } from "../../src/channels/timeline-scroll-range.ts";
import {
  isWithinFollowDistance,
  positionTimelineTarget,
} from "../../src/channels/timeline-viewport.ts";
import {
  connectInstallation,
  forgetInstallation,
  readInstallationSelection,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { quoteForOpening } from "../../src/mattermost/saved-permalink-quotes.ts";
import { openChannelNavigation } from "./account-team-window.tsx";
import { checkArchiveChannelWindow } from "./archive-channel-window.ts";
import {
  channelTouchPoint,
  type NativeTouchPoint,
  tapChannelControl,
} from "./channel-fixture-touch.ts";
import { checkCreateChannelWindow } from "./create-channel-window.ts";
import { checkEditChannelWindow } from "./edit-channel-window.ts";
import { fixtureStep } from "./fixture-step.ts";
import {
  checkThreadPermalink,
  openThreadFromMessageMenu,
} from "./published-post-actions.ts";
import {
  waitForNativeMinimize,
  withVisibleTestWindow,
} from "./visible-window.ts";

// DOM emulators do not implement scroll clamping. Compare against the
// native viewport at the subpixel sizes used by channels and threads.
function checkTimelineScrollRange() {
  const pane = document.createElement("section");
  pane.className = "timeline-scroll";
  pane.style.cssText =
    "position:fixed;top:15.5px;left:-200px;visibility:hidden;width:120px;height:80.5px;";
  const content = document.createElement("div");
  pane.append(
    document.createElement("span"),
    content,
    document.createElement("span"),
  );
  document.body.append(pane);
  try {
    for (const zoom of ["1", "1.25", "4"]) {
      pane.style.zoom = zoom;
      const marker = document.createElement("div");
      content.style.cssText = "height:320px;position:relative;";
      marker.style.cssText = "position:absolute;top:160px;height:20px;";
      content.append(marker);
      for (const position of ["center", 16] as const) {
        positionTimelineTarget(pane, marker, position);
        const box = pane.getBoundingClientRect();
        const row = marker.getBoundingClientRect();
        const expected =
          position === "center"
            ? (box.height - row.height) / 2
            : position * (pane.currentCSSZoom ?? 1);
        if (
          Math.abs(row.top - box.top - expected) >
          1.1 * (pane.currentCSSZoom ?? 1)
        )
          throw Error(
            `Timeline target at zoom ${zoom} and position ${position}`,
          );
      }
      marker.remove();
      content.removeAttribute("style");
      for (const height of ["210.5px", "210.75px"]) {
        content.style.height = height;
        pane.scrollTop = pane.scrollHeight;
        const end = pane.scrollTop;
        if (!end) throw Error("Expected an overflowing test timeline");
        const scale = window.devicePixelRatio * (pane.currentCSSZoom ?? 1);
        for (const distance of isAndroid ? [59, 60, 61] : [9, 10, 11]) {
          pane.scrollTop = end - distance / (isAndroid ? scale : 1);
          const before = pane.scrollTop;
          // Read the position the current engine can actually represent.
          const gap = end - before;
          const shouldFollow = isAndroid
            ? Math.round(gap * scale) <= 60
            : Number(gap.toFixed(4)) <= 10;
          if (
            isWithinFollowDistance(pane) !== shouldFollow ||
            pane.scrollTop !== before
          )
            throw Error(`Follow distance at zoom ${zoom}, ${gap} CSS pixels`);
        }
        for (const target of [end - 1, end + 2]) {
          pane.scrollTop = target;
          const expected = pane.scrollTop;
          const measured = clampedTimelineOffset(pane, target);
          if (measured !== expected || pane.scrollTop !== expected)
            throw Error(
              `Scroll range at zoom ${zoom} and height ${height}: expected ${expected}, measured ${measured}`,
            );
        }
      }
    }
  } finally {
    pane.remove();
  }
}

async function checkThreadScrollViewport(
  pane: HTMLElement,
  overflowing: boolean,
) {
  const viewport = getComputedStyle(document.documentElement);
  const feed = pane.querySelector<HTMLElement>(".thread-feed");
  const workspace = pane.closest(".channels-frame");
  if (!workspace || !feed || feed.clientHeight <= 0)
    throw Error("Missing the thread scroll viewport");
  if (
    viewport.overflowY !== "hidden" ||
    (CSS.supports("overscroll-behavior-y", "none") &&
      viewport.overscrollBehaviorY !== "none")
  )
    throw Error("Scrolling a thread must not move the workspace viewport");

  const workspaceTop = workspace.getBoundingClientRect().top;
  let moved = false;
  const observeWorkspace = () => {
    moved ||=
      window.scrollY !== 0 ||
      workspace.getBoundingClientRect().top !== workspaceTop;
  };
  const top = feed.scrollTop;
  let wheeled = false;
  const observeWheel = (event: WheelEvent) => {
    wheeled ||= event.isTrusted && event.deltaY !== 0;
  };
  const paint = () =>
    new Promise<void>((ready) => {
      requestAnimationFrame(() => requestAnimationFrame(() => ready()));
    });
  const sendWheel = async (delta: number, phase = 0, momentum = 0) => {
    const box = feed.getBoundingClientRect();
    // Keep the pointer clear of the pane separator and scrollable message bodies.
    const x = box.left + 12;
    const y = box.top + Math.min(box.height / 2, 20);
    const target = document.elementFromPoint(x, y);
    if (!feed.contains(target))
      throw Error(
        `The wheel position hit ${target?.className} outside the thread`,
      );
    await invoke("check_thread_wheel", { x, y, delta, phase, momentum });
  };
  const wheel = async () => {
    wheeled = false;
    await sendWheel(180);
    await waitFor(
      () => {
        if (!wheeled)
          throw Error(
            `The native wheel did not reach the ${overflowing ? "overflowing" : "short"} thread`,
          );
      },
      { onTimeout: (error) => error },
    );
    // Let WKWebView settle native scrolling, including in the hidden fixture window.
    await new Promise<void>((settled) => setTimeout(settled, 100));
    observeWorkspace();
    if (moved) throw Error("The workspace moved during the wheel input");
  };
  feed.addEventListener("wheel", observeWheel, {
    capture: true,
    passive: true,
  });
  window.addEventListener("scroll", observeWorkspace);
  try {
    feed.scrollTop = 0;
    if (overflowing) {
      await paint();
      await wheel();
      await waitFor(
        () => {
          if (feed.scrollTop <= 0)
            throw Error(
              `The native wheel did not scroll the thread (${feed.clientHeight}/${feed.scrollHeight}px)`,
            );
        },
        {
          onTimeout: (error) => error,
        },
      );
      feed.scrollTop = feed.scrollHeight;
      await paint();
    }
    const edge = feed.scrollTop;
    await wheel();
    if (feed.scrollTop !== edge || moved)
      throw Error("The wheel moved the workspace or thread at the scroll edge");
    wheeled = false;
    const scrollPhase = { began: 1, changed: 2, ended: 4 };
    const momentumPhase = { began: 1, changed: 2, ended: 3 };
    for (const [delta, phase, momentum] of [
      [20, scrollPhase.began, 0],
      [100, scrollPhase.changed, 0],
      [0, scrollPhase.ended, 0],
      [60, 0, momentumPhase.began],
      [30, 0, momentumPhase.changed],
      [0, 0, momentumPhase.ended],
    ]) {
      await sendWheel(delta, phase, momentum);
      await new Promise<void>((sampled) => setTimeout(sampled, 25));
      observeWorkspace();
    }
    if (!wheeled)
      throw Error("The native trackpad gesture did not reach the thread");
    if (moved) throw Error("The workspace moved during trackpad overscroll");
  } finally {
    feed.removeEventListener("wheel", observeWheel, true);
    window.removeEventListener("scroll", observeWorkspace);
    feed.scrollTop = top;
  }
}

async function controlStep(
  url: string,
  name:
    | "inbox-hold-open"
    | "inbox-open-started"
    | "inbox-release-open"
    | "inbox-hidden"
    | "inbox-read-received"
    | "inbox-back"
    | "revisit-start"
    | "revisit-hold"
    | "revisit-wait"
    | "revisit-release"
    | "revisit-end"
    | "inbox-verify"
    | "inbox-bulk-verify"
    | "directory-create-tap"
    | "directory-create-ime-back"
    | "directory-create-list-back"
    | "directory-create-back"
    | "directory-create-release"
    | "directory-create-verify"
    | "channel-edit-menu-back"
    | "channel-edit-ime-back"
    | "channel-edit-form-back"
    | "channel-edit-show-keyboard"
    | "channel-edit-keyboard-ready"
    | "channel-edit-ime-diagnostics"
    | "channel-edit-tap-action"
    | "channel-edit-verify"
    | "channel-archive-back"
    | "channel-archive-release"
    | "channel-archive-verify",
  locate?: () => Promise<NativeTouchPoint>,
) {
  const control = await openNativeRestConnection(url);
  try {
    const query = new URLSearchParams({ step: name });
    if (locate) query.set("point", (await locate()).join(","));
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?${query}`,
    );
    if (result.status !== 204)
      throw Error(`The native fixture did not confirm ${name}`);
  } finally {
    await control.close();
  }
}

// Profile resolution can reflow previews without changing the thread rows.
async function checkThreadPreviewAnchor() {
  if (!CSS.supports("overflow-anchor", "auto")) return;
  const list = document.createElement("div");
  list.className = "inbox-scroll";
  list.style.cssText =
    "position:fixed;inset:0 auto auto 0;width:180px;height:80px;opacity:0";
  const preview = document.createElement("span");
  preview.className = "inbox-excerpt panel-text--body";
  preview.textContent = "@vera";
  const reading = document.createElement("div");
  reading.style.height = "160px";
  reading.textContent = "Reading this thread";
  list.append(preview, reading);
  document.body.append(list);
  try {
    const height = preview.offsetHeight;
    list.scrollTop = height + 4;
    const top = reading.getBoundingClientRect().top;
    await new Promise((resolve) => setTimeout(resolve, 0));
    preview.textContent = "@Vera Alexandria Montgomery Walker";
    if (
      preview.offsetHeight <= height ||
      Math.abs(reading.getBoundingClientRect().top - top) > 1
    )
      throw Error(
        "A resolved mention above the viewport moved the reading row",
      );
  } finally {
    list.remove();
  }
}

async function checkEnlargedMentionCount(row: HTMLElement) {
  const author = await within(row).findByText("alexandria-montgomery");
  const badge = within(row).getByRole("img", { name: "Mentions: 99" });
  const pane = row.closest<HTMLElement>(".thread-inbox");
  const avatar = row.querySelector(".inbox-author");
  const date = row.querySelector("time");
  const slot = badge.closest(".inbox-row-indicator");
  const menu = row.parentElement?.querySelector(".inbox-actions-trigger");
  const count = badge.firstChild;
  if (
    !pane ||
    !avatar ||
    !date ||
    !slot ||
    !menu ||
    !(count instanceof Text) ||
    count.data !== "99"
  )
    throw Error("Missing the two-digit mention row in Threads");
  const html = document.documentElement;
  const previousWidth = pane.style.inlineSize;
  const previousFont = html.style.fontSize;
  const regularTextSize = parseFloat(getComputedStyle(badge).fontSize);
  try {
    pane.style.inlineSize = "min(320px, 100%)";
    html.style.fontSize = "250%";
    const avatarWidth = getComputedStyle(avatar).width;
    if (avatarWidth !== "18px")
      throw Error(
        `The compact Threads row requires an 18px avatar, got ${avatarWidth} at pane width ${pane.clientWidth}`,
      );
    const name = author.getBoundingClientRect();
    const time = date.getBoundingClientRect();
    const indicator = slot.getBoundingClientRect();
    const action = menu.getBoundingClientRect();
    const entry = row.getBoundingClientRect();
    const text = document.createRange();
    if (
      author.scrollWidth <= author.clientWidth ||
      Math.abs(
        parseFloat(getComputedStyle(badge).fontSize) - regularTextSize * 2.5,
      ) > 0.1 ||
      name.right > time.left ||
      // WebView can report slightly different floats for the same shared edge.
      time.right - indicator.left > 0.01 ||
      indicator.right > entry.right ||
      indicator.bottom > entry.bottom ||
      Math.abs(indicator.top - action.bottom - 8) > 0.1
    )
      throw Error(
        `Mention count at 250% must fit beside the time and below the menu: ${JSON.stringify({ name: name.toJSON(), time: time.toJSON(), action: action.toJSON(), indicator: indicator.toJSON(), entry: entry.toJSON() })}`,
      );
    // The React test covers count formatting. Compare both labels in this WebView.
    for (const label of ["99", "99+"]) {
      count.data = label;
      const marker = badge.getBoundingClientRect();
      text.selectNodeContents(badge);
      const ink = text.getBoundingClientRect();
      if (
        marker.left < indicator.left ||
        marker.right > indicator.right ||
        Math.abs(marker.left + marker.right - action.left - action.right) >
          0.1 ||
        ink.left < marker.left + 3.99 ||
        ink.right > marker.right - 3.99 ||
        ink.top < marker.top ||
        ink.bottom > marker.bottom
      )
        throw Error(
          `Mention label ${label} must fit in the enlarged badge: ${JSON.stringify({ marker: marker.toJSON(), ink: ink.toJSON() })}`,
        );
    }
  } finally {
    count.data = "99";
    pane.style.inlineSize = previousWidth;
    html.style.fontSize = previousFont;
  }
}

export async function checkThreadInboxWindow(url: string) {
  const original = await readInstallationSelection();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    ui = within(host);
  const android = isAndroid;
  const present =
    import.meta.env.UMMKA_INBOX_FOCUS === true ? getCurrentWindow() : null;
  let shown = false;
  const click = (el: HTMLElement) => flushSync(() => fireEvent.click(el));

  async function checkInbox() {
    checkTimelineScrollRange();
    await connectInstallation(url);
    flushSync(() => root.render(<App language="en" />));
    await ui.findByText("Town fixture message", {}, { timeout: 15000 });
    const channelDraft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    flushSync(() =>
      fireEvent.input(channelDraft, {
        target: { value: "Town draft for later" },
      }),
    );
    openChannelNavigation(host, "Channels");
    click(await ui.findByRole("button", { name: /^Threads/ }));
    const followed = await ui.findByRole("tab", { name: "Followed threads" });
    await ui.findByRole("button", { name: /Release checklist/ });
    click(ui.getByRole("tab", { name: /Unread/ }));
    await ui.findByRole("button", { name: /Release checklist/ });
    click(followed);
    const opener = await ui.findByRole("button", { name: /Release checklist/ });
    const row = opener.closest("li");
    if (!row) throw Error("Missing thread list row");
    const permalink = `${url}/browser/pl/${"s".repeat(26)}`;
    await checkThreadPermalink(
      within(row).getByRole("button", { name: "Discussion actions" }),
      permalink,
    );
    const preview = opener.querySelector(".inbox-excerpt");
    const previewTitle = preview?.querySelector("strong");
    if (
      !preview ||
      previewTitle?.textContent !== "Release checklist" ||
      getComputedStyle(previewTitle).fontSize !==
        getComputedStyle(preview).fontSize
    )
      throw Error("The thread preview should show a bold heading at body size");
    const rowStyle = getComputedStyle(opener);
    if (rowStyle.contentVisibility === "auto")
      throw Error(
        "A reordered thread row must paint without waiting for visibility tracking",
      );
    if (rowStyle.userSelect !== "none" && rowStyle.webkitUserSelect !== "none")
      throw Error("Dragging across thread navigation must not select its text");
    await checkEnlargedMentionCount(opener);
    await checkThreadPreviewAnchor();
    if (present) {
      await present.show();
      shown = true;
      await present.setFocus();
      await getCurrentWebview().setFocus();
      await waitForNativeMinimize(present, false);
      await controlStep(url, "inbox-hold-open");
    }
    opener.focus();
    click(opener);
    if (present) {
      await controlStep(url, "inbox-open-started");
      await present.minimize();
      await waitForNativeMinimize(present, true);
      await controlStep(url, "inbox-release-open");
    }
    const pane = await ui.findByRole("complementary", { name: "Thread" }),
      thread = within(pane);
    await thread.findByRole("heading", { name: "Release checklist", level: 2 });
    const marker = await thread.findByRole(
      "separator",
      { name: "Unread replies" },
      { timeout: 10000 },
    );
    await thread.findByText("A new answer from a teammate");
    if (!android) await checkThreadScrollViewport(pane, false);
    const field = await thread.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    flushSync(() =>
      fireEvent.input(field, { target: { value: "Design thread draft" } }),
    );
    if (!android) {
      if (document.hasFocus() || !opener.textContent?.includes("new reply"))
        throw Error("A hidden app window must leave this discussion unread");
      await controlStep(url, "inbox-hidden");
    }
    if (present) {
      await present.unminimize();
      await present.setFocus();
      await getCurrentWebview().setFocus();
    }
    if (android || present) {
      await waitFor(
        () => {
          if (document.visibilityState !== "visible" || !document.hasFocus())
            throw Error("The presented inbox window has no input focus");
          if (opener.textContent?.includes("new reply"))
            throw Error("Thread was not confirmed read");
        },
        { timeout: 5000 },
      );
    }
    if (
      !marker.isConnected ||
      !marker
        .closest(".thread-reply")
        ?.textContent?.includes("A new answer from a teammate")
    )
      throw Error("Read confirmation moved the original marker");
    const compact =
      (host.querySelector(".channels-frame")?.clientWidth ?? 0) <= 740;
    if (
      (opener.getClientRects().length === 0) !== compact ||
      (!compact && document.activeElement !== opener)
    )
      throw Error("Thread list focus or compact layout changed during opening");
    const actions = await thread.findByRole("button", {
      name: "Discussion actions",
    });
    await checkThreadPermalink(actions, permalink);
    click(actions);
    const menu = await ui.findByRole("dialog", { name: "Discussion actions" });
    const command = within(menu).getByRole("button", {
      name: android || present ? "Mark as unread" : "Mark as read",
    });
    if (
      android &&
      (command.getBoundingClientRect().height < 44 ||
        Math.abs(
          menu.getBoundingClientRect().bottom -
            document.documentElement.clientHeight,
        ) > 2)
    )
      throw Error(
        "The phone must show a bottom action menu with a full-height touch target",
      );
    click(within(menu).getByRole("button", { name: "Close" }));
    if (
      document.activeElement !== actions ||
      field.value !== "Design thread draft" ||
      !marker.isConnected
    )
      throw Error(
        "Closing the discussion menu lost its opener, draft or reading position",
      );
    // The dot clears optimistically. Observe the actual receipt before the
    // next independent action changes this thread's membership.
    if (android || present) await controlStep(url, "inbox-read-received");
    const toggle = await thread.findByRole("button", {
      name: "Follow thread",
      pressed: true,
    });
    toggle.focus();
    click(toggle);
    await thread.findByRole("button", {
      name: "Follow thread",
      pressed: false,
    });
    await waitFor(() => {
      if (
        opener.isConnected ||
        field.value !== "Design thread draft" ||
        document.activeElement !== toggle
      )
        throw Error(
          "Unfollowing did not remove the row or moved the draft or focus",
        );
      if (
        host.querySelector('[role="tab"][id$="-unread"]')?.textContent !==
        "Unread"
      )
        throw Error("Unfollowing did not refresh the unread count");
    });
    click(toggle);
    await thread.findByRole("button", { name: "Follow thread", pressed: true });
    const restoredRow = await waitFor(() => {
      const row = host.querySelector<HTMLButtonElement>(
        `[data-inbox-id="${"s".repeat(26)}"]`,
      );
      if (!row?.textContent?.includes("Release checklist"))
        throw Error("Re-following did not restore the signed server row");
      return row;
    });
    if (
      field.value !== "Design thread draft" ||
      !marker.isConnected ||
      document.activeElement !== toggle
    )
      throw Error("Re-following moved the draft, unread marker or focus");
    if (android) await controlStep(url, "inbox-back");
    else click(thread.getByRole("button", { name: "Close thread" }));
    await waitFor(() => {
      if (
        pane.isConnected ||
        document.activeElement !== restoredRow ||
        !restoredRow.getClientRects().length
      )
        throw Error("Back did not restore the followed thread row");
    });
    openChannelNavigation(host, "Channels");
    click(ui.getByRole("button", { name: "Town Square" }));
    const restored = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    if (restored !== channelDraft || restored.value !== "Town draft for later")
      throw Error("Opening another channel’s thread lost the original draft");
    const account = await openAccountRestConnection(url, "f".repeat(26));
    try {
      const local = await account.readThreadWindow({
        teamId: "Team0123456789012345678901",
        channelId: "d".repeat(26),
        rootId: "s".repeat(26),
        collapsedThreads: true,
        position: { kind: "latest" },
        limit: 1,
      });
      if (
        local.kind !== "ready" ||
        local.down.kind !== "end" ||
        local.replies[0]?.message !== "A new answer from a teammate"
      )
        throw Error(
          "The new account connection could not read the committed thread tail",
        );
      const [linked] = await account.prepareOpeningPosts([
        {
          ...local.root,
          cards: [
            {
              fields: [],
              linkPreview: {
                kind: "permalink",
                team: "browser",
                channelName: "Design",
                channelType: "O",
                channelId: local.root.channelId,
                postId: local.replies[0].id,
              },
            },
          ],
        },
      ]);
      const reference = linked.cards?.[0].linkPreview;
      if (
        reference?.kind !== "permalink" ||
        quoteForOpening(reference)?.post.message !== local.replies[0].message
      )
        throw Error(
          "The native opening projection lost an accessible saved quote.",
        );
      await waitFor(async () => {
        const draft = await account.readDraft({
          channelId: "d".repeat(26),
          rootId: "s".repeat(26),
        });
        if (draft.message !== "Design thread draft")
          throw Error("The reply draft did not survive closing the thread");
      });
    } finally {
      await account.close();
    }
    await controlStep(url, "inbox-verify");
  }

  async function checkThreadRevisit() {
    await controlStep(url, "revisit-start");
    // Open a fresh workspace for this independently populated followed list.
    flushSync(() => root.render(<App key="six-visits" language="en" />));
    await ui.findByText("Town fixture message", {}, { timeout: 10000 });
    openChannelNavigation(host, "Channels");
    click(await ui.findByRole("button", { name: /^Threads/ }));
    const select = async (label: string) => {
      const opener = await ui.findByRole("button", {
        name: new RegExp("Discussion " + label),
      });
      if (!android) opener.focus({ preventScroll: true });
      click(opener);
      const pane = await ui.findByRole("complementary", { name: "Thread" });
      await within(pane).findByText(`Reading ${label} reply 1`);
      return pane;
    };
    const close = async (pane: HTMLElement) => {
      click(within(pane).getByRole("button", { name: "Close thread" }));
      await waitFor(() => {
        if (pane.isConnected) throw Error("The prior thread is still open");
      });
    };
    const pane = await fixtureStep("revisit-first", () => select("A"));
    const draft = "Return to this reply after five other discussions";
    const field = await within(pane).findByRole<HTMLTextAreaElement>(
      "textbox",
      { name: "Reply in thread…" },
    );
    flushSync(() => fireEvent.input(field, { target: { value: draft } }));
    const anchor = (element: HTMLElement) =>
      within(element)
        .getByText("Reading A reply 20")
        .closest<HTMLElement>("[data-post-id]");
    const row = anchor(pane);
    const feed = pane.querySelector<HTMLElement>(".thread-feed");
    if (!row || !feed) throw Error("Missing reading position");
    // This scenario compares the settled reading line across six visits. A
    // background WKWebView can suspend the entrance animation's finished promise.
    for (const motion of feed.getAnimations({ subtree: true })) {
      if (
        motion instanceof CSSAnimation &&
        motion.animationName === "thread-replies-enter"
      )
        motion.finish();
    }
    feed.scrollTop +=
      row.getBoundingClientRect().top -
      feed.getBoundingClientRect().top -
      feed.clientHeight / 4;
    fireEvent.scroll(feed);
    const top =
      row.getBoundingClientRect().top - feed.getBoundingClientRect().top;
    if (
      top < 0 ||
      top >= feed.clientHeight ||
      feed.scrollTop <= 0 ||
      feed.scrollTop + feed.clientHeight >= feed.scrollHeight - 2
    )
      throw Error(
        `The reading line is outside the scrollable middle: line=${top}, top=${feed.scrollTop}, viewport=${feed.clientHeight}, content=${feed.scrollHeight}`,
      );
    const compact =
      (host.querySelector(".channels-frame")?.clientWidth ?? 0) <= 740;
    if (compact) await close(pane);
    for (const label of "BCDEF") {
      const next = await fixtureStep("revisit-" + label.toLowerCase(), () =>
        select(label),
      );
      if (within(next).queryByDisplayValue(draft))
        throw Error("Another discussion displayed A’s draft");
      if (compact) await close(next);
    }
    await controlStep(url, "revisit-hold");
    try {
      const reading = await fixtureStep("revisit-return", () => select("A"));
      await fixtureStep("waiting-for-revalidation", () =>
        controlStep(url, "revisit-wait"),
      );
      await fixtureStep("restoring-reading-line", () =>
        waitFor(
          () => {
            const restored = anchor(reading);
            const scroller = reading.querySelector(".thread-feed");
            if (
              !restored ||
              !scroller ||
              Math.abs(
                restored.getBoundingClientRect().top -
                  scroller.getBoundingClientRect().top -
                  top,
              ) > 4
            )
              throw Error(
                `Returning across six discussions moved the reading line from ${top} to ${restored && scroller ? restored.getBoundingClientRect().top - scroller.getBoundingClientRect().top : "missing"}`,
              );
          },
          { timeout: 3000, onTimeout: (error) => error },
        ),
      );
      await within(reading).findByDisplayValue(draft);
      if (
        !android &&
        document.activeElement !==
          ui.getByRole("button", { name: /Discussion A/ })
      )
        throw Error(
          "Returning to the thread stole focus from the selected inbox row",
        );
      await fixtureStep("closing-revisited-thread", () => close(reading));
    } finally {
      await controlStep(url, "revisit-release");
    }
    await controlStep(url, "revisit-end");
    // The test server has restored the original inbox. Start a new workspace
    // so the six-discussion fixture cannot supply the next scenario's totals.
    flushSync(() => root.render(<App key="after-six-visits" language="en" />));
    await ui.findByText("Town fixture message", {}, { timeout: 10000 });
  }

  async function checkChannelThreadScroll() {
    const message = (
      await fixtureStep("channel-scroll-root", () =>
        ui.findByText("Town fixture message"),
      )
    ).closest("article");
    if (!message) throw Error("Missing the channel message");
    openThreadFromMessageMenu(
      within(message).getByRole("button", { name: /^Message actions/ }),
    );
    const pane = await fixtureStep("channel-scroll-pane", () =>
      ui.findByRole("complementary", { name: "Thread" }),
    );
    const thread = within(pane);
    await fixtureStep("channel-scroll-reply", () =>
      thread.findByText("Reply visible only inside Town’s thread"),
    );
    // Keep the discussion overflowing after WebKit measures its attachments.
    host.style.setProperty("--app-viewport-height", "380px");
    try {
      await fixtureStep("channel-scroll-wheel", () =>
        checkThreadScrollViewport(pane, true),
      );
    } finally {
      host.style.removeProperty("--app-viewport-height");
    }
    click(thread.getByRole("button", { name: "Close thread" }));
  }

  async function checkBulkRead() {
    openChannelNavigation(host, "Channels");
    click(await ui.findByRole("button", { name: /^Threads/ }));
    const all = await ui.findByRole("button", {
      name: "Mark all discussions as read",
    });
    await waitFor(() => {
      if (all.getAttribute("aria-disabled") === "true")
        throw Error("Waiting for the signed unread total");
    });
    click(all);
    const prompt = () =>
      ui.getByRole("dialog", { name: "Mark all discussions as read?" });
    if (
      android &&
      (prompt().dataset.presentation !== "task" ||
        Math.abs(prompt().getBoundingClientRect().bottom - window.innerHeight) >
          1)
    )
      throw Error(
        "Android bulk read confirmation must sit at the bottom of the window",
      );
    if (android) await controlStep(url, "inbox-back");
    else click(within(prompt()).getByRole("button", { name: "Cancel" }));
    await waitFor(() => {
      if (document.activeElement !== all || ui.queryByRole("dialog"))
        throw Error("Cancel must restore focus to the Threads header action");
    });
    click(all);
    click(within(prompt()).getByRole("button", { name: "Mark as read" }));
    await waitFor(() => {
      if (
        all.getAttribute("aria-disabled") !== "true" ||
        !ui.queryByText("Discussions you follow", { exact: true }) ||
        host.querySelector("[data-inbox-id][data-unread]")
      )
        throw Error("Waiting for signed bulk readback");
    });
    await controlStep(url, "inbox-bulk-verify");
    openChannelNavigation(host, "Channels");
    click(ui.getByRole("button", { name: "Town Square" }));
    await ui.findByText("Town fixture message");
  }

  async function checkCreation() {
    await checkCreateChannelWindow(
      host,
      android
        ? {
            open: (trigger) =>
              tapChannelControl(trigger, (locate) =>
                controlStep(url, "directory-create-tap", locate),
              ),
            dismissKeyboard: () =>
              controlStep(url, "directory-create-ime-back"),
            back: (layer) =>
              controlStep(
                url,
                layer === "list"
                  ? "directory-create-list-back"
                  : "directory-create-back",
              ),
          }
        : undefined,
      () => controlStep(url, "directory-create-release"),
    );
    await controlStep(url, "directory-create-verify");
  }

  async function checkEditing() {
    let keyboardDownHeight = 0;
    await checkEditChannelWindow(
      host,
      async (step, field) => {
        if (!android) {
          const target = document.activeElement;
          if (!(target instanceof HTMLElement))
            throw Error("No edit focus for Escape");
          flushSync(() => fireEvent.keyDown(target, { key: "Escape" }));
          return;
        }
        if (field) {
          const dialog = field.closest("dialog");
          await controlStep(url, "channel-edit-ime-back");
          if (!dialog?.open || document.activeElement !== field) {
            const focused = document.activeElement;
            throw Error(
              `The keyboard Back changed the edit form (dialog open=${dialog?.open}, field connected=${field.isConnected}, focus=${focused?.getAttribute("aria-label") ?? focused?.tagName})`,
            );
          }
        }
        await controlStep(url, step);
        if (step === "channel-edit-menu-back")
          keyboardDownHeight = window.visualViewport?.height ?? 0;
      },
      android
        ? async (name, action) => {
            try {
              // The trusted Edit menu activation opens the modal and focuses
              // its name. A second field tap can race the IME resize.
              await controlStep(url, "channel-edit-keyboard-ready");
              await tapChannelControl(
                action,
                (locate) => controlStep(url, "channel-edit-tap-action", locate),
                { field: name, closedHeight: keyboardDownHeight },
              );
            } catch (error) {
              try {
                await controlStep(url, "channel-edit-ime-diagnostics");
              } catch (diagnosticError) {
                console.error(
                  "Android edit IME diagnostics failed",
                  diagnosticError,
                );
              }
              throw error;
            }
          }
        : undefined,
      android
        ? async (trigger, composer) => {
            let keyboard: Parameters<typeof tapChannelControl>[2];
            if (composer) {
              const closedHeight = window.visualViewport?.height;
              if (!closedHeight) throw Error("Missing Android visual viewport");
              await controlStep(url, "channel-edit-show-keyboard", () =>
                channelTouchPoint(composer),
              );
              keyboard = { field: composer, closedHeight };
            }
            await tapChannelControl(
              trigger,
              (locate) => controlStep(url, "channel-edit-tap-action", locate),
              keyboard,
            );
          }
        : undefined,
    );
    await controlStep(url, "channel-edit-verify");
  }

  async function checkArchiving() {
    await checkArchiveChannelWindow(
      host,
      async () => {
        if (android) await controlStep(url, "channel-archive-back");
        else {
          const target = document.activeElement;
          if (!(target instanceof HTMLElement))
            throw Error("Archive dialog has no focus");
          flushSync(() => fireEvent.keyDown(target, { key: "Escape" }));
        }
      },
      () => controlStep(url, "channel-archive-release"),
    );
    await controlStep(url, "channel-archive-verify");
  }

  try {
    // The channel checks reuse this signed window, each with its own deadline.
    await fixtureStep("thread-inbox-window", checkInbox);
    await fixtureStep("six-thread-revisit", () =>
      withVisibleTestWindow(checkThreadRevisit),
    );
    if (!android)
      await fixtureStep("channel-thread-scroll", () =>
        withVisibleTestWindow(checkChannelThreadScroll),
      );
    await fixtureStep("inbox-bulk-read", checkBulkRead);
    await fixtureStep("channel-create-window", checkCreation);
    await fixtureStep("channel-edit-window", checkEditing);
    await fixtureStep("channel-archive-window", checkArchiving);
  } finally {
    if (present && shown) {
      if (await present.isMinimized()) await present.unminimize();
      await present.hide();
    }
    flushSync(() => root.unmount());
    host.remove();
    if (!original.installations.includes(url)) await forgetInstallation(url);
    if (original.selected && original.selected !== url)
      await selectInstallation(original.selected);
  }
}
