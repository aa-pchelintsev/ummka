import { expect, test, vi } from "vitest";
import { Configuration, PostsApi } from "../../vendor/mattermost/index.js";
import { executeCardAction } from "./execute-card-action.ts";

const postId = "p".repeat(26);
const triggerId = "t".repeat(26);
const basePath = "https://example.test/team";
function fixture(reply: () => Response) {
  const fetchApi = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
    reply(),
  );
  const posts = new PostsApi(new Configuration({ basePath, fetchApi }));
  return { posts, fetchApi };
}

test.each([undefined, "qa"])(
  "sends a personal command once with its opaque cookie and selection %s",
  async (option) => {
    const { posts, fetchApi } = fixture(() =>
      Response.json({ status: "OK", trigger_id: triggerId }),
    );
    const cookie = "action+/==";
    expect(
      (await executeCardAction(posts, postId, "stage", option, cookie)).kind,
    ).toBe("accepted");
    expect(fetchApi).toHaveBeenCalledOnce();
    const [url, init] = fetchApi.mock.calls[0];
    expect(JSON.parse(String(init?.body))).toStrictEqual({
      cookie,
      ...(option ? { selected_option: option } : {}),
    });
    expect(String(url)).not.toContain(cookie);
    expect(new Headers(init?.headers).has("cookie")).toBe(false);
  },
);

test.each([undefined, "qa"])(
  "sends a single published action with selection %s",
  async (value) => {
    const { posts, fetchApi } = fixture(() =>
      Response.json({
        status: "OK",
        trigger_id: triggerId,
        goto_location: "https://example.test/path",
      }),
    );
    expect(await executeCardAction(posts, postId, "stage_1-2", value)).toEqual({
      kind: "accepted",
      triggerId,
      gotoLocation: "https://example.test/path",
    });
    expect(fetchApi).toHaveBeenCalledTimes(1);
    const [url, init] = fetchApi.mock.calls[0];
    expect(String(url)).toBe(
      `${basePath}/api/v4/posts/${postId}/actions/stage_1-2`,
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toStrictEqual(
      value ? { selected_option: value } : {},
    );
  },
);

test("rejects invalid addresses and empty selections before dispatch", async () => {
  const { posts, fetchApi } = fixture(() => Response.json({}));
  for (const [id, action, option] of [
    ["bad", "ok"],
    [postId, "other/route"],
    [postId, "ok", ""],
  ])
    await expect(executeCardAction(posts, id, action, option)).rejects.toThrow(
      TypeError,
    );
  expect(fetchApi).not.toHaveBeenCalled();
});

test.each([
  [404, "api.post.do_action.action_id.app_error", "unavailable"],
  [403, "api.context.permissions.app_error", "unavailable"],
  [401, "expired", "unauthorized"],
  [400, "other", "unconfirmed"],
  [404, "other", "unconfirmed"],
  [429, "busy", "unconfirmed"],
  [502, "upstream", "unconfirmed"],
])("classifies HTTP %i with %s", async (status, id, kind) => {
  const { posts, fetchApi } = fixture(() =>
    Response.json({ id, status_code: status, message: "ignored" }, { status }),
  );
  expect(await executeCardAction(posts, postId, "1234")).toEqual({ kind });
  expect(fetchApi).toHaveBeenCalledTimes(1);
});

test("never repeats a command after losing its response or receiving an incomplete receipt", async () => {
  for (const reply of [
    () => {
      throw new TypeError("disconnected");
    },
    () => new Response("{"),
    () => Response.json({ status: "OK" }),
    () => Response.json({ status: "OK", trigger_id: "invalid" }),
    () => Response.json({ status: "error", trigger_id: triggerId }),
    () =>
      Response.json({
        status: "OK",
        trigger_id: triggerId,
        goto_location: null,
      }),
    () =>
      Response.json({ status: "OK", trigger_id: triggerId, goto_location: 42 }),
  ]) {
    const { posts, fetchApi } = fixture(reply);
    expect(await executeCardAction(posts, postId, "1234")).toEqual({
      kind: "unconfirmed",
    });
    expect(fetchApi).toHaveBeenCalledTimes(1);
  }
});

test("the generated client rejects invalid command bodies before invoking the integration", async () => {
  const { posts, fetchApi } = fixture(() => Response.json({}));
  for (const body of [
    { selectedOption: "" },
    { selectedOption: null },
    { selectedOption: 42 },
    { cookie: "" },
    { cookie: null },
    { cookie: 1 },
    { cookie: "private", integration: {} },
    { selectedOption: "a", extra: true },
  ]) {
    await expect(
      posts.doPostAction({
        postId,
        actionId: "stage",
        doPostActionRequest: body as { selectedOption?: string },
      }),
    ).rejects.toThrow(TypeError);
  }
  expect(fetchApi).not.toHaveBeenCalled();
});

test.each([400, 429, 502, 503])(
  "recognizes integration failures without exposing the upstream response (%d)",
  async (status) => {
    const id = "api.post.do_action.action_integration.app_error";
    for (const statusCode of [status, 404]) {
      const { posts, fetchApi } = fixture(() =>
        Response.json(
          { id, status_code: statusCode, message: "upstream details" },
          { status },
        ),
      );
      expect(await executeCardAction(posts, postId, "stage")).toEqual(
        statusCode === status
          ? { kind: "unconfirmed", integrationError: true }
          : { kind: "unconfirmed" },
      );
      expect(fetchApi).toHaveBeenCalledTimes(1);
    }
  },
);
