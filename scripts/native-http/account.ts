import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { json as readJson } from "node:stream/consumers";

export const browserFixtureTimezone = {
  useAutomaticTimezone: "false",
  manualTimezone: "Asia/Kathmandu",
  automaticTimezone: "UTC",
};

export async function channelViewReceipt(req: IncomingMessage, url: URL) {
  assert.equal(req.method, "POST");
  assert.equal(url.search, "");
  const body = await readJson(req);
  assert(
    body &&
      typeof body === "object" &&
      "channel_id" in body &&
      typeof body.channel_id === "string",
  );
  assert.deepEqual(body, {
    channel_id: body.channel_id,
    collapsed_threads_supported: true,
  });
  assert.match(body.channel_id, /^(?:[a-zA-Z0-9]{26})?$/);
  return {
    status: "OK",
    last_viewed_at_times: body.channel_id
      ? { [body.channel_id]: Date.now() }
      : {},
  };
}

export function respondToAccount(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  firstId: string,
  event: (name: string) => void,
  {
    browserToken = "fixture-browser-action",
    multipleBrowserTeams = false,
    emptyBrowserTeams = false,
  }: {
    browserToken?: string;
    multipleBrowserTeams?: boolean;
    emptyBrowserTeams?: boolean;
  } = {},
): string | undefined {
  if (url.pathname === "/browser-action-check/api/v4/users/me") {
    assert.equal(request.method, "GET");
    assert.equal(request.headers.authorization, `Bearer ${browserToken}`);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(url.search, "");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(
      JSON.stringify({
        id: "f".repeat(26),
        locale: "en",
        update_at: 100,
        roles: "system_user",
        notify_props: {
          desktop: "mention",
          push: "mention",
          ...(browserToken === "fixture-browser-action" && {
            channel: "false",
          }),
        },
        timezone: browserFixtureTimezone,
      }),
    );
    return "browser-action-confirmed";
  }
  if (url.pathname === "/browser-action-check/api/v4/users/logout") {
    assert.equal(request.method, "POST");
    assert.equal(request.headers.authorization, `Bearer ${browserToken}`);
    response.writeHead(503, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ id: "fixture.logout.unavailable" }));
    return "browser-entry-unconfirmed";
  }
  const prefix = "/browser-action-check/api/v4/";
  if (url.pathname.startsWith(prefix)) {
    const path = url.pathname.slice(prefix.length);
    const teamId = "Team0123456789012345678901";
    const secondTeam = "b".repeat(26);
    const userId = "f".repeat(26);
    if (
      path === `teams/${teamId}/commands/autocomplete` ||
      (multipleBrowserTeams &&
        path === `teams/${secondTeam}/commands/autocomplete`)
    ) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.authorization, `Bearer ${browserToken}`);
      assert.equal(request.headers.cookie, undefined);
      assert.equal(url.search, "");
      response.writeHead(200, { "Content-Type": "application/json" }).end("[]");
      return "workspace-command-catalog";
    }
    if (
      (path === `users/me/teams/${teamId}/threads` ||
        (multipleBrowserTeams &&
          path === `users/me/teams/${secondTeam}/threads`)) &&
      url.searchParams.get("threadsOnly") === "true"
    ) {
      assert.equal(request.method, "GET");
      assert.equal(request.headers.authorization, `Bearer ${browserToken}`);
      assert.equal(request.headers.cookie, undefined);
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        per_page: "25",
        extended: "true",
        threadsOnly: "true",
        unread: "false",
      });
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ total: 0, threads: [] }));
      return "history-followed-catalog";
    }
    const replies: Record<string, unknown> = {
      "config/client": {
        Version: "10.10.1",
        SiteName: "Browser fixture",
        EnableSignUpWithGitLab: "true",
        EnableSignUpWithGoogle: "true",
      },
      "license/client": { IsLicensed: "false" },
      "users/me/teams": [
        {
          id: teamId,
          name: "browser",
          display_name: "Browser team",
          delete_at: 0,
        },
        ...(multipleBrowserTeams
          ? [
              {
                id: secondTeam,
                name: "release",
                display_name: "Release team",
                delete_at: 0,
              },
            ]
          : []),
      ],
      "users/me/teams/members": [
        { team_id: teamId, user_id: userId, roles: "team_user", delete_at: 0 },
        ...(multipleBrowserTeams
          ? [
              {
                team_id: secondTeam,
                user_id: userId,
                roles: "team_user",
                delete_at: 0,
              },
            ]
          : []),
      ],
      "users/me/preferences": null,
    };
    const releaseChannels = `users/me/teams/${secondTeam}/channels`;
    const releaseThreads = `users/me/teams/${secondTeam}/threads`;
    if (multipleBrowserTeams && !emptyBrowserTeams) {
      replies[releaseChannels] = [];
      replies[releaseChannels + "/members"] = [];
      replies[releaseChannels + "/categories"] = { order: [], categories: [] };
      replies[releaseThreads] = {
        total: 0,
        total_unread_threads: 0,
        total_unread_mentions: 0,
        total_unread_urgent_mentions: 0,
        threads: null,
      };
    }
    if (emptyBrowserTeams) {
      replies["users/me/teams"] = [];
      replies["users/me/teams/members"] = [];
    }
    assert(
      Object.hasOwn(replies, path),
      `unexpected browser entry fixture route: ${request.method} ${path}`,
    );
    const publicRead = path === "config/client" || path === "license/client";
    assert.equal(request.method, "GET");
    assert.equal(
      request.headers.authorization,
      publicRead ? undefined : `Bearer ${browserToken}`,
    );
    assert.equal(request.headers.cookie, undefined);
    const queries: Record<string, string> = {
      "config/client": "?format=old",
      "license/client": "?format=old",
      [releaseChannels]: "?include_deleted=true",
      [releaseThreads]: "?totalsOnly=true&excludeDirect=true",
    };
    assert.equal(url.search, queries[path] ?? "");
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(replies[path]));
    return "browser-entry-" + path;
  }
  if (url.pathname === "/vault-refusal/api/v4/users/logout") {
    assert.equal(request.method, "POST");
    assert.equal(url.search, "");
    assert.equal(request.headers.cookie, undefined);
    assert.equal(
      request.headers.authorization,
      "Bearer fixture-local-removal-failure",
    );
    response.setHeader("X-Fixture-Diagnostic", "private-storage-diagnostic");
    response.end(
      JSON.stringify({ status: "OK", internal: "private-storage-diagnostic" }),
    );
    return "account-logout-local-failure";
  }
  if (
    url.pathname === "/team/chat/confirmed/api/v4/users/logout" ||
    url.pathname === "/team/chat/secondary/api/v4/users/logout"
  ) {
    assert.equal(request.method, "POST");
    assert.equal(url.search, "");
    assert.equal(request.headers.cookie, undefined);
    const auth = request.headers.authorization;
    if (url.pathname === "/team/chat/confirmed/api/v4/users/logout") {
      assert.equal(auth, "Bearer fixture-exit-session");
      response.end(JSON.stringify({ status: "OK" }));
      return "account-logout-confirmed";
    }
    assert.equal(auth, "Bearer fixture-second-session");
    response.writeHead(503).end(JSON.stringify({ id: "fixture.unavailable" }));
    return "account-logout-unconfirmed";
  }
  if (
    url.pathname !== "/team/chat/api/v4/users/me" &&
    url.pathname !== "/team/chat/secondary/api/v4/users/me"
  )
    return;
  assert.equal(request.method, "GET");
  assert.equal(url.search, "");
  const scenario = request.headers["x-test-case"];
  const second = scenario === "second" || scenario === "retire";
  assert.equal(
    url.pathname,
    second
      ? "/team/chat/secondary/api/v4/users/me"
      : "/team/chat/api/v4/users/me",
  );
  const token = second ? "fixture-second-session" : "fixture-prefixed-session";
  assert.equal(request.headers.authorization, `Bearer ${token}`);
  assert.equal(
    request.rawHeaders.filter((item) => item.toLowerCase() === "authorization")
      .length,
    1,
  );
  if (scenario === undefined) {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ id: firstId, roles: "system_user" }));
    return "account-role-owner";
  }
  if (scenario === "retire") {
    request.socket.once("close", () => event("account-retire-closed"));
    event("account-retire-received");
    return "account-retire";
  }
  if (scenario === "first" || second) {
    response.setHeader("X-Fixture-Diagnostic", `private ${token}`);
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ id: second ? "b".repeat(26) : firstId }));
    return `account-${scenario}`;
  }
  assert.equal(typeof scenario, "string");
  if (scenario === "error-body") {
    request.socket.once("close", () => event("account-error-body-closed"));
    response
      .writeHead(403, { "Content-Type": "application/json" })
      .write('{"message":"');
    return "account-error-body";
  }
  const status = scenario === "expired" ? 401 : 403;
  response.statusCode = status;
  response.setHeader("X-Fixture-Diagnostic", token);
  response.setHeader("WWW-Authenticate", "Bearer");
  response.setHeader("Retry-After", "7");
  if (scenario === "truncated") {
    response.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": 1024,
    });
    response.write('{"id":"incomplete"}', () => response.socket?.end());
  } else if (scenario === "html") {
    response.setHeader("Content-Type", "text/html");
    response.end("<html>Fixture proxy error</html>");
  } else {
    assert(
      scenario === "denied" || scenario === "expired" || scenario === "large",
    );
    const body = JSON.stringify({
      status_code: 500,
      id: "fixture.refused",
      message: scenario === "expired" ? `private ${token}` : "Access denied",
      request_id: "public-request",
      detailed_error: token,
      internal: { text: scenario === "large" ? "x".repeat(70_000) : token },
    });
    response.setHeader("Content-Type", "application/json");
    response.setHeader("Content-Length", Buffer.byteLength(body));
    response.end(body);
  }
  return `account-${scenario}`;
}
