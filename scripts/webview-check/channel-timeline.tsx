import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isAndroid, isMobile } from "../../src/build-platform.ts";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { DisplayPreferences } from "../../src/channels/display-preferences.ts";
import { PublishedReaderWindow } from "../../src/channels/PublishedReaderWindow.tsx";
import {
  PostActionScope,
  usePostActionScope,
} from "../../src/channels/post-action-scope.ts";
import { setTimelineScrollTop } from "../../src/channels/timeline-viewport.ts";
import type { LocalChannelWindow } from "../../src/mattermost/local-history.ts";
import "../../src/channels/draft.css";

const groupedChannel = "b".repeat(26);
const noChange = () => {};
const savedPosts: Parameters<typeof usePostActionScope>[6] = {
  getSavedPostState: () => false,
  getSavedPostPresentation: () => "unsaved",
  isSavedPostPending: () => false,
  subscribeToSavedPostState: () => noChange,
  setPostSaved: async () => {},
};

function GroupedMessageActions({ children }: { children: ReactNode }) {
  const actions = usePostActionScope(
    groupedChannel,
    "https://example.test",
    "fixture",
    "a".repeat(26),
    "en",
    true,
    savedPosts,
    true,
    noChange,
    noChange,
  );
  return <PostActionScope value={actions}>{children}</PostActionScope>;
}

export async function checkChannelTimeline() {
  const fixture = document.createElement("div");
  if (isAndroid) fixture.dataset.android = "";
  // A simulated wide channel must not widen the mobile WebView's viewport.
  fixture.style.overflow = "clip";
  const host = document.createElement("div");
  host.style.height = "260px";
  fixture.append(host);
  document.body.append(fixture);
  const root = createRoot(host);
  const stamp = Date.UTC(2026, 10, 25, 12);
  const author = () => ({ name: "Ada Example" });
  const edgeReads: string[] = [];
  function draw(
    channelId: string,
    top: number,
    bottom: number,
    {
      historical = false,
      multipleDays = false,
      pageable = false,
      initialUnreadId,
      address,
      loadLatest,
    }: {
      historical?: boolean;
      multipleDays?: boolean;
      pageable?: boolean;
      initialUnreadId?: string;
      address?: Parameters<typeof ChannelTimeline>[0]["address"];
      loadLatest?: (signal: AbortSignal) => Promise<string | null>;
    } = {},
  ) {
    const posts: LocalChannelWindow["posts"] = [];
    for (let n = top; n >= bottom; n--)
      posts.push({
        id: String(n),
        channelId,
        userId: "ada",
        rootId: null,
        createAt:
          stamp + n * 1000 + (multipleDays ? Math.floor(n / 6) * 86400000 : 0),
        updateAt: stamp + n * 1000,
        editAt: 0,
        isPinned: false,
        type: "",
        hashtags: "",
        message: `Reading long messages ${n} ${"abc".repeat(65)}`,
        messageSource: null,
      });
    flushSync(() =>
      root.render(
        <ChannelTimeline
          channelId={channelId}
          initialUnreadId={initialUnreadId}
          address={address}
          locale="en"
          timeZone="UTC"
          offline={false}
          author={author}
          onLoadLatest={loadLatest}
          onReadEdge={
            pageable ? (side, id) => edgeReads.push(side + "/" + id) : undefined
          }
          page={{
            posts,
            older: pageable
              ? { kind: "more", postId: String(bottom) }
              : { kind: "end" },
            newer: historical
              ? { kind: "more", postId: String(top) }
              : { kind: "end" },
            firstInaccessiblePostTime: 0,
          }}
        />,
      ),
    );
  }
  try {
    for (const width of [320, 820]) {
      host.style.width = `${width}px`;
      const channel = `channel-${width}`;
      draw(channel, 40, 10);
      const pane = host.querySelector<HTMLElement>(".timeline-scroll");
      if (
        !pane ||
        pane.scrollTop <= 0 ||
        pane.scrollWidth > pane.clientWidth + 1
      )
        throw Error("timeline-initial-position");
      const atEnd = () =>
        Math.abs(pane.scrollHeight - pane.clientHeight - pane.scrollTop) < 2;
      if (!atEnd()) throw Error("timeline-cold-bottom");
      const row = host.querySelector<HTMLElement>('[data-post-id="25"]');
      if (!row) throw Error("timeline-reading-row");
      const offset = () =>
        row.getBoundingClientRect().top - pane.getBoundingClientRect().top;
      pane.scrollTop += offset() - 15;
      const anchor = offset();
      draw(channel, 40, 1);
      if (Math.abs(offset() - anchor) > 1 || atEnd())
        throw Error("timeline-prepend-anchor");
      draw(channel, 41, 1);
      if (Math.abs(offset() - anchor) > 1)
        throw Error("timeline-append-while-reading");
      pane.scrollTop = pane.scrollHeight;
      draw(channel, 42, 1);
      if (!atEnd()) throw Error("timeline-stay-at-bottom");
      const avatar = host
        .querySelector(".timeline-avatar")
        ?.getBoundingClientRect();
      const avatarSize = matchMedia("(max-width: 740px)").matches ? 30 : 34;
      if (avatar?.width !== avatarSize || avatar.height !== avatarSize)
        throw Error("timeline-avatar-slot");
      pane.scrollTop = 0;
      draw(`${channel}-next`, 30, 1);
      if (!atEnd()) throw Error("timeline-channel-change");
    }
    const pane = host.querySelector<HTMLElement>(".timeline-scroll");
    if (!pane) throw Error("Missing channel timeline");
    if (getComputedStyle(pane).isolation !== "isolate")
      throw Error("timeline-overlay-scrollbar-stacking");
    const row = (id: number) => {
      const element = pane.querySelector<HTMLElement>(`[data-post-id="${id}"]`);
      if (!element) throw Error(`Missing timeline row ${id}`);
      return element.getBoundingClientRect();
    };
    const offset = (id: number) =>
      row(id).top - pane.getBoundingClientRect().top;
    const bottomGap = () =>
      pane.scrollHeight - pane.clientHeight - pane.scrollTop;
    async function resize(width: number, height: number) {
      host.style.width = `${width}px`;
      host.style.height = `${height}px`;
      const until = performance.now() + 4000;
      while (true) {
        const box = host
          .querySelector(".timeline-scroll")
          ?.getBoundingClientRect();
        if (box?.width === width && box.height === height) break;
        if (performance.now() > until)
          throw Error(`Timeline did not resize to ${width} × ${height}`);
        await new Promise((resolve) => setTimeout(resolve, 16));
      }
    }
    draw("scroll-edges", 40, 1, { historical: true, pageable: true });
    setTimelineScrollTop(pane, (pane.scrollHeight - pane.clientHeight) / 2);
    pane.dispatchEvent(new Event("scroll"));
    if (edgeReads.length)
      throw Error("Programmatic placement loaded a channel page");
    for (const [direction, end] of [
      ["older", 0],
      ["newer", pane.scrollHeight],
    ] as const) {
      pane.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          deltaY: direction === "older" ? -600 : 600,
        }),
      );
      const lead = pane.clientHeight * 2.5;
      pane.scrollTop =
        direction === "older"
          ? lead
          : pane.scrollHeight - pane.clientHeight - lead;
      pane.dispatchEvent(new Event("scroll"));
      if (!edgeReads.at(-1)?.startsWith(`${direction}/`))
        throw Error(`Channel waited for the ${direction} edge`);
      pane.scrollTop = end;
      pane.dispatchEvent(new Event("scroll"));
      pane.dispatchEvent(new Event("scroll"));
    }
    if (edgeReads.join(",") !== "older/1,newer/40")
      throw Error("Unexpected channel scroll reads: " + edgeReads.join(","));
    const threadInput = document.createElement("button");
    fixture.append(threadInput);
    threadInput.focus();
    for (const [index, zoom] of [1, 1.25].entries()) {
      pane.style.zoom = String(zoom);
      draw(`linked-reply-${zoom}`, 60, 1, {
        historical: true,
        address: { requestId: 42 + index, anchorId: "25", threadContext: true },
      });
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      const context = row(25);
      const frame = pane.getBoundingClientRect();
      if (
        Math.abs(
          context.top + context.height / 2 - frame.top - frame.height / 2,
        ) > 2 ||
        document.activeElement !== threadInput
      )
        throw Error(
          `Channel root top ${context.top}, height ${context.height}, viewport ${frame.top} / ${frame.height}, scroll ${pane.scrollTop}, thread focus ${document.activeElement === threadInput}`,
        );
    }
    pane.style.removeProperty("zoom");
    threadInput.remove();
    let finishLatest: ((id: string) => void) | undefined;
    let latestRequests = 0;
    const loadLatest = () => {
      latestRequests++;
      return new Promise<string>((resolve) => {
        finishLatest = resolve;
      });
    };
    const jump = () =>
      host.querySelector<HTMLButtonElement>(".timeline-unread-jump");
    draw("jump-end", 40, 25, { historical: true, loadLatest });
    const button = jump();
    if (
      !button ||
      button.hidden ||
      button.getAttribute("aria-label") !== "Jump to latest message" ||
      button.dataset.tooltip !== "Jump to latest message"
    )
      throw Error("A historical window must offer a jump to the end");
    const touch = matchMedia("(max-width: 740px), (pointer: coarse)").matches;
    if (button.getBoundingClientRect().height < (touch ? 44 : 34))
      throw Error("The channel jump target is too small");
    button.focus({ preventScroll: true });
    flushSync(() => button.click());
    button.click();
    if (button.getAttribute("aria-busy") !== "true" || latestRequests !== 1)
      throw Error("An in-flight channel jump must keep one focused action");
    draw("jump-end", 45, 25, { loadLatest });
    finishLatest?.("45");
    const arrived = performance.now() + 2000;
    while (
      bottomGap() > 2 ||
      document.activeElement?.getAttribute("data-post-id") !== "45" ||
      !jump()?.hidden
    ) {
      if (performance.now() > arrived)
        throw Error("The channel jump did not reveal and focus the latest row");
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
    const checkShort = () => {
      const gap = pane.getBoundingClientRect().bottom - row(20).bottom;
      if (Math.abs(gap - 2) > 1)
        throw Error(
          `Short channel history should leave a 2px focus inset, got ${gap}px`,
        );
      const day = pane.querySelector(".timeline-day")?.getBoundingClientRect();
      if (!day || Math.abs(row(20).top - day.bottom) > 1)
        throw Error("Day separated from the only post");
    };
    draw("short", 20, 20);
    await resize(390, 450);
    checkShort();
    await resize(820, 320);
    checkShort();
    const composer = document.createElement("div");
    composer.className = "draft-wrap";
    const typing = document.createElement("div");
    typing.className = isMobile
      ? "composer-typing composer-typing--above"
      : "composer-typing";
    const field = document.createElement("div");
    field.className = "draft-box";
    field.append(document.createElement("textarea"));
    if (isMobile) composer.append(typing, field);
    else composer.append(field, typing);
    fixture.append(composer);
    fixture.style.height = `${fixture.getBoundingClientRect().height}px`;
    fixture.style.display = "flex";
    fixture.style.flexDirection = "column";
    host.style.flex = "1";
    host.style.minHeight = "0";
    const fieldTop = () => field.getBoundingClientRect().top;
    const editorGap = () => field.getBoundingClientRect().top - row(20).bottom;
    const idleFieldTop = fieldTop();
    const emptyGap = editorGap();
    if (Math.abs(emptyGap - 2) > 1)
      throw Error(
        `The idle editor should leave a 2px focus inset, got ${emptyGap}px`,
      );
    const height = () => typing.getBoundingClientRect().height;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (Math.abs(height() - (isMobile ? 0 : rem)) > 1)
      throw Error("Unexpected idle typing line height");
    async function setTyping(active: boolean) {
      typing.textContent = active ? "Ada is typing…" : "";
      typing.toggleAttribute("data-active", active);
      height();
      await Promise.all(
        typing.getAnimations().map((animation) => animation.finished),
      );
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      if (
        Math.abs(fieldTop() - idleFieldTop) > 0.5 ||
        Math.abs(bottomGap()) > 1
      )
        throw Error("Typing moved the field or lost the end of the timeline");
    }
    await setTyping(true);
    if (Math.abs(height() - (isMobile ? rem + 2 : rem)) > 1)
      throw Error("Unexpected active typing line height");
    if (isMobile) {
      if (Math.abs(editorGap() - emptyGap - rem - 2) > 1)
        throw Error("Mobile typing should open a line above the field");
    } else {
      const gap =
        typing.getBoundingClientRect().top -
        field.getBoundingClientRect().bottom;
      if (Math.abs(editorGap() - emptyGap) > 0.5 || Math.abs(gap - 2) > 1)
        throw Error("Desktop typing should stay 2px below the field");
    }
    await setTyping(false);
    if (Math.abs(editorGap() - emptyGap) > 0.5)
      throw Error("Clearing typing left a gap above the field");
    composer.remove();
    fixture.style.removeProperty("height");
    fixture.style.removeProperty("display");
    fixture.style.removeProperty("flex-direction");
    host.style.removeProperty("flex");
    host.style.removeProperty("min-height");
    draw("short", 65, 1);
    if (Math.abs(bottomGap()) > 1)
      throw Error("Lost end when short conversation grew");
    await resize(320, 530);
    if (Math.abs(bottomGap()) > 1)
      throw Error("Resizing at the end displaced the latest post");
    // Widening the pane rewraps the older posts above the partially visible row.
    pane.focus({ preventScroll: true });
    pane.scrollTop += offset(30) + 9;
    const readingPosition = () => ({
      offset: offset(30),
      scrollTop: pane.scrollTop,
      precedingHeight: row(30).top - row(1).top,
      viewportWidth: window.innerWidth,
    });
    const before = readingPosition();
    await resize(820, 440);
    const after = readingPosition();
    const measurements = JSON.stringify({ before, after });
    if (before.viewportWidth !== after.viewportWidth)
      throw Error(`Timeline resize changed the WebView width ${measurements}`);
    if (after.precedingHeight >= before.precedingHeight)
      throw Error(`Older messages did not rewrap ${measurements}`);
    if (Math.abs(after.offset - before.offset) > 1)
      throw Error(
        `Rewrapping older messages displaced the post being read ${measurements}`,
      );
    if (document.activeElement !== pane)
      throw Error("Rewrapping older messages moved focus out of the timeline");
    await resize(820, 280);
    if (Math.abs(offset(30) - before.offset) > 1)
      throw Error("Height change displaced the post being read");
    pane.scrollTop = 0;
    if (offset(1) < 0 || offset(1) >= pane.clientHeight)
      throw Error("First published message is unreachable");
    pane.scrollTop = pane.scrollHeight;
    if (row(65).bottom > pane.getBoundingClientRect().bottom + 1)
      throw Error("Last published message is unreachable");
    draw("short", 20, 20);
    checkShort();
    draw("older-page", 20, 20, { historical: true });
    if (
      offset(20) > pane.clientHeight / 2 ||
      !pane.textContent?.includes("Later messages")
    )
      throw Error("Older page with a continuation followed the live end");
    for (const width of [320, 820]) {
      await resize(width, 260);
      const focus: Element | null = document.activeElement;
      for (const zoom of [1, 1.25]) {
        pane.style.zoom = String(zoom);
        draw(`unread-${width}-${zoom}`, 55, 1, { initialUnreadId: "28" });
        const unread = pane.querySelector<HTMLElement>("[data-live-unread]");
        const offsetFromTop = () =>
          (unread?.getBoundingClientRect().top ?? 0) -
          pane.getBoundingClientRect().top;
        if (
          unread?.nextElementSibling?.getAttribute("data-post-id") !== "28" ||
          Math.abs(
            offsetFromTop() - zoom * Math.min(95, pane.clientHeight * 0.17),
          ) > 2 ||
          document.activeElement !== focus
        )
          throw Error("timeline-initial-unread-position");
        pane.scrollTop -= 80;
        const readingOffset = offsetFromTop();
        draw(`unread-${width}-${zoom}`, 55, 1, { initialUnreadId: "28" });
        if (Math.abs(offsetFromTop() - readingOffset) > 2)
          throw Error("timeline-repeat-unread-position");
      }
      pane.style.removeProperty("zoom");
    }
    draw("several-days", 46, 1, { multipleDays: true });
    for (const width of [390, 820]) {
      await resize(width, 260);
      for (const id of [20, 32, 14]) {
        pane.scrollTop += offset(id);
        const day = pane
          .querySelector(`[data-post-id="${id}"]`)
          ?.closest(".timeline-day-group");
        const tag = day?.querySelector(".timeline-day");
        if (!day || !tag) throw Error("Reading day missing");
        const top = pane.getBoundingClientRect().top;
        const pinned = [...pane.querySelectorAll(".timeline-day")].filter(
          (el) => Math.abs(el.getBoundingClientRect().top - top) <= 1,
        );
        if (pinned.length !== 1 || pinned[0] !== tag)
          throw Error("Only the day being read should stay at the top");
        const line = getComputedStyle(day, "::before");
        if (
          line.position !== "absolute" ||
          Math.abs(parseFloat(line.width) - pane.clientWidth) > 1 ||
          day.getBoundingClientRect().top >= top - 1
        )
          throw Error(
            "Date rule should scroll with its section and reach both edges",
          );
      }
    }
    draw("empty", 0, 1);
    const empty = pane
      .querySelector(".timeline-empty")
      ?.getBoundingClientRect();
    if (
      !empty ||
      empty.top - pane.getBoundingClientRect().top >= pane.clientHeight / 2
    )
      throw Error("Empty channel explanation moved away from the start");
    const grouped: LocalChannelWindow["posts"] = (
      [
        "standard",
        "standard",
        "standard",
        "standard",
        "standard",
        "standard",
        "important",
        "urgent",
        "standard",
      ] as const
    ).map((displayPriority, index) => ({
      id: String(index).padStart(26, "0"),
      channelId: groupedChannel,
      userId: index < 5 ? "ada" : "bob",
      rootId: null,
      createAt: stamp + index * 60_000,
      updateAt: stamp + index * 60_000,
      editAt: 0,
      isPinned: false,
      type: "",
      hashtags: "",
      message:
        index === 2 || index === 4 ? "```sh\nnpm test\n```" : "Short message",
      messageSource: null,
      displayPriority,
      aiAttribution: { kind: "none" },
      fromWebhook: false,
    }));
    for (const width of [390, 820]) {
      await resize(width, 260);
      for (const useMilitaryTime of [true, false]) {
        flushSync(() =>
          root.render(
            <DisplayPreferences
              value={{ useMilitaryTime, oneClickReactionsEnabled: true }}
            >
              <PublishedReaderWindow value={{ limit: 3, open: () => () => {} }}>
                <GroupedMessageActions>
                  <ChannelTimeline
                    channelId={groupedChannel}
                    locale="en"
                    timeZone="UTC"
                    offline={false}
                    author={() => ({ name: "Ada Example", isBot: false })}
                    page={{
                      posts: [...grouped].reverse(),
                      older: { kind: "end" },
                      newer: { kind: "end" },
                      firstInaccessiblePostTime: 0,
                    }}
                  />
                </GroupedMessageActions>
              </PublishedReaderWindow>
            </DisplayPreferences>,
          ),
        );
        const rows = [...host.querySelectorAll(".timeline-post")];
        const continued = rows
          .filter((row) => row.hasAttribute("data-continuation"))
          .map((row) => row.getAttribute("data-post-id"));
        const body = (row: Element) =>
          row.querySelector(".published-post")?.getBoundingClientRect();
        const first = body(rows[0]);
        const second = body(rows[1]);
        if (
          continued.join(",") !==
            [1, 2, 3, 4, 8].map((i) => grouped[i].id).join(",") ||
          !first ||
          !second ||
          Math.abs(first.left - second.left) > 0.5 ||
          rows[1].getBoundingClientRect().height >=
            rows[0].getBoundingClientRect().height ||
          rows[6].querySelector(".timeline-priority")?.textContent !==
            "Important" ||
          rows[7].querySelector(".timeline-priority")?.textContent !== "Urgent"
        )
          throw Error(
            "Grouped channel changed its aligned body or priority headings",
          );
        const codeBox = (row: Element) =>
          row
            .querySelector(".post-code-preview-box, .post-code-desktop > pre")
            ?.getBoundingClientRect();
        const code = codeBox(rows[2]);
        const endOfGroupCode = codeBox(rows[4]);
        const fourth = body(rows[3]);
        const codeMenu = rows[2].querySelector(".timeline-post-actions");
        const nextMenu = rows[3]
          .querySelector(".timeline-post-actions")
          ?.getBoundingClientRect();
        const newAuthorMenu = rows[5]
          .querySelector(".timeline-post-actions")
          ?.getBoundingClientRect();
        if (
          !code ||
          !endOfGroupCode ||
          !fourth ||
          !codeMenu ||
          !nextMenu ||
          !newAuthorMenu
        )
          throw Error("Missing grouped code, text or post menu");
        const usingMouse = matchMedia(
          "(hover: hover) and (pointer: fine)",
        ).matches;
        if (
          !usingMouse &&
          (nextMenu.top < code.bottom - 0.5 ||
            newAuthorMenu.top < endOfGroupCode.bottom - 0.5)
        )
          throw Error("A post menu crosses the preceding code box");
        if (!isAndroid && usingMouse) {
          const toolbarBox = (row: Element) =>
            row.querySelector(".timeline-post-tools")?.getBoundingClientRect();
          for (const index of [2, 4]) {
            const copy = rows[index]
              .querySelector(".post-code-copy-button")
              ?.getBoundingClientRect();
            const ownToolbar = toolbarBox(rows[index]);
            const nextToolbar = toolbarBox(rows[index + 1]);
            if (!copy || !ownToolbar || !nextToolbar)
              throw Error("Missing Copy code or a post toolbar");
            const center = copy.top + copy.height / 2;
            if (center < ownToolbar.bottom || center >= nextToolbar.top)
              throw Error("A post toolbar blocks the center of Copy code");
          }
          const wrapper = rows[2]
            .querySelector(".post-code-desktop")
            ?.getBoundingClientRect();
          if (!wrapper || code.right > wrapper.right + 0.5)
            throw Error("The code box exceeds the post body width");
        }
        if (isAndroid) {
          const button = rows[2]
            .querySelector(".post-code-preview")
            ?.getBoundingClientRect();
          if (
            !button ||
            button.height < 44 ||
            Math.abs(code.top - button.top) > 0.5 ||
            Math.abs(code.bottom - button.bottom) > 0.5
          )
            throw Error("A single-line code box should fill its touch target");
        }
        const compactTouch = matchMedia(
          "(max-width: 740px) and (pointer: coarse)",
        ).matches;
        if (usingMouse || compactTouch) {
          const expected = usingMouse ? 8 : 12;
          const gaps = [
            second.top - first.bottom,
            code.top - second.bottom,
            fourth.top - code.bottom,
          ];
          if (gaps.some((gap) => Math.abs(gap - expected) > 0.5))
            throw Error(
              `Expected ${expected}px gaps between grouped text and code, got ${gaps.join(", ")}px`,
            );
        }
        const clock = rows[1].querySelector(".timeline-continuation-time");
        if (!clock || !second) throw Error("Missing grouped channel clock");
        const glyphs = document.createRange();
        glyphs.selectNodeContents(clock);
        const gap = second.left - glyphs.getBoundingClientRect().right;
        if (
          gap < 0 ||
          (!useMilitaryTime &&
            Math.abs(gap - parseFloat(getComputedStyle(rows[1]).columnGap)) > 1)
        )
          throw Error("The grouped channel clock must clear the message body");
      }
    }
  } finally {
    root.unmount();
    fixture.remove();
  }
}
