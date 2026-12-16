import {
  ChannelsApi,
  type Configuration,
} from "../../vendor/mattermost/index.js";
import { readActiveProfiles } from "./active-profile-directory.ts";
import { searchChannelDirectory } from "./channel-directory-page.ts";
import { type NameFormat, teammateName } from "./channel-profiles.ts";
import { isMattermostId } from "./model-fields.ts";

export type CardDirectoryQuery = {
  teamId: string;
  term: string;
} & (
  | { source: "users"; format: NameFormat; page?: number }
  | { source: "channels" }
);

export type CardDirectoryItem =
  | { kind: "user"; id: string; label: string; username: string }
  | {
      kind: "channel";
      id: string;
      label: string;
      name: string;
      private: boolean;
      archived: boolean;
    };

export type CardDirectoryPage = {
  items: CardDirectoryItem[];
  nextPage: number | null;
};

// This list belongs to one open action. Never seed the offline directory,
// infer selectable IDs from cached mentions, or apply DM eligibility.
export async function readCardDirectory(
  config: Configuration,
  query: CardDirectoryQuery,
  signal: AbortSignal,
): Promise<CardDirectoryPage> {
  signal.throwIfAborted();
  if (!isMattermostId(query.teamId) || typeof query.term !== "string")
    throw new TypeError("Invalid card directory query.");
  const term = query.term.trim();
  if (query.source === "channels") {
    const rows = await searchChannelDirectory(
      new ChannelsApi(config),
      query.teamId,
      term.replace(/^~/u, "").trim(),
      signal,
    );
    signal.throwIfAborted();
    return {
      nextPage: null,
      items: rows.map(({ id, displayName, name, kind, deleteAt }) => ({
        kind: "channel",
        id,
        label: displayName,
        name,
        private: kind === "P",
        archived: deleteAt > 0,
      })),
    };
  }
  if (query.source !== "users") throw new TypeError("Unknown card directory.");
  const name = term.replace(/^@/u, "").trim();
  const page = query.page ?? 0;
  if (!Number.isSafeInteger(page) || page < 0 || (name && page !== 0))
    throw new TypeError("Invalid card directory page.");
  const { profiles, nextPage } = await readActiveProfiles(
    config,
    undefined,
    name ? { term: name } : { page },
    signal,
  );
  signal.throwIfAborted();
  return {
    nextPage,
    items: profiles.map((profile) => ({
      kind: "user",
      id: profile.id,
      label: teammateName(profile, query.format),
      username: profile.username,
    })),
  };
}
