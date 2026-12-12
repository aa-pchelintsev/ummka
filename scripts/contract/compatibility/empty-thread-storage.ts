import type { LocalPost } from "../../../src/mattermost/local-history.ts";

// These contract scenarios exercise server pages without a native history store.
export function emptyThreadStorage() {
  return {
    lifetime: new AbortController().signal,
    prepareOpeningPosts: async (rows: LocalPost[]) => rows,
    readSavedProfiles: async () => ({ profiles: {}, usernames: {} }),
  };
}
