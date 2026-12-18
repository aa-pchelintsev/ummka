import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { get, request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import { startExternalLinkReceiver } from "../native-http/external-link.ts";
import { startFixture } from "../native-http/fixture.ts";
import { fixtureDeadline, fixtureStep } from "./fixture-step.ts";
import { systemRequestChannel } from "./link-examples.ts";
import { watchWebviewSteps } from "./macos.ts";
import { isGitHubHostedMac } from "./macos-environment.ts";

import { fullscreenReceipt, waitForCompactFrame } from "./macos-fullscreen.ts";
import { matchMacLinkTrace } from "./macos-links.ts";
import { checkWebviewFailure } from "./webview-receipt.ts";

test("the fullscreen receipt waits for the compact preference and reports the last stale frame", async () => {
  const stale = "100 100 1180 750 0 0 1920 1080";
  const values = [undefined, stale, "100 100 680 750 0 0 1920 1080"];
  const { signal } = new AbortController();
  await waitForCompactFrame(async () => values.shift(), signal);
  assert.equal(values.length, 0);
  await assert.rejects(
    waitForCompactFrame(async () => stale, signal, 0),
    {
      message: `Expected a saved 680 px frame, last preference: ${stale}`,
    },
  );
});

test("system link failure carries its diagnostic in the first terminal record", () => {
  for (const prefix of ["", "I RustStdoutStderr: "]) {
    const record = prefix + "UMMKA_WEBVIEW_CHECK ";
    assert.throws(
      () =>
        checkWebviewFailure(
          record + "FAIL: WebView check stopped at fail=system-channels-link\n",
        ),
      { message: "system-channels-link" },
    );
    assert.doesNotThrow(() => checkWebviewFailure(record + "PASS\n"));
    for (const result of ["missing result", "unknown-stage", "fail="]) {
      const message = `WebView check stopped at ${result}`;
      assert.throws(() => checkWebviewFailure(`${record}FAIL: ${message}\n`), {
        message,
      });
    }
    assert.throws(
      () =>
        checkWebviewFailure(
          record + "FAIL: Could not report rejected link state: closed\n",
        ),
      { message: "Could not report rejected link state: closed" },
    );
    assert.throws(
      () =>
        checkWebviewFailure(
          record +
            "FAIL: WebView check stopped at fail=system-post-flow%20missing%20row\n",
        ),
      { message: "system-post-flow missing row" },
    );
  }
});

test("LaunchServices waits for complete stdout records while the fixture is writing", () => {
  const pattern = /^UMMKA_LINK_ACK 2 (\d+)$/gmu;
  const prior = "UMMKA_LINK_ACK 2 17\n";
  const ack = "UMMKA_LINK_ACK 2 284";
  assert.equal(
    matchMacLinkTrace(prior + ack.slice(0, -1), pattern, 2),
    undefined,
  );
  assert.equal(matchMacLinkTrace(prior + ack + "\n", pattern, 2)?.[1], "284");
  const prefix = "UMMKA_WEBVIEW_CHECK FAIL: WebView check stopped at ";
  const detail = "fail=system-post-flow%20missing%20row";
  for (const fragment of [
    prefix,
    prefix + detail.slice(0, -2),
    prefix + detail,
  ]) {
    assert.equal(matchMacLinkTrace(prior + fragment, pattern, 2), undefined);
  }
  assert.throws(
    () => matchMacLinkTrace(prior + prefix + detail + "\r\n", pattern, 2),
    { message: "system-post-flow missing row" },
  );
});

test("fullscreen reads the failure and waits for a complete terminal record", () => {
  const prior = "UMMKA_WEBVIEW_STEP completed fullscreen-exit-light\n";
  const failed =
    "UMMKA_WEBVIEW_CHECK FAIL: WebView check stopped at fail=scroll%20moved";
  const passed = "UMMKA_WEBVIEW_CHECK fullscreen-chrome";
  assert.equal(fullscreenReceipt(prior + failed), false);
  assert.throws(() => fullscreenReceipt(`${prior}${failed}\n`), {
    message: "scroll moved",
  });
  assert.equal(fullscreenReceipt(prior + passed), false);
  assert.equal(fullscreenReceipt(`${prior}${passed}\n`), true);
});

test("interactive presentations require a GitHub-hosted Mac", () => {
  const legacy = { UMMKA_CHECK_MACOS_BROWSER: "1" };
  const github = { GITHUB_ACTIONS: "true" };
  const hosted = { ...github, RUNNER_ENVIRONMENT: "github-hosted" };
  assert.equal(isGitHubHostedMac("darwin", {}), false);
  assert.equal(isGitHubHostedMac("darwin", legacy), false);
  assert.equal(isGitHubHostedMac("darwin", { ...legacy, ...github }), false);
  assert.equal(
    isGitHubHostedMac("darwin", { RUNNER_ENVIRONMENT: "github-hosted" }),
    false,
  );
  assert.equal(
    isGitHubHostedMac("darwin", {
      ...legacy,
      ...github,
      RUNNER_ENVIRONMENT: "self-hosted",
    }),
    false,
  );
  assert.equal(isGitHubHostedMac("linux", hosted), false);
  assert.equal(isGitHubHostedMac("darwin", hosted), true);
});

test("new fixture steps renew the deadline, but a repeating or stalled step expires", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let expired = 0;
  const watchdog = watchWebviewSteps(() => expired++, 100);
  t.mock.timers.tick(80);
  watchdog.completed("format-times");
  t.mock.timers.tick(80);
  watchdog.completed("back-reopened");
  assert.equal(expired, 0);
  t.mock.timers.tick(80);
  watchdog.completed("back-reopened");
  t.mock.timers.tick(20);
  assert.equal(expired, 1);
  watchdog.close();
});

test("closing the fixture releases its watchdog", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const watch = watchWebviewSteps(() => assert.fail("orphaned watchdog"), 100);
  watch.completed("before");
  watch.close();
  watch.completed("late");
  t.mock.timers.tick(100);
});

test("native window stages have their own deadline", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let expired = 0;
  const watchdog = watchWebviewSteps(() => expired++, 100);
  t.mock.timers.tick(80);
  watchdog.completed("window-lifetime-read-first-receipt", 10);
  t.mock.timers.tick(9);
  assert.equal(expired, 0);
  watchdog.completed("window-lifetime-wait-destroyed", 10);
  t.mock.timers.tick(9);
  assert.equal(expired, 0);
  watchdog.completed("window-lifetime-wait-destroyed", 10);
  t.mock.timers.tick(1);
  assert.equal(expired, 1);
  watchdog.close();
});

test("a pending browser operation fails with the name of its await", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stuck = fixtureDeadline(
    "close-generated-connections",
    () => new Promise<never>(() => {}),
    100,
  );
  const failed = assert.rejects(
    stuck,
    /Fixture timed out waiting for close-generated-connections/u,
  );
  t.mock.timers.tick(100);
  await failed;
});

test("a completed browser operation clears its deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  assert.equal(await fixtureDeadline("wait-for-thread-draft", () => 4, 100), 4);
  t.mock.timers.tick(100);
});

test("a multi-screen Back journey can outlast a single step and still has a deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { __TAURI_INTERNALS__: { invoke: async () => {} } },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const receipt = new Promise<string>((resolve) =>
    setTimeout(() => resolve("directory"), 45_000),
  );
  const journey = fixtureStep("browser-workspace-back", () => receipt, 90_000);
  t.mock.timers.tick(45_000);
  assert.equal(await journey, "directory");
  const failed = assert.rejects(
    fixtureStep(
      "browser-workspace-back",
      () => new Promise<never>(() => {}),
      90_000,
    ),
    /browser-workspace-back: Fixture timed out waiting for browser-workspace-back/u,
  );
  t.mock.timers.tick(90_000);
  await failed;
});

test("a stuck trace uses the same deadline as its browser step", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: () => new Promise<never>(() => {}),
      },
    },
  });
  t.after(() => Reflect.deleteProperty(globalThis, "window"));
  const failed = assert.rejects(
    fixtureStep("wait-for-thread-draft", () =>
      assert.fail("trace never replied"),
    ),
    /wait-for-thread-draft: Fixture timed out waiting for wait-for-thread-draft/u,
  );
  t.mock.timers.tick(30_000);
  await failed;
});

test("external handoff waits for a browser receipt from the exact loopback link", async (t) => {
  const receiver = await startExternalLinkReceiver();
  t.after(() => receiver.close());
  const dir = await mkdtemp(join(tmpdir(), "ummka-mac-external-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir, receiver.receipt);
  t.after(() => fixture.close());
  const signal = AbortSignal.timeout(5_000);

  let replied = false;
  const status = new Promise<number | undefined>((resolve, reject) => {
    get(
      {
        host: "127.0.0.1",
        port: fixture.webviewPorts[1],
        ca: fixture.ca,
        path: "/api/v4/system/ping?step=external-handoff",
        signal,
      },
      (response) => {
        replied = true;
        response.resume();
        resolve(response.statusCode);
      },
    ).on("error", reject);
  });
  // If a preceding assertion fails, the fixture may close this request first.
  void status.catch(() => {});
  while (!fixture.webviewProgress().includes("external-handoff received"))
    await delay(5, undefined, { signal });

  const href = new URL(receiver.href);
  assert.equal(href.pathname, "/post/@bear");
  assert.equal(href.search, "?value=a%2Fb");
  assert.equal(href.hash, "#anchor");
  assert.equal(
    (await fetch(new URL("/post/@bear?value=a/b", href), { signal })).status,
    404,
  );
  const page = await fetch(href, { signal });
  assert.equal(page.status, 200);
  const script = /<script>(.+)<\/script>/u.exec(await page.text())?.[1];
  assert(script);
  runInNewContext(script, {
    location: { hash: "#different" },
    fetch: () => assert.fail("the browser acknowledged a different fragment"),
  });
  assert.throws(
    () => receiver.verify(),
    /did not acknowledge exactly one link/u,
  );
  assert.equal(replied, false);

  const acknowledge = (path: string, init: RequestInit) =>
    fetch(new URL(path, href), { ...init, signal });
  const receipt = await runInNewContext(script, {
    location: { hash: href.hash },
    fetch: acknowledge,
  });
  assert.equal(receipt.status, 204);
  assert.equal(await status, 204);
  receiver.verify();

  await acknowledge("/accepted", { method: "POST" });
  assert.throws(
    () => receiver.verify(),
    /did not acknowledge exactly one link/u,
  );
});

test("closing the browser receiver releases a missing receipt as a failure", async () => {
  const receiver = await startExternalLinkReceiver();
  receiver.close();
  assert.equal(await receiver.receipt, false);
  assert.throws(
    () => receiver.verify(),
    /did not acknowledge exactly one link/u,
  );
});

test("a driver failure closes the control request without recording a completed key step", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-mac-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir);
  t.after(() => fixture.close());
  const failure = new Error("fixture process exited");
  const reported = t.mock.method(console, "error", () => {});
  fixture.onMacInputReady(
    async (key) => {
      assert.equal(key, "right-down");
      throw failure;
    },
    () => assert.fail("a failed key counted as fixture progress"),
  );
  const status = await new Promise<number | undefined>((resolve, reject) => {
    get(
      {
        host: "127.0.0.1",
        port: fixture.webviewPorts[1],
        ca: fixture.ca,
        path: "/api/v4/system/ping?step=format-right&case=code-320",
        signal: AbortSignal.timeout(2000),
      },
      (response) => {
        response.resume();
        resolve(response.statusCode);
      },
    ).on("error", reject);
  });
  assert.equal(status, 500);
  assert.match(fixture.webviewProgress(), /format-right\(code-320\) received/);
  assert.deepEqual(reported.mock.calls[0]?.arguments, [
    "Native input failed at format-right(code-320):",
    failure,
  ]);
});

test("fullscreen pointer commands belong to the current native fixture", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-mac-pointer-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir);
  t.after(() => fixture.close());
  t.mock.method(console, "error", () => {});
  const observe = (step: string) =>
    new Promise<number | undefined>((resolve, reject) => {
      get(
        {
          host: "127.0.0.1",
          port: fixture.webviewPorts[1],
          ca: fixture.ca,
          path: `/api/v4/system/ping?step=${step}`,
          signal: AbortSignal.timeout(2000),
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      ).on("error", reject);
    });
  const steps = [
    "fullscreen-pointer-compact",
    "fullscreen-pointer-park",
    "fullscreen-pointer-reveal",
  ];
  for (const step of steps) assert.equal(await observe(step), 409);
  assert.throws(
    () => fixture.onMacFullscreenPointerReady(async () => {}),
    /before the zero-connection acknowledgement/u,
  );
  assert.equal(await observe("before"), 204);
  const commands: string[] = [];
  const release = fixture.onMacFullscreenPointerReady(async (step) => {
    commands.push(step);
  });
  for (const step of steps) assert.equal(await observe(step), 204);
  release();
  for (const step of steps) assert.equal(await observe(step), 409);
  assert.deepEqual(commands, steps);
});

test("system link Back uses the current fixture and waits for native key dispatch", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-link-key-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir);
  t.after(() => fixture.close());
  const prefix = "/system-post-check/api/v4";
  function send(path: string, method = "GET", body = "") {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request(
        {
          host: "127.0.0.1",
          port: fixture.webviewPorts[0],
          ca: fixture.ca,
          path: prefix + path,
          method,
          headers: {
            Authorization: "Bearer fixture-system-post",
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body),
          },
          signal: AbortSignal.timeout(4000),
        },
        (response) => {
          response.resume();
          resolve(response.statusCode);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  }

  const releaseWorkspace = fixture.onMacInputReady(
    async () =>
      assert.fail("A retired workspace received the system link Escape"),
    () => {},
  );
  assert.throws(
    () => fixture.onMacInputReady(async () => {}),
    /already owns input/u,
  );
  releaseWorkspace();

  function keyReceipt() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  let ready = keyReceipt();
  let dispatched = keyReceipt();
  const releaseLink = fixture.onMacInputReady(async (key) => {
    assert.equal(key, "escape");
    ready.resolve();
    await dispatched.promise;
  });

  assert.equal(
    await send(
      "/teams/name/browser/channels/name/by-request?include_deleted=true",
    ),
    200,
  );
  const route = `/channels/${systemRequestChannel}/join_request`;
  for (const method of ["POST", "DELETE"]) {
    let writeDone = false;
    const write = send(
      route,
      method,
      method === "POST" ? JSON.stringify({ message: "Need access 🚀" }) : "",
    ).then((status) => {
      writeDone = true;
      return status;
    });
    let backDone = false;
    const back = send(`/system/ping?step=system-request-${method}-back`).then(
      (status) => {
        backDone = true;
        return status;
      },
    );
    await ready.promise;
    assert.equal(backDone, false);
    dispatched.resolve();
    assert.equal(await back, 204);
    assert.equal(writeDone, false);
    assert.equal(
      await send(`/system/ping?step=system-request-${method}-resume`),
      204,
    );
    assert.equal(await write, method === "POST" ? 201 : 200);
    ready = keyReceipt();
    dispatched = keyReceipt();
  }

  releaseLink();
  fixture.onMacInputReady(async () => {})();
});
