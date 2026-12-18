import type { Configuration } from "../../vendor/mattermost/index.js";
import type { accountSearch } from "./account-search.ts";
import { mentionableText, mentionWords } from "./post-mentions.ts";
import {
  channelMentionKeys,
  receiverMentionKeys,
} from "./receiver-mention-keys.ts";
import {
  profileSearchTimezone,
  readSearchProfile,
  searchTimezoneOffsetSeconds,
} from "./search-timezone.ts";

function keywordFilter(keys: string[], firstName: string | undefined) {
  const insensitive = new Set(keys.map((key) => key.toLowerCase()));
  const unicode = [...insensitive, ...(firstName ? [firstName] : [])].filter(
    (key) => /[^\p{ASCII}]/u.test(key),
  );
  // A configured phrase stays intact even though the REST search takes words.
  const phrases = [...keys, ...(firstName ? [firstName] : [])]
    .filter((key) => /\s/u.test(key))
    .map((key) => {
      const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return new RegExp(
        `(?:^|[^\\p{L}\\p{N}_@])${escaped}(?=$|[^\\p{L}\\p{N}_])`,
        insensitive.has(key.toLowerCase()) ? "iu" : "u",
      );
    });
  const exact = (word: string) =>
    insensitive.has(word.toLowerCase()) || word === firstName;
  return (message: string) => {
    const text = mentionableText(message);
    for (const word of mentionWords(text)) {
      let candidate = word;
      while (candidate) {
        if (exact(candidate)) return true;
        if (!".-:_".includes(candidate.slice(-1))) break;
        candidate = candidate.slice(0, -1);
      }
      if (!word.startsWith("@") && word.split(/[.:-]/).some(exact)) return true;
      if (unicode.some((key) => word.includes(key))) return true;
    }
    return phrases.some((pattern) => pattern.test(text));
  };
}

export async function openRecentMentions(
  config: Configuration,
  userId: string,
  search: Pick<ReturnType<typeof accountSearch>, "readPostSearchPage">,
  includeDeletedChannels: boolean,
  signal?: AbortSignal,
) {
  const user = await readSearchProfile(config, userId, signal);
  const receiver = receiverMentionKeys(user, []);
  const usernameKey = receiver.usernameKey.toLowerCase();
  const firstName = receiver.keys.find(
    ({ caseSensitive }) => caseSensitive,
  )?.key;
  // The pane keeps its own scope and order for the server search and filter key.
  const keywords = receiver.keys
    .filter(({ caseSensitive }) => !caseSensitive)
    .map(({ key }) => key.trim())
    .filter(
      (key) =>
        key &&
        !channelMentionKeys.has(key.toLowerCase()) &&
        key.toLowerCase() !== usernameKey,
    );
  const queryKeys = [
    usernameKey,
    ...keywords,
    ...(receiver.channelMentions ? channelMentionKeys : []),
  ];
  const words = new Set(
    [...queryKeys, ...(firstName ? [firstName] : [])].flatMap((key) =>
      key.split(" ").filter(Boolean),
    ),
  );
  const terms = Array.from(words, (word) => `"${word}"`).join(" ");
  const matches = keywordFilter(queryKeys, firstName);
  const timeZoneOffsetSeconds = searchTimezoneOffsetSeconds(
    profileSearchTimezone(user),
  );
  return {
    filterKey: JSON.stringify([
      queryKeys,
      firstName,
      includeDeletedChannels,
      timeZoneOffsetSeconds,
    ]),
    async readPage(page: number, signal?: AbortSignal, through = Infinity) {
      let firstInaccessiblePostTime = 0;
      for (let index = page; ; index++) {
        signal?.throwIfAborted();
        const result = await search.readPostSearchPage(
          {
            terms,
            teamId: null,
            isOrSearch: true,
            includeDeletedChannels,
            timeZoneOffsetSeconds,
            page: index,
            perPage: 60,
          },
          signal,
        );
        const items = result.items.filter((post) =>
          matches(post.message ?? ""),
        );
        firstInaccessiblePostTime = Math.max(
          firstInaccessiblePostTime,
          result.firstInaccessiblePostTime,
        );
        if (items.length || result.isEnd || index + 1 >= through) {
          return {
            page: index,
            items,
            nextPage: result.isEnd ? null : index + 1,
            firstInaccessiblePostTime,
          };
        }
      }
    },
  };
}
