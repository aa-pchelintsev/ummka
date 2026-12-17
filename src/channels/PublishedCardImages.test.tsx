import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { isMobile } from "../build-platform.ts";
import {
  CardImagePostUnavailable,
  CardImageTemporarilyUnavailable,
} from "../mattermost/card-image-frame.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { ChannelTimeline } from "./ChannelTimeline.tsx";
import { MediaPreferences } from "./PostImageDisclosure.tsx";
import { CardImageConnection } from "./PublishedCardImages.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { PublishedPostCards } from "./PublishedPostCards.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { quoteSelection } from "./quote-selection.ts";
import * as scrollRange from "./timeline-scroll-range.ts";

const observers = new Set<(visible: boolean) => void>();
const layoutObservers = new Map<Element, ResizeObserverCallback>();

const channelId = "c".repeat(26);
const id = "p".repeat(26);
const post = { channelId, id, updateAt: 400 };
const picture = (title: string): IntegrationCard => ({
  title,
  image: { url: `https://example.invalid/${title}.png` },
  fields: [],
});
const sample = (red: number) => {
  const image = new Image();
  image.src = `ummka-image://localhost/${red}`;
  return {
    image,
    originalDigest: "same-original",
    sourceWidth: 24,
    sourceHeight: 48,
    format: "image/png" as const,
    url: image.src,
  };
};

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };

  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        layoutObservers.set(element, this.callback);
      }
      unobserve(element: Element) {
        layoutObservers.delete(element);
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      private readonly publish: (visible: boolean) => void;
      constructor(callback: IntersectionObserverCallback) {
        this.publish = (isIntersecting) =>
          callback(
            [{ isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {
        observers.add(this.publish);
      }
      disconnect() {
        observers.delete(this.publish);
      }
    },
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  observers.clear();
  layoutObservers.clear();

  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show(visible: boolean) {
  act(() => {
    for (const observe of observers) observe(visible);
  });
}

function cardReflow(card: Element) {
  const layout = layoutObservers.get(card);
  if (!layout) throw Error("Missing observer for the published card");
  act(() =>
    layout([{ target: card }] as ResizeObserverEntry[], {} as ResizeObserver),
  );
}

type Connection = NonNullable<
  ComponentProps<typeof CardImageConnection>["value"]
>["connection"];

function view(
  connection: Connection,
  cards: IntegrationCard[],
  updateAt = post.updateAt,
) {
  return (
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostCards
        cards={cards}
        post={{ ...post, updateAt }}
        locale="en"
        authorName="Build"
      />
    </CardImageConnection>
  );
}

function timeline(
  connection: Connection,
  cards: IntegrationCard[],
  {
    showNextPost,
    attachments,
  }: {
    showNextPost?: boolean;
    attachments?: LocalPost["attachments"];
  } = {},
) {
  const integrationPost = {
    ...post,
    userId: "author",
    createAt: 400,
    editAt: 0,
    type: "",
    rootId: null,
    message: "Earlier integration",
    messageSource: null,
    hashtags: "",
    isPinned: false,
    cards,
    attachments,
  };
  const followingPost = {
    ...integrationPost,
    id: "f".repeat(26),
    createAt: 401,
    updateAt: 401,
    message: "Following message",
    cards: [],
  };
  return (
    <CardImageConnection value={{ connection, modal() {} }}>
      <ChannelTimeline
        channelId={channelId}
        page={{
          posts: showNextPost
            ? [followingPost, integrationPost]
            : [integrationPost],
          older: { kind: "end" },
          newer: { kind: "end" },
          firstInaccessiblePostTime: 0,
        }}
        locale="en"
        timeZone="UTC"
        offline={false}
        author={() => ({ name: "Build" })}
      />
    </CardImageConnection>
  );
}

test("removing an image above the live viewport does not pull the reader off the end", async () => {
  let remove!: (value: null) => void;
  const delayed = new Promise<null>((resolve) => {
    remove = resolve;
  });
  const readImage = vi.fn().mockReturnValue(delayed);
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage, close: vi.fn() }),
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.matches(".published-card-image"))
        return new DOMRect(0, -340, 640, 320);
      if (this.matches("article")) return new DOMRect(0, -400, 640, 450);
      return new DOMRect(0, 0, 680, 400);
    },
  );
  const { container } = render(
    timeline(connection, [{ ...picture("Report"), footer: "Visible footer" }]),
  );
  const pane = screen.getByRole("region", { name: "Channel messages" });
  const placeholder = () => container.querySelector(".published-card-image");
  const height = () => (placeholder() ? 1500 : 1172);
  let scroll = 1100;
  Object.defineProperties(pane, {
    clientHeight: { value: 400 },
    scrollHeight: { get: height },
    scrollTop: {
      get: () => (scroll = Math.min(scroll, height() - 400)),
      set: (value: number) => {
        scroll = Math.max(0, Math.min(value, height() - 400));
      },
    },
  });
  fireEvent.scroll(pane);
  show(true);
  await waitFor(() => expect(readImage).toHaveBeenCalledTimes(1));
  expect(pane.scrollTop).toBe(1100);
  await act(async () => remove(null));
  expect(placeholder()).toBeNull();
  expect(pane.scrollTop).toBe(772);
});

test.each([
  {
    scene: "one image above reading and one below",
    firstTop: -340,
    delta: 328,
    precedingDelta: 0,
  },
  {
    scene: "both images above reading",
    firstTop: -740,
    delta: 656,
    precedingDelta: 0,
  },
  {
    scene: "the reading line between the cards",
    firstTop: -405,
    delta: 328,
    precedingDelta: 0,
    gap: true,
  },
  {
    scene: "the reading line above both cards",
    firstTop: 5,
    delta: 0,
    precedingDelta: 0,
    gap: true,
  },
  {
    scene: "the lower image still visible at the reading line",
    firstTop: -450,
    delta: 328,
    precedingDelta: 0,
    keepLower: true,
  },
  {
    scene: "the image at the reading line disappears",
    firstTop: -450,
    delta: 656,
    precedingDelta: 0,
  },
  {
    scene: "the lower thumbnail stays at the reading line",
    firstTop: -450,
    delta: 328,
    precedingDelta: 0,
    thumbnail: true,
  },
  {
    scene: "all visible parts disappear before the next visible post",
    firstTop: -510,
    delta: 656,
    precedingDelta: 0,
    nextPost: true,
  },
  {
    scene: "an earlier post also shrinks",
    firstTop: -340,
    delta: 388,
    precedingDelta: 60,
  },
  {
    scene: "the browser reports its clamp before resize",
    firstTop: -340,
    delta: 328,
    precedingDelta: 0,
    clamped: true,
  },
  {
    scene: "the reader moves during the commit",
    firstTop: -340,
    delta: -70,
    precedingDelta: 0,
    manualMove: true,
  },
])(
  "preserves reading across image removals with $scene",
  async ({
    firstTop,
    delta,
    precedingDelta,
    clamped,
    manualMove,
    gap,
    keepLower,
    thumbnail,
    nextPost,
  }) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const replies: ((value: null) => void)[] = [];
    const readImage = vi.fn(
      () => new Promise<null>((resolve) => replies.push(resolve)),
    );
    const connection = {
      openCardImageView: vi
        .fn()
        .mockResolvedValue({ readImage, close: vi.fn() }),
    };
    let container: HTMLElement | undefined;
    const initialImageCount = thumbnail ? 1 : 2;
    const numberOfImages = () =>
      container?.querySelectorAll(".published-card-image").length ??
      initialImageCount;
    const removed = (card: Element) =>
      !card.querySelector(".published-card-image,.published-card-thumbnail");
    const shrinkage = () => (initialImageCount - numberOfImages()) * 328;
    const start = 1100;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.matches(".timeline-scroll"))
          return new DOMRect(0, 0, 680, 400);
        const topNow = container?.querySelector(".timeline-scroll")?.scrollTop;
        const scrolled = (topNow ?? start) - start;
        const earlier = numberOfImages() === 0 ? precedingDelta : 0;
        if (this.tagName === "ARTICLE") {
          if (this.dataset.postId !== id)
            return new DOMRect(0, 245 - scrolled - shrinkage(), 640, 50);
          return new DOMRect(
            0,
            -760 - scrolled - earlier,
            640,
            (nextPost ? 1000 : 1260) - shrinkage(),
          );
        }
        const card = this.closest("[data-published-card]");
        const previous = container?.querySelector('[data-published-card="0"]');
        const second = card?.getAttribute("data-published-card") === "1";
        const top =
          firstTop -
          scrolled -
          earlier +
          (second
            ? 400 + (gap ? 10 : 0) - (previous && removed(previous) ? 328 : 0)
            : 0);
        if (card && this === card)
          return new DOMRect(0, top, 640, removed(card) ? 72 : 400);
        if (card && this.matches('[data-published-card-part="title"]'))
          return new DOMRect(0, top + (gap ? 4 : -21), 640, 20);
        if (
          nextPost &&
          card &&
          this.matches('[data-published-card-part="body"]')
        )
          return new DOMRect(0, top - 24, 640, 24);
        if (this.matches(".published-card-image"))
          return new DOMRect(0, top, 640, 320);
        if (this.matches(".published-card-thumbnail"))
          return new DOMRect(0, top, 72, 72);
        if (card && this.matches(".published-card-footer"))
          return new DOMRect(0, top + (removed(card) ? 0 : 328), 640, 18);
        return new DOMRect(0, 0, 680, 400);
      },
    );
    const upper = {
      ...picture("Upper"),
      footer: nextPost ? undefined : "Upper footer",
    };
    const lower = thumbnail
      ? { fields: [], thumbnail: { url: "https://example.invalid/thumb.png" } }
      : { ...picture("Lower"), footer: nextPost ? undefined : "Lower footer" };
    container = render(
      timeline(connection, [upper, lower], { showNextPost: nextPost }),
    ).container;
    const pane = within(container).getByRole("region", {
      name: "Channel messages",
    });
    const height = () => (clamped ? 2141 : 2700) - shrinkage();
    vi.spyOn(scrollRange, "clampedTimelineOffset").mockImplementation(
      (_pane, previous) => Math.min(previous, height() - 400),
    );
    let scroll = start;
    Object.defineProperties(pane, {
      clientHeight: { value: 400 },
      scrollHeight: { get: height },
      scrollTop: {
        get: () => (scroll = Math.min(scroll, height() - 400)),
        set: (value: number) => {
          scroll = Math.min(value, height() - 400);
        },
      },
    });
    fireEvent.scroll(pane);
    show(true);
    await waitFor(() => expect(readImage).toHaveBeenCalledTimes(2));
    await act(async () => {
      for (const answer of keepLower || thumbnail
        ? replies.slice(0, 1)
        : replies.reverse())
        answer(null);
    });
    expect(numberOfImages()).toBe(keepLower ? 1 : 0);
    if (keepLower)
      expect(
        container.querySelector(
          '[data-published-card="1"] .published-card-image',
        ),
      ).not.toBeNull();
    if (clamped) {
      expect(pane.scrollTop).toBeLessThan(start);
      fireEvent.scroll(pane);
    }
    if (manualMove) {
      pane.scrollTop = start + 70;
      fireEvent.scroll(pane);
    }
    const first = container.querySelector("[data-published-card]");
    if (!first) throw Error("Missing integration card");
    cardReflow(first);
    expect(pane.scrollTop).toBe(start - delta);
    cardReflow(first);
    expect(pane.scrollTop).toBe(start - delta);
  },
);

test("only visible cards open a view, and a reordered snapshot rejects old pixels at the same post version", async () => {
  let deliver!: (frame: ReturnType<typeof sample>) => void;
  const delayed = new Promise<ReturnType<typeof sample>>((resolve) => {
    deliver = resolve;
  });
  const oldRead = vi.fn().mockReturnValue(delayed);
  const currentRead = vi.fn().mockResolvedValue(sample(32));
  const close = vi.fn();
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readImage: oldRead, close })
    .mockResolvedValueOnce({ readImage: currentRead, close });
  const art = picture("Result");
  const other = { title: "Text only", fields: [] };
  const connection = { openCardImageView: connect };
  const result = render(view(connection, [other]));
  show(true);
  expect(connect).not.toHaveBeenCalled();
  result.rerender(view(connection, [art, other]));
  expect(connect).not.toHaveBeenCalled();
  show(true);
  await waitFor(() => expect(oldRead).toHaveBeenCalledTimes(1));

  result.rerender(view(connection, [other, art]));
  show(true);
  await screen.findByRole("button", { name: "Open image: Result" });
  expect(connect).toHaveBeenCalledTimes(2);
  expect(connect.mock.calls[0][1].aborted).toBe(true);
  expect(currentRead.mock.calls[0][0]).toMatchObject({
    card: 1,
    role: "image",
    updateAt: post.updateAt,
  });
  await act(async () => {
    deliver(sample(255));
  });
  expect(result.container.querySelector("img")?.src).toBe(sample(32).url);

  const frame = result.container.querySelector("img");
  show(false);
  show(true);
  expect(result.container.querySelector("img")).toBe(frame);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(currentRead).toHaveBeenCalledTimes(1);
  result.unmount();
  expect(connect.mock.calls[1][1].aborted).toBe(true);
});

test("a reply keeps the root image and its grant until the link changes", async () => {
  const readImage = vi
    .fn()
    .mockResolvedValueOnce(sample(1))
    .mockResolvedValueOnce(sample(2));
  const openCardImageView = vi.fn().mockResolvedValue({ readImage });
  const account = { openCardImageView };
  const link = (title: string): IntegrationCard => ({
    ...picture(title),
    linkPreview: { kind: "image" },
  });
  const page = render(view(account, [link("First")]));
  show(true);
  await screen.findByRole("button", { name: "Open image: First" });
  const image = page.container.querySelector("img");
  const original = openCardImageView.mock.calls[0][1];
  for (const version of [401, 402]) {
    page.rerender(view(account, [link("First")], version));
    expect(page.container.querySelector("img")).toBe(image);
    expect(image?.src).toBe(sample(1).url);
    expect(original.aborted).toBe(false);
  }
  expect(readImage).toHaveBeenCalledTimes(1);
  expect(openCardImageView).toHaveBeenCalledTimes(1);
  show(false);
  page.rerender(view(account, [link("Second")], 403));
  expect(readImage).toHaveBeenCalledTimes(1);
  expect(openCardImageView).toHaveBeenCalledTimes(1);
  show(true);
  expect(image?.isConnected).toBe(false);
  await screen.findByRole("button", { name: "Open image: Second" });
  expect(original.aborted).toBe(true);
  expect(readImage.mock.calls[1][0].updateAt).toBe(403);
  expect(page.container.querySelector("img")?.src).toBe(sample(2).url);
  page.unmount();
});

test.each([false, true])(
  "Open Graph size hints keep the decoded image with collapsed=%s",
  async (collapsed) => {
    const readImage = vi.fn().mockResolvedValue(sample(1));
    const openCardImageView = vi.fn().mockResolvedValue({ readImage });
    const account = { openCardImageView };
    const scene = (
      updateAt: number,
      metadata?: { width: number; height: number },
    ) => (
      <MediaPreferences
        value={{ scope: "account", collapsed, linkPreviews: true }}
      >
        {view(
          account,
          [
            {
              ...picture("Site"),
              image: { url: "https://site.test/logo", metadata },
              linkPreview: { kind: "opengraph", href: "https://site.test/" },
            },
          ],
          updateAt,
        )}
      </MediaPreferences>
    );
    const page = render(scene(400));
    show(true);
    const image = await screen.findByRole("img", { name: "Site" });
    for (const [updateAt, width] of [
      [401, 600],
      [402, 100],
    ]) {
      page.rerender(scene(updateAt, { width, height: 300 }));
      const canCollapse = !isMobile && width >= 150;
      if (collapsed && canCollapse) {
        expect(screen.queryByRole("img", { name: "Site" })).toBeNull();
        expect(image.isConnected).toBe(true);
        fireEvent.click(screen.getByRole("button", { name: "Expand Site" }));
      }
      expect(
        screen.queryByRole("button", { name: "Collapse Site" }) !== null,
      ).toBe(canCollapse);
      expect(screen.getByRole("img", { name: "Site" })).toBe(image);
      expect(openCardImageView.mock.calls[0][1].aborted).toBe(false);
    }
    expect(readImage).toHaveBeenCalledTimes(1);
  },
);

test("signed post denial revokes every painted image in both mounted copies of the post", async () => {
  const readImage = vi
    .fn()
    .mockResolvedValue({ ...sample(1), saveOriginal: vi.fn() });
  const openCardImageView = vi.fn().mockResolvedValue({ readImage });
  const account = { openCardImageView };
  const cards = [picture("First"), picture("Second")];
  const timeline = render(view(account, cards));
  const thread = render(view(account, cards));
  show(true);
  await waitFor(() => {
    expect(timeline.container.querySelectorAll("img")).toHaveLength(2);
    expect(thread.container.querySelectorAll("img")).toHaveLength(2);
  });
  fireEvent.click(
    await within(timeline.container).findByRole("button", {
      name: "Open image: First",
    }),
  );
  const originalViews = openCardImageView.mock.calls.map(
    ([, signal]) => signal,
  );
  readImage.mockRejectedValueOnce(new CardImagePostUnavailable());
  timeline.rerender(view(account, cards, 401));
  await waitFor(() => {
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(timeline.container.querySelector("img")).toBeNull();
    expect(thread.container.querySelector("img")).toBeNull();
    expect(originalViews.every((signal) => signal.aborted)).toBe(true);
  });
  timeline.rerender(view(account, cards, 402));
  await within(timeline.container).findByRole("button", {
    name: "Open image: First",
  });
  expect(thread.container.querySelector("img")).toBeNull();
});

test("opening a retained image keeps it visible while confirming the current download", async () => {
  const save = vi.fn();
  type SavedFrame = ReturnType<typeof sample> & { saveOriginal: typeof save };
  let confirm!: (frame: SavedFrame) => void;
  const next = new Promise<SavedFrame>((resolve) => {
    confirm = resolve;
  });
  const painted = { ...sample(1), saveOriginal: vi.fn() };
  const readImage = vi
    .fn()
    .mockResolvedValueOnce(painted)
    .mockReturnValueOnce(next);
  const openCardImageView = vi.fn().mockResolvedValue({ readImage });
  const account = { openCardImageView };
  const cards = [picture("Result")];
  const page = render(view(account, cards));
  show(true);
  const trigger = await screen.findByRole("button", {
    name: "Open image: Result",
  });
  const original = openCardImageView.mock.calls[0][1];
  page.rerender(view(account, cards, 401));
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog");
  expect(dialog.querySelector("img")).toBe(painted.image);
  expect(original.aborted).toBe(false);
  await waitFor(() => expect(readImage.mock.calls[1][0].updateAt).toBe(401));
  await act(async () => confirm({ ...sample(2), saveOriginal: save }));
  expect(original.aborted).toBe(false);
  expect(dialog.querySelector("img")?.src).toBe(sample(1).url);
  expect(trigger.querySelector("img")?.src).toBe(sample(1).url);
  fireEvent.click(within(dialog).getByRole("button", { name: /Download/ }));
  expect(save).toHaveBeenCalledOnce();
  page.unmount();
});

test("a temporary download check failure keeps the open image until retry or confirmed removal", async () => {
  const save = vi.fn();
  const readImage = vi
    .fn()
    .mockResolvedValueOnce({ ...sample(1), saveOriginal: save })
    .mockRejectedValueOnce(new CardImageTemporarilyUnavailable())
    .mockResolvedValueOnce({ ...sample(2), saveOriginal: save })
    .mockResolvedValueOnce(null);
  const openCardImageView = vi.fn().mockResolvedValue({ readImage });
  const account = { openCardImageView };
  const cards = [picture("Result")];
  const page = render(view(account, cards));
  show(true);
  const trigger = await screen.findByRole("button", {
    name: "Open image: Result",
  });
  fireEvent.click(trigger);
  const original = openCardImageView.mock.calls[0][1];
  const dialog = screen.getByRole("dialog");
  const inlineImage = trigger.querySelector("img");
  page.rerender(view(account, cards, 401));
  const retry = await within(dialog).findByRole("button", { name: "Retry" });
  expect(trigger.querySelector("img")).toBe(inlineImage);
  expect(dialog.querySelector("img")?.src).toBe(sample(1).url);
  expect(original.aborted).toBe(false);
  expect(within(dialog).queryByRole("button", { name: /Download/ })).toBeNull();
  retry.focus();
  fireEvent.click(retry);
  expect(document.activeElement).toBe(retry);
  const download = await within(dialog).findByRole("button", {
    name: /Download/,
  });
  expect(download).toBe(retry);
  expect(document.activeElement).toBe(download);
  fireEvent.click(download);
  expect(save).toHaveBeenCalledOnce();
  expect(original.aborted).toBe(false);
  page.rerender(view(account, cards, 402));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(page.container.querySelector("img")).toBeNull();
});

test("a newer reply confirms the open viewer after the server supersedes its revision", async () => {
  const save = vi.fn();
  const readImage = vi
    .fn()
    .mockResolvedValueOnce({ ...sample(1), saveOriginal: vi.fn() })
    .mockRejectedValueOnce(new CardImageTemporarilyUnavailable())
    .mockResolvedValueOnce({ ...sample(2), saveOriginal: save });
  const account = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const cards = [picture("Result")];
  const page = render(view(account, cards));
  show(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open image: Result" }),
  );
  const dialog = screen.getByRole("dialog");
  page.rerender(view(account, cards, 401));
  await within(dialog).findByRole("button", { name: "Retry" });
  page.rerender(view(account, cards, 402));
  await within(dialog).findByRole("button", { name: /Download/ });
  expect(dialog).toBe(screen.getByRole("dialog"));
  expect(readImage.mock.calls.map(([place]) => place.updateAt)).toEqual([
    400, 401, 402,
  ]);
  expect(within(dialog).queryByRole("button", { name: "Retry" })).toBeNull();
});

test("a new original at the same URL cannot replace or download over the displayed image", async () => {
  const save = vi.fn();
  const readImage = vi
    .fn()
    .mockResolvedValueOnce({ ...sample(1), saveOriginal: save })
    .mockResolvedValueOnce({
      ...sample(2),
      originalDigest: "different-original",
      saveOriginal: save,
    });
  const account = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const cards = [picture("Result")];
  const page = render(view(account, cards));
  show(true);
  fireEvent.click(
    await screen.findByRole("button", { name: "Open image: Result" }),
  );
  const dialog = screen.getByRole("dialog");
  const status = within(dialog).getByRole("status");
  page.rerender(view(account, cards, 401));
  await within(dialog).findByRole("button", { name: "Retry" });
  expect(within(dialog).getByRole("status")).toBe(status);
  expect(status.textContent).toBe("The image at this link has changed");
  expect(dialog.querySelector("img")?.src).toBe(sample(1).url);
  expect(within(dialog).queryByRole("button", { name: /Download/ })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

test("retry confirms only the failed role and retains the adjacent image", async () => {
  const initial = vi.fn(async ({ card }) => {
    if (card === 0) throw { kind: "unexpectedStatus", status: 503 };
    return sample(101);
  });
  const retry = vi.fn().mockResolvedValue(sample(38));
  const close = vi.fn().mockResolvedValue(undefined);
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readImage: initial, close })
    .mockResolvedValueOnce({ readImage: retry, close });
  const cards = [picture("First"), picture("Second")];
  render(view({ openCardImageView: connect }, cards));
  show(true);
  const control = await screen.findByRole("button", { name: "Retry" });
  await screen.findByRole("button", { name: "Open image: Second" });
  fireEvent.click(control);
  await screen.findByRole("button", { name: "Open image: First" });
  expect(initial).toHaveBeenCalledTimes(2);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(retry.mock.calls[0][0]).toMatchObject({ card: 0, role: "image" });
  expect(
    [...document.querySelectorAll(".published-card-image img")].map((image) =>
      image.getAttribute("src"),
    ),
  ).toEqual([sample(38).url, sample(101).url]);
});

test("returning to a post keeps the successful retry without another read", async () => {
  const failed = vi
    .fn()
    .mockRejectedValue({ kind: "unexpectedStatus", status: 503 });
  const retry = vi.fn().mockResolvedValue(sample(38));
  const close = vi.fn().mockResolvedValue(undefined);
  const connect = vi
    .fn()
    .mockResolvedValueOnce({ readImage: failed, close })
    .mockResolvedValueOnce({ readImage: retry, close });
  const result = render(
    view({ openCardImageView: connect }, [picture("Result")]),
  );
  show(true);
  fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
  const button = await screen.findByRole("button", {
    name: "Open image: Result",
  });
  expect(result.container.querySelector("img")?.src).toBe(sample(38).url);

  show(false);
  expect(connect.mock.calls[1][1].aborted).toBe(false);
  show(true);
  expect(
    await screen.findByRole("button", { name: "Open image: Result" }),
  ).toBe(button);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(retry).toHaveBeenCalledTimes(1);
  expect(result.container.querySelector("img")?.src).toBe(sample(38).url);
});

test.each(["pretext", "attachment"] as const)(
  "keeps the visible %s when an image above it decodes",
  async (part) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    let decode!: (frame: ReturnType<typeof sample>) => void;
    const readImage = vi.fn(
      () =>
        new Promise<ReturnType<typeof sample>>((resolve) => (decode = resolve)),
    );
    const connection = {
      openCardImageView: vi
        .fn()
        .mockResolvedValue({ readImage, close: vi.fn() }),
    };
    const target =
      part === "pretext" ? ".published-card-pretext" : ".attachment-hidden";
    const cards = [picture("Upper")];
    if (part === "pretext")
      cards.push({ fields: [], pretext: "Next introduction" });
    const initial = 600;
    const collapse = 272;
    let scroll = initial;
    let container: HTMLElement | undefined;
    const shrinkage = () =>
      container?.querySelector('[data-state="ready"]') ? collapse : 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const moved = scroll - initial;
        if (this.matches(".timeline-scroll,.timeline-frame"))
          return new DOMRect(0, 0, 680, 400);
        if (this.matches(target))
          return new DOMRect(0, -4 - moved - shrinkage(), 640, 45);
        if (this.matches("[data-published-card]"))
          return new DOMRect(0, -370 - moved, 640, 350 - shrinkage());
        if (this.matches(".published-card-image"))
          return new DOMRect(0, -350 - moved, 640, 320 - shrinkage());
        if (this.matches("article"))
          return new DOMRect(0, -500 - moved, 640, 580 - shrinkage());
        return new DOMRect();
      },
    );
    container = render(
      timeline(connection, cards, {
        attachments:
          part === "attachment"
            ? { fileIds: [], redactedFileCount: 2 }
            : undefined,
      }),
    ).container;
    const pane = within(container).getByRole("region", {
      name: "Channel messages",
    });
    Object.defineProperties(pane, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => 2700 - shrinkage() },
      scrollTop: {
        get: () => scroll,
        set: (value: number) => {
          scroll = value;
        },
      },
    });
    fireEvent.scroll(pane);
    show(true);
    await waitFor(() => expect(readImage).toHaveBeenCalledOnce());
    const card = container.querySelector("[data-published-card]");
    const anchor = container.querySelector(target);
    if (!card || !anchor)
      throw Error("Missing the visible integration or attachment");
    const before = anchor.getBoundingClientRect().top;
    await act(async () => decode(sample(123)));
    expect(shrinkage()).toBe(collapse);
    cardReflow(card);
    expect(anchor.getBoundingClientRect().top).toBe(before);
    cardReflow(card);
    expect(pane.scrollTop).toBe(initial - collapse);
  },
);

test.each([false, true])(
  "anchors visible card text beside a thumbnail (decoded: %s)",
  async (decoded) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    const readImage = vi.fn(() =>
      decoded ? Promise.resolve(sample(123)) : new Promise<never>(() => {}),
    );
    const connection = {
      openCardImageView: vi
        .fn()
        .mockResolvedValue({ readImage, close: vi.fn() }),
    };
    const initial = 600;
    let scroll = initial;
    let wrapping = 0;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const shift = scroll - initial;
        if (this.matches(".timeline-scroll,.timeline-frame"))
          return new DOMRect(0, 0, 680, 400);
        if (this.matches('[data-published-card-part="title"]'))
          return new DOMRect(0, -44 - shift, 560, 40 + wrapping);
        if (this.matches('[data-published-card-part="body"]'))
          return new DOMRect(0, -2 - shift + wrapping, 560, 80);
        if (this.matches(".published-card-thumbnail"))
          return new DOMRect(570, -44 - shift, 56, 56);
        if (this.matches("[data-published-card]"))
          return new DOMRect(0, -55 - shift, 650, 200 + wrapping);
        if (this.matches("article"))
          return new DOMRect(0, -300 - shift, 650, 500 + wrapping);
        return new DOMRect();
      },
    );
    const { container } = render(
      timeline(connection, [
        {
          title: "A wrapping integration title",
          text: "Visible body after the title",
          thumbnail: { url: "https://example.invalid/pending.png" },
          fields: [],
        },
      ]),
    );
    const pane = within(container).getByRole("region", {
      name: "Channel messages",
    });
    const card = container.querySelector("[data-published-card]");
    const body = card?.querySelector('[data-published-card-part="body"]');
    const thumbnail = card?.querySelector<HTMLElement>(
      ".published-card-thumbnail",
    );
    if (!card || !body || !thumbnail) throw Error("Missing integration parts");
    if (!decoded) thumbnail.style.visibility = "hidden";
    Object.defineProperties(pane, {
      clientHeight: { value: 400 },
      scrollHeight: { get: () => 2700 + wrapping },
      scrollTop: {
        get: () => scroll,
        set: (value: number) => {
          scroll = value;
        },
      },
    });
    show(true);
    await waitFor(() => expect(readImage).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(thumbnail.hasAttribute("data-ready")).toBe(decoded),
    );
    fireEvent.scroll(pane);
    const before = body.getBoundingClientRect().top;
    wrapping = 44;
    cardReflow(card);
    expect(body.getBoundingClientRect().top).toBe(before);
    expect(pane.scrollTop).toBe(initial + wrapping);
  },
);

test.each([false, true])(
  "fullscreen clamps the range without losing reading intent (reader moved: %s)",
  (move) => {
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    let height = 400;
    let scroll = 520;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        if (this.matches(".timeline-scroll,.timeline-frame"))
          return new DOMRect(0, 0, 640, height);
        if (this.matches("article"))
          return new DOMRect(0, 500 - scroll, 640, 500);
        return new DOMRect();
      },
    );
    const { container } = render(timeline({ openCardImageView: vi.fn() }, []));
    const pane = within(container).getByRole("region", {
      name: "Channel messages",
    });
    const frame = pane.parentElement;
    if (!frame) throw Error("Timeline frame missing");
    Object.defineProperties(pane, {
      scrollTop: {
        get: () => scroll,
        set: (value: number) => {
          scroll = Math.min(Math.max(0, value), 1000 - height);
        },
      },
      clientHeight: { get: () => height },
      scrollHeight: { get: () => 1000 },
    });
    fireEvent.scroll(pane);
    const resize = (next: number) => {
      height = next;
      vi.stubGlobal("innerHeight", next);
      pane.scrollTop = scroll;
      fireEvent.scroll(pane);
      const observer = layoutObservers.get(frame);
      if (!observer) throw Error("Missing frame observer");
      act(() =>
        observer(
          [
            {
              target: frame,
              borderBoxSize: [],
              contentBoxSize: [],
              devicePixelContentBoxSize: [],
              contentRect: frame.getBoundingClientRect(),
            },
          ],
          {} as ResizeObserver,
        ),
      );
    };
    resize(600);
    expect(scroll).toBe(400);
    if (move) {
      pane.scrollTop = 350;
      fireEvent.scroll(pane);
    }
    resize(400);
    expect(scroll).toBe(move ? 350 : 520);
  },
);

test.each(["card", "viewer"])(
  "retry after the displayed %s image fails",
  async (surface) => {
    const close = vi.fn().mockResolvedValue(undefined);
    const connect = vi
      .fn()
      .mockResolvedValueOnce({
        readImage: vi.fn().mockResolvedValue(sample(1)),
        close,
      })
      .mockResolvedValueOnce({
        readImage: vi.fn().mockResolvedValue(sample(2)),
        close,
      });
    const slot = within(
      render(view({ openCardImageView: connect }, [picture("Result")]))
        .container,
    );
    show(true);
    const opener = await slot.findByRole("button", {
      name: "Open image: Result",
    });
    if (surface === "viewer") fireEvent.click(opener);
    const image = (
      surface === "viewer" ? screen.getByRole("dialog") : opener
    ).querySelector("img");
    if (!image) throw Error("The selected surface has no image");
    fireEvent.error(image);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(await slot.findByRole("button", { name: "Retry" }));
    const restored = await slot.findByRole("button", {
      name: "Open image: Result",
    });
    expect(restored.querySelector("img")?.src).toBe(sample(2).url);
    expect(screen.queryByRole("dialog")).toBeNull();
  },
);

test("inline illustration and linked thumbnail share a signed read and keep their destinations separate", async () => {
  const markdown = "https://images.test/weekly.png";
  const message = `![Weekly](${markdown} \n=360 "Summary")\n\n[![Report](${markdown}\n=75x40 "Report title")](https://reports.test/weekly)`;
  const readImage = vi
    .fn()
    .mockResolvedValue({ ...sample(1), sourceWidth: 1200, sourceHeight: 640 });
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const open = vi.fn();
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
        <MediaPreferences
          value={{ scope: "demo", collapsed: false, linkPreviews: true }}
        >
          <PublishedPostBody
            message={message}
            imagePost={post}
            locale="en"
            authorName="Build"
          />
        </MediaPreferences>
      </PublishedLinkNavigation>
    </CardImageConnection>,
  );
  expect(screen.getByRole("link", { name: /Report/ }).textContent).toBe(
    "Report",
  );
  expect(screen.getByText("Weekly")).toBeTruthy();
  expect(readImage).not.toHaveBeenCalled();
  show(true);
  const button = await screen.findByRole("button", {
    name: /Open image.*Weekly/i,
  });
  expect(button.getAttribute("data-tooltip")).toBe("Summary");
  const link = screen.getByRole("link", { name: "Report" });
  expect(link.querySelector(".markdown-image-sized img")).toBeTruthy();
  expect(link.querySelector("button")).toBeNull();
  link.focus();
  expect(link.getAttribute("data-tooltip")).toBe(
    "Report title · https://reports.test/weekly",
  );
  expect(link.querySelector("img")?.getAttribute("data-tooltip")).toBe(
    "Report title",
  );
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith("https://reports.test/weekly", link);
  expect(connection.openCardImageView).toHaveBeenCalledTimes(1);
  expect(readImage).toHaveBeenCalledTimes(2);
  expect(readImage.mock.calls[0][0].role.markdown).toBe(markdown);
  if (!isMobile) {
    fireEvent.click(screen.getByRole("button", { name: "Collapse Weekly" }));
    await waitFor(() => expect(button.isConnected).toBe(false));
    expect(JSON.stringify(localStorage)).not.toContain(markdown);
    fireEvent.click(screen.getByRole("button", { name: "Expand Weekly" }));
  }
});
test("an absent signed image keeps its description and never loads the remote URL", async () => {
  const message = "![Roadmap](https://images.test/hidden.png)";
  const readImage = vi.fn().mockResolvedValue(null);
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostBody
        message={message}
        imagePost={post}
        locale="en"
        authorName="Build"
      />
    </CardImageConnection>,
  );
  show(true);
  expect(await screen.findByText("Roadmap")).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

test("repeated Markdown illustrations have independent controls and escaped descriptions", async () => {
  const message =
    "See ![&#42;&#42;Budget&#42;&#42;](https://images.test/report =350) here.\n\n![Other](https://images.test/report =270)";
  const readImage = vi
    .fn()
    .mockResolvedValue({ ...sample(1), sourceWidth: 600, sourceHeight: 480 });
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const { container } = render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <MediaPreferences
        value={{ scope: "demo", collapsed: false, linkPreviews: true }}
      >
        <PublishedPostBody
          message={message}
          imagePost={post}
          locale="en"
          authorName="Build"
        />
      </MediaPreferences>
    </CardImageConnection>,
  );
  show(true);
  await screen.findByRole("button", { name: /Open image.*Other/ });
  const first = container.querySelector("p");
  if (!first) throw Error("missing text");
  const range = document.createRange();
  range.selectNodeContents(first);
  expect(quoteSelection(range, first)).toBe(
    "> See \\*\\*Budget\\*\\* here.\n\n",
  );
  if (!isMobile) {
    fireEvent.click(screen.getByRole("button", { name: /Collapse .*Budget/ }));
    expect(
      screen.getByRole("button", { name: /Open image.*Other/ }),
    ).toBeTruthy();
  }
});
test("keeps the description beside a failed illustration", async () => {
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({
      readImage: vi.fn().mockRejectedValue(Error("offline")),
    }),
  };
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostBody
        message="![Weekly Roadmap](https://images.test/report)"
        imagePost={post}
        locale="en"
        authorName="Build"
      />
    </CardImageConnection>,
  );
  const pending = screen.getByText("Weekly Roadmap").lastChild;
  const postBody =
    pending?.parentElement?.closest<HTMLElement>(".published-post");
  if (!pending || !postBody) throw Error("missing loading text");
  const part = document.createRange();
  part.setStart(pending, 7);
  part.setEnd(pending, 14);
  expect(quoteSelection(part, postBody)).toBe("> Roadmap\n\n");
  show(true);
  const alert = await screen.findByRole("alert");
  const label = alert.firstChild;
  const body = alert.closest<HTMLElement>(".published-post");
  if (!label || !body) throw Error("missing label");
  const selection = document.createRange();
  selection.setStart(label, 7);
  selection.setEnd(label, 14);
  expect(quoteSelection(selection, body)).toBe("> Roadmap\n\n");
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});

test("a retried illustration keeps focus and revalidates the open viewer on a reply", async () => {
  const readImage = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({
      ...sample(1),
      sourceWidth: 720,
      sourceHeight: 360,
    })
    .mockResolvedValueOnce(sample(2))
    .mockResolvedValueOnce(null);
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const page = (updateAt: number) => (
    <CardImageConnection value={{ connection, modal() {} }}>
      <MediaPreferences
        value={{ scope: "retry", collapsed: false, linkPreviews: true }}
      >
        <PublishedPostBody
          message="![Roadmap](https://images.test/report)"
          imagePost={{ ...post, updateAt }}
          locale="en"
          authorName="Build"
        />
      </MediaPreferences>
    </CardImageConnection>
  );
  const { rerender } = render(page(400));
  show(true);
  const retry = await screen.findByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  const open = await screen.findByRole("button", {
    name: "Open image: Roadmap",
  });
  expect(document.activeElement).toBe(open);
  if (!isMobile)
    expect(
      screen.getByRole("button", { name: "Collapse Roadmap" }),
    ).toBeTruthy();
  fireEvent.click(open);
  const dialog = screen.getByRole("dialog");
  rerender(page(401));
  await waitFor(() => expect(readImage.mock.calls[2][0].updateAt).toBe(401));
  expect(screen.getByRole("dialog")).toBe(dialog);
  rerender(page(402));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(readImage.mock.calls[3][0].updateAt).toBe(402);
});

test("linked pictures keep their title and destination through retry and removal", async () => {
  const readImage = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(sample(1))
    .mockResolvedValueOnce(null);
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const open = vi.fn();
  const view = (updateAt: number) => (
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedLinkNavigation value={{ serverUrl: "https://chat.test", open }}>
        <PublishedPostBody
          message={
            '[**![Chart](https://img.test/report "Weekly")**](https://reports.test)'
          }
          imagePost={{ ...post, updateAt }}
          locale="en"
          authorName="Bot"
        />
      </PublishedLinkNavigation>
    </CardImageConnection>
  );
  const page = render(view(400));
  show(true);
  const retry = await screen.findByRole("button", { name: /Retry.*Chart/ });
  const link = screen.getByRole("link", { name: "Chart" });
  expect(link.contains(retry)).toBe(false);
  expect(link.getAttribute("data-tooltip")).toBe(
    "Weekly · https://reports.test/",
  );
  retry.focus();
  fireEvent.click(retry);
  await screen.findByRole("img", { name: "Chart" });
  expect(open).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(link);
  page.rerender(view(401));
  await waitFor(() => expect(link.querySelector("img")).toBeNull());
  expect(readImage.mock.calls[2][0].updateAt).toBe(401);
  expect(link.textContent).toBe("Chart");
  fireEvent.click(link);
  expect(open).toHaveBeenCalledWith("https://reports.test/", link);
});

test("focus follows a successful retry to Expand when images start collapsed", async () => {
  const readImage = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({
      ...sample(1),
      sourceWidth: 600,
      sourceHeight: 300,
    });
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <MediaPreferences
        value={{
          scope: "start-collapsed",
          collapsed: true,
          linkPreviews: true,
        }}
      >
        <PublishedPostBody
          message="![Chart](https://img.test/report)"
          imagePost={post}
          locale="en"
          authorName="Bot"
        />
      </MediaPreferences>
    </CardImageConnection>,
  );
  show(true);
  const retry = await screen.findByRole("button", { name: "Retry" });
  retry.focus();
  fireEvent.click(retry);
  const target = await screen.findByRole("button", {
    name: isMobile ? "Open image: Chart" : "Expand Chart",
  });
  expect(document.activeElement).toBe(target);
});

test("same-source confirmations preserve the mounted portrait and its original grant", async () => {
  const readImage = vi
    .fn()
    .mockResolvedValueOnce(sample(1))
    .mockResolvedValueOnce(sample(2))
    .mockResolvedValueOnce({ ...sample(3), originalDigest: "changed" });
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  const page = (updateAt: number) => (
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedPostBody
        message="![Portrait](https://img.test/report =240x480)"
        imagePost={{ ...post, updateAt }}
        locale="en"
        authorName="Bot"
      />
    </CardImageConnection>
  );
  const view = render(page(400));
  show(true);
  const image = await screen.findByRole("img", { name: "Portrait" });
  const frame = image.closest<HTMLElement>("[data-markdown-image]");
  expect(frame?.style.getPropertyValue("--card-image-natural")).toBe("240px");
  expect(frame?.style.getPropertyValue("--image-height-limit")).toBe("480px");
  view.rerender(page(401));
  await waitFor(() => expect(readImage.mock.calls[1][1].aborted).toBe(true));
  expect(readImage.mock.calls[0][1].aborted).toBe(false);
  expect(image.getAttribute("src")).toBe(sample(1).url);
  view.rerender(page(402));
  await waitFor(() => expect(image.getAttribute("src")).toBe(sample(3).url));
  expect(readImage.mock.calls[0][1].aborted).toBe(true);
});

test.skipIf(isMobile).each([
  [true, true],
  [true, false],
  [false, true],
  [false, false],
])(
  "a replacement transfers only the removed toggle's focus (focused %s, error %s)",
  async (focused, failure) => {
    const readImage = vi.fn().mockResolvedValueOnce({
      ...sample(1),
      sourceWidth: 600,
      sourceHeight: 300,
    });
    if (failure) readImage.mockRejectedValueOnce(Error("offline"));
    else
      readImage.mockResolvedValueOnce({
        ...sample(2),
        sourceWidth: 600,
        sourceHeight: 40,
        originalDigest: "short",
      });
    const connection = {
      openCardImageView: vi.fn().mockResolvedValue({ readImage }),
    };
    const page = (updateAt: number) => (
      <CardImageConnection value={{ connection, modal() {} }}>
        <button type="button">Other</button>
        <MediaPreferences
          value={{ scope: "replacement", collapsed: false, linkPreviews: true }}
        >
          <PublishedPostBody
            message="![Roadmap](https://img.test/report)"
            imagePost={{ ...post, updateAt }}
            locale="en"
            authorName="Bot"
          />
        </MediaPreferences>
      </CardImageConnection>
    );
    const view = render(page(400));
    show(true);
    const toggle = await screen.findByRole("button", {
      name: "Collapse Roadmap",
    });
    const other = screen.getByRole("button", { name: "Other" });
    (focused ? toggle : other).focus();
    view.rerender(page(401));
    await waitFor(() => expect(toggle.isConnected).toBe(false));
    expect(document.activeElement).toBe(
      focused
        ? screen.getByRole("button", {
            name: failure ? "Retry" : "Open image: Roadmap",
          })
        : other,
    );
  },
);

test("an illustrated link exposes every title at its single keyboard stop", async () => {
  const readImage = vi.fn().mockResolvedValue(sample(1));
  const connection = {
    openCardImageView: vi.fn().mockResolvedValue({ readImage }),
  };
  render(
    <CardImageConnection value={{ connection, modal() {} }}>
      <PublishedLinkNavigation
        value={{ serverUrl: "https://chat.test", open: vi.fn() }}
      >
        <PublishedPostBody
          message={
            '[![Map](https://img.test/map "Weekly") ![Chart](https://img.test/chart "Regional")](https://reports.test)'
          }
          imagePost={post}
          locale="en"
          authorName="Bot"
        />
      </PublishedLinkNavigation>
    </CardImageConnection>,
  );
  show(true);
  await screen.findByRole("img", { name: "Chart" });
  const link = screen.getByRole("link");
  link.focus();
  expect(link.getAttribute("data-tooltip")).toBe(
    "Weekly · Regional · https://reports.test/",
  );
  expect(link.querySelector("button")).toBeNull();
});

test.each(["opener", "toggle", "retry", "elsewhere"])(
  "focus after a signed image disappears from %s",
  async (control) => {
    const readImage = vi.fn();
    if (control === "retry") readImage.mockRejectedValueOnce(Error("offline"));
    else
      readImage.mockResolvedValueOnce({
        ...sample(1),
        sourceWidth: 600,
        sourceHeight: 300,
      });
    readImage.mockResolvedValueOnce(null);
    const connection = {
      openCardImageView: vi.fn().mockResolvedValue({ readImage }),
    };
    const page = (updateAt: number) => (
      <CardImageConnection value={{ connection, modal() {} }}>
        <button type="button">Elsewhere</button>
        <PublishedLinkNavigation
          value={{ serverUrl: "https://chat.test", open: vi.fn() }}
        >
          <MediaPreferences
            value={{ scope: "absent", collapsed: false, linkPreviews: true }}
          >
            <PublishedPostBody
              message="![Roadmap](https://img.test/report)"
              imagePost={{ ...post, updateAt }}
              locale="en"
              authorName="Bot"
            />
          </MediaPreferences>
        </PublishedLinkNavigation>
      </CardImageConnection>
    );
    const view = render(page(400));
    show(true);
    const opener = await screen.findByRole("button", {
      name: control === "retry" ? "Retry" : "Open image: Roadmap",
    });
    const button =
      control === "toggle" && !isMobile
        ? screen.getByRole("button", { name: "Collapse Roadmap" })
        : control === "elsewhere"
          ? screen.getByRole("button", { name: "Elsewhere" })
          : opener;
    button.focus();
    if (control === "retry") fireEvent.click(button);
    else view.rerender(page(401));
    const link = await screen.findByRole("link", { name: "Roadmap" });
    expect(document.activeElement).toBe(
      control === "elsewhere" ? button : link,
    );
  },
);

test.each(["#summary", "javascript:void(0)"])(
  "a discarded %s destination keeps a standalone verified opener",
  async (destination) => {
    const readImage = vi.fn().mockResolvedValue(sample(1));
    const connection = {
      openCardImageView: vi.fn().mockResolvedValue({ readImage }),
    };
    const open = vi.fn();
    render(
      <CardImageConnection value={{ connection, modal() {} }}>
        <PublishedLinkNavigation
          value={{ serverUrl: "https://chat.test", open }}
        >
          <PublishedPostBody
            message={`[![Plan](https://img.test/plan.png)](${destination})`}
            imagePost={post}
            locale="en"
            authorName="Bot"
          />
        </PublishedLinkNavigation>
      </CardImageConnection>,
    );
    show(true);
    const opener = await screen.findByRole("button", {
      name: "Open image: Plan",
    });
    expect(readImage).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("link")).toBeNull();
    fireEvent.click(opener);
    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  },
);
