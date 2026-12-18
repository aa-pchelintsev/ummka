import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  cp,
  type FileHandle,
  open,
  readdir,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  asUmmkaLink,
  coldLink,
  type postLinks,
  type SystemPostWindowMode,
  warmLink,
} from "./link-examples.ts";
import { isGitHubHostedMac, type KeyDriver } from "./macos-environment.ts";
import { checkWebviewFailure } from "./webview-receipt.ts";

const exec = promisify(execFile);

export function matchMacLinkTrace(
  output: string,
  matches: RegExp,
  occurrence: number,
) {
  // LaunchServices appends to a live file. An incomplete PID or failure reason may look valid.
  const records = output.slice(0, output.lastIndexOf("\n") + 1);
  checkWebviewFailure(records);
  return [...records.matchAll(matches)][occurrence - 1];
}

export const macWebviewBundle =
  "src-tauri/target/release/bundle/macos/ummka-http-check.app";

const launchServicesRegister =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

async function registerFixtureHandler(
  dir: string,
  bundle: string,
  href: string,
) {
  // The disposable runner has already exercised these bundles explicitly.
  const previous = (await readdir(dir))
    .filter((entry) => entry.endsWith(".app"))
    .map((entry) => join(dir, entry));
  previous.push(await realpath(join(macWebviewBundle, "../Ummka.app")));
  for (const app of previous) {
    await exec(launchServicesRegister, ["-u", app]);
  }
  await exec(launchServicesRegister, ["-f", bundle]);
  const { stdout } = await exec("/usr/bin/osascript", [
    "-l",
    "JavaScript",
    "-e",
    `ObjC.import('AppKit');
function run(argv) {
  const url = $.NSURL.URLWithString(argv[0]);
  const app = $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL(url);
  return app.isNil() ? '' : ObjC.unwrap(app.URLByResolvingSymlinksInPath.path);
}`,
    href,
  ]);
  assert.equal(
    stdout.trim(),
    bundle,
    "LaunchServices chose a different scheme handler",
  );
}

export async function macWebviewExecutable(bundle: string) {
  const { stdout } = await exec("/usr/libexec/PlistBuddy", [
    "-c",
    "Print :CFBundleExecutable",
    join(bundle, "Contents", "Info.plist"),
  ]);
  return join(bundle, "Contents", "MacOS", stdout.trim());
}

export async function runningMacFixturePids(bin: string) {
  const { stdout } = await exec("/bin/ps", ["-axww", "-o", "pid=,comm="]);
  return stdout.split("\n").flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/u.exec(line);
    return match?.[2] === bin ? [Number(match[1])] : [];
  });
}

export async function stopMacFixtureBundle(
  bin: string,
  acknowledgedPid?: number,
) {
  const pids = new Set(await runningMacFixturePids(bin));
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
    }
  }
  // An empty path lookup cannot turn a still-running, acknowledged launch into a pass.
  if (acknowledgedPid !== undefined) pids.add(acknowledgedPid);
  const deadline = Date.now() + 5_000;
  while (pids.size) {
    for (const pid of pids) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        pids.delete(pid);
      }
    }
    if (!pids.size) return;
    assert(
      Date.now() < deadline,
      "the temporary Link check application is still running",
    );
    await delay(50);
  }
}

export async function checkMacSystemLinks(
  dir: string,
  env: NodeJS.ProcessEnv,
  {
    posts,
    windowMode,
    rejectInvalid = false,
    registerKey,
  }: {
    posts?: ReturnType<typeof postLinks>;
    windowMode?: SystemPostWindowMode;
    rejectInvalid?: boolean;
    registerKey?: KeyDriver;
  } = {},
) {
  // LaunchServices reports /private/var even when TMPDIR starts with /var.
  dir = await realpath(dir);
  const useAssociation = !posts && isGitHubHostedMac(process.platform, env);
  const scenario = rejectInvalid ? "invalid-link" : windowMode;
  const bundle = useAssociation
    ? await realpath(macWebviewBundle)
    : join(
        dir,
        scenario
          ? `Post link ${scenario} check.app`
          : posts
            ? "Post link check.app"
            : "Link check.app",
      );
  // Keep the code signature of the app that seeded the test Keychain.
  if (!useAssociation) await cp(macWebviewBundle, bundle, { recursive: true });
  await exec("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const bin = await macWebviewExecutable(bundle);
  const log = scenario ? `link-launch-${scenario}` : "link-launch";
  const output = join(dir, `${log}.stdout`);
  const stderr = join(dir, `${log}.stderr`);
  await writeFile(output, "");
  const variables = [
    "UMMKA_WEBVIEW_CHECK_PORTS",
    "UMMKA_CHECK_KEYCHAIN",
    "UMMKA_HTTP_TEST_CA",
  ];
  const extra = variables.flatMap((key) => {
    assert(env[key], `missing fixture environment ${key}`);
    return ["--env", `${key}=${env[key]}`];
  });
  if (posts) extra.push("--env", "UMMKA_CHECK_SYSTEM_POST_WINDOW=1");
  if (windowMode) {
    assert(posts);
    extra.push("--env", `UMMKA_CHECK_SCENARIO=system-post-${windowMode}`);
  }
  const background = posts ? [] : ["-g"];
  const receiver = useAssociation ? [] : ["-a", bundle];
  const first =
    (windowMode ? posts?.cold : posts?.group) ?? asUmmkaLink(coldLink);
  const interrupted = new AbortController();
  const interrupt = () => interrupted.abort();
  async function trace(pattern: RegExp, occurrence = 1) {
    const deadline = Date.now() + 45_000;
    const matches = new RegExp(pattern, `${pattern.flags}g`);
    while (Date.now() < deadline) {
      interrupted.signal.throwIfAborted();
      const text = await readFile(output, "utf8");
      const match = matchMacLinkTrace(text, matches, occurrence);
      if (match) return match;
      await delay(100);
    }
    throw Error(`LaunchServices did not report ${pattern.source}`);
  }
  async function acknowledged(id: number) {
    return Number(
      (await trace(new RegExp(`^UMMKA_LINK_ACK ${id} (\\d+)$`, "mu")))[1],
    );
  }
  let pid: number | undefined;
  let stdin: FileHandle | undefined;
  let releaseKeyDriver: (() => void) | undefined;
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  try {
    if (useAssociation) {
      await registerFixtureHandler(dir, bundle, first);
      assert.deepEqual(await runningMacFixturePids(bin), []);
    }
    if (registerKey) {
      assert(posts && !windowMode && !rejectInvalid);
      const fifo = join(dir, `${log}.stdin`);
      await exec("/usr/bin/mkfifo", ["-m", "600", fifo]);
      // Keep both ends open so LaunchServices can attach the bundle's stdin.
      stdin = await open(fifo, constants.O_RDWR);
      extra.push("--stdin", fifo, "--env", "UMMKA_CHECK_KEY_INPUT=1");
    }
    await exec("/usr/bin/open", [
      ...background,
      ...(useAssociation ? [] : ["-n"]),
      "-F",
      ...receiver,
      "--stdout",
      output,
      "--stderr",
      stderr,
      ...extra,
      first,
    ]);
    pid = await acknowledged(1);
    if (registerKey) {
      assert(stdin);
      const owner = pid;
      const input = stdin;
      let dispatched = 0;
      releaseKeyDriver = registerKey(async (key) => {
        const { stdout } = await exec("/bin/ps", [
          "-ww",
          "-p",
          String(owner),
          "-o",
          "comm=",
        ]);
        assert.equal(
          stdout.trim(),
          bin,
          "The link bundle no longer owns input",
        );
        await input.write(`${key}\n`);
        const receipt = await trace(
          /^UMMKA_KEY_DISPATCHED (.+)$/mu,
          ++dispatched,
        );
        assert.equal(receipt[1], key);
      });
    }
    if (windowMode) {
      const initial = await trace(/^UMMKA_LINK_WINDOW initial (\d+) .+$/mu);
      const prepared = await trace(/^UMMKA_LINK_WINDOW prepared (\d+) .+$/mu);
      assert.equal(Number(initial[1]), pid);
      assert.equal(Number(prepared[1]), pid);
      console.log(`${windowMode} ${initial[0]}\n${windowMode} ${prepared[0]}`);
    }
    if (rejectInvalid) {
      assert(posts && windowMode === "minimized");
      await exec("/usr/bin/open", [
        "-a",
        bundle,
        `${posts.warm}?fixture-rejected-link`,
      ]);
      const rejected = await trace(
        /^UMMKA_LINK_WINDOW rejected (\d+) (true|false) .+$/mu,
      );
      console.log(rejected[0]);
      assert.equal(Number(rejected[1]), pid);
      assert.equal(
        rejected[2],
        "true",
        "an invalid link restored the minimized window",
      );
    }
    const following =
      posts && !windowMode
        ? [
            posts.direct,
            posts.channel,
            posts.cold,
            posts.channel,
            posts.warmNamedReply,
            posts.classic,
            posts.request,
          ]
        : [
            (windowMode ? posts?.warm : posts?.warmNamedReply) ??
              asUmmkaLink(warmLink),
          ];
    for (const [index, href] of following.entries()) {
      await exec("/usr/bin/open", [...background, ...receiver, href]);
      assert.equal(await acknowledged(index + 2), pid);
    }
    if (posts) await trace(/^UMMKA_WEBVIEW_CHECK system-posts-shown$/mu);
    if (windowMode) {
      const presented = await trace(/^UMMKA_LINK_WINDOW presented (\d+) .+$/mu);
      assert.equal(Number(presented[1]), pid);
      console.log(`${windowMode} ${presented[0]}`);
    }
    console.log(
      posts && !windowMode
        ? "LaunchServices opened the empty channel at cold launch and again in the same WKWebView."
        : `LaunchServices delivered both ${posts ? "HTTPS" : "ummka://"} links to one WKWebView process.`,
    );
  } finally {
    try {
      releaseKeyDriver?.();
    } finally {
      try {
        await stopMacFixtureBundle(bin, pid);
      } finally {
        process.off("SIGTERM", interrupt);
        process.off("SIGINT", interrupt);
        await stdin?.close();
        if (useAssociation) await exec(launchServicesRegister, ["-u", bundle]);
      }
    }
  }
  if (windowMode) {
    const text = await readFile(output, "utf8");
    assert.deepEqual(
      text.match(/^UMMKA_LINK_ACK .*$/gmu),
      [`UMMKA_LINK_ACK 1 ${pid}`, `UMMKA_LINK_ACK 2 ${pid}`],
      `unexpected acknowledgements for the ${windowMode} window`,
    );
    console.log(
      `LaunchServices restored the ${windowMode} window to the focused reply and preserved the draft.`,
    );
  }
}
