// @vitest-environment node
import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import {
  type CardDirectoryQuery,
  readCardDirectory,
} from "./card-directory.ts";

const teamId = "t".repeat(26);
const people = {
  teamId,
  source: "users",
  format: "full_name",
  term: "",
} as const;
const channels = { teamId, source: "channels", term: "" } as const;
const user = (name: string) => ({
  id: name.repeat(26),
  username: name,
  first_name: "Sam",
  last_name: "Lee",
  email: "hidden@example.test",
  delete_at: 0,
});
const room = (name: string) => ({
  id: name.repeat(26),
  name,
  display_name: "Ops",
  team_id: teamId,
  type: "O",
  header: "private header",
  delete_at: 0,
});
function directory(...responses: unknown[]) {
  const fetchApi = vi.fn<typeof fetch>(async () =>
    Response.json(responses.shift()),
  );
  const config = new Configuration({
    basePath: "https://chat.test/mm",
    fetchApi,
  });
  return {
    fetchApi,
    read: (query: CardDirectoryQuery, signal = new AbortController().signal) =>
      readCardDirectory(config, query, signal).then(({ items, nextPage }) => {
        expect(nextPage).toBeNull();
        return items;
      }),
  };
}
test("a guest sees only the server subset and a second query never merges earlier results", async () => {
  const sam = user("a"),
    another = user("b");
  const { read, fetchApi } = directory([another, sam], [sam], []);
  expect(await read(people)).toEqual(
    [another, sam].map(({ id, username }) => ({
      kind: "user",
      id,
      username,
      label: "Sam Lee",
    })),
  );
  const url = new URL(String(fetchApi.mock.calls[0][0]));
  expect(url.pathname).toBe("/mm/api/v4/users");
  expect(Object.fromEntries(url.searchParams)).toEqual({
    active: "true",
    page: "0",
    per_page: "100",
  });
  expect(await read({ ...people, format: "username", term: " @a " })).toEqual([
    { kind: "user", id: sam.id, username: "a", label: "a" },
  ]);
  const [path, init] = fetchApi.mock.calls[1];
  expect(String(path)).toBe("https://chat.test/mm/api/v4/users/search");
  expect(JSON.parse(String(init?.body))).toEqual({
    term: "a",
    allow_inactive: false,
    limit: 100,
  });
  expect(await read(people)).toEqual([]);
});
test("channel picks distinguish matching labels, retain server order and use the new team", async () => {
  const otherTeam = "x".repeat(26);
  const { read, fetchApi } = directory(
    [
      { ...room("p"), type: "P" },
      { ...room("o"), delete_at: 42 },
    ],
    [],
  );
  expect(await read({ ...channels, term: " ~ops " })).toEqual([
    {
      kind: "channel",
      id: room("p").id,
      label: "Ops",
      name: "p",
      private: true,
      archived: false,
    },
    {
      kind: "channel",
      id: room("o").id,
      label: "Ops",
      name: "o",
      private: false,
      archived: true,
    },
  ]);
  expect(await read({ ...channels, teamId: otherTeam })).toEqual([]);
  expect(fetchApi.mock.calls.map(([url]) => String(url))).toEqual(
    [teamId, otherTeam].map(
      (id, i) =>
        `https://chat.test/mm/api/v4/teams/${id}/channels/autocomplete?name=${i === 0 ? "ops" : ""}`,
    ),
  );
});
test("rejects invalid addresses, duplicate IDs, inactive people and other teams", async () => {
  const { read, fetchApi } = directory(
    [{ ...user("a"), id: "" }],
    [user("a"), user("a")],
    [{ ...user("a"), delete_at: 4 }],
    [{ ...room("p"), team_id: "x".repeat(26) }],
    [{ ...room("p"), id: "" }],
  );
  await expect(read({ ...people, teamId: "" })).rejects.toThrow(TypeError);
  await expect(read({ ...people, page: -1 })).rejects.toThrow(TypeError);
  await expect(read({ ...people, page: 1, term: "lookup" })).rejects.toThrow(
    TypeError,
  );
  expect(fetchApi).not.toHaveBeenCalled();
  for (const query of [people, people, people, channels, channels])
    await expect(read(query)).rejects.toThrow(TypeError);
});
test.each([people, channels])(
  "cancels a late $source result and separates refusal from no matches",
  async (query) => {
    const { read, fetchApi } = directory([]);
    const controller = new AbortController();
    fetchApi.mockImplementationOnce(async () => {
      controller.abort("left team");
      return Response.json([]);
    });
    await expect(read(query, controller.signal)).rejects.toBe("left team");
    await expect(read(query, controller.signal)).rejects.toBe("left team");
    expect(fetchApi).toHaveBeenCalledOnce();
    fetchApi.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await expect(read(query)).rejects.toBeInstanceOf(ResponseError);
    await expect(read(query)).resolves.toEqual([]);
  },
);
