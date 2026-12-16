import { ResponseError, type User } from "../../vendor/mattermost/index.js";
import { releaseErrorBody } from "./account-directory-error.ts";
import type { accountSearch } from "./account-search.ts";
import {
  type ChannelPostChange,
  channelPostChange,
} from "./channel-post-records.ts";
import { isMattermostId } from "./model-fields.ts";
import { waitForActiveRead } from "./read-reconciliation.ts";
import {
  profileSearchTimezone,
  searchTimezoneOffsetSeconds,
} from "./search-timezone.ts";

type Source = {
  userId: string;
  sidebarChannels(teamId: string): ReadonlySet<string> | undefined;
  profile(signal: AbortSignal): Promise<User>;
  archived(): Promise<boolean>;
  search: ReturnType<typeof accountSearch>["readPostSearchPage"];
  begin(teamId: string): Promise<number>;
  cancel(load: number): Promise<void>;
  store(load: number, changes: ChannelPostChange[]): Promise<void>;
};

type Outcome = "updated" | "disabled" | "offline";

export function receivedReactionSearch(source: Source, lifetime: AbortSignal) {
  const reads = new Map<
    string,
    { channels: ReadonlySet<string> | undefined; work: Promise<Outcome> }
  >();
  async function refresh(teamId: string): Promise<Outcome> {
    const [user, includeDeletedChannels] = await Promise.all([
      source.profile(lifetime),
      source.archived(),
    ]);
    lifetime.throwIfAborted();
    if (user.id !== source.userId || !user.username || /\s/.test(user.username))
      throw new TypeError("Invalid reaction search owner.");
    const load = await source.begin(teamId);
    let submitted = false;
    try {
      lifetime.throwIfAborted();
      const page = await source
        .search(
          {
            teamId,
            terms: "from:" + user.username,
            page: 0,
            isOrSearch: false,
            includeDeletedChannels,
            timeZoneOffsetSeconds: searchTimezoneOffsetSeconds(
              profileSearchTimezone(user),
            ),
          },
          lifetime,
        )
        .catch(async (error: unknown) => {
          if (
            error instanceof ResponseError &&
            [403, 501].includes(error.response.status)
          ) {
            await releaseErrorBody(error);
            return null;
          }
          throw error;
        });
      lifetime.throwIfAborted();
      if (!page) return "disabled";
      const changes: ChannelPostChange[] = [];
      const seen = new Set<string>();
      for (const post of page.items) {
        if (post.userId !== source.userId || seen.has(post.id)) continue;
        seen.add(post.id);
        const change = channelPostChange(post.channelId, post.id, post, {
          reactionCoverage: "complete",
        });
        if (
          change.kind === "save" &&
          change.createAt > page.firstInaccessiblePostTime
        )
          changes.push(change);
      }
      submitted = true;
      await source.store(load, changes);
      return "updated";
    } finally {
      if (!submitted) await source.cancel(load);
    }
  }
  async function refreshReceivedReactions(
    teamId: string,
    signal?: AbortSignal,
  ): Promise<Outcome> {
    signal?.throwIfAborted();
    lifetime.throwIfAborted();
    if (!isMattermostId(teamId)) throw new TypeError("Invalid reaction team.");
    if (!navigator.onLine) return "offline";
    // The initial search may finish before a signed sidebar is available.
    // Reuse it only while the same set of channels is eligible.
    const channels = source.sidebarChannels(teamId);
    const previous = reads.get(teamId);
    const same =
      previous?.channels === channels ||
      (previous?.channels &&
        channels &&
        previous.channels.size === channels.size &&
        [...channels].every((id) => previous.channels?.has(id)));
    let work = same ? previous?.work : undefined;
    if (!work) {
      work = refresh(teamId).catch((error: unknown) => {
        if (reads.get(teamId)?.work === work) reads.delete(teamId);
        throw error;
      });
      reads.set(teamId, { channels, work });
    }
    return signal ? waitForActiveRead(signal, work) : work;
  }
  return {
    refreshReceivedReactions,
    depart(teamId: string) {
      reads.delete(teamId);
    },
    retain(joined: Set<string>) {
      for (const id of reads.keys()) if (!joined.has(id)) reads.delete(id);
    },
  };
}
