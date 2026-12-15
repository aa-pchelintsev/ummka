import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";
import { checkFirstTeamChoice } from "./account-team-window.tsx";
import { checkAvailableDirectoryWindow } from "./available-directory-window.ts";
import { checkChannelFavorite } from "./channel-favorite.ts";
import { checkChannelNotificationsWindow } from "./channel-notifications-window.ts";
import {
  checkChannelFilePicker,
  checkThreadFilePicker,
} from "./composer-file-picker.ts";
import {
  checkComposerMentionPicker,
  checkComposerTools,
} from "./composer-tools.ts";
import { fixtureStep } from "./fixture-step.ts";
import { systemReply, systemRoot } from "./link-examples.ts";
import { checkOwnPresenceMenu } from "./own-presence-menu.ts";
import {
  checkAccountNotifications,
  checkBrowserAccountLanguage,
  checkCustomStatusEditor,
  checkEmoticonDisplay,
  checkOwnProfileEditor,
  checkPostPresenceSetting,
  setClickToReply,
} from "./own-profile-editor.ts";
import { checkDesktopEditPaste } from "./own-published-post.ts";
import {
  verifyAttachmentReturn,
  verifySearchAttachment,
} from "./published-attachments.ts";
import {
  checkRowPermalink,
  openThreadFromMessageMenu,
} from "./published-post-actions.ts";
import { tapQuickSwitchField } from "./quick-switch-touch.ts";
import { checkShortChannelSearch } from "./search-drawer-layout.ts";
import { checkSidebarCategory } from "./sidebar-category.ts";

async function checkSearchKeyboardResize(
  dialog: HTMLDialogElement,
  query: HTMLInputElement,
) {
  const root = document.documentElement;
  const previousFont = root.style.fontSize;
  const draft = query.value;
  try {
    dialog.style.width = "320px";
    dialog.style.padding = "24px";
    for (const [height, font] of [
      [160, 32],
      [260, 32],
      [256, 26],
      [400, 32],
      [260, 32],
      [160, 32],
    ]) {
      root.style.fontSize = font + "px";
      dialog.style.height = dialog.style.maxHeight = height + "px";
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
      const compact = height < 400;
      // ResizeObserver measures the new size before React commits the layout.
      await waitFor(
        () => {
          const actual = dialog.hasAttribute("data-compact");
          if (actual !== compact)
            throw Error(
              `Search layout at ${height}px: compact=${actual}, expected=${compact}, rendered height=${dialog.clientHeight}px`,
            );
        },
        { container: dialog, timeout: 3000 },
      );
      if (!dialog.open || !dialog.isConnected)
        throw Error(`Search dialog closed at keyboard height ${height}px`);
      if (query.value !== draft)
        throw Error(`Search draft changed at keyboard height ${height}px`);
      if (document.activeElement !== query)
        throw Error(`Search query lost focus at keyboard height ${height}px`);
      if (!compact) {
        const ui = within(dialog);
        const heading = ui.getByRole("heading", { level: 2 });
        const close = ui
          .getByRole("button", { name: /Close search|Закрыть поиск/ })
          .getBoundingClientRect();
        const text = document.createRange();
        text.selectNodeContents(heading);
        if (
          Array.from(text.getClientRects()).some(
            (r) =>
              r.right > close.left &&
              r.left < close.right &&
              r.top < close.bottom &&
              r.bottom > close.top,
          )
        )
          throw Error(`Search heading overlaps Close at height ${height}px`);
      }
    }
  } finally {
    root.style.fontSize = previousFont;
    dialog.style.removeProperty("padding");
    dialog.style.removeProperty("width");
    dialog.style.removeProperty("height");
    dialog.style.removeProperty("max-height");
  }
}

export function inspectChannelTable(table: ReturnType<typeof within>) {
  const score = table.getByRole("columnheader", { name: "Score" });
  if (
    score.getAttribute("scope") !== "col" ||
    getComputedStyle(score).textAlign !== "right"
  )
    throw Error(
      "Timeline table lost its accessible column header or alignment",
    );
}

export function inspectReplyTable(table: ReturnType<typeof within>) {
  const extraCell = table.getByRole("cell", { name: "Exact overflow cell" });
  if (!extraCell.querySelector("strong"))
    throw Error("Thread table lost the formatting of an extra cell");
  table.getByRole("columnheader", { name: "Reply col" });
}

function desktopTable(row: HTMLElement) {
  const content = within(row);
  if (content.queryByRole("button", { name: /^Open table:/ }))
    throw Error("Desktop replaced its inline table with a mobile preview");
  return within(content.getByRole("table"));
}

export function findThreadDraft(host: HTMLElement) {
  // Observe the workspace, not unrelated mutations elsewhere in the test
  // document. Check DOM identity before traversing the accessibility tree.
  return waitFor(
    () => {
      const pane = host.querySelector<HTMLElement>("aside.channels-thread");
      const reply = pane?.querySelector<HTMLElement>(
        `article[data-post-id="${systemReply}"]`,
      );
      const field = pane?.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Reply in thread…"]:enabled',
      );
      const visible = field && field.getClientRects().length > 0;
      if (!pane || !reply || !visible) {
        const notice = pane?.querySelector(".workspace-notice")?.textContent;
        const editor = field ? (visible ? "visible" : "hidden") : "absent";
        throw Error(
          `Thread draft pending (pane=${Boolean(pane)}, reply=${Boolean(reply)}, editor=${editor}, document=${document.visibilityState}${notice ? `, notice=${notice}` : ""})`,
        );
      }
      within(reply).getByText("Reply visible only inside Town’s thread");
      return { pane, thread: within(pane), field };
    },
    { container: host, timeout: 10_000, onTimeout: (error) => error },
  );
}

async function checkQuickSwitchIme(
  host: HTMLElement,
  picker: HTMLDialogElement,
  field: HTMLInputElement,
  before: number,
  nativeInput: (step: string, coordinates?: number[]) => Promise<void>,
) {
  const results = picker.querySelector<HTMLElement>(".quick-switch-results");
  const viewport = window.visualViewport;
  if (!results || !viewport) throw Error("Missing Quick Switch scroll surface");
  // Opening the dialog already focused the editor. Keep that check separate
  // from asking a physical tap to open the IME from a closed keyboard.
  within(picker).getByRole("button", { name: "Close" }).focus();
  await nativeInput("quick-switch-ime-ready");
  const devicePoint = (value: number) => Math.round(value * devicePixelRatio);
  const tap = await tapQuickSwitchField(field, viewport, before, (point) =>
    nativeInput("quick-switch-ime-show", point),
  );
  const query = "Quick Switch fixture";
  flushSync(() => fireEvent.input(field, { target: { value: query } }));
  const feeds = Array.from(
    host.querySelectorAll<HTMLElement>(".timeline-frame > .timeline-scroll"),
  );
  await waitFor(() => {
    const box = field.getBoundingClientRect();
    // The viewport and dialog can react to the IME before a timeline's
    // ResizeObserver fits the scroller and restores its reading position.
    const unfitted = feeds.find((feed) => {
      const frame = feed.parentElement?.getBoundingClientRect();
      if (!frame?.width || !frame.height) return false;
      const bounds = feed.getBoundingClientRect();
      return (
        Math.abs(bounds.width - frame.width) > 1 ||
        Math.abs(bounds.height - frame.height) > 1
      );
    });
    if (unfitted)
      throw Error(
        `Quick Switch needs the background ${unfitted.className} fitted after the IME resize`,
      );
    if (
      viewport.height >= before - 40 ||
      box.top < viewport.offsetTop ||
      box.bottom > viewport.offsetTop + viewport.height ||
      document.activeElement !== field ||
      window.scrollY !== 0 ||
      results.scrollHeight <= results.clientHeight
    )
      throw Error(
        `Quick Switch with docked IME: field=${box.top}..${box.bottom}, viewport=${viewport.offsetTop}+${viewport.height} (before ${before}), rootY=${window.scrollY}, results=${results.clientHeight}/${results.scrollHeight}, focus=${document.activeElement === field}; tap ${tap}`,
      );
  });
  const fixed = [
    document.documentElement,
    picker,
    field,
    ...picker.querySelectorAll("header, footer"),
    ...host.querySelectorAll(
      ".channels-bar, .channels-sidebar .channels-pane-body, .timeline-scroll, textarea",
    ),
  ];
  const position = () => [
    window.scrollY,
    viewport.offsetTop,
    viewport.height,
    ...fixed.flatMap((node) => {
      const box = node.getBoundingClientRect();
      return [box.top, box.bottom, node.scrollTop];
    }),
  ];
  const swipe = async (step: string, expectScroll: boolean) => {
    const box = results.getBoundingClientRect();
    const top = Math.max(box.top, viewport.offsetTop);
    const bottom = Math.min(box.bottom, viewport.offsetTop + viewport.height);
    const span = bottom - top;
    if (span < 60)
      throw Error(`Only ${span}px of results visible over the IME`);
    const start = results.scrollTop;
    const initial = position();
    const listeners = new AbortController();
    let touched = false;
    let moved = false;
    results.addEventListener(
      "pointerdown",
      (event) => {
        touched = event.isTrusted && event.pointerType === "touch";
      },
      { signal: listeners.signal },
    );
    results.addEventListener(
      "pointercancel",
      (event) => {
        moved = event.isTrusted && event.pointerType === "touch";
      },
      { signal: listeners.signal },
    );
    let displacement: number[] | undefined;
    let frame = requestAnimationFrame(function measure() {
      const current = position();
      if (current.some((value, index) => Math.abs(value - initial[index]) > 1))
        displacement ??= current;
      frame = requestAnimationFrame(measure);
    });
    try {
      await nativeInput(step, [
        devicePoint(box.left + box.width / 2),
        devicePoint(top + span * 0.8),
        devicePoint(top + span * 0.2),
      ]);
      await waitFor(() => {
        if (
          !touched ||
          !moved ||
          (expectScroll && results.scrollTop <= start + 8)
        )
          throw Error(
            `${step} did not reach the results as a native scroll gesture`,
          );
      });
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      if (
        displacement ||
        (!expectScroll && Math.abs(results.scrollTop - start) > 1)
      )
        throw Error(
          `${step} moved a fixed surface or the list past its edge: ${JSON.stringify(
            {
              surfaces: [
                "window / visualViewport",
                ...fixed.map((node) => `${node.tagName}.${node.className}`),
              ],
              initial,
              displacement,
              listBefore: start,
              listAfter: results.scrollTop,
            },
          )}`,
        );
    } finally {
      listeners.abort();
      cancelAnimationFrame(frame);
    }
  };
  await swipe("quick-switch-scroll-results", true);
  results.scrollTop = results.scrollHeight;
  if (
    Math.abs(results.scrollHeight - results.clientHeight - results.scrollTop) >
    1
  )
    throw Error("Quick Switch did not reach the end of the results");
  await swipe("quick-switch-scroll-edge", false);
  await nativeInput("quick-switch-ime-back");
  if (
    !picker.open ||
    !picker.isConnected ||
    document.activeElement !== field ||
    field.value !== query
  )
    throw Error("Android keyboard Back closed Quick Switch or lost its query");
}

export async function verifyWorkspaceBack(
  host: HTMLElement,
  port: string,
  opener: HTMLElement,
  channel: HTMLTextAreaElement,
) {
  const ui = within(host);
  const threadText = "Unsent reply kept while searching";
  const channelText = channel.value;
  const control = await fixtureStep("connect-workspace-back-driver", () =>
    openNativeRestConnection(`https://127.0.0.1:${port}`),
  );
  let trusted = 0;
  const mac = !navigator.userAgent.includes("Android");
  function observed(e: KeyboardEvent) {
    if (e.key === "Escape" && e.isTrusted) trusted++;
  }
  window.addEventListener("keydown", observed, true);
  async function press(step: string) {
    const previous = trusted;
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=back-${step}`,
    );
    if (response.status !== 204)
      throw Error("The native input driver did not accept " + step);
    if (mac)
      await waitFor(
        () => {
          if (trusted !== previous + 1)
            throw Error("Missing trusted Cocoa Escape for " + step);
        },
        { timeout: 4000 },
      );
  }
  async function dismissIme(step: string, field: HTMLElement) {
    const { left, top, width, height } = field.getBoundingClientRect();
    const x = Math.round((left + width / 2) * devicePixelRatio);
    const y = Math.round((top + height / 2) * devicePixelRatio);
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=${step}&case=${x},${y}`,
    );
    if (response.status !== 204)
      throw Error(
        `The native input driver could not dismiss the IME for ${step}`,
      );
  }
  try {
    const {
      field: reply,
      pane,
      thread,
    } = await fixtureStep("wait-for-thread-draft", () => findThreadDraft(host));
    flushSync(() => fireEvent.input(reply, { target: { value: threadText } }));
    if (!mac)
      await fixtureStep("back-reply-composer-keyboard", async () => {
        await dismissIme("composer-ime-back", reply);
        if (
          !pane.isConnected ||
          document.activeElement !== reply ||
          reply.value !== threadText ||
          channel.value !== channelText
        )
          throw Error("Keyboard Back left the reply editor or lost a draft");
      });
    await fixtureStep("composer-tools", () =>
      checkComposerTools({
        reply,
        channel,
        dismissKeyboard: mac
          ? undefined
          : (field) => dismissIme("emoji-ime-back", field),
        dismissPicker: () => press("composer-emoji"),
      }),
    );
    const replyRow = thread
      .getByText("Reply visible only inside Town’s thread")
      .closest("article");
    if (!replyRow) throw Error("Missing thread attachment row");
    await fixtureStep("return-from-reply-message-actions", async () => {
      await waitFor(() => {
        if (!replyRow.hasAttribute("data-continuation"))
          throw Error("The native Back control reply did not group");
      });
      const trigger = within(replyRow).getByRole("button", {
        name: /^Message actions(?: · .+)?$/,
      });
      const feed = replyRow.closest(".thread-feed");
      if (!feed) throw Error("Missing scroll region for native Back");
      const offset = () =>
        replyRow.getBoundingClientRect().top - feed.getBoundingClientRect().top;
      const before = offset();
      flushSync(() => fireEvent.click(trigger));
      const menu = within(document.body).getByRole("dialog", {
        name: "Message actions",
      });
      if (within(menu).queryByRole("button", { name: /thread/i }))
        throw Error("Replies inside a thread offered another thread action");
      await press("post-actions");
      await waitFor(() => {
        if (
          menu.isConnected ||
          document.activeElement !== trigger ||
          !pane.isConnected ||
          Math.abs(offset() - before) > 1 ||
          reply.value !== threadText ||
          channel.value !== channelText
        )
          throw Error("Returning from message actions lost focus or a draft");
      });
    });
    await fixtureStep("return-from-reply-attachment", () =>
      verifyAttachmentReturn(replyRow, "reply-photo.png", "1 KB", () =>
        press("attachment-reply"),
      ),
    );
    await fixtureStep("seek-private-reply-video", async () => {
      const tile = within(replyRow).getByRole("button", {
        name: /Open attachment clip\.mp4/,
      });
      flushSync(() => fireEvent.click(tile));
      const viewer = await within(document.body).findByRole("dialog", {
        name: "clip.mp4",
      });
      const player =
        await within(viewer).findByLabelText<HTMLVideoElement>("clip.mp4");
      await waitFor(
        () => {
          if (player.videoWidth !== 64 || player.duration < 2)
            throw Error("Waiting for private video metadata");
        },
        { timeout: 8000 },
      );
      if (!player.paused || !player.controls)
        throw Error("Video must open paused with controls");
      fireEvent.change(within(viewer).getByLabelText("Playback speed"), {
        target: { value: "1.5" },
      });
      player.currentTime = 2;
      await waitFor(
        () => {
          if (
            player.seeking ||
            player.readyState < 2 ||
            Math.abs(player.currentTime - 2) > 0.1 ||
            player.playbackRate !== 1.5
          )
            throw Error("Waiting for selected video frame and playback speed");
        },
        { timeout: 8000 },
      );
      if (!mac) {
        const expand = within(viewer).getByRole("button", {
          name: "Full screen",
        });
        flushSync(() => fireEvent.click(expand));
        await waitFor(() => {
          if (
            !viewer.hasAttribute("data-video-fullscreen") ||
            player.clientWidth < viewer.clientWidth - 2
          )
            throw Error("Video did not fill the Android viewer");
        });
      }
      await press("video-preview");
      if (!mac) {
        await waitFor(() => {
          if (!viewer.isConnected || !player.isConnected)
            throw Error("Back closed the video instead of leaving full screen");
          if (viewer.hasAttribute("data-video-fullscreen"))
            throw Error("Back did not exit video full screen");
          if (
            player.playbackRate !== 1.5 ||
            Math.abs(player.currentTime - 2) > 0.1
          )
            throw Error("Back changed the video position or playback speed");
        });
      }
      if (!mac)
        flushSync(() =>
          fireEvent.click(
            within(viewer).getByRole("button", { name: "Close" }),
          ),
        );
      await waitFor(() => {
        if (viewer.isConnected || document.activeElement !== tile)
          throw Error("Video did not restore file focus");
      });
    });
    if (
      !reply.isConnected ||
      reply.value !== threadText ||
      !channel.isConnected ||
      channel.value !== channelText
    )
      throw Error("Returning from the reply attachment lost a composer draft");
    const palette = ui.getByRole("button", { name: "Settings" });
    flushSync(() => fireEvent.click(palette));
    const appearanceDialog = await ui.findByRole("dialog", {
      name: "Settings",
    });
    if (
      appearanceDialog.matches(
        '[data-platform="android"][data-presentation="screen"]',
      ) &&
      getComputedStyle(appearanceDialog).animationName !== "none"
    )
      throw Error(
        "The Android Appearance window moves its system bar and controls on open",
      );
    const appearance = within(appearanceDialog);
    const appearanceTab =
      appearance.queryByRole("tab", { name: "Appearance" }) ??
      appearance.getByRole("button", { name: "Appearance" });
    flushSync(() => fireEvent.click(appearanceTab));
    const dark = appearance.getByRole("button", { name: "Dark" });
    const light = appearance.getByRole("button", { name: "Light" });
    const initialMode = appearance.getByRole("button", { pressed: true });
    const next =
      document.documentElement.dataset.appearance === "dark" ? light : dark;
    flushSync(() => fireEvent.click(next));
    await waitFor(() => {
      if (
        next.getAttribute("aria-pressed") !== "true" ||
        document.documentElement.dataset.appearance !==
          (next === dark ? "dark" : "light")
      )
        throw Error("The active workspace did not adopt the chosen appearance");
    });
    flushSync(() => fireEvent.click(initialMode));
    const backToSettings = appearance.queryByRole("button", { name: "Back" });
    if (backToSettings) flushSync(() => fireEvent.click(backToSettings));
    await press("appearance");
    await waitFor(() => {
      if (
        ui.queryByRole("dialog") ||
        document.activeElement !== palette ||
        !reply.isConnected ||
        reply.value !== threadText ||
        !channel.isConnected ||
        channel.value !== channelText
      )
        throw Error(
          "Appearance lost the active thread, composer drafts or toolbar focus",
        );
    });
    const closedHeight = window.visualViewport?.height ?? window.innerHeight;
    const search = ui.getByRole("button", { name: "Search" });
    const searchDrawer = ui.queryByRole("button", { name: "Open channels" });
    if (searchDrawer?.getClientRects().length) {
      flushSync(() => fireEvent.click(searchDrawer));
      if (searchDrawer.getAttribute("aria-expanded") !== "true")
        throw Error(
          "The channel drawer did not open before the toolbar search",
        );
    }
    flushSync(() => fireEvent.click(search));
    const form = within(
      await ui.findByRole("dialog", { name: "What are you looking for?" }),
    );
    flushSync(() =>
      fireEvent.input(form.getByRole("combobox"), {
        target: { value: "window fixture" },
      }),
    );
    const submit = form.getByRole<HTMLButtonElement>("button", {
      name: "Search",
    });
    await waitFor(() => {
      if (submit.disabled)
        throw Error("The toolbar search is not ready to submit");
    });
    flushSync(() => fireEvent.click(submit));
    const resultsNode = await waitFor(
      () => {
        const results = ui.queryByRole("complementary", {
          name: "Search results",
        });
        if (!results) {
          const issue = form.queryByRole("alert")?.textContent;
          throw Error(
            issue || "The submitted toolbar search has not opened its results",
          );
        }
        return results;
      },
      { timeout: 10000 },
    );
    if (
      !resultsNode.getClientRects().length ||
      searchDrawer?.getAttribute("aria-expanded") === "true"
    )
      throw Error(
        "Submitting the toolbar search left results behind the drawer",
      );
    const results = within(resultsNode);
    await results.findByRole("button", {
      name: "Search found this fixture post",
    });
    const layer = resultsNode.closest<HTMLElement>(".search-drawer-layer");
    if (layer?.dataset.layout === "anchored") {
      const field = search.closest(".channels-search-field");
      const editor = reply.closest(".draft-box");
      const channelHead = channel
        .closest(".channels-conversation")
        ?.querySelector(".channels-pane-head");
      const head = resultsNode.querySelector("header");
      const currentBack = () =>
        ui.getByRole("button", { name: /^Back to results, window fixture/ });
      if (
        !field ||
        !editor ||
        !head ||
        !channelHead ||
        layer.dataset.surface !== "thread"
      )
        throw Error(
          "The anchored results need the open thread, editor and toolbar",
        );
      const checkSeam = () =>
        waitFor(() => {
          const rem = Number.parseFloat(
            getComputedStyle(document.documentElement).fontSize,
          );
          const editorGap =
            editor.getBoundingClientRect().top -
            layer.getBoundingClientRect().bottom;
          const buttonGap =
            currentBack().getBoundingClientRect().left -
            field.getBoundingClientRect().right;
          if (
            reply.closest("[inert]") ||
            Math.abs(editorGap - (5 + 1.25 * rem)) > 1 ||
            Math.abs(
              head.getBoundingClientRect().bottom -
                channelHead.getBoundingClientRect().bottom,
            ) > 1 ||
            Math.abs(buttonGap - 20) > 1
          )
            throw Error(
              `Search misaligned over the thread: editor gap ${editorGap}, toolbar gap ${buttonGap}`,
            );
        });
      await checkSeam();
      const html = document.documentElement;
      const fontSize = html.style.fontSize;
      const frame = layer.closest<HTMLElement>(".channels-frame");
      if (!frame) throw Error("Missing Channels frame around results");
      const originalHeight = frame.style.height;
      const originalWidth = frame.style.width;
      const channelSend = channel
        .closest(".draft-box")
        ?.querySelector(".draft-send");
      if (!channelSend) throw Error("Missing send button beside thread search");
      try {
        html.style.fontSize = `${2 * Number.parseFloat(getComputedStyle(html).fontSize)}px`;
        await checkSeam();
        frame.style.height = "215px";
        await waitFor(() => {
          const list = resultsNode.querySelector(".search-result-list");
          if (!reply.closest("[inert]") || !list || list.clientHeight < 44)
            throw Error(
              "Short thread search needs a scrollable results list above the draft",
            );
        });
        frame.style.height = "260px";
        for (const width of [748, 820, 947, 976, 1024]) {
          frame.style.width = `${width}px`;
          await waitFor(() => {
            if (width < 976) {
              const thread = reply
                .closest(".channels-thread")
                ?.getBoundingClientRect();
              const drawer = layer.getBoundingClientRect();
              if (
                channel.getClientRects().length ||
                !thread ||
                thread.width === 0 ||
                Math.abs(drawer.width - thread.width) > 1 ||
                Math.abs(drawer.left - thread.left) > 1
              )
                throw Error(
                  `Search must cover the single thread at ${width}px`,
                );
              return;
            }
            for (const control of [channel, channelSend]) {
              const box = control.getBoundingClientRect();
              const hit = document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
              if (!control.contains(hit))
                throw Error(
                  `The channel editor beside thread search lost its target at ${width}px`,
                );
            }
          });
        }
        html.style.fontSize = fontSize;
        frame.style.width = "500px";
        await waitFor(() => {
          const back = currentBack();
          const glyph = back.querySelector("svg");
          const bounds = back.getBoundingClientRect();
          if (
            !glyph ||
            getComputedStyle(glyph).display === "none" ||
            bounds.height < 44 ||
            ![-21, 21].every((dy) =>
              back.contains(
                document.elementFromPoint(
                  bounds.left + bounds.width / 2,
                  bounds.top + bounds.height / 2 + dy,
                ),
              ),
            )
          )
            throw Error(
              "The compact Mac search return needs a 44px pointer target",
            );
        });
        frame.style.width = originalWidth;
        frame.style.height = originalHeight;
        await checkSeam();
      } finally {
        frame.style.width = originalWidth;
        frame.style.height = originalHeight;
        html.style.fontSize = fontSize;
      }
      await checkSeam();
    }
    const editQuery = results.getByRole("button", {
      name: /Edit.*window fixture/i,
    });
    flushSync(() => fireEvent.click(editQuery));
    const editedDialog = await ui.findByRole<HTMLDialogElement>("dialog", {
      name: "What are you looking for?",
    });
    const editedQuery =
      within(editedDialog).getByRole<HTMLInputElement>("combobox");
    const unsent = "not submitted";
    flushSync(() =>
      fireEvent.input(editedQuery, {
        target: { value: unsent },
      }),
    );
    if (!mac)
      await fixtureStep("back-search-keyboard", async () => {
        await checkSearchKeyboardResize(editedDialog, editedQuery);
        await dismissIme("search-ime-back", editedQuery);
        if (
          !editedDialog.open ||
          !editedDialog.isConnected ||
          document.activeElement !== editedQuery ||
          editedQuery.value !== unsent ||
          !resultsNode.isConnected
        )
          throw Error(
            "Keyboard Back closed the search editor or lost its query",
          );
      });
    await fixtureStep("back-search-dialog", () => press("dialog"));
    await waitFor(() => {
      if (
        ui.queryByRole("dialog") ||
        !resultsNode.getClientRects().length ||
        document.activeElement !== editQuery ||
        !results.getByText("window fixture")
      )
        throw Error(
          `Canceling search: dialog=${Boolean(ui.queryByRole("dialog"))} results=${Boolean(resultsNode.getClientRects().length)} focus=${document.activeElement?.className} query=${Boolean(results.queryByText("window fixture"))}`,
        );
    });
    await press("results");
    const { pane: restored, field: restoredField } =
      await findThreadDraft(host);
    await waitFor(() => {
      if (
        resultsNode.isConnected ||
        !restored.getClientRects().length ||
        document.activeElement !==
          ui.getByRole("button", {
            name: /^Back to results, window fixture/,
          }) ||
        restoredField.value !== threadText
      )
        throw Error(
          `Leaving search: resultsConnected=${resultsNode.isConnected} threadVisible=${Boolean(restored.getClientRects().length)} focus=${document.activeElement?.className} draft=${restoredField.value === threadText}`,
        );
    });
    await fixtureStep("return-from-quick-switch", async () => {
      const threadClose = within(restored).getByRole("button", {
        name: "Close thread",
      });
      threadClose.focus();
      flushSync(() =>
        fireEvent.keyDown(threadClose, {
          code: "KeyK",
          key: "k",
          metaKey: mac,
          ctrlKey: !mac,
        }),
      );
      const picker = await ui.findByRole<HTMLDialogElement>("dialog", {
        name: "Find a channel",
      });
      const field = within(picker).getByRole<HTMLInputElement>("combobox");
      if (document.activeElement !== field)
        throw Error("Opening Quick Switch did not focus its field");
      if (!mac) {
        const endpoint = `${control.basePath}/api/v4/system/ping`;
        await checkQuickSwitchIme(
          host,
          picker,
          field,
          closedHeight,
          async (step, point) => {
            const coordinates = point ? `&case=${point.join(",")}` : "";
            const response = await control.fetchApi(
              `${endpoint}?step=${step}${coordinates}`,
            );
            if (response.status !== 204)
              throw Error(`Native input failed: ${step}`);
          },
        );
      }
      await press("quick-switch");
      await waitFor(
        () => {
          if (
            picker.isConnected ||
            !restored.getClientRects().length ||
            document.activeElement !== threadClose ||
            restoredField.value !== threadText ||
            channel.value !== channelText
          )
            throw Error(
              "Closing the quick switcher lost thread focus or a draft",
            );
        },
        { container: host, timeout: 5000, onTimeout: (error) => error },
      );
    });
    await press("thread");
    await waitFor(() => {
      if (
        restored.isConnected ||
        !channel.getClientRects().length ||
        channel.value !== channelText ||
        document.activeElement !== opener
      )
        throw Error(
          "Leaving the thread lost the invoking post or channel draft",
        );
    });
    openThreadFromMessageMenu(opener);
    const { pane: reopened, field: reopenedField } =
      await findThreadDraft(host);
    await waitFor(() => {
      if (reopenedField.value !== threadText)
        throw Error("The saved thread draft did not reopen");
    });
    flushSync(() => fireEvent.input(reopenedField, { target: { value: "" } }));
    await press("reopened");
    await waitFor(() => {
      if (reopened.isConnected || document.activeElement !== opener)
        throw Error("The reopened thread did not return to the same post");
    });
    await checkChannelNotificationsWindow(host, press);
    const infoButton = ui.getByRole("button", { name: "Channel info" });
    flushSync(() => fireEvent.click(infoButton));
    const info = within(
      await ui.findByRole("complementary", { name: "About this channel" }),
    );
    await info.findByText("30");
    const settings = await info.findByRole("button", {
      name: /Notifications.*Custom channel setting/,
    });
    flushSync(() => fireEvent.click(settings));
    const settingsDialog = within(
      await ui.findByRole("dialog", { name: "Notifications" }),
    );
    await settingsDialog.findByRole("checkbox", { name: /Mute channel/ });
    await press("info-notifications");
    await waitFor(() => {
      if (ui.queryByRole("dialog") || document.activeElement !== settings)
        throw Error("Channel information lost the notification row on Back");
    });
    await press("info-panel");
    await waitFor(() => {
      if (
        ui.queryByRole("complementary", { name: "About this channel" }) ||
        document.activeElement !== infoButton ||
        !channel.isConnected ||
        channel.value !== channelText
      )
        throw Error(
          "Channel information did not return to its opener and channel draft",
        );
    });
    if (!mac)
      await fixtureStep("channel-drawer-native-back", async () => {
        const bear = ui.getByRole("button", { name: "Open channels" });
        const feed = opener.closest(".timeline-scroll");
        if (!feed || bear.getAttribute("aria-expanded") !== "false")
          throw Error("Expected the channel with its drawer closed");
        const offset = () =>
          opener.getBoundingClientRect().top - feed.getBoundingClientRect().top;
        const before = offset();
        await press("channel-drawer-open");
        await waitFor(() => {
          if (bear.getAttribute("aria-expanded") !== "true")
            throw Error("Android Back did not open the channel drawer");
          ui.getByRole("button", { name: /Town Square/, current: "page" });
        });
        await press("channel-drawer-close");
        await waitFor(() => {
          if (
            bear.getAttribute("aria-expanded") !== "false" ||
            document.activeElement !== bear ||
            !channel.getClientRects().length ||
            channel.value !== channelText ||
            !opener.isConnected ||
            Math.abs(offset() - before) > 1
          )
            throw Error(
              "Closing the channel drawer lost focus or reading state",
            );
        });
      });
    const mobileNav = ui.queryByRole("button", { name: "Channels" });
    if (mobileNav) flushSync(() => fireEvent.click(mobileNav));
    const directory = ui.getByRole("button", { name: /^Team menu,/ });
    flushSync(() => fireEvent.click(directory));
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Channel directory" })),
    );
    const catalog = within(await ui.findByRole("main", { name: "Directory" }));
    const title = catalog.getByRole("heading", { level: 1, name: "Directory" });
    if (document.activeElement !== title || channel.getClientRects().length)
      throw Error("The catalog did not take focus from the channel");
    const bear = ui.queryByRole("button", { name: "Open channels" });
    if (mobileNav && bear) {
      flushSync(() => fireEvent.click(bear));
      if (bear.getAttribute("aria-expanded") !== "true")
        throw Error(
          "The bear did not reveal the channel drawer over Directory",
        );
      flushSync(() => fireEvent.click(directory));
      flushSync(() =>
        fireEvent.click(ui.getByRole("button", { name: "Channel directory" })),
      );
      if (
        bear.getAttribute("aria-expanded") !== "false" ||
        !title.getClientRects().length
      )
        throw Error(
          "Selecting Directory again did not reveal the open catalog",
        );
    }
    await press("directory");
    await waitFor(() => {
      if (
        document.activeElement !== directory ||
        directory.getClientRects().length === 0
      )
        throw Error(
          "Directory Back did not restore focus to its visible sidebar entry",
        );
    });
    const category = ui.getByRole("button", { name: "Actions for Channels" });
    flushSync(() => fireEvent.click(category));
    const sort = () =>
      within(ui.getByRole("dialog")).getByRole("button", { name: /^Sort by/ });
    flushSync(() => fireEvent.click(sort()));
    await ui.findByRole("dialog", { name: "Sort by" });
    await press("category-sort");
    await waitFor(() => {
      if (document.activeElement !== sort())
        throw Error("Back from sorting did not focus the category menu action");
    });
    await press("category-menu");
    await waitFor(() => {
      if (ui.queryByRole("dialog") || document.activeElement !== category)
        throw Error("Back from the category menu did not return to its opener");
    });
    flushSync(() => fireEvent.click(directory));
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Channel directory" })),
    );
    const joined = within(await ui.findByRole("list", { name: "My channels" }));
    flushSync(() =>
      fireEvent.click(
        joined.getByRole("button", { name: "Town Square, Public channel" }),
      ),
    );
    await waitFor(() => {
      if (!channel.getClientRects().length || channel.value !== channelText)
        throw Error("Reopening the channel from the directory lost its draft");
    });
    await fixtureStep("team-choice-native-back", async () => {
      const nav = ui.queryByRole("button", { name: "Channels" });
      if (nav) flushSync(() => fireEvent.click(nav));
      const trigger = ui.getByRole("button", { name: /^Team menu,/ });
      flushSync(() => fireEvent.click(trigger));
      flushSync(() =>
        fireEvent.click(ui.getByRole("button", { name: "Teams and servers" })),
      );
      const direct = ui.getByRole("dialog", { name: "Teams and servers" });
      await press("team-choice-direct");
      await waitFor(() => {
        if (
          document.activeElement !==
          ui.getByRole("button", { name: "Teams and servers" })
        )
          throw Error("Team choice Back did not focus the team menu action");
      });
      await press("team-menu");
      await waitFor(() => {
        if (
          direct.isConnected ||
          document.activeElement !== trigger ||
          !channel.isConnected ||
          channel.value !== channelText
        )
          throw Error(
            "Team choice Back lost the team button or the channel draft",
          );
      });
      const avatar = ui.getByRole("button", { name: "Account" });
      flushSync(() => fireEvent.click(avatar));
      const original = ui.getByRole("dialog");
      if (within(original).queryByRole("button", { name: "Teams and servers" }))
        throw Error("Account menu duplicates team navigation");
      await press("team-choice-account");
      await waitFor(() => {
        if (
          original.isConnected ||
          document.activeElement !== avatar ||
          !channel.isConnected ||
          channel.value !== channelText
        )
          throw Error(
            "Returning from the account menu lost the avatar or the channel draft",
          );
      });
      if (nav) {
        flushSync(() =>
          fireEvent.click(
            ui.getByRole("button", { name: /Town Square/, current: "page" }),
          ),
        );
      }
    });
  } finally {
    window.removeEventListener("keydown", observed, true);
  }
  await fixtureStep("close-workspace-back-driver", control.close);
}

export async function checkDesktopBack(port: string, server: string) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await fixtureStep("mount-desktop-workspace", () =>
    flushSync(() => root.render(<App language="en" />)),
  );
  const ui = within(host);
  await checkFirstTeamChoice(host, server);
  const town = (
    await fixtureStep("wait-for-town-message", () =>
      ui.findByText("Town fixture message", {}, { timeout: 10000 }),
    )
  ).closest("article");
  if (!town)
    throw Error("The desktop channel did not render the fixture message");
  await fixtureStep("copy-desktop-channel-permalink", () => {
    inspectChannelTable(desktopTable(town));
    within(town).getByText("Workspace release status");
    within(town).getByText("Current build passed");
    return checkRowPermalink(town, `${server}/browser/pl/${systemRoot}`);
  });
  const channel = await fixtureStep("wait-for-town-draft", () =>
    ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    }),
  );
  await fixtureStep("desktop-click-to-reply-setting", async () => {
    if (!town.hasAttribute("data-body-opens-thread"))
      throw Error("The desktop body gesture is unavailable by default");
    await setClickToReply(host, false);
    flushSync(() =>
      fireEvent.click(within(town).getByText("Town fixture message"), {
        detail: 1,
      }),
    );
    if (
      town.hasAttribute("data-body-opens-thread") ||
      ui.queryByRole("button", { name: "Close thread" })
    )
      throw Error("A desktop post still opens its thread with the setting off");
    await setClickToReply(host, true);
    await waitFor(() => {
      if (!town.hasAttribute("data-body-opens-thread"))
        throw Error("The desktop body gesture did not resume");
    });
  });
  await fixtureStep("browser-emoticon-display", () =>
    checkEmoticonDisplay(host, channel),
  );
  await fixtureStep("desktop-find-in-channel", async () => {
    const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
    try {
      channel.focus();
      const response = await control.fetchApi(
        `${control.basePath}/api/v4/system/ping?step=desktop-find`,
      );
      if (response.status !== 204) throw Error("Desktop Find input failed");
      const form = within(await ui.findByRole("dialog"));
      const query = form.getByRole<HTMLInputElement>("combobox");
      if (document.activeElement !== query || query.value !== "in:town-square ")
        throw Error("Desktop Find must focus the Town Square query");
      fireEvent.click(form.getByRole("button", { name: "Close search" }));
      await waitFor(() => {
        if (document.activeElement !== channel)
          throw Error("Closing Find must restore the channel editor");
      });
    } finally {
      await control.close();
    }
  });
  await fixtureStep("channel-file-picker", () =>
    checkChannelFilePicker(channel, server, port),
  );
  await fixtureStep("channel-mention-picker", () =>
    checkComposerMentionPicker(host, channel),
  );
  flushSync(() =>
    fireEvent.input(channel, {
      target: { value: "Unsent desktop channel draft" },
    }),
  );
  await fixtureStep("browser-account-display-language", () =>
    checkBrowserAccountLanguage(host, channel, port),
  );
  await fixtureStep("channel-favorite", () =>
    checkChannelFavorite(host, channel, false),
  );
  await fixtureStep("sidebar-custom-category", () =>
    checkSidebarCategory(host, channel, "macos"),
  );
  await fixtureStep("browser-set-own-presence", () =>
    checkOwnPresenceMenu(host, channel, port),
  );
  await fixtureStep("browser-own-profile-editor", () =>
    checkOwnProfileEditor(host, channel, port),
  );
  await fixtureStep("browser-account-notifications", () =>
    checkAccountNotifications(host, channel, port),
  );
  await fixtureStep("browser-post-presence-setting", () =>
    checkPostPresenceSetting(host),
  );
  const opener = within(town).getByRole("button", { name: "Message actions" });
  await fixtureStep("open-desktop-thread", () =>
    openThreadFromMessageMenu(opener),
  );
  await fixtureStep("copy-desktop-reply-permalink", async () => {
    const { pane, thread, field } = await findThreadDraft(host);
    const reply = thread
      .getByText("Reply visible only inside Town’s thread")
      .closest("article");
    if (!reply) throw Error("The desktop reply is outside its published row");
    inspectReplyTable(desktopTable(reply));
    within(reply).getByText("Thread release status");
    within(reply).getByText("Reply build passed");
    await checkRowPermalink(reply, `${server}/browser/pl/${systemReply}`, true);
    await fixtureStep("thread-file-picker", () =>
      checkThreadFilePicker(field, server, port),
    );
    await checkDesktopEditPaste(pane);
  });
  await verifyWorkspaceBack(host, port, opener, channel);
  // Exercise the composer's cold catalog before the status picker shares it.
  await fixtureStep("browser-custom-status-editor", () =>
    checkCustomStatusEditor(host, port),
  );
  flushSync(() =>
    fireEvent.input(channel, {
      target: { value: "A multiline draft\n".repeat(12) },
    }),
  );
  flushSync(() => fireEvent.click(ui.getByRole("button", { name: "Search" })));
  const query = within(
    await ui.findByRole("dialog", { name: "What are you looking for?" }),
  );
  flushSync(() =>
    fireEvent.input(query.getByRole("combobox"), {
      target: { value: "window fixture" },
    }),
  );
  flushSync(() =>
    fireEvent.click(query.getByRole("button", { name: "Search" })),
  );
  if (document.visibilityState !== "visible")
    throw Error("The desktop file result needs a visible channel origin");
  await checkShortChannelSearch(host, channel);
  const results = await verifySearchAttachment(host, port, channel);
  flushSync(() =>
    fireEvent.click(results.getByRole("button", { name: "Close search" })),
  );
  await checkAvailableDirectoryWindow(host, port, server);
  root.unmount();
  host.remove();
}
