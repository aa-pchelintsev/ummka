import type { QuoteSourceRead } from "./channel-history-changes.ts";
import type { ChannelProfile } from "./channel-profiles.ts";
import type { LinkPreview } from "./integration-cards.ts";
import type { LocalPost } from "./local-history.ts";

export type Permalink = Extract<LinkPreview, { kind: "permalink" }>;
type Quote = { post: LocalPost; profile?: ChannelProfile };
type Target = { channelId: string; postId: string; sourceTeam?: string };

// This projection belongs to the displayed row. Symbols never enter stored posts,
// server payloads, or card signatures.
const openingQuote = Symbol("opening permalink quote");
type Projected = Permalink & { [openingQuote]?: () => Quote | undefined };
export function quoteForOpening(reference: Permalink) {
  return (reference as Projected)[openingQuote]?.();
}

export async function preparePermalinkQuotes(
  rows: LocalPost[],
  read: (targets: Target[]) => Promise<(LocalPost | null)[]>,
  authors: (
    ids: string[],
  ) => Promise<(id: string) => ChannelProfile | undefined>,
  observe: (channel: string) => QuoteSourceRead,
  isCurrent: () => boolean = () => true,
): Promise<LocalPost[]> {
  const sources = new Map<string, Target>();
  const references = new Map<Permalink, string>();
  for (const row of rows) {
    for (const card of row.cards ?? []) {
      const ref = card.linkPreview;
      if (ref?.kind !== "permalink") continue;
      const sourceTeam =
        ref.channelType === "O" || ref.channelType === "P"
          ? ref.team
          : undefined;
      const key = JSON.stringify([ref.channelId, ref.postId, sourceTeam]);
      references.set(ref, key);
      if (!sources.has(key))
        sources.set(key, {
          channelId: ref.channelId,
          postId: ref.postId,
          sourceTeam,
        });
    }
  }
  if (!sources.size || !isCurrent()) return rows;
  // An unavailable quote or profile does not invalidate the timeline read.
  // Rebuild every reference below to discard any projection from a prior visit.
  const targets = [...sources.values()];
  const observations = new Map<string, QuoteSourceRead>();
  for (const { channelId } of targets)
    if (!observations.has(channelId))
      observations.set(channelId, observe(channelId));
  const saved = new Map<string, { post: LocalPost; current: () => boolean }>();
  try {
    const bodies = await read(targets).catch(() => undefined);
    if (bodies && bodies.length !== sources.size)
      throw new TypeError("Incomplete SQLite quote projection");
    let index = 0;
    for (const [key, target] of sources) {
      const post = bodies?.[index++];
      if (
        post &&
        post.id === target.postId &&
        post.channelId === target.channelId
      ) {
        const current = observations.get(target.channelId)?.guard(post);
        if (current) saved.set(key, { post, current });
      }
    }
  } finally {
    for (const observation of observations.values()) observation.finish();
  }
  const ids = [
    ...new Set(Array.from(saved.values(), ({ post }) => post.userId)),
  ];
  const profile =
    ids.length && isCurrent()
      ? await authors(ids).catch(() => undefined)
      : undefined;
  const picked = new Map<string, Projected[typeof openingQuote]>();
  if (profile) {
    for (const [key, { post, current }] of saved) {
      picked.set(key, () =>
        current() ? { post, profile: profile(post.userId) } : undefined,
      );
    }
  }
  return rows.map((row) => {
    if (!row.cards?.some((card) => card.linkPreview?.kind === "permalink"))
      return row;
    return {
      ...row,
      cards: row.cards.map((card) => {
        const ref = card.linkPreview;
        if (ref?.kind !== "permalink") return card;
        const key = references.get(ref);
        return {
          ...card,
          linkPreview: {
            ...ref,
            [openingQuote]: key === undefined ? undefined : picked.get(key),
          },
        };
      }),
    };
  });
}

export function hasOpeningQuotes(posts: readonly LocalPost[]) {
  return posts.some((post) =>
    post.cards?.some((card) => card.linkPreview?.kind === "permalink"),
  );
}
