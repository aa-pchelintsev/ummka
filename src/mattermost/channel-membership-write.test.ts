import { expect, test, vi } from "vitest";
import { ChannelsApi, Configuration } from "../../vendor/mattermost/index.js";
import {
  changeChannelMember,
  readChannelMemberState,
} from "./channel-membership-write.ts";

const address = { channelId: "c".repeat(26), userId: "p".repeat(26) };
const actor = "a".repeat(26);
const member = {
  channel_id: address.channelId,
  user_id: address.userId,
  scheme_user: true,
  scheme_guest: false,
};
function setup() {
  const fetchApi = vi.fn<typeof fetch>();
  const channels = new ChannelsApi(
    new Configuration({ basePath: "https://fixture.test/team", fetchApi }),
  );
  return { channels, fetchApi };
}

test("confirms another user's add and removal with the existing endpoints", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json(member, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    changeChannelMember(channels, actor, address, { kind: "add" }),
  ).resolves.toEqual({ kind: "applied" });
  await expect(
    changeChannelMember(channels, actor, address, { kind: "remove" }),
  ).resolves.toEqual({ kind: "applied" });
  expect(
    fetchApi.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [
      `https://fixture.test/team/api/v4/channels/${address.channelId}/members`,
      "POST",
    ],
    [
      `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}`,
      "DELETE",
    ],
  ]);
});

test("only sends the originating thread root for an invitation from a reply", async () => {
  const { channels, fetchApi } = setup();
  const postRootId = "r".repeat(26);
  for (const root of [undefined, postRootId]) {
    fetchApi.mockResolvedValueOnce(Response.json(member, { status: 201 }));
    await expect(
      changeChannelMember(channels, actor, address, {
        kind: "add",
        postRootId: root,
      }),
    ).resolves.toEqual({ kind: "applied" });
  }
  expect(
    fetchApi.mock.calls.map(([, init]) => JSON.parse(String(init?.body))),
  ).toEqual([
    { user_id: address.userId },
    { user_id: address.userId, post_root_id: postRootId },
  ]);
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "add",
      postRootId: "invalid",
    }),
  ).rejects.toThrow("Invalid Mattermost");
  expect(fetchApi).toHaveBeenCalledTimes(2);
});

test("changes the admin flag after reading the addressed channel member", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json(member))
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "applied" });
  expect(fetchApi).toHaveBeenLastCalledWith(
    `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}/schemeRoles`,
    expect.objectContaining({
      method: "PUT",
      body: '{"scheme_admin":true,"scheme_user":true}',
    }),
  );
});

test("accepts the exact signed role without repeating a role write", async () => {
  const { channels, fetchApi } = setup();
  fetchApi.mockResolvedValueOnce(
    Response.json({ ...member, scheme_admin: true }),
  );
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "applied" });
  expect(fetchApi.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
  ]);
});

test("keeps the role write addressed to the member checked before selection changes", async () => {
  const { channels, fetchApi } = setup();
  const selected = { ...address };
  fetchApi
    .mockImplementationOnce(async () => {
      selected.userId = "q".repeat(26);
      selected.channelId = "d".repeat(26);
      return Response.json(member);
    })
    .mockResolvedValueOnce(Response.json({ status: "OK" }));
  await expect(
    changeChannelMember(channels, actor, selected, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "applied" });
  const memberUrl = `https://fixture.test/team/api/v4/channels/${address.channelId}/members/${address.userId}`;
  expect(
    fetchApi.mock.calls.map(([url, init]) => [String(url), init?.method]),
  ).toEqual([
    [memberUrl, "GET"],
    [`${memberUrl}/schemeRoles`, "PUT"],
  ]);
});

test.each([
  [{ scheme_guest: true }, "ineligible"],
  [{ scheme_guest: "true" }, "ineligible"],
  [{ scheme_guest: undefined }, "ineligible"],
  [{ scheme_user: false }, "ineligible"],
  [{ user_id: actor }, "unconfirmed"],
])(
  "makes no role write when membership cannot identify a regular participant (%j)",
  async (changes, result) => {
    const { channels, fetchApi } = setup();
    fetchApi.mockResolvedValueOnce(Response.json({ ...member, ...changes }));
    await expect(
      changeChannelMember(channels, actor, address, {
        kind: "role",
        admin: true,
      }),
    ).resolves.toEqual({ kind: result });
    expect(fetchApi).toHaveBeenCalledOnce();
  },
);

test("checks exact membership after a lost response and distinguishes denial from absence", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: true }))
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "app.channel.get_member.missing.app_error",
          status_code: 404,
        },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(
      new Response("<html>Not found</html>", { status: 404 }),
    )
    .mockResolvedValueOnce(Response.json({}, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ ...member, user_id: actor }));
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "member",
    admin: true,
  });
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "absent",
  });
  await expect(readChannelMemberState(channels, address)).rejects.toMatchObject(
    {
      response: { status: 404 },
    },
  );
  await expect(readChannelMemberState(channels, address)).rejects.toMatchObject(
    {
      response: { status: 403 },
    },
  );
  await expect(readChannelMemberState(channels, address)).rejects.toThrow(
    "different channel member",
  );
});

test("treats a signed missing role target as absent without sending a write", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(
      Response.json(
        {
          id: "app.channel.get_member.missing.app_error",
          status_code: 404,
        },
        { status: 404 },
      ),
    )
    .mockResolvedValueOnce(new Response("Not found", { status: 404 }));
  const promote = { kind: "role", admin: true } as const;
  await expect(
    changeChannelMember(channels, actor, address, promote),
  ).resolves.toEqual({ kind: "absent" });
  await expect(
    changeChannelMember(channels, actor, address, promote),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
    "GET",
  ]);
});

test("keeps a confirmed false role distinct from missing or malformed role fields", async () => {
  const { channels, fetchApi } = setup();
  fetchApi
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: false }))
    .mockResolvedValueOnce(Response.json(member))
    .mockResolvedValueOnce(Response.json({ ...member, scheme_admin: "false" }));
  await expect(readChannelMemberState(channels, address)).resolves.toEqual({
    kind: "member",
    admin: false,
  });
  for (let i = 0; i < 2; i++)
    await expect(readChannelMemberState(channels, address)).rejects.toThrow(
      "did not confirm",
    );
});

test("does not interpret HTTP 202 as a confirmed channel membership", async () => {
  const { channels, fetchApi } = setup();
  fetchApi.mockImplementation(() =>
    Promise.resolve(
      Response.json(
        {
          ...member,
          scheme_admin: false,
        },
        { status: 202 },
      ),
    ),
  );
  await expect(readChannelMemberState(channels, address)).rejects.toThrow(
    "did not confirm",
  );
  await expect(
    changeChannelMember(channels, actor, address, {
      kind: "role",
      admin: true,
    }),
  ).resolves.toEqual({ kind: "unconfirmed" });
  expect(fetchApi.mock.calls.map(([, options]) => options?.method)).toEqual([
    "GET",
    "GET",
  ]);
});
