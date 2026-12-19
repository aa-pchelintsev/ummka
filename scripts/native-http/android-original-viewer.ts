import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";

type Adb = (...args: string[]) => Promise<string>;
const receiver = "io.github.muxx.ummka.viewercheck";
export const viewerAutomationComponent = `${receiver}/.ViewerAutomation`;
const label = "Ummka viewer check";
const { JSDOM } = createRequire(import.meta.url)("jsdom") as {
  JSDOM: new (
    xml: string,
    options: { contentType: "text/xml" },
  ) => { window: { document: Document; close(): void } };
};

export function parseViewerHierarchy(xml: string) {
  assert(
    xml.startsWith("<?xml ") && xml.endsWith("</hierarchy>"),
    `Android viewer did not emit a complete hierarchy (${Buffer.byteLength(xml)} bytes, tail: ${JSON.stringify(xml.slice(-160))})`,
  );
  const { window } = new JSDOM(xml, { contentType: "text/xml" });
  try {
    const root = window.document.documentElement;
    assert.equal(
      root.tagName,
      "hierarchy",
      "Expected an Android viewer hierarchy",
    );
    assert(
      root.querySelector(":scope > node[package]"),
      "Android UIAutomator hierarchy has no root node",
    );
    return [...root.getElementsByTagName("node")].map((node) => ({
      packageName: node.getAttribute("package"),
      text: node.getAttribute("text"),
      description: node.getAttribute("content-desc"),
      bounds: node.getAttribute("bounds"),
    }));
  } finally {
    window.close();
  }
}

type ReadHierarchy = () => Promise<ReturnType<typeof parseViewerHierarchy>>;

async function withViewerAutomation<T>(
  adb: Adb,
  signal: AbortSignal,
  run: (read: ReadHierarchy) => Promise<T>,
) {
  const action = `${receiver}.ui.${randomUUID()}`;
  const command = (name: "ready" | "snapshot" | "stop") =>
    adb(
      "shell",
      "am",
      "broadcast",
      ...(name === "stop" ? ["--async"] : []),
      "-p",
      receiver,
      "-a",
      action,
      "--es",
      "command",
      name,
    );
  const completion = adb(
    "shell",
    "am",
    "instrument",
    "-w",
    "-r",
    "-e",
    "viewerAction",
    action,
    viewerAutomationComponent,
  ).then(
    (output) => ({ output }) as const,
    (error: unknown) => ({ error }) as const,
  );
  function output(result: Awaited<typeof completion>) {
    if ("error" in result) throw result.error;
    return result.output;
  }
  const beforeExit = completion.then((result) => {
    throw Error(`Viewer instrumentation ended unexpectedly: ${output(result)}`);
  });
  const ready = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  let pid: string | undefined;
  let samples = 0;
  let failure: { error: unknown } | undefined;
  async function stop(pid: string) {
    // Stop tears down the receiver process. Only the instrumentation stream acknowledges completion.
    await command("stop");
    const result = output(await completion);
    const lines = result.split(/\r?\n/u);
    const stopping = lines.indexOf(
      `INSTRUMENTATION_STATUS: viewerAutomation=stopping:${pid}`,
    );
    assert(
      stopping >= 0 &&
        lines[stopping + 1] === "INSTRUMENTATION_STATUS_CODE: -1",
      `Viewer instrumentation did not acknowledge stop:\n${result}`,
    );
    const finished = lines.indexOf(
      `INSTRUMENTATION_RESULT: viewerAutomation=finished:${pid}`,
    );
    assert(
      finished > stopping + 1 &&
        lines[finished + 1] === "INSTRUMENTATION_CODE: -1",
      `Viewer instrumentation did not finish cleanly:\n${result}`,
    );
    console.log(
      `Android viewer accessibility process ${pid} captured ${samples} complete XML snapshots.`,
    );
  }
  try {
    while (pid === undefined) {
      ready.throwIfAborted();
      const reply = await Promise.race([command("ready"), beforeExit]);
      if (/^Broadcast completed: result=0\r?$/mu.test(reply)) {
        await delay(50, undefined, { signal: ready });
        continue;
      }
      pid =
        /^Broadcast completed: result=-1, data="ready:([1-9]\d*)"\r?$/mu.exec(
          reply,
        )?.[1];
      assert(pid, `Viewer instrumentation did not become ready: ${reply}`);
    }
    const read: ReadHierarchy = async () => {
      signal.throwIfAborted();
      const reply = await Promise.race([command("snapshot"), beforeExit]);
      const result =
        /^Broadcast completed: result=-1, data="snapshot:(\d+):([A-Za-z0-9+/]*={0,2})"\r?$/mu.exec(
          reply,
        );
      assert(
        result && result[1] === pid,
        "Viewer hierarchy did not come from the active instrumentation",
      );
      if (!result[2]) return [];
      const bytes = Buffer.from(result[2], "base64");
      assert.equal(
        bytes.toString("base64"),
        result[2],
        "Invalid encoded viewer hierarchy",
      );
      const nodes = parseViewerHierarchy(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
      samples++;
      return nodes;
    };
    return await run(read);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    if (pid !== undefined)
      await stop(pid).catch((error: unknown) => {
        if (failure) {
          // Both paths can observe the same rejected instrumentation stream.
          if (error === failure.error) return;
          throw new AggregateError(
            [failure.error, error],
            "Android viewer check and instrumentation cleanup both failed",
          );
        }
        throw error;
      });
  }
}

async function waitControl(
  adb: Adb,
  read: ReadHierarchy,
  text: string,
  packages: string[],
  signal: AbortSignal,
  source: string,
) {
  const deadline = Date.now() + 150_000;
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const running = await adb("shell", "ps", "-A", "-o", "PID,NAME");
    const pid = running
      .split(/\r?\n/u)
      .map((row) => row.trim().split(/\s+/u))
      .find(([, name]) => name === source)?.[0];
    if (pid) {
      const js = await adb(
        "logcat",
        "-d",
        `--pid=${pid}`,
        "-s",
        "RustStdoutStderr:I",
      );
      if (js.includes("UMMKA_WEBVIEW_CHECK FAIL"))
        throw Error(
          js
            .split(/\r?\n/u)
            .filter(
              (line) =>
                line.includes("UMMKA_WEBVIEW_CHECK FAIL") ||
                line.includes("WebView check stopped at"),
            )
            .join("\n"),
        );
    }
    const focus = (await adb("shell", "dumpsys", "window"))
      .split(/\r?\n/u)
      .find((line) => line.includes("mCurrentFocus="));
    if (!focus || !packages.some((pkg) => focus.includes(` ${pkg}/`))) {
      await delay(150, undefined, { signal });
      continue;
    }
    for (const node of await read()) {
      if (!node.packageName || !packages.includes(node.packageName)) continue;
      if (node.text !== text && node.description !== text) continue;
      const bounds = /^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/u.exec(
        node.bounds ?? "",
      );
      if (
        bounds &&
        Number(bounds[1]) < Number(bounds[3]) &&
        Number(bounds[2]) < Number(bounds[4])
      ) {
        return [
          Math.floor((Number(bounds[1]) + Number(bounds[3])) / 2),
          Math.floor((Number(bounds[2]) + Number(bounds[4])) / 2),
        ].map(String);
      }
    }
    await delay(150, undefined, { signal });
  }
  throw Error(`Android did not show ${text}`);
}

/** Operates only on the dedicated emulator and labels of the fixture and Android chooser. */
export async function checkAndroidViewerGrant(
  adb: Adb,
  app: string,
  activity: string,
  firstPid: string,
) {
  const signal = AbortSignal.timeout(180_000);
  return withViewerAutomation(adb, signal, (read) =>
    checkViewerGrant(adb, read, signal, app, activity, firstPid),
  );
}

async function checkViewerGrant(
  adb: Adb,
  read: ReadHierarchy,
  signal: AbortSignal,
  app: string,
  activity: string,
  firstPid: string,
) {
  const own = [app];
  const chooser = ["android", "com.android.intentresolver"];
  const button = async (text: string, packages: string[]) => {
    const point = await waitControl(adb, read, text, packages, signal, app);
    await adb("shell", "input", "tap", ...point);
  };
  const verify = async (phase: string) =>
    assert.match(
      await adb(
        "shell",
        "am",
        "broadcast",
        "-n",
        `${receiver}/.GrantCheck`,
        "--es",
        "phase",
        phase,
      ),
      /data="ummka-viewer-verified"/u,
    );
  await waitControl(adb, read, label, chooser, signal, app);
  await adb("shell", "input", "keyevent", "KEYCODE_BACK");
  await button("Continue after Android Back", own);
  await button(label, chooser);
  await waitControl(
    adb,
    read,
    "Verified other account original",
    [receiver],
    signal,
    app,
  );
  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await button("Open the selected account original", own);
  await button(label, chooser);
  await waitControl(
    adb,
    read,
    "Verified viewer original",
    [receiver],
    signal,
    app,
  );
  await verify("live");
  const receiverPid = (await adb("shell", "pidof", "-s", receiver)).trim();
  assert.match(receiverPid, /^\d+$/u);
  const address = await adb(
    "shell",
    "am",
    "broadcast",
    "-n",
    `${receiver}/.GrantCheck`,
    "--es",
    "phase",
    "address",
  );
  const uri = /data="(content:\/\/[A-Za-z0-9.%?=_&/:+-]+)"/u.exec(address)?.[1];
  assert(uri);
  assert.equal(new URL(uri).hostname, `${app}.original-viewer`);
  // The shell UID received no chooser grant. Keep the validated fixture URI one shell argument.
  assert.match(
    await adb("shell", `content query --uri '${uri}' 2>&1`),
    /SecurityException|Permission Denial/u,
  );

  assert.match(
    await adb(
      "shell",
      "am",
      "broadcast",
      "-n",
      activity.replace(/MainActivity$/u, "ViewerCheckExit"),
    ),
    /data="ummka-exiting-fixture-process"/u,
  );
  const deadline = Date.now() + 8000;
  while (
    (await adb("shell", "ps", "-A", "-o", "PID,NAME"))
      .split(/\r?\n/u)
      .some(
        (line) => line.trim().split(/\s+/u).join(" ") === `${firstPid} ${app}`,
      )
  ) {
    assert(
      Date.now() < deadline,
      "disposable source process survived termination",
    );
    await delay(100);
  }
  // Reopening from the still-running receiver starts a fresh provider process with the existing grant.
  await verify("live");
  assert.equal(
    (await adb("shell", "pidof", "-s", receiver)).trim(),
    receiverPid,
    "the external Activity must retain its own process and temporary grant",
  );
  const restarted = (await adb("shell", "pidof", "-s", app)).trim();
  assert.match(restarted, /^\d+$/u);
  assert.notEqual(restarted, firstPid);

  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await waitControl(
    adb,
    read,
    "Refetch the evicted original",
    own,
    signal,
    app,
  );
  const scope = new URL(uri).pathname.split("/")[2];
  assert(scope && /^[a-f0-9]{64}$/u.test(scope));
  assert.match(
    await adb(
      "shell",
      "am",
      "broadcast",
      "-n",
      activity.replace(/MainActivity$/u, "ViewerCheckExit"),
      "-a",
      "io.github.muxx.ummka.test.EVICT_ORIGINAL",
      "--es",
      "scope",
      scope,
    ),
    /data="ummka-evicted-fixture-original"/u,
  );
  await verify("evicted");
  await button("Refetch the evicted original", own);
  await waitControl(
    adb,
    read,
    "Open the freshly downloaded original",
    own,
    signal,
    app,
  );
  await verify("evicted");
  await button("Open the freshly downloaded original", own);
  await button(label, chooser);
  await waitControl(
    adb,
    read,
    "Verified freshly downloaded original",
    [receiver],
    signal,
    app,
  );
  await verify("renewed");
  assert.match(
    await adb("shell", "am", "start", "-W", "-n", activity),
    /Status: ok/u,
  );
  await waitControl(adb, read, "Revoke the viewer grant", own, signal, app);
  await verify("live");
  await button("Revoke the viewer grant", own);
  await waitControl(
    adb,
    read,
    "Confirm original grant was revoked",
    own,
    signal,
    app,
  );
  await verify("retired");
  await button("Confirm original grant was revoked", own);
  await waitControl(
    adb,
    read,
    "Confirm restored account cannot use old grant",
    own,
    signal,
    app,
  );
  await verify("replaced");
  await button("Confirm restored account cannot use old grant", own);
  console.log(
    "A separate Android viewer UID opened the original, lost its grant after sign-out, and retained its already-open file descriptor.",
  );
  return restarted;
}
