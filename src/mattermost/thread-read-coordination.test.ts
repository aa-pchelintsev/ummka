import { expect, test, vi } from "vitest";
import { Configuration, ResponseError } from "../../vendor/mattermost/index.js";
import { accountFollowedThreads } from "./account-followed-threads.ts";
import type { NativeRequestInit } from "./native-fetch.ts";
import { createThreadReadCoordination } from "./thread-read-coordination.ts";

const user = "u".repeat(26);
const channel = "c".repeat(26);
const root = "r".repeat(26);
const reply = "p".repeat(26);
const team = "t".repeat(26);
const otherTeam = "x".repeat(26);
const target = { teamId: team, channelId: channel, rootId: root };
const server = "https://fixture.test/chat";
const read = { kind: "read" } as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function fixture() {
  const writes: { method: string; path: string }[] = [];
  const request =
    vi.fn<(method: string, requestPath: string) => Promise<Response>>();
  let gate: Promise<void> | undefined;
  let lastViewedAt = 20;
  let unread = true;
  function receipt(id: string) {
    return Response.json({
      id,
      last_viewed_at: lastViewedAt,
      unread_replies: Number(unread),
      unread_mentions: 0,
      delete_at: 0,
      post: { id, channel_id: channel, root_id: "", delete_at: 0 },
    });
  }
  request.mockImplementation(async (method, path) => {
    const tail = path.split("/threads/")[1];
    const [id, _operation, value] = tail.split("/");
    if (method === "PUT") {
      lastViewedAt = Number(value);
      unread = false;
    } else if (method === "POST") {
      lastViewedAt = 20;
      unread = true;
    }
    return receipt(id);
  });
  const fetchApi = vi.fn<typeof fetch>(
    async (input, init?: NativeRequestInit) => {
      const path = new URL(String(input)).pathname;
      const method = init?.method ?? "GET";
      if (method !== "GET") {
        if (gate) await gate;
        init?.signal?.throwIfAborted();
        init?.onNativeSend?.();
        writes.push({ method, path });
      }
      return request(method, path);
    },
  );
  const connection = accountFollowedThreads(
    new Configuration({ basePath: server, fetchApi }),
    (run) => run(),
  );
  const coordination = createThreadReadCoordination();
  const account = coordination.bind(server, user, connection);
  return {
    fetchApi,
    request,
    writes,
    connection,
    coordination,
    account,
    visit: account.visit(target),
    holdPreparation(value: Promise<void>) {
      gate = value;
    },
    applyRead(at: number) {
      lastViewedAt = at;
      unread = false;
      return receipt(root);
    },
  };
}

function unreadCommand() {
  return {
    kind: "unread" as const,
    lastPost: vi.fn(async () => ({ id: reply, rootId: root, createAt: 200 })),
  };
}

function observer() {
  return new AbortController();
}

async function sent(proof: ReturnType<typeof fixture>, count: number) {
  await vi.waitFor(() => expect(proof.writes).toHaveLength(count));
}

function timestamp(proof: ReturnType<typeof fixture>) {
  return Number(proof.writes[0].path.split("/").at(-1));
}

test("waits for a sent automatic PUT, then resolves the last reply and writes once even after the panel leaves", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const panel = observer();
  const auto = proof.visit.auto(panel.signal);
  await sent(proof, 1);
  const command = unreadCommand();
  const manual = proof.visit.manual(command);
  expect(await proof.visit.manual(command)).toMatchObject({
    kind: "not-sent",
    reason: "busy",
  });
  expect(command.lastPost).not.toHaveBeenCalled();
  panel.abort();
  proof.visit.detach();
  const elsewhere = proof.account.visit({ ...target, rootId: "k".repeat(26) });
  expect(await elsewhere.manual(read)).toMatchObject({ kind: "confirmed" });
  expect(proof.writes.map(({ method }) => method)).toEqual(["PUT", "PUT"]);
  response.resolve(proof.applyRead(timestamp(proof)));
  expect(await auto).toMatchObject({ kind: "confirmed" });
  expect(await manual).toMatchObject({
    kind: "confirmed",
    mark: { unreadReplies: 1 },
  });
  expect(command.lastPost).toHaveBeenCalledOnce();
  expect(proof.writes[2]).toEqual({
    method: "POST",
    path: `/chat/api/v4/users/me/teams/${team}/threads/${root}/set_unread/${reply}`,
  });
});

test("an observation cannot release a lost auto PUT, even if the old write applies after that GET", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const auto = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const pending = proof.visit.manual(unreadCommand());
  response.reject(Error("lost response"));
  const unknown = await auto;
  expect(unknown).toMatchObject({
    kind: "unknown",
    attempt: { action: "auto" },
  });
  expect(await pending).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
    previous: { action: "auto" },
  });
  expect((await proof.visit.observe())?.unreadReplies).toBe(1);
  proof.applyRead(timestamp(proof));
  expect((await proof.visit.observe())?.unreadReplies).toBe(0);
  expect(await proof.visit.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(await proof.visit.manual(read)).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(proof.writes).toHaveLength(1);
  expect(proof.request.mock.calls.map(([method]) => method)).toEqual([
    "PUT",
    "GET",
    "GET",
  ]);
  const token = proof.visit.getUncertainty();
  expect(await proof.visit.manual(unreadCommand(), token)).toMatchObject({
    kind: "confirmed",
  });
  expect(await proof.visit.manual(read, token)).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(proof.writes.map(({ method }) => method)).toEqual(["PUT", "POST"]);
});

test.each([400, 404, 500])(
  "a manual POST with HTTP %s leaves this manual write uncertain",
  async (status) => {
    const proof = fixture();
    proof.request.mockResolvedValueOnce(
      Response.json({ status_code: status }, { status }),
    );
    const outcome = await proof.visit.manual(unreadCommand());
    expect(outcome).toMatchObject({
      kind: "unknown",
      attempt: { action: "unread" },
    });
    if (outcome.kind !== "unknown")
      throw new Error("Expected an unconfirmed write");
    expect(outcome.error).toBeInstanceOf(ResponseError);
    expect(proof.writes.map(({ method }) => method)).toEqual(["POST"]);
  },
);

test("a malformed receipt is uncertain rather than an invitation to retry the write", async () => {
  const proof = fixture();
  proof.request.mockResolvedValueOnce(Response.json({ id: root }));
  const outcome = await proof.visit.manual(read);
  expect(outcome).toMatchObject({
    kind: "unknown",
    attempt: { action: "read" },
  });
  expect(await proof.visit.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(proof.writes).toHaveLength(1);
});

test.each(["before dispatch", "lost reply", 400, 403] as const)(
  "a checked manual unread during an automatic recovery %s",
  async (timing) => {
    const proof = fixture();
    const window = () => ({
      rows: [{ id: reply, createAt: 40 }],
      through: 40,
      previousViewedAt: 20,
      readAt: 41,
    });
    proof.request.mockRejectedValueOnce(Error("lost response"));
    expect(
      (await proof.visit.auto(observer().signal, undefined, window)).kind,
    ).toBe("unknown");
    const attempt = proof.visit.getUncertainty();
    await proof.visit.observe();
    const preparation = deferred<void>();
    const receipt = deferred<Response>();
    if (timing === "before dispatch")
      proof.holdPreparation(preparation.promise);
    else proof.request.mockReturnValueOnce(receipt.promise);
    const recovery = proof.visit.auto(
      observer().signal,
      undefined,
      window,
      undefined,
      attempt,
    );
    await vi.waitFor(() => expect(proof.fetchApi).toHaveBeenCalledTimes(3));
    const manual = proof.visit.manual(unreadCommand(), attempt);
    if (timing === "before dispatch") {
      preparation.resolve();
      expect(await recovery).toMatchObject({
        kind: "not-sent",
        reason: "cancelled",
      });
      expect((await manual).kind).toBe("confirmed");
      expect(proof.writes.map((w) => w.method)).toEqual(["PUT", "POST"]);
    } else if (typeof timing === "number") {
      receipt.resolve(new Response(null, { status: timing }));
      expect((await recovery).kind).toBe("refused");
      if (timing === 400) {
        expect((await manual).kind).toBe("confirmed");
        expect(proof.writes.map((w) => w.method)).toEqual([
          "PUT",
          "PUT",
          "POST",
        ]);
      } else {
        expect(await manual).toMatchObject({
          kind: "not-sent",
          reason: "access",
        });
        expect(proof.writes).toHaveLength(2);
      }
    } else {
      receipt.reject(Error("lost again"));
      expect((await recovery).kind).toBe("unknown");
      expect(await manual).toMatchObject({
        kind: "not-sent",
        reason: "previous-unknown",
      });
      expect(proof.writes.map((w) => w.method)).toEqual(["PUT", "PUT"]);
    }
  },
);

test("a rejected recovery consumes its only write even when the boundary stays unchanged", async () => {
  const proof = fixture();
  const window = () => ({
    rows: [{ id: reply, createAt: 40 }],
    through: 40,
    previousViewedAt: 20,
    readAt: 41,
  });
  const recover = () =>
    proof.visit.auto(
      observer().signal,
      undefined,
      window,
      undefined,
      proof.visit.getUncertainty(),
    );
  proof.request.mockRejectedValueOnce(Error("lost"));
  await proof.visit.auto(observer().signal, undefined, window);
  await proof.visit.observe();
  proof.request.mockResolvedValueOnce(new Response(null, { status: 400 }));
  expect((await recover()).kind).toBe("refused");
  await proof.visit.observe();
  expect(await recover()).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(proof.writes).toHaveLength(2);
});

test("a late GET cannot publish a snapshot fetched before a new mark", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const observation = proof.visit.observe();
  const failure = expect(observation).rejects.toThrow("superseded");
  await vi.waitFor(() => expect(proof.request).toHaveBeenCalledOnce());
  expect(await proof.visit.manual(read)).toMatchObject({ kind: "confirmed" });
  response.resolve(proof.applyRead(20));
  await failure;
  expect(proof.request.mock.calls.map(([method]) => method)).toEqual([
    "GET",
    "PUT",
  ]);
});

test("closed RIDs leave sent writes uncertain, ignore late replies, and isolate account and installation keys", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const auto = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const pending = proof.visit.manual(read);
  proof.account.close();
  const afterRestore = proof.coordination.bind(
    `${server}/`,
    user,
    proof.connection,
  );
  const visit = afterRestore.visit({ ...target, teamId: otherTeam });
  expect(await auto).toMatchObject({
    kind: "unknown",
    attempt: { action: "auto" },
  });
  expect(await pending).toMatchObject({
    kind: "not-sent",
    reason: "cancelled",
  });
  response.resolve(proof.applyRead(timestamp(proof)));
  proof.account.close();
  proof.visit.detach();
  expect(await visit.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "previous-unknown",
  });
  expect(visit.getUncertainty()?.action).toBe("auto");
  for (const [address, identity] of [
    [`${server}/other`, user],
    [server, "v".repeat(26)],
  ]) {
    expect(
      await proof.coordination
        .bind(address, identity, proof.connection)
        .visit(target)
        .manual(read),
    ).toMatchObject({ kind: "confirmed" });
  }
  expect(proof.writes.map(({ method }) => method)).toEqual([
    "PUT",
    "PUT",
    "PUT",
  ]);
});

test("reopening a direct thread through a different team cancels the prior waiting manual choice", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const auto = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const pending = proof.visit.manual(unreadCommand());
  const reopened = proof.account.visit({ ...target, teamId: otherTeam });
  expect(await pending).toMatchObject({
    kind: "not-sent",
    reason: "cancelled",
  });
  const manual = reopened.manual(read);
  expect(proof.writes).toHaveLength(1);
  response.resolve(proof.applyRead(timestamp(proof)));
  expect(await auto).toMatchObject({ kind: "confirmed" });
  expect(await manual).toMatchObject({ kind: "confirmed" });
  expect(proof.writes[1].path).toContain(
    `/teams/${otherTeam}/threads/${root}/`,
  );
});

test("manual admission cancels an auto before dispatch, and empty or forbidden preflight never writes", async () => {
  const proof = fixture();
  const preparation = deferred<void>();
  proof.holdPreparation(preparation.promise);
  const auto = proof.visit.auto(observer().signal);
  await vi.waitFor(() => expect(proof.fetchApi).toHaveBeenCalledOnce());
  expect(proof.writes).toHaveLength(0);
  const manual = proof.visit.manual(unreadCommand());
  expect(await auto).toMatchObject({ kind: "not-sent", reason: "cancelled" });
  preparation.resolve();
  expect(await manual).toMatchObject({ kind: "confirmed" });
  expect(proof.writes.map(({ method }) => method)).toEqual(["POST"]);
  expect(
    await proof.visit.manual({ kind: "unread", lastPost: async () => null }),
  ).toMatchObject({ kind: "not-sent", reason: "empty" });
  expect(
    await proof.visit.manual({
      kind: "unread",
      async lastPost() {
        throw new ResponseError(new Response(null, { status: 403 }));
      },
    }),
  ).toMatchObject({ kind: "not-sent", reason: "access" });
  expect(proof.writes).toHaveLength(1);
});

test("a definite permission refusal drops the waiting manual write", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const auto = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const pending = proof.visit.manual(unreadCommand());
  response.resolve(Response.json({ status_code: 403 }, { status: 403 }));
  expect(await auto).toMatchObject({ kind: "refused" });
  expect(await pending).toMatchObject({ kind: "not-sent", reason: "access" });
  expect(proof.visit.getUncertainty()).toBeUndefined();
  expect(proof.writes).toHaveLength(1);
});

test("waiting for a team write does not consume the next manual confirmation deadline", async () => {
  const proof = fixture();
  const visit = createThreadReadCoordination(5)
    .bind(server, user, proof.connection)
    .visit(target);
  const held = deferred<Response>();
  proof.request.mockReturnValueOnce(held.promise);
  const all = proof.connection.markTeamThreadsRead(otherTeam);
  await sent(proof, 1);
  const manual = visit.manual(unreadCommand());
  await new Promise((resolve) => setTimeout(resolve, 25));
  expect(proof.writes).toHaveLength(1);
  held.resolve(Response.json({ status: "OK" }));
  await all;
  expect(await manual).toMatchObject({
    kind: "confirmed",
    mark: { unreadReplies: 1 },
  });
  expect(proof.writes.map((write) => write.method)).toEqual(["PUT", "POST"]);
});

test("an uncertain manual write keeps its place ahead of an already requested bulk read", async () => {
  const proof = fixture();
  const visit = createThreadReadCoordination(20)
    .bind(server, user, proof.connection)
    .visit(target);
  const entered = deferred<void>(),
    held = deferred<Response>();
  proof.fetchApi.mockImplementationOnce(
    async (_url, init?: NativeRequestInit) => {
      init?.onNativeSend?.();
      entered.resolve();
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(init.signal?.reason),
          { once: true },
        );
        held.promise.then(resolve);
      });
    },
  );
  const first = visit.manual(unreadCommand());
  await entered.promise;
  proof.request.mockResolvedValueOnce(Response.json({ status: "OK" }));
  const later = proof.connection.markTeamThreadsRead(otherTeam);
  expect(await first).toMatchObject({ kind: "unknown" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  try {
    expect(proof.fetchApi).toHaveBeenCalledTimes(1);
  } finally {
    held.resolve(proof.applyRead(20));
    await later;
  }
  expect(proof.fetchApi).toHaveBeenCalledTimes(2);
});

test("a later write to the same personal thread waits across team changes", async () => {
  const proof = fixture(),
    held = deferred<Response>(),
    entered = deferred<void>();
  proof.request.mockImplementationOnce(async () => {
    entered.resolve();
    return held.promise;
  });
  const first = proof.connection.markThreadUnreadFromPost(team, {
    id: reply,
    rootId: root,
  });
  await entered.promise;
  const next = proof.connection.markFollowedThreadRead(otherTeam, root, 180);
  await new Promise((resolve) => setTimeout(resolve, 0));
  try {
    expect(proof.writes).toHaveLength(1);
  } finally {
    held.resolve(proof.applyRead(20));
    await Promise.all([first, next]);
  }
  expect(proof.writes.map((write) => write.method)).toEqual(["POST", "PUT"]);
});

test("a stalled team exchange offers recovery and a queued write never sends after its wait expires", async () => {
  vi.useFakeTimers();
  try {
    const proof = fixture(),
      held = deferred<Response>(),
      entered = deferred<void>();
    proof.request.mockImplementationOnce(async () => {
      entered.resolve();
      return held.promise;
    });
    const bulk = proof.connection.markTeamThreadsRead(team);
    const outcome = bulk.then(
      () => "confirmed",
      () => "unknown",
    );
    await entered.promise;
    const queued = proof.connection.markThreadUnreadFromPost(otherTeam, {
      id: reply,
      rootId: root,
    });
    const result = queued.then(
      () => "sent",
      () => "blocked",
    );
    await vi.advanceTimersByTimeAsync(31_000);
    let status = "";
    void Promise.all([outcome, result]).then((values) => {
      status = values.join("/");
    });
    await vi.advanceTimersByTimeAsync(0);
    try {
      expect(status).toBe("unknown/blocked");
    } finally {
      held.resolve(Response.json({ status: "OK" }));
      await Promise.all([outcome, result]);
    }
    expect(proof.writes).toHaveLength(1);
  } finally {
    vi.useRealTimers();
  }
});

test("a queued bulk read gets the full receipt deadline after its turn starts", async () => {
  vi.useFakeTimers();
  try {
    const proof = fixture(),
      first = deferred<Response>(),
      second = deferred<Response>();
    proof.request
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const earlier = proof.connection.markThreadUnreadFromPost(otherTeam, {
      id: reply,
      rootId: root,
    });
    await vi.advanceTimersByTimeAsync(0);
    const bulk = proof.connection.markTeamThreadsRead(team);
    let status = "pending";
    void bulk.then(
      () => {
        status = "confirmed";
      },
      () => {
        status = "unknown";
      },
    );
    await vi.advanceTimersByTimeAsync(29_000);
    first.resolve(proof.applyRead(20));
    await earlier;
    await vi.advanceTimersByTimeAsync(2_000);
    try {
      expect(status).toBe("pending");
      expect(proof.writes).toHaveLength(2);
    } finally {
      second.resolve(Response.json({ status: "OK" }));
      await bulk;
    }
    expect(status).toBe("confirmed");
  } finally {
    vi.useRealTimers();
  }
});

test("a queued live thread read chooses its boundary when the preceding bulk write settles", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(1000);
    const proof = fixture(),
      held = deferred<Response>();
    proof.request.mockReturnValueOnce(held.promise);
    const bulk = proof.connection.markTeamThreadsRead(otherTeam);
    await vi.advanceTimersByTimeAsync(0);
    const single = proof.visit.manual(read);
    vi.setSystemTime(2000);
    held.resolve(Response.json({ status: "OK" }));
    await bulk;
    expect(await single).toMatchObject({
      kind: "confirmed",
      mark: { lastViewedAt: 2000 },
    });
  } finally {
    vi.useRealTimers();
  }
});

test.each(["bulk", "manual"] as const)(
  "a %s write that times out during native preparation never sends",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const proof = fixture(),
        gate = deferred<void>();
      proof.holdPreparation(gate.promise);
      const request =
        kind === "bulk"
          ? proof.connection.markTeamThreadsRead(team)
          : proof.visit.manual(unreadCommand());
      const outcome = request.then(
        (value) => value?.kind ?? "confirmed",
        () => "unknown",
      );
      let status = "";
      void outcome.then((value) => {
        status = value;
      });
      await vi.advanceTimersByTimeAsync(31_000);
      try {
        expect(status).toBe(kind === "bulk" ? "unknown" : "not-sent");
      } finally {
        gate.resolve();
        await outcome;
        await vi.advanceTimersByTimeAsync(0);
      }
      expect(proof.writes).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  },
);

test.each(["during", "after"])(
  "the preflight knows a late PUT completed %s the recovery observation",
  async (timing) => {
    const proof = fixture();
    const visit = createThreadReadCoordination(20)
      .bind(server, user, proof.connection)
      .visit(target);
    const held = deferred<Response>();
    proof.request.mockReturnValueOnce(held.promise);
    const window = (readAt: number) => () => ({
      rows: [],
      through: 40,
      previousViewedAt: 20,
      readAt,
    });
    expect(
      (await visit.auto(observer().signal, undefined, window(100))).kind,
    ).toBe("unknown");
    const stale = deferred<void>();
    if (timing === "during") {
      const original = proof.request.getMockImplementation();
      if (!original) throw Error("Missing transport");
      proof.request.mockImplementationOnce(async (method, path) => {
        const earlier = await original(method, path);
        await stale.promise;
        return earlier;
      });
    }
    const observation = visit.observe();
    if (timing === "during") {
      await vi.waitFor(() => expect(proof.request).toHaveBeenCalledTimes(2));
      held.resolve(proof.applyRead(100));
      await new Promise((resolve) => setTimeout(resolve, 0));
      stale.resolve();
    }
    expect((await observation)?.lastViewedAt).toBe(20);
    const preflight = vi.fn(async (signal: AbortSignal, queued = false) =>
      queued ? ((await visit.observe(signal)) ?? undefined) : undefined,
    );
    const retry = visit.auto(
      observer().signal,
      undefined,
      window(41),
      preflight,
      visit.getUncertainty(),
    );
    if (timing === "after") {
      expect(preflight).not.toHaveBeenCalled();
      held.resolve(proof.applyRead(100));
    }
    expect(await retry).toMatchObject({
      kind: "confirmed",
      mark: { lastViewedAt: 100 },
    });
    expect(visit.getUncertainty()).toBeUndefined();
    expect(proof.writes).toHaveLength(1);
  },
);

test("a dispatched exchange has a deadline even when the transport never resolves", async () => {
  const proof = fixture();
  const deadline = createThreadReadCoordination(5);
  const visit = deadline.bind(server, user, proof.connection).visit(target);
  proof.request.mockReturnValueOnce(new Promise(() => {}));
  const mark = await visit.auto(observer().signal);
  expect(mark).toMatchObject({ kind: "unknown", attempt: { action: "auto" } });
  expect(proof.writes).toHaveLength(1);
});

test("a confirmed explicit choice uses the old permission once and a fresh visit may auto-mark", async () => {
  const proof = fixture();
  proof.request.mockRejectedValueOnce(Error("auto response lost"));
  expect(await proof.visit.auto(observer().signal)).toMatchObject({
    kind: "unknown",
  });
  const old = proof.visit.getUncertainty();
  expect(await proof.visit.manual(unreadCommand(), old)).toMatchObject({
    kind: "confirmed",
  });
  expect(await proof.visit.manual(read, old)).toMatchObject({
    kind: "not-sent",
  });
  expect(await proof.visit.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
  });
  expect(proof.writes.map(({ method }) => method)).toEqual(["PUT", "POST"]);
  const reopened = proof.account.visit({ ...target, teamId: otherTeam });
  expect(await reopened.auto(observer().signal)).toMatchObject({
    kind: "confirmed",
  });
  expect(proof.writes[2].path).toContain(
    `/teams/${otherTeam}/threads/${root}/read/`,
  );
});

test("detaching resolved visits and closing the binding release their coordination entries", async () => {
  const removed = vi.spyOn(Map.prototype, "delete");
  try {
    const proof = fixture();
    const key = (id: string) =>
      JSON.stringify([JSON.stringify([server, user]), id]);
    expect(await proof.visit.auto(observer().signal)).toMatchObject({
      kind: "confirmed",
    });
    proof.visit.detach();
    expect(removed).toHaveBeenCalledWith(key(root));

    const another = "a".repeat(26);
    const visit = proof.account.visit({ ...target, rootId: another });
    expect(await visit.manual(read)).toMatchObject({ kind: "confirmed" });
    proof.account.close();
    expect(removed).toHaveBeenCalledWith(key(another));
  } finally {
    removed.mockRestore();
  }
});

test("a detached in-flight root is released only after the receipt arrives", async () => {
  const removed = vi.spyOn(Map.prototype, "delete");
  try {
    const proof = fixture();
    const key = JSON.stringify([JSON.stringify([server, user]), root]);
    const response = deferred<Response>();
    proof.request.mockReturnValueOnce(response.promise);
    const auto = proof.visit.auto(observer().signal);
    await sent(proof, 1);
    proof.visit.detach();
    expect(removed).not.toHaveBeenCalledWith(key);
    response.resolve(proof.applyRead(timestamp(proof)));
    expect(await auto).toMatchObject({ kind: "confirmed" });
    expect(removed).toHaveBeenCalledWith(key);
  } finally {
    removed.mockRestore();
  }
});

test("late cleanup for the old bound connection keeps a new DM visit and its confirmed write", async () => {
  const proof = fixture();
  const oldReply = deferred<Response>();
  proof.request.mockReturnValueOnce(oldReply.promise);
  const first = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const replacement = proof.coordination.bind(server, user, proof.connection);
  const next = replacement.visit({ ...target, teamId: otherTeam });
  expect(await first).toMatchObject({ kind: "unknown" });

  const newReply = deferred<Response>();
  proof.request.mockReturnValueOnce(newReply.promise);
  const manual = next.manual(unreadCommand(), next.getUncertainty());
  // Both bindings use the same transport, so its earlier DM write settles first.
  oldReply.resolve(proof.applyRead(timestamp(proof)));
  await sent(proof, 2);
  proof.account.close();
  proof.visit.detach();
  newReply.resolve(proof.applyRead(20));
  expect(await manual).toMatchObject({ kind: "confirmed" });
  expect(next.getUncertainty()).toBeUndefined();
  expect(await next.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "busy",
  });
  expect(
    await replacement
      .visit({ ...target, teamId: otherTeam })
      .auto(observer().signal),
  ).toMatchObject({ kind: "confirmed" });
  expect(proof.writes.map(({ method }) => method)).toEqual([
    "PUT",
    "POST",
    "PUT",
  ]);
});

test("a list command on another root preserves the open visit and uses its own target", async () => {
  const proof = fixture();
  const other = { ...target, rootId: "b".repeat(26) };
  const result = await proof.account.withManualTarget(other, (row) =>
    row.manual(read),
  );
  expect(result.kind).toBe("confirmed");
  expect(proof.writes[0].path).toContain(other.rootId);
  expect((await proof.visit.auto(observer().signal)).kind).toBe("confirmed");
  expect(proof.writes[1].path).toContain(target.rootId);
});

test("a list command on the open root shares the visit and suppresses repeat auto-read", async () => {
  const proof = fixture();
  const command = unreadCommand();
  expect(
    (await proof.account.withManualTarget(target, (row) => row.manual(command)))
      .kind,
  ).toBe("confirmed");
  expect(await proof.visit.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "busy",
  });
  expect(proof.writes).toHaveLength(1);
  expect((await proof.visit.observe())?.id).toBe(target.rootId);
});

test("opening a list row during its write delivers the receipt and holds automatic reading in its pane", async () => {
  const proof = fixture();
  proof.visit.detach();
  const hold = deferred<void>();
  proof.holdPreparation(hold.promise);
  const writing = proof.account.withManualTarget(target, (commands) =>
    commands.manual(unreadCommand()),
  );
  const notify = vi.fn();
  const pane = proof.account.visit(target, notify);
  expect(await pane.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "busy",
  });
  hold.resolve();
  const result = await writing;
  expect(result.kind).toBe("confirmed");
  if (result.kind !== "confirmed")
    throw new Error("Missing membership receipt");
  expect(notify).toHaveBeenCalledWith(result.mark, reply, undefined);
  expect(await pane.auto(observer().signal)).toMatchObject({
    kind: "not-sent",
    reason: "busy",
  });
  expect(proof.writes).toHaveLength(1);
});

test("checking an uncertain manual receipt publishes the signed state to the pane and unlocks all actions", async () => {
  const proof = fixture();
  proof.visit.detach();
  const notify = vi.fn();
  const states: string[] = [];
  const unsubscribe = proof.account.subscribeActions(root, () => {
    const state = proof.account.actionState(root);
    if (states.at(-1) !== state) states.push(state);
  });
  const pane = proof.account.visit(target, notify);
  proof.request.mockRejectedValueOnce(new Error("lost receipt"));
  expect((await pane.manual(unreadCommand())).kind).toBe("unknown");
  expect(proof.account.actionState(root)).toBe("check");
  const state = await proof.account.withManualTarget(target, (commands) =>
    commands.observe(),
  );
  expect(notify).toHaveBeenCalledWith(state, undefined, true);
  expect(proof.account.actionState(root)).toBe("ready");
  expect(states).toEqual(["pending", "check", "ready"]);
  expect(proof.writes).toHaveLength(1);
  unsubscribe();
});

test("an active thread coalesces superseded replies behind its opening write and preserves a later manual unread", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const opening = proof.visit.auto(observer().signal);
  await sent(proof, 1);
  const superseded = observer();
  const first = proof.visit.auto(superseded.signal, {
    id: reply,
    createAt: 201,
  });
  superseded.abort();
  const latest = { id: "z".repeat(26), createAt: Date.now() + 2000 };
  const last = proof.visit.auto(observer().signal, latest);
  expect(proof.writes).toHaveLength(1);
  expect(await first).toMatchObject({ kind: "not-sent", reason: "cancelled" });
  response.resolve(proof.applyRead(timestamp(proof)));
  expect((await opening).kind).toBe("confirmed");
  expect((await last).kind).toBe("confirmed");
  expect(proof.writes[1].path).toMatch(
    new RegExp(`/read/${latest.createAt + 1}$`),
  );
  expect((await proof.visit.auto(observer().signal, latest)).kind).toBe(
    "not-sent",
  );
  expect((await proof.visit.manual(unreadCommand())).kind).toBe("confirmed");
  expect(
    (
      await proof.visit.auto(observer().signal, {
        id: reply,
        createAt: latest.createAt + 1,
      })
    ).kind,
  ).toBe("not-sent");
  expect(proof.writes.map((w) => w.method)).toEqual(["PUT", "PUT", "POST"]);
});

test("a reply queued behind the opening receipt is skipped only if the opening window covered it", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const known = { id: reply, createAt: 200 };
  const later = { id: "x".repeat(26), createAt: 200 };
  const opening = proof.visit.auto(observer().signal, undefined, () => ({
    rows: [known],
    through: 200,
  }));
  await sent(proof, 1);
  const replay = proof.visit.auto(observer().signal, known);
  response.resolve(proof.applyRead(timestamp(proof)));
  expect((await opening).kind).toBe("confirmed");
  expect((await replay).kind).toBe("not-sent");
  expect(proof.writes).toHaveLength(1);
  expect((await proof.visit.auto(observer().signal, later)).kind).toBe(
    "confirmed",
  );
  expect(proof.writes).toHaveLength(2);
});

test("a live receipt samples the verified replies after the team-wide transport slot opens", async () => {
  const proof = fixture();
  const response = deferred<Response>();
  proof.request.mockReturnValueOnce(response.promise);
  const teamRead = proof.connection.markTeamThreadsRead(team);
  await sent(proof, 1);
  const foreign = { id: reply, createAt: Date.now() + 10000 };
  const own = { id: "z".repeat(26), createAt: foreign.createAt + 1000 };
  let rows = [foreign];
  const sample = vi.fn(() => ({
    rows,
    through: rows[rows.length - 1].createAt,
  }));
  const read = proof.visit.auto(observer().signal, foreign, sample);
  await vi.waitFor(() => expect(sample).toHaveBeenCalled());
  rows = [foreign, own];
  expect(proof.writes).toHaveLength(1);
  response.resolve(Response.json({ status: "OK" }));
  await teamRead;
  expect((await read).kind).toBe("confirmed");
  expect(proof.writes[1].path).toMatch(
    new RegExp(`/read/${own.createAt + 1}$`),
  );
  expect(proof.visit.coversReply(own.id)).toBe(true);
});
