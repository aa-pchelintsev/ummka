import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createWarmAuthorProfiles } from "../mattermost/account-profile-observations.ts";
import { hasExplicitGroupMessageMention } from "../mattermost/explicit-group-message-mentions.ts";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { CustomStatusDetail } from "./CustomUserStatus.tsx";
import {
  PublishedCustomEmoji,
  PublishedEmojiAccount,
} from "./PublishedCustomEmoji.tsx";
import { PublishedPostCards } from "./PublishedPostBody.tsx";
import { PublishedLinkNavigation } from "./PublishedPostLink.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import {
  capturePublishedReadingOrigin,
  publishedOriginLink,
} from "./published-reading-history.ts";
import { TimelinePost } from "./TimelinePost.tsx";

const targets = new Map<Element, IntersectionObserverCallback>();
const createUrl = vi.fn(() => "blob:emoji");
const revokeUrl = vi.fn();
const decode = vi.fn<() => Promise<void>>();
const time = new Intl.DateTimeFormat("en", { timeZone: "UTC" });

beforeEach(() => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(true);
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    32,
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        targets.set(target, this.callback);
      }
      disconnect() {
        for (const [target, callback] of targets) {
          if (this.callback === callback) targets.delete(target);
        }
      }
    },
  );
  vi.stubGlobal(
    "Image",
    class {
      decode = decode;
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(URL, "createObjectURL").mockImplementation(createUrl);
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(revokeUrl);
  decode.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  targets.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

function enterView(...texts: string[]) {
  act(() => {
    for (const [element, callback] of [...targets]) {
      if (!texts.includes(element.textContent ?? "")) continue;
      callback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    }
  });
}

function account() {
  const owner = new AbortController();
  const readId = vi.fn<
    (name: string, signal?: AbortSignal) => Promise<string | undefined>
  >(async (name) => {
    if (name === "missing-aurora" || name === "disabled") return undefined;
    return `id-${name}`;
  });
  const readImage = vi.fn(async (_id: string, signal: AbortSignal) => {
    const url = createUrl();
    signal.addEventListener("abort", () => revokeUrl(url), { once: true });
    return { url, result: async () => null };
  });

  return {
    owner,
    lifetime: owner.signal,
    readPublishedCustomEmojiId: readId,
    readImage,
    imageSources: {
      peek: () => undefined,
      acquire: (
        source: import("../mattermost/account-image-sources.ts").ImageTarget,
        signal: AbortSignal,
      ) => readImage("id" in source ? source.id : "", signal),
    },
  };
}

function row(message: string, rootId: string | null = null): LocalPost {
  return {
    id: rootId ? "reply" : "post",
    channelId: "channel",
    rootId,
    userId: "author",
    createAt: 1,
    updateAt: 1,
    editAt: 0,
    hashtags: "",
    isPinned: false,
    type: "",
    message,
    messageSource: message,
  };
}

test("resolves only visible custom tokens in the normal published channel and thread bodies", async () => {
  const signed = account();
  const href = "https://example.test/image/:aurora2:/";
  const quotation = `[Ссылка :aurora2:](${href}) · ${href}`;
  const source = [
    "Север :aurora_night: и мир:aurora2:мир :wave: :MATTERMOST:",
    "qa:aurora2:x 2:aurora_night: :aurora2:5 \\:aurora2: &#58;aurora2&#58; `:aurora2:`",
    quotation,
    "Неизвестно :missing-aurora:.",
  ].join("\n\n");
  const root = row(source);
  render(
    <PublishedLinkNavigation value={{ serverUrl: href, open: vi.fn() }}>
      <PublishedEmojiAccount value={signed}>
        <TimelinePost
          post={root}
          locale="ru"
          time={time}
          author={() => ({ name: "Вера" })}
        />
        <TimelinePost
          post={row("Ответ :aurora_night: :hidden:", root.id)}
          locale="ru"
          time={time}
          author={() => ({ name: "Вера" })}
          inThread
        />
      </PublishedEmojiAccount>
    </PublishedLinkNavigation>,
  );
  await screen.findByText(/мир.*👋 :MATTERMOST:/);
  expect(signed.readPublishedCustomEmojiId).not.toHaveBeenCalled();
  expect(signed.readImage).not.toHaveBeenCalled();

  enterView(":aurora_night:", ":aurora2:", ":missing-aurora:");
  await waitFor(() =>
    expect(
      screen.queryAllByRole("img", { name: ":aurora_night:" }),
    ).toHaveLength(2),
  );
  expect(screen.queryAllByRole("img", { name: ":aurora2:" })).toHaveLength(2);
  expect(
    screen.getByText("Неизвестно", { exact: false }).textContent,
  ).toContain(":missing-aurora:");
  expect(screen.getByText(/qa:aurora2:x/).textContent).toContain(
    "qa:aurora2:x 2:aurora_night: :aurora2:5 :aurora2: :aurora2:",
  );
  const link = screen.getByRole("link", { name: "Ссылка :aurora2:" });
  expect(link.getAttribute("href")).toBe(href);
  expect(within(link).getByRole("img").getAttribute("alt")).toBe(":aurora2:");
  expect(root.messageSource).toBe(source);
  expect(
    signed.readPublishedCustomEmojiId.mock.calls.map(([name]) => name).sort(),
  ).toEqual([
    "aurora2",
    "aurora2",
    "aurora_night",
    "aurora_night",
    "missing-aurora",
  ]);
  expect(signed.readImage.mock.calls.map(([id]) => id).sort()).toEqual([
    "id-aurora2",
    "id-aurora2",
    "id-aurora_night",
    "id-aurora_night",
  ]);
});

test("the group notification rule agrees with a rendered shortcode and its literal adjacent spelling", async () => {
  const signed = account();
  const standalone = row(":spark:");
  const adjacent = row("x :spark:y", standalone.id);
  const keys = [{ key: "spark" }];
  expect(hasExplicitGroupMessageMention(standalone, keys, false)).toBe(false);
  expect(hasExplicitGroupMessageMention(adjacent, keys, false)).toBe(true);
  expect(signed.readPublishedCustomEmojiId).not.toHaveBeenCalled();
  const author = () => ({ name: "Vera" });
  render(
    <PublishedEmojiAccount value={signed}>
      <TimelinePost post={standalone} locale="en" time={time} author={author} />
      <TimelinePost
        post={adjacent}
        locale="en"
        time={time}
        author={author}
        inThread
      />
    </PublishedEmojiAccount>,
  );
  expect(await screen.findByText("x :spark:y")).toBeTruthy();
  await waitFor(() => expect(targets.size).toBe(1));
  enterView(":spark:");
  expect(await screen.findByRole("img", { name: ":spark:" })).toBeTruthy();
  expect(signed.readPublishedCustomEmojiId).toHaveBeenCalledTimes(1);
  expect(signed.readPublishedCustomEmojiId.mock.calls[0][0]).toBe("spark");
  expect(adjacent.messageSource).toBe("x :spark:y");
});

test("keeps an emoji-only profile status visible when the custom emoji was deleted", async () => {
  const signed = account();
  signed.readPublishedCustomEmojiId.mockResolvedValue(undefined);
  const person = {
    id: "v".repeat(26),
    customStatus: {
      updateAt: 5,
      status: { emoji: "deleted_custom_emoji", text: "", expiresAt: null },
    },
  };
  render(
    <PublishedEmojiAccount value={signed}>
      <ProfileCardSettings
        value={{ statusProfiles: createWarmAuthorProfiles() }}
      >
        <CustomStatusDetail person={person} language="en" />
      </ProfileCardSettings>
    </PublishedEmojiAccount>,
  );
  const icon = screen.getByRole("img", { name: "deleted custom emoji" });
  await waitFor(() => expect(targets.size).toBe(1));
  enterView(icon.textContent ?? "");
  await waitFor(() =>
    expect(signed.readPublishedCustomEmojiId).toHaveBeenCalledWith(
      "deleted_custom_emoji",
      expect.any(AbortSignal),
    ),
  );
  expect(signed.readImage).not.toHaveBeenCalled();
  expect(icon.textContent).toBe("💬");
  expect(icon.parentElement?.textContent).toBe("💬");
});

test("restores the literal and revokes the URL for an undecodable image or a retired account", async () => {
  const signed = account();

  render(
    <>
      <PublishedCustomEmoji account={signed} name="broken" literal=":broken:" />
      <PublishedCustomEmoji account={signed} name="works" literal=":works:" />
      <PublishedCustomEmoji
        account={signed}
        name="disabled"
        literal=":disabled:"
      />
    </>,
  );
  enterView(":broken:", ":works:", ":disabled:");
  expect(await screen.findByRole("img", { name: ":works:" })).toBeTruthy();
  fireEvent.error(screen.getByRole("img", { name: ":broken:" }));
  expect(screen.getByText(":broken:")).toBeTruthy();
  expect(screen.getByText(":disabled:")).toBeTruthy();
  expect(signed.readImage).toHaveBeenCalledTimes(2);
  act(() => signed.owner.abort());
  expect(screen.getByText(":works:")).toBeTruthy();
  expect(screen.queryByRole("img", { name: ":works:" })).toBeNull();
  expect(revokeUrl).toHaveBeenCalledTimes(2);
});

test("discards the old account's delayed image after the account changes", async () => {
  const previous = account();
  const current = account();
  let finish: (result: Awaited<ReturnType<typeof previous.readImage>>) => void =
    () => {};
  previous.readImage.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { rerender } = render(
    <PublishedCustomEmoji
      account={previous}
      name="aurora"
      literal=":aurora:"
    />,
  );
  enterView(":aurora:");
  await waitFor(() => expect(previous.readImage).toHaveBeenCalledOnce());
  rerender(
    <PublishedCustomEmoji account={current} name="aurora" literal=":aurora:" />,
  );
  await act(async () =>
    finish({ url: "ummka-image://localhost/old", result: async () => null }),
  );
  expect(previous.readImage.mock.calls[0]?.[1]?.aborted).toBe(true);
  expect(createUrl).not.toHaveBeenCalled();
  enterView(":aurora:");
  expect(await screen.findByRole("img", { name: ":aurora:" })).toBeTruthy();
  expect(current.readImage).toHaveBeenCalledOnce();
  expect(createUrl).toHaveBeenCalledOnce();
});

test("withholds a prior image when a live edit or owner change returns to the same token", async () => {
  const original = account();
  const other = account();
  createUrl
    .mockReturnValueOnce("blob:first")
    .mockReturnValueOnce("blob:second");
  const post = (signed: typeof original, name: string) => (
    <PublishedEmojiAccount value={signed}>
      <TimelinePost
        post={row(`Text :${name}: and :wave:`)}
        locale="en"
        time={time}
        author={() => ({ name: "Vera" })}
      />
    </PublishedEmojiAccount>
  );
  const { rerender } = render(post(original, "aurora"));
  await screen.findByText("and 👋", { exact: false });
  enterView(":aurora:");
  expect(await screen.findByRole("img", { name: ":aurora:" })).toBeTruthy();

  rerender(post(original, "different-aurora"));
  expect(screen.getByText(":different-aurora:")).toBeTruthy();
  expect(revokeUrl).toHaveBeenCalledWith("blob:first");

  // The renewed occurrence is still waiting for its own intersection and image.
  rerender(post(original, "aurora"));
  expect(screen.queryByRole("img", { name: ":aurora:" })).toBeNull();
  expect(screen.getByText(":aurora:")).toBeTruthy();
  enterView(":aurora:");
  expect(
    (await screen.findByRole("img", { name: ":aurora:" })).getAttribute("src"),
  ).toBe("blob:second");

  rerender(post(other, "aurora"));
  expect(screen.getByText(":aurora:")).toBeTruthy();
  expect(revokeUrl).toHaveBeenCalledWith("blob:second");
  rerender(post(original, "aurora"));
  expect(screen.queryByRole("img", { name: ":aurora:" })).toBeNull();
  expect(screen.getByText(":aurora:")).toBeTruthy();
  expect(other.readPublishedCustomEmojiId).not.toHaveBeenCalled();
});

test.each(["pretext", "text", "field"] as const)(
  "return matches a card link in %s before and after its emoji loads",
  async (part) => {
    const signed = account();
    const href = "https://example.test/sever/pl/source";
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 240, 160),
    );
    function source(label: string) {
      const markdown = `[${label}](${href})`;
      const card: IntegrationCard = { title: "Report", fields: [] };
      switch (part) {
        case "field":
          return { ...card, fields: [{ value: markdown, short: false }] };
        case "pretext":
          return { ...card, pretext: markdown };
        case "text":
          return { ...card, text: markdown };
      }
    }
    function fixture(label: string) {
      return (
        <PublishedLinkNavigation value={{ serverUrl: href, open: vi.fn() }}>
          <PublishedEmojiAccount value={signed}>
            <section className="timeline-scroll">
              <article data-post-id="post" data-post-version="1">
                <PublishedPostCards
                  cards={[source(label)]}
                  locale="en"
                  authorName="Bot"
                />
              </article>
            </section>
          </PublishedEmojiAccount>
        </PublishedLinkNavigation>
      );
    }
    const unchanged = "Build **:aurora_night:** :wave:";
    const original = render(fixture(unchanged));
    await waitFor(() => expect(targets.size).toBe(1));
    enterView(":aurora_night:");
    await screen.findByRole("img", { name: ":aurora_night:" });
    const link = screen.getByRole<HTMLAnchorElement>("link", {
      name: /^Build\s*:aurora_night:\s*👋$/u,
    });
    expect(link.textContent?.trim()).toMatch(/^Build\s+👋$/u);
    const origin = capturePublishedReadingOrigin(link, {
      teamId: "team",
      channelId: "room",
      threadRootId: null,
    });
    if (!origin) throw Error("Missing exact reading origin");
    expect(origin.link.card?.label).toBe("Build :aurora_night: :wave:");
    original.unmount();

    const reopened = render(fixture(unchanged));
    const row = reopened.container.querySelector("article");
    if (!row) throw Error("Missing reopened post");
    const coldLink = screen.getByRole("link", {
      name: /^Build\s*:aurora_night:\s*👋$/u,
    });
    expect(coldLink.textContent).toBe("Build :aurora_night: 👋");
    const landing = publishedOriginLink(row, origin.link);
    expect("link" in landing ? landing.link : null).toBe(coldLink);
    expect(screen.queryByRole("img", { name: ":aurora_night:" })).toBeNull();
    reopened.rerender(fixture("Build **:aurora2:** :wave:"));
    expect(publishedOriginLink(row, origin.link)).toEqual({ notice: "edited" });
  },
);

test("keeps the message literal while its displayed image is loading", async () => {
  vi.spyOn(HTMLImageElement.prototype, "complete", "get").mockReturnValue(
    false,
  );
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(
    0,
  );
  const signed = account();
  const scene = render(
    <PublishedCustomEmoji account={signed} name="spark" literal=":spark:" />,
  );
  enterView(":spark:");
  const image = await waitFor(() => {
    const image = scene.container.querySelector("img");
    if (!image) throw Error("Image has no source yet");
    return image;
  });
  expect(scene.container.textContent).toBe(":spark:");
  expect(image.style.display).toBe("none");
  fireEvent.load(image);
  expect(scene.container.textContent).toBe("");
  expect(screen.getByRole("img", { name: ":spark:" })).toBe(image);
});
