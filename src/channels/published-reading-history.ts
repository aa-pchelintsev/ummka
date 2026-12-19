import type { SavedCollectionOrigin } from "../entry/use-message-navigation.tsx";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { PostObservationSuperseded } from "../mattermost/message-anchors.ts";
import { inspectPostTarget } from "./inspect-post-target.ts";
import {
  publishedLinkHref,
  publishedLinkTarget,
} from "./published-link-target.ts";
import type {
  PublishedBlock,
  PublishedInline,
} from "./published-post-document.ts";
import type { integrationCardFields } from "./published-post-summary.ts";
import { isReadingLinkExpanded } from "./reading-disclosure.ts";
import type { ThreadInboxPlace } from "./thread-inbox.ts";
import { measureTimeline, type TimelinePlace } from "./timeline-viewport.ts";
import type {
  CollectionSource,
  RowOrigin,
} from "./use-workspace-collections.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type PublishedReadingOrigin = {
  teamId: string;
  channelId: string;
  rootId: string | null;
  postId: string;
  link: {
    href: string;
    occurrence: number;
    offsetInPost?: number;
    expanded?: true;
    card?: CardLinkOrigin;
  };
  reading: TimelinePlace;
  label?: string;
  inbox?: {
    channelId: string | null;
    reading: TimelinePlace | null;
    list: ThreadInboxPlace;
  };
  collection?:
    | { kind: "saved-team"; source: SavedCollectionOrigin; postId: string }
    | { kind: "workspace"; row: RowOrigin; source: CollectionSource };
};

// A live view also owns a model and a DOM opener. Neither belongs in link history.
function readingSource(view: CollectionSource): CollectionSource {
  const { kind } = view;
  switch (kind) {
    case "all":
      return { kind };
    case "pins":
      return { kind, channelId: view.channelId };
    case "reactions":
      return { kind, standalone: view.standalone, teamId: view.teamId };
    case "mentions":
      return {
        kind,
        standalone: view.standalone,
        archivedChannels: view.archivedChannels,
      };
  }
}

export function readingCollection(
  saved: SavedCollectionOrigin | undefined,
  postId: string | undefined,
  view: CollectionSource | null,
  origin: RowOrigin | null,
): PublishedReadingOrigin["collection"] {
  if (saved && postId) return { kind: "saved-team", postId, source: saved };
  if (!view || !origin) return;
  return {
    kind: "workspace",
    row: { ...origin, id: postId ?? origin.id },
    source: readingSource(view),
  };
}

type ReadingScope = Pick<
  PublishedReadingOrigin,
  "teamId" | "collection" | "inbox"
> & {
  channelId?: string;
  threadRootId: string | null;
  threadChannelId?: string;
  label?: string;
  threadLabel?: string;
};

type CardLinkOrigin = {
  signature: string;
  part: string;
  label: string;
  count: number;
  ambiguous: boolean;
  ordered?: { version: string; position: number; signatures: string[] };
};

type RenderedCard = {
  card: IntegrationCard;
  heading: PublishedInline[];
  introduction: PublishedBlock[];
  body: PublishedBlock[];
  fields: ReturnType<typeof integrationCardFields>;
  color?: string;
  serverUrl?: string;
};
const renderedCards = new WeakMap<HTMLElement, RenderedCard>();
const cardOriginSelector = "[data-published-card-origin]";

export function registerPublishedCard(node: HTMLElement, data: RenderedCard) {
  renderedCards.set(node, data);
}

function cardSignature({
  card,
  heading,
  introduction,
  body,
  fields,
  color,
  serverUrl,
}: RenderedCard) {
  const href = (value?: string) =>
    publishedLinkHref(publishedLinkTarget(value ?? ""), serverUrl);
  function visibleChildren(
    nodes: readonly PublishedInline[],
  ): PublishedInline[] {
    const visible: PublishedInline[] = [];
    function append(node: PublishedInline) {
      if (
        node.kind === "linkLabel" &&
        !publishedLinkHref(node.target, serverUrl)
      ) {
        node.children.forEach(append);
        return;
      }
      const last = visible.at(-1);
      if (node.kind === "text" && last?.kind === "text")
        visible[visible.length - 1] = {
          kind: "text",
          text: last.text + node.text,
        };
      else visible.push(node);
    }
    nodes.forEach(append);
    return visible;
  }
  return JSON.stringify(
    [
      visibleChildren(heading),
      card.authorName?.trim() || null,
      card.authorName?.trim() ? href(card.authorLink) : null,
      color?.toLowerCase(),
      introduction,
      body,
      fields.map((field) => [
        field.title.replace(/[ \t\n\r]+/gu, " ").replace(/^ | $/gu, ""),
        field.blocks,
        field.paired,
      ]),
      card.footer?.trim() || null,
      card.image?.url,
      card.thumbnail?.url,
      card.authorIcon?.url,
      card.footerIcon?.url,
    ],
    (key, value: unknown) => {
      if (key === "header")
        return (value as PublishedInline[][]).map(visibleChildren);
      if (key === "rows")
        return (value as PublishedInline[][][]).map((row) =>
          row.map(visibleChildren),
        );
      if (key === "children")
        return visibleChildren(value as PublishedInline[]);
      if (key === "target")
        return publishedLinkHref(
          value as ReturnType<typeof publishedLinkTarget>,
          serverUrl,
        );
      return value;
    },
  );
}

function cardNodes(row: HTMLElement) {
  return Array.from(row.querySelectorAll<HTMLElement>(cardOriginSelector));
}

function cardSignatures(nodes: readonly HTMLElement[]) {
  return nodes.map((node) => {
    const card = renderedCards.get(node);
    return card ? cardSignature(card) : "";
  });
}

function unchangedCard(
  row: HTMLElement,
  origin: NonNullable<CardLinkOrigin["ordered"]>,
) {
  if (row.dataset.postVersion !== origin.version) return;
  const nodes = cardNodes(row);
  const signatures = cardSignatures(nodes);
  if (
    signatures.length === origin.signatures.length &&
    signatures.every(
      (signature, index) => signature && signature === origin.signatures[index],
    )
  )
    return nodes[origin.position];
}

function cardMatches(row: HTMLElement, signature: string) {
  return cardNodes(row).filter((node) => {
    const card = renderedCards.get(node);
    return card && cardSignature(card) === signature;
  });
}

function cardLinkMatches(
  card: HTMLElement,
  address: Pick<CardLinkOrigin, "part" | "label">,
  href: string,
) {
  const section = card.querySelector(
    `[data-published-card-part="${CSS.escape(address.part)}"]`,
  );
  return section
    ? Array.from(
        section.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
      ).filter(
        (link) =>
          link.href === href &&
          link.dataset.publishedLinkLabel?.trim() === address.label,
      )
    : [];
}

function postLinkMatches(row: HTMLElement, href: string) {
  return Array.from(
    row.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
  ).filter((link) => link.href === href && !link.closest(cardOriginSelector));
}

export type PublishedLinkLanding = "edited" | "unmatchedLink";

export function publishedOriginLink(
  row: HTMLElement,
  address: PublishedReadingOrigin["link"],
): { link: HTMLAnchorElement } | { notice: PublishedLinkLanding } {
  const { card, href, occurrence } = address;
  if (!card) {
    const link = postLinkMatches(row, href)[occurrence];
    return link ? { link } : { notice: "edited" };
  }
  function unconfirmed(): { notice: PublishedLinkLanding } {
    const sameLink = Array.from(
      row.querySelectorAll<HTMLAnchorElement>("a[data-published-link]"),
    ).some(
      (link) =>
        link.href === href &&
        link.dataset.publishedLinkLabel?.trim() === card?.label,
    );
    return { notice: sameLink ? "unmatchedLink" : "edited" };
  }
  const matches = cardMatches(row, card.signature);
  const matchedCard = card.ambiguous
    ? card.ordered && unchangedCard(row, card.ordered)
    : matches.length === 1
      ? matches[0]
      : undefined;
  if (!matchedCard) return unconfirmed();
  const links = cardLinkMatches(matchedCard, card, href);
  if (links.length !== card.count) return unconfirmed();
  return { link: links[occurrence] };
}

export function capturePublishedReadingOrigin(
  anchor: HTMLAnchorElement,
  scope: ReadingScope,
): PublishedReadingOrigin | null {
  const row = anchor.closest<HTMLElement>("[data-post-id]");
  const pane = row?.closest<HTMLElement>(".timeline-scroll");
  if (!row?.dataset.postId || !pane || anchor.closest("[hidden], [inert]"))
    return null;
  const inThread = pane.matches(".thread-feed");
  const rootId = inThread ? scope.threadRootId : null;
  const channelId = inThread ? scope.threadChannelId : scope.channelId;
  if (!channelId || (inThread && rootId === null)) return null;
  const link = anchor.getBoundingClientRect();
  const bounds = pane.getBoundingClientRect();
  if (
    link.bottom <= bounds.top ||
    link.top >= bounds.bottom ||
    link.right <= bounds.left ||
    link.left >= bounds.right
  )
    return null;
  const reading = measureTimeline(pane, false, row);
  if (reading.anchors.length !== 1 || !reading.anchors[0].published)
    return null;
  const href = anchor.href;
  const cardNode = anchor.closest<HTMLElement>(cardOriginSelector);
  const data = cardNode && renderedCards.get(cardNode);
  const part = anchor.closest<HTMLElement>("[data-published-card-part]")
    ?.dataset.publishedCardPart;
  let card: CardLinkOrigin | undefined;
  let occurrence: number;
  if (cardNode && data && part) {
    // The server provides no stable card ID. Retain the visible contents so a
    // later card with the same heading and link cannot take over the return.
    const signature = cardSignature(data);
    const label = anchor.dataset.publishedLinkLabel?.trim();
    if (label === undefined) return null;
    const links = cardLinkMatches(cardNode, { part, label }, href);
    const ambiguous = cardMatches(row, signature).length !== 1;
    const version = row.dataset.postVersion;
    const nodes = ambiguous && version ? cardNodes(row) : undefined;
    card = {
      signature,
      part,
      label,
      count: links.length,
      ambiguous,
      ...(nodes &&
        version && {
          ordered: {
            version,
            position: nodes.indexOf(cardNode),
            signatures: cardSignatures(nodes),
          },
        }),
    };
    occurrence = links.indexOf(anchor);
  } else {
    occurrence = postLinkMatches(row, href).indexOf(anchor);
  }
  if (occurrence < 0) return null;
  const label = inThread ? scope.threadLabel : scope.label;
  const description =
    label &&
    [
      label,
      [
        row.querySelector("header strong")?.textContent,
        row.querySelector("time")?.textContent,
      ]
        .filter(Boolean)
        .join(", "),
    ]
      .filter(Boolean)
      .join(" · ");
  return {
    teamId: scope.teamId,
    channelId,
    rootId,
    postId: row.dataset.postId,
    link: {
      href,
      occurrence,
      offsetInPost: link.top - row.getBoundingClientRect().top,
      ...(card && { card }),
      ...(isReadingLinkExpanded(anchor) && { expanded: true }),
    },
    reading,
    ...(description && { label: description }),
    collection: scope.collection,
    ...(inThread && scope.inbox && { inbox: scope.inbox }),
  };
}

type Account = Parameters<typeof inspectPostTarget>[0];
export type PublishedReadingProposal = {
  serverUrl: string;
  userId: string;
  sourceTeam: string;
  signal: AbortSignal;
  shown: () => void;
};

export function savedReadingSource(origin: PublishedReadingOrigin) {
  const { collection } = origin;
  if (collection?.kind === "saved-team") return collection;
  if (collection?.kind !== "workspace" || collection.source.kind !== "all")
    return;
  const { row } = collection;
  return {
    postId: row.id,
    source: {
      teamId: origin.teamId,
      channelId: row.channelId,
      index: row.ids.indexOf(row.id),
      scroll: row.scroll,
      offset: row.offset,
      reading: row.reading,
    },
  };
}

export function createPublishedReadingHistory(account: Account) {
  const entries: { origin: PublishedReadingOrigin }[] = [];
  const listeners = new Set<() => void>();
  let active = new AbortController();
  let closed = false;
  function interrupt() {
    const previous = active;
    if (!closed) active = new AbortController();
    previous.abort();
  }
  function publish() {
    for (const listener of listeners) listener();
  }
  function clear() {
    interrupt();
    entries.length = 0;
    publish();
  }
  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => entries.at(-1)?.origin,
    savedSource: () =>
      entries.map(({ origin }) => savedReadingSource(origin)).find(Boolean),
    capture(
      origin: PublishedReadingOrigin,
      owner: Pick<PublishedReadingProposal, "serverUrl" | "userId">,
    ): PublishedReadingProposal {
      const { signal } = active;
      let committed = false;
      return {
        ...owner,
        sourceTeam: origin.teamId,
        signal,
        shown() {
          if (committed || signal.aborted) return;
          committed = true;
          entries.push({ origin });
          publish();
        },
      };
    },
    interrupt,
    clear,
    hasPrevious: () => entries.length > 0,
    close() {
      closed = true;
      clear();
    },
    async prepareReturn(caller: AbortSignal) {
      const entry = entries.at(-1);
      if (!entry) return { kind: "empty" } as const;
      const { origin } = entry;
      const signal = AbortSignal.any([caller, active.signal]);
      const current = () => !signal.aborted && entries.at(-1) === entry;
      const unavailable = () => {
        if (!current()) return { kind: "cancelled" } as const;
        entries.pop();
        publish();
        return { kind: "unavailable" } as const;
      };
      try {
        const target = await inspectPostTarget(
          account,
          { kind: "post", id: origin.postId },
          origin.teamId,
          signal,
        );
        if (!current()) return { kind: "cancelled" } as const;
        if (
          target.kind !== "ready" ||
          target.post.id !== origin.postId ||
          target.teamId !== origin.teamId ||
          target.channelId !== origin.channelId ||
          (origin.rootId !== null &&
            (target.post.rootId ?? target.post.id) !== origin.rootId)
        )
          return unavailable();
        let threadRoot: LocalPost | undefined;
        if (origin.rootId && origin.rootId !== origin.postId) {
          const root = await account.readPostAnchor(origin.rootId, signal);
          if (!current()) return { kind: "cancelled" } as const;
          if (
            !root.post ||
            root.post.id !== origin.rootId ||
            root.post.channelId !== origin.channelId ||
            root.post.rootId
          )
            return unavailable();
          threadRoot = root.post;
        } else if (origin.rootId) {
          threadRoot = target.post;
        }
        return {
          kind: "ready",
          origin,
          post: target.post,
          threadRoot,
          signal,
          commit() {
            if (!current()) return false;
            entries.pop();
            publish();
            return true;
          },
        } as const;
      } catch (error) {
        if (!current() || error instanceof PostObservationSuperseded)
          return { kind: "cancelled" } as const;
        const reason = workspaceFailure(error, "network");
        if (reason === "session") return { kind: "cancelled" } as const;
        return reason === "forbidden"
          ? unavailable()
          : ({ kind: "failed", reason } as const);
      }
    },
  };
}
