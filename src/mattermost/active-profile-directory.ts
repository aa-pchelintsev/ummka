import { type Configuration, UsersApi } from "../../vendor/mattermost/index.js";
import { channelProfile } from "./channel-profiles.ts";

const pageSize = 100;

// Search and page reads use the same validated profile list. Choosing the
// scope and checking direct-message eligibility belong to the caller.
export async function readActiveProfiles(
  config: Configuration,
  team: string | undefined,
  query: { page: number } | { term: string },
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const api = new UsersApi(config);
  const request =
    "page" in query
      ? api.getUsersRaw(
          { active: true, page: query.page, perPage: pageSize, inTeam: team },
          { signal },
        )
      : api.searchUsersRaw(
          {
            searchUsersRequest: {
              term: query.term,
              teamId: team,
              allowInactive: false,
              limit: pageSize,
            },
          },
          { signal },
        );
  const { headers, rows } = await request
    .then(async (response) => {
      signal?.throwIfAborted();
      return { headers: response.raw.headers, rows: await response.value() };
    })
    .catch((error: unknown) => {
      signal?.throwIfAborted();
      throw error;
    });
  signal?.throwIfAborted();
  if (!Array.isArray(rows) || rows.length > pageSize)
    throw TypeError("Invalid Mattermost recipient response.");
  const profiles = rows.map(channelProfile);
  if (
    profiles.some((profile) => profile.deleteAt !== 0) ||
    new Set(profiles.map((p) => p.id)).size !== profiles.length
  ) {
    throw TypeError("Invalid Mattermost recipient identities.");
  }
  const nextPage =
    "page" in query && rows.length === pageSize ? query.page + 1 : null;
  return { headers, rows, profiles, nextPage };
}
