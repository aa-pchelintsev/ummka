import {
  type LocalChannelWindow,
  type LocalPost,
  localHistoryWindowLimit,
} from "../mattermost/local-history.ts";
import { hasOpeningQuotes } from "../mattermost/saved-permalink-quotes.ts";
import type { TimelineAccount } from "./timeline-reader.ts";

export function visitedBlockScope(
  previous?: LocalChannelWindow,
  disconnected = false,
) {
  return previous && (disconnected || previous.gapsBefore?.length)
    ? { visitedPosts: previous.posts.map((post) => post.id) }
    : {};
}

export async function prepareChannelWindow(
  account: Pick<TimelineAccount, "prepareOpeningPosts">,
  page: LocalChannelWindow,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  if (!hasOpeningQuotes(page.posts)) return page;
  const posts = await account.prepareOpeningPosts(page.posts, signal);
  signal.throwIfAborted();
  return { ...page, posts };
}

// Each SQLite read stays bounded. A visible span grows only across neighbors
// confirmed by SQLite, and uses the old window solely to identify its extent.
export async function readVisitedSpan(
  account: Pick<TimelineAccount, "readChannelWindow" | "prepareOpeningPosts">,
  scope: { channelId: string; collapsedThreads: boolean },
  page: LocalChannelWindow,
  previous: LocalChannelWindow | undefined,
  signal: AbortSignal,
): Promise<LocalChannelWindow> {
  const display = (selected: LocalChannelWindow) =>
    prepareChannelWindow(account, selected, signal);
  if (!previous?.posts.length || !page.posts.length) return display(page);
  const mounted = new Set(page.posts.map((post) => post.id));
  if (previous.posts.every((post) => mounted.has(post.id)))
    return display(page);
  const candidates = [
    ...new Set([...mounted, ...previous.posts.map((post) => post.id)]),
  ];
  const blocks = visitedBlockScope(
    previous,
    Boolean(page.gapsBefore?.length) ||
      !previous.posts.some((row) => mounted.has(row.id)),
  );
  const disjoint = Boolean(blocks.visitedPosts);
  let result = page;
  for (const direction of ["newer", "older"] as const) {
    const older = direction === "older";
    if (!disjoint && result[direction].kind !== "more") continue;
    signal.throwIfAborted();
    const extent = await account.readChannelWindow(
      {
        ...scope,
        kind: "aroundFirst",
        candidates,
        newestFirst: !older,
        newer: 0,
        older: 0,
      },
      { signal },
    );
    signal.throwIfAborted();
    if (!extent) continue;
    if (extent.firstInaccessiblePostTime > page.firstInaccessiblePostTime)
      return display(restrictedPage(result, extent.firstInaccessiblePostTime));
    const limit = extent.posts[0];
    if (!limit) continue;
    while (!mounted.has(limit.id)) {
      signal.throwIfAborted();
      const edge = result[direction];
      const boundary = older ? result.posts.at(-1) : result.posts[0];
      if (
        !boundary ||
        (older
          ? boundary.createAt < limit.createAt
          : boundary.createAt > limit.createAt)
      )
        break;
      if (!disjoint && (edge.kind !== "more" || mounted.has(edge.postId)))
        break;
      const size = localHistoryWindowLimit - 1;
      const slice = await account.readChannelWindow(
        {
          ...scope,
          kind: "around",
          ...blocks,
          postId: boundary.id,
          newer: older ? 0 : size,
          older: older ? size : 0,
        },
        { signal },
      );
      signal.throwIfAborted();
      if (!slice) break;
      // The old rows came from a read made before this new cutoff.
      if (slice.firstInaccessiblePostTime > page.firstInaccessiblePostTime)
        return display(restrictedPage(result, slice.firstInaccessiblePostTime));
      const ordered = older ? slice.posts : [...slice.posts].reverse();
      if (
        ordered[0]?.id !== boundary.id ||
        !ordered[1] ||
        (!disjoint && edge.kind === "more" && ordered[1].id !== edge.postId)
      )
        break;
      const next = [];
      let after: LocalPost | undefined;
      for (const post of ordered.slice(1)) {
        if (
          (older
            ? post.createAt < limit.createAt
            : post.createAt > limit.createAt) ||
          next.at(-1)?.id === limit.id
        ) {
          after = post;
          break;
        }
        next.push(post);
      }
      if (!next.length || next.some((post) => mounted.has(post.id))) break;
      for (const post of next) mounted.add(post.id);
      const posts = older
        ? result.posts.concat(next)
        : next.reverse().concat(result.posts);
      const gaps = new Set([
        ...(result.gapsBefore ?? []),
        ...(slice.gapsBefore ?? []),
      ]);
      result = {
        ...result,
        posts,
        ...(gaps.size && {
          gapsBefore: posts
            .slice(0, -1)
            .filter((post) => gaps.has(post.id))
            .map((post) => post.id),
        }),
        [direction]: after
          ? { kind: "more", postId: after.id }
          : slice[direction],
      };
      if (after || slice[direction].kind !== "more") break;
    }
  }
  return display(result);
}

export function restrictedPage(
  page: LocalChannelWindow,
  cutoff: number,
  excludes?: (post: LocalPost) => boolean,
): LocalChannelWindow {
  if (!cutoff && !page.firstInaccessiblePostTime && !excludes) return page;
  const boundary = Math.max(cutoff, page.firstInaccessiblePostTime);
  const posts = page.posts.filter(
    (post) => post.createAt > boundary && !excludes?.(post),
  );
  if (
    posts.length === page.posts.length &&
    boundary === page.firstInaccessiblePostTime
  )
    return page;
  // Keep the gap between the remaining blocks when its first row loses access.
  let gapsBefore = page.gapsBefore;
  if (gapsBefore?.length && posts.length !== page.posts.length) {
    const gaps = new Set(gapsBefore);
    gapsBefore = [];
    let visible = 0;
    let crossed = false;
    for (const post of page.posts) {
      if (post === posts[visible]) {
        if (crossed && visible > 0) gapsBefore.push(posts[visible - 1].id);
        visible++;
        crossed = false;
      }
      if (gaps.has(post.id)) crossed = true;
    }
  }
  return {
    ...page,
    posts,
    ...(gapsBefore && { gapsBefore }),
    firstInaccessiblePostTime: boundary,
    older: page.posts.some((post) => post.createAt <= boundary)
      ? { kind: "end" }
      : page.older,
  };
}
