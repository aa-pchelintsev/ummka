// @vitest-environment node
import { invoke } from "@tauri-apps/api/core";
import { expect, test, vi } from "vitest";
import { ResponseError } from "../../vendor/mattermost/index.js";
import { openAccountRestConnection } from "./native-rest.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const server = "https://example.test/team/chat";
const teamId = "t".repeat(26);
const channelId = "c".repeat(26);
const rootId = "r".repeat(26);
const userId = "u".repeat(26);
const otherUser = "a".repeat(26);
const target = { teamId, channelId, userInput: "/Release  N+✓  " };

type Request = {
  connection: number;
  exchange: number;
  method: string;
  url: string;
  headers: [string, string][];
  body?: string;
};

function fixture(respond: (request: Request) => Response | Promise<Response>) {
  const ipc = vi.mocked(invoke);
  ipc.mockReset();
  let promised = 0;
  const requests: Request[] = [];
  const cancelled: number[] = [];
  const bodies = new Map<number, ArrayBuffer>();
  ipc.mockImplementation(async (command, args) => {
    const request = args as Request;
    switch (command) {
      case "open_rest_connection":
        return (args as { userId: string }).userId === userId ? 11 : 12;
      case "prepare_rest_request":
        return ++promised;
      case "send_rest_request": {
        requests.push(request);
        const result = await respond(request);
        if (result.body)
          bodies.set(request.exchange, await result.arrayBuffer());
        return {
          status: result.status,
          headers: [...result.headers],
          hasBody: !!result.body,
        };
      }
      case "read_rest_body": {
        const bytes = bodies.get(request.exchange) ?? new ArrayBuffer(0);
        bodies.delete(request.exchange);
        return bytes;
      }
      case "cancel_rest_request":
        cancelled.push(request.exchange);
        return;
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected command fixture IPC: ${command}`);
    }
  });
  return { requests, cancelled };
}

test("reads ordered team commands and exact contextual suggestions through the signed request boundary", async () => {
  const customId = "x".repeat(26);
  const catalog = [
    { id: "", trigger: "help", auto_complete: true },
    {
      id: customId,
      trigger: "release",
      display_name: "Release",
      auto_complete_hint: "notes",
      auto_complete_desc: "For this workspace",
      icon_url: "https://example.test/icon.png",
      autocomplete_icon_data: "icon-data",
    },
  ];
  const variants = [
    {
      Complete: "Release  N+✓  notes ",
      Suggestion: "notes",
      Hint: "",
      Description: "Thread notes",
      IconData: "svg-data",
    },
    { Complete: "Release  N+✓  ", Suggestion: "", Hint: "[text]" },
  ];
  const { requests } = fixture(({ url }) =>
    Response.json(
      url.includes("autocomplete_suggestions") ? variants : catalog,
    ),
  );
  const account = await openAccountRestConnection(server, userId);
  const other = await openAccountRestConnection(server, otherUser);
  await expect(account.readCommandCatalog(teamId)).resolves.toMatchObject([
    { id: "", trigger: "help", autoComplete: true },
    {
      id: customId,
      trigger: "release",
      displayName: "Release",
      autoCompleteHint: "notes",
      autoCompleteDesc: "For this workspace",
      iconUrl: "https://example.test/icon.png",
      autocompleteIconData: "icon-data",
    },
  ]);
  for (const value of [
    await account.readCommandSuggestions(target),
    await other.readCommandSuggestions({ ...target, rootId }),
  ]) {
    expect(value).toMatchObject([
      {
        complete: "Release  N+✓  notes ",
        suggestion: "notes",
        hint: "",
        description: "Thread notes",
        iconData: "svg-data",
      },
      { complete: "Release  N+✓  ", suggestion: "", hint: "[text]" },
    ]);
  }
  expect(requests).toHaveLength(3);
  expect(requests.map(({ connection }) => connection)).toEqual([11, 11, 12]);
  for (const { method, url, body } of requests) {
    expect(method).toBe("GET");
    expect(url.startsWith(`${server}/api/v4/teams/${teamId}/commands/`)).toBe(
      true,
    );
    expect(body).toBeUndefined();
  }
  expect(new URL(requests[0].url).search).toBe("");
  expect([...new URL(requests[1].url).searchParams]).toEqual([
    ["user_input", target.userInput],
    ["channel_id", channelId],
  ]);
  expect([...new URL(requests[2].url).searchParams]).toEqual([
    ["user_input", target.userInput],
    ["channel_id", channelId],
    ["root_id", rootId],
  ]);
});

test("distinguishes empty arrays, HTTP refusals and false successful responses", async () => {
  const denial = { id: "api.context.permissions.app_error", status_code: 403 };
  const { requests } = fixture(({ exchange }) => {
    switch (exchange) {
      case 1:
      case 2:
        return Response.json([]);
      case 3:
        return Response.json(denial, { status: 403 });
      case 4:
        return Response.json([], { status: 201 });
      case 5:
        return Response.json({ status: "OK" });
      case 6:
        return Response.json([{ Suggestion: "", Hint: "Missing completion" }]);
      default:
        return Response.json([{ trigger: "help", display_name: false }]);
    }
  });
  const account = await openAccountRestConnection(server, userId);
  await expect(account.readCommandCatalog(teamId)).resolves.toEqual([]);
  await expect(account.readCommandSuggestions(target)).resolves.toEqual([]);
  const refused = await account
    .readCommandCatalog(teamId)
    .catch((error: unknown) => error);
  expect(refused).toBeInstanceOf(ResponseError);
  if (!(refused instanceof ResponseError)) throw Error("Missing HTTP refusal");
  expect(refused.response.status).toBe(403);
  await expect(refused.response.json()).resolves.toEqual(denial);
  await expect(account.readCommandCatalog(teamId)).rejects.toBeInstanceOf(
    TypeError,
  );
  await expect(account.readCommandSuggestions(target)).rejects.toBeInstanceOf(
    TypeError,
  );
  await expect(account.readCommandSuggestions(target)).rejects.toBeInstanceOf(
    TypeError,
  );
  await expect(account.readCommandCatalog(teamId)).rejects.toBeInstanceOf(
    TypeError,
  );
  expect(requests).toHaveLength(7);
});

test("rejects invalid or cancelled reads before issue and retires an in-flight call on account close", async () => {
  let unblock!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    unblock = resolve;
  });
  const { requests, cancelled } = fixture(({ connection }) =>
    connection === 11 ? held : Response.json([{ trigger: "help" }]),
  );
  const account = await openAccountRestConnection(server, userId);
  await expect(account.readCommandCatalog("bad")).rejects.toBeInstanceOf(
    TypeError,
  );
  await expect(
    account.readCommandSuggestions({ ...target, rootId: "" }),
  ).rejects.toBeInstanceOf(TypeError);
  await expect(
    account.readCommandSuggestions({ ...target, userInput: "" }),
  ).rejects.toBeInstanceOf(TypeError);
  const controller = new AbortController();
  controller.abort("cancelled by input");
  await expect(
    account.readCommandCatalog(teamId, controller.signal),
  ).rejects.toBe("cancelled by input");
  expect(requests).toHaveLength(0);

  const pending = account
    .readCommandSuggestions(target)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  await account.close();
  const replacement = await openAccountRestConnection(server, otherUser);
  await expect(replacement.readCommandCatalog(teamId)).resolves.toMatchObject([
    { trigger: "help" },
  ]);
  unblock(Response.json([{ Complete: "late", Suggestion: "late" }]));
  await expect(pending).resolves.toBe("cancelled");
  await expect(account.readCommandCatalog(teamId)).rejects.toBe(
    "unknown_connection",
  );
  expect(requests.map(({ connection }) => connection)).toEqual([11, 12]);
  expect(cancelled).toEqual([requests[0].exchange]);
});

test.each(["users", "channels"] as const)(
  "a closed account cannot publish late %s card suggestions into its replacement",
  async (source) => {
    let unblock!: (response: Response) => void;
    const held = new Promise<Response>((resolve) => {
      unblock = resolve;
    });
    const { requests, cancelled } = fixture(({ connection }) =>
      connection === 11 ? held : Response.json([]),
    );
    const account = await openAccountRestConnection(server, userId);
    const query = {
      source,
      teamId,
      term: "test",
      format: "full_name" as const,
    };
    const signal = new AbortController().signal;
    const pending = account
      .readCardDirectory(query, signal)
      .catch((error: unknown) => error);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await account.close();
    const replacement = await openAccountRestConnection(server, otherUser);
    await expect(replacement.readCardDirectory(query, signal)).resolves.toEqual(
      { items: [], nextPage: null },
    );
    unblock(Response.json([]));
    expect(await pending).toBe("cancelled");
    expect(cancelled).toEqual([requests[0].exchange]);
    expect(requests.map(({ connection }) => connection)).toEqual([11, 12]);
    await replacement.close();
  },
);

test("canceling a team lookup retires only that request and a denied card directory stays unavailable", async () => {
  let unblock!: (response: Response) => void;
  const held = new Promise<Response>((resolve) => {
    unblock = resolve;
  });
  const { requests, cancelled } = fixture(({ exchange }) =>
    exchange === 1
      ? held
      : Response.json(
          { id: "api.context.permissions.app_error" },
          { status: 403 },
        ),
  );
  const account = await openAccountRestConnection(server, userId);
  const query = { source: "channels" as const, teamId, term: "ops" };
  const first = new AbortController();
  const pending = account
    .readCardDirectory(query, first.signal)
    .catch((error: unknown) => error);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  first.abort("left team");
  const next = account.readCardDirectory(
    { ...query, teamId: "b".repeat(26) },
    new AbortController().signal,
  );
  await expect(next).rejects.toMatchObject({ response: { status: 403 } });
  unblock(Response.json([]));
  expect(await pending).toBe("left team");
  expect(cancelled).toContain(requests[0].exchange);
  expect(requests).toHaveLength(2);
  await account.close();
});

test("browsing card people continues past the first hundred on the same connection", async () => {
  const people = Array.from({ length: 101 }, (_, index) => ({
    id: String(index).padStart(26, "u"),
    username: "user" + index,
    delete_at: 0,
  }));
  const { requests } = fixture(({ url }) => {
    const start = Number(new URL(url).searchParams.get("page")) * 100;
    return Response.json(people.slice(start, start + 100));
  });
  const account = await openAccountRestConnection(server, userId);
  const signal = new AbortController().signal;
  const query = {
    source: "users",
    teamId,
    term: "",
    format: "username",
  } as const;
  const first = await account.readCardDirectory(query, signal);
  expect(first.nextPage).toBe(1);
  const second = await account.readCardDirectory(
    { ...query, page: first.nextPage ?? 0 },
    signal,
  );
  expect(second.nextPage).toBeNull();
  expect([...first.items, ...second.items].map((p) => p.id)).toEqual(
    people.map((p) => p.id),
  );
  expect(requests.map((r) => new URL(r.url).searchParams.get("page"))).toEqual([
    "0",
    "1",
  ]);
  await account.close();
});
