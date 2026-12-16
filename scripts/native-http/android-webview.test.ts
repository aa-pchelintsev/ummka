import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { get } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";
import { promisify } from "node:util";
import {
  applyAndroidDeviceProfile,
  assertAndroidDeviceProfile,
  createAdb,
  waitForAndroidBoot,
} from "./android.ts";
import { checkNativeInstrumentation } from "./android-instrumentation.ts";
import {
  type AndroidIme,
  assertExternalPostLinks,
  launchWebview,
  type PreviewSwipeAndroid,
  type RotateAndroid,
  type SendAndroidKey,
  type TimedAdb,
} from "./android-webview.ts";
import { startFixture } from "./fixture.ts";

function trace(stage: string) {
  return `11-29 05:25:09.739   125  2685 I RustStdoutStderr: UMMKA_WEBVIEW_STEP ${stage}`;
}

function testAdb(adb: (...args: string[]) => Promise<string>): TimedAdb {
  return Object.assign(adb, {
    within: (_timeout: number, ...args: string[]) => adb(...args),
  });
}

function runBrowserTimeline(
  t: TestContext,
  timeline: [elapsed: number, log: string][],
  expected = "browser-checked",
) {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(Date, "now", () => (now < 60_000 ? now : now - 30_000));
  return launchWebview(
    testAdb(async (...args) => {
      if (args[1] === "am") return "Status: ok";
      if (args[1] === "pidof") return "125";
      assert.equal(args[0], "logcat");
      assert.ok(args.includes("--pid=125"));
      const [elapsed, log] =
        timeline.shift() ?? assert.fail("checker read past the final poll");
      now = elapsed;
      return log;
    }),
    "fixture",
    "fixture/Main",
    expected,
  );
}

test("polls from the last log timestamp and keeps receipts in that millisecond", async () => {
  const stage = trace("started viewer");
  const receipt = stage.replace(
    "UMMKA_WEBVIEW_STEP started viewer",
    "UMMKA_WEBVIEW_CHECK PASS",
  );
  let polls = 0;
  const adb = testAdb(async (...args) => {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    assert.equal(args[0], "logcat");
    if (++polls === 1) {
      assert(!args.includes("-t"));
      return `${stage}\n`;
    }
    assert.equal(args[args.indexOf("-t") + 1], "11-29 05:25:09.739");
    return `${stage}\n${receipt}\n`;
  });
  assert.equal(
    await launchWebview(adb, "fixture", "fixture/Main", "PASS"),
    "125",
  );
  assert.equal(polls, 2);
});

test("waits for the Browser result in the viewer's running process", async () => {
  const commands: string[][] = [];
  let browserCleared = false;
  const adb = async (...args: string[]) => {
    commands.push(args);
    if (args[1] === "am") {
      // Re-entering the singleTask MainActivity clears the two Browser activities.
      browserCleared = true;
      return "Status: ok";
    }
    if (args[1] === "pidof") return "5735";
    assert.equal(args[0], "logcat");
    assert.ok(args.includes("--pid=5735"));
    return `UMMKA_WEBVIEW_CHECK ${browserCleared ? "FAIL" : "browser-checked"}`;
  };
  assert.equal(
    await launchWebview(
      testAdb(adb),
      "fixture",
      "fixture/Main",
      "browser-checked",
      undefined,
      undefined,
      "5735",
    ),
    "5735",
  );
  assert.deepEqual(
    commands.map((args) => (args[0] === "shell" ? args[1] : args[0])),
    ["pidof", "logcat"],
  );
});

test("rejects a replacement process after the viewer handoff", async () => {
  const adb = async (...args: string[]) => {
    assert.deepEqual(args, ["shell", "pidof", "-s", "fixture"]);
    return "6120";
  };
  await assert.rejects(
    launchWebview(
      testAdb(adb),
      "fixture",
      "fixture/Main",
      "browser-checked",
      undefined,
      undefined,
      "5735",
    ),
    /viewer source process changed/u,
  );
});

test("external handoff requires one receipt of each kind from the original process", () => {
  const web =
    "12-02 20:05:11.807  2693  2693 I UMMKA_EXTERNAL_LINK web pid=2693";
  const mail =
    "12-02 20:08:31.523  2693  2693 I UMMKA_EXTERNAL_LINK mail pid=2693";
  const phone =
    "12-02 20:08:31.530  2693  2693 I UMMKA_EXTERNAL_LINK phone pid=2693";
  const receipts = `${web}\n${mail}\n${phone}\n`;
  assertExternalPostLinks(receipts, "2693");
  assert.throws(
    () => assertExternalPostLinks(receipts.replace(phone, ""), "2693"),
    /external phone link/u,
  );
  assert.throws(
    () => assertExternalPostLinks(receipts + phone, "2693"),
    /external phone link/u,
  );
  assert.throws(
    () => assertExternalPostLinks(mail, "2693"),
    /external web link/u,
  );
  assert.throws(
    () => assertExternalPostLinks(receipts + mail, "2693"),
    /external mail link/u,
  );
  assert.throws(
    () => assertExternalPostLinks(receipts, "6798"),
    /external web link/u,
  );
});

function fixture(logs: string[]) {
  let reads = 0;
  async function adb(...args: string[]) {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    assert.equal(args[0], "logcat");
    assert.ok(args.includes("--pid=125"));
    const result = logs[reads++];
    assert.notEqual(
      result,
      undefined,
      "the checker read past the terminal result",
    );
    return result;
  }
  return {
    launch: () =>
      launchWebview(testAdb(adb), "fixture", "fixture/Main", "PASS"),
    reads: () => reads,
  };
}

for (const fatal of [
  "RustStdoutStderr: [FATAL:renderer.cc(42)] engine stopped",
  "RustStdoutStderr: [1125/130557.262:FATAL:renderer.cc(42)] engine stopped",
  "AndroidRuntime: FATAL EXCEPTION: main",
]) {
  test("fails on the first fatal record: " + fatal, async () => {
    const check = fixture([fatal + "\nUMMKA_WEBVIEW_CHECK PASS"]);
    await assert.rejects(
      check.launch(),
      (error) => error instanceof Error && error.message.includes(fatal),
    );
    assert.equal(check.reads(), 1);
  });
}

test("waits through an ordinary Chromium error and accepts the actual marker", async () => {
  const check = fixture([
    "RustStdoutStderr: [ERROR:renderer.cc(42)]",
    "UMMKA_WEBVIEW_CHECK PASS",
  ]);
  assert.equal(await check.launch(), "125");
  assert.equal(check.reads(), 2);
});

test("a stalled launch reports the active browser step and fixture request", async (t) => {
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  let checks = 0;
  async function adb(...args: string[]) {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    assert.equal(args[0], "logcat");
    checks++;
    now += 65_000;
    return [
      trace("completed message-formatting"),
      trace("started channel-refresh"),
    ].join("\n");
  }
  await assert.rejects(
    launchWebview(
      testAdb(adb),
      "fixture",
      "fixture/Main",
      "browser-checked",
      undefined,
      () => "control=31 release-history received",
    ),
    /timed out after 65000 ms; started channel-refresh; control=31 release-history received/u,
  );
  assert.equal(checks, 1);
});

test("a progressing full Android run can finish past the old 180-second limit", async (t) => {
  assert.equal(
    await runBrowserTimeline(t, [
      [40_000, trace("completed channel-timeline")],
      [80_000, trace("completed result-traversal")],
      [120_000, trace("completed thread-inbox-window")],
      [160_000, trace("started browser-directory")],
      [178_876, trace("completed seed-offline-registry")],
      [180_719, trace("completed seed-offline-registry")],
      [181_456, "UMMKA_WEBVIEW_CHECK browser-checked"],
    ]),
    "125",
  );
});

test("the launcher permits a slow system gallery then resumes the ordinary idle deadline", async (t) => {
  assert.equal(
    await runBrowserTimeline(t, [
      [50_000, trace("started channel-mention-picker")],
      [105_000, trace("started channel-file-picker")],
      [115_000, trace("started android-gallery-back")],
      [147_000, trace("completed android-gallery-back")],
      [150_000, trace("started android-camera-back")],
      [188_000, trace("completed android-camera-back")],
      [192_000, trace("started android-gallery-selection")],
      [299_000, trace("completed android-gallery-selection")],
      [342_000, trace("completed channel-file-picker")],
      [350_000, "UMMKA_WEBVIEW_CHECK browser-checked"],
    ]),
    "125",
  );
});

test("replaying the same Android phases cannot renew the deadline", async (t) => {
  await assert.rejects(
    runBrowserTimeline(t, [
      [25_000, trace("started browser-directory")],
      [50_000, trace("completed browser-directory")],
      [75_000, trace("started browser-directory")],
      [100_000, trace("completed browser-directory")],
      [125_000, trace("started browser-directory")],
    ]),
    /timed out after 125000 ms/u,
  );
});

test("a stalled final Android step expires despite unrelated log text", async (t) => {
  await assert.rejects(
    runBrowserTimeline(t, [
      [40_000, trace("started seed-offline-registry")],
      [85_000, trace("completed seed-offline-registry")],
      [140_000, `${trace("started invented-stage")} appeared inside a string`],
      [
        145_000,
        "AndroidRuntime: UMMKA_WEBVIEW_STEP completed another-invented-stage",
      ],
      [150_000, trace("completed seed-offline-registry")],
    ]),
    /timed out after 150000 ms; completed seed-offline-registry/u,
  );
});

test("even continuous Android progress has a total time limit", async (t) => {
  await assert.rejects(
    runBrowserTimeline(t, [
      [45_000, trace("completed channel-timeline")],
      [90_000, trace("completed result-traversal")],
      [135_000, trace("completed thread-inbox-window")],
      [180_000, trace("completed browser-search-and-channels")],
      [225_000, trace("completed browser-directory")],
      [240_000, "UMMKA_WEBVIEW_CHECK browser-checked"],
    ]),
    /timed out after 240000 ms/u,
  );
});

const signedCheckpoint = trace("completed recipient-window");
const browserStart = trace("started browser-workspace-back");
const viewerReady = "UMMKA_WEBVIEW_CHECK viewer-started";

test("reports the decoded fixture failure before the viewer checkpoint", async (t) => {
  const reason =
    "browser-workspace: browser-own-profile-editor: Unable to find an element with the text: Irina Lake.\n\n<h3>Lake</h3>";
  const failure =
    "12-01 13:32:34.543  125  2759 I RustStdoutStderr: UMMKA_WEBVIEW_CHECK FAIL: WebView check stopped at ";
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [
          1000,
          [
            signedCheckpoint,
            trace("started browser-own-profile-editor"),
            `${failure}fail=${encodeURIComponent(reason)}`,
            viewerReady,
          ].join("\n"),
        ],
      ],
      "viewer-started",
    ),
    {
      message: `${reason}\nAndroid WebView check failed while waiting for viewer-started after 1000 ms; started browser-own-profile-editor.`,
    },
  );
});

test("signed account and Browser-to-viewer checks each get a bounded phase in the same process", async (t) => {
  assert.equal(
    await runBrowserTimeline(
      t,
      [
        [45_000, trace("completed channel-timeline")],
        [90_000, trace("completed signed-open-working-drafts")],
        [122_000, [signedCheckpoint, browserStart].join("\n")],
        [165_000, trace("completed return-from-quick-switch")],
        [205_000, trace("completed team-choice-native-back")],
        [239_162, trace("started own-published-reply")],
        [244_000, trace("completed own-published-reply")],
        [270_000, trace("completed seed-offline-registry")],
        [274_000, viewerReady],
      ],
      "viewer-started",
    ),
    "125",
  );
});

test("slow channel event checks leave a fresh bounded phase for the remaining signed reads", async (t) => {
  const eventsDone = trace("completed open-channel-events-typing");
  const prefix: [number, string][] = [
    [50_000, trace("completed collection-saved")],
    [100_000, trace("started open-channel-events-flat")],
    [129_000, eventsDone],
    [167_000, trace("started recipient-window")],
  ];
  assert.equal(
    await runBrowserTimeline(
      t,
      [
        ...prefix,
        [188_000, signedCheckpoint],
        [230_000, trace("completed seed-offline-registry")],
        [231_000, viewerReady],
      ],
      "viewer-started",
    ),
    "125",
  );
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        ...prefix,
        [220_000, trace("started recipient-picker")],
        [275_000, trace("completed recipient-picker")],
        [309_000, [eventsDone, signedCheckpoint].join("\n")],
      ],
      "viewer-started",
    ),
    /timed out after 309000 ms/u,
  );
});

test("channel event checks get their own phase after the signed window checks", async (t) => {
  assert.equal(
    await runBrowserTimeline(
      t,
      [
        [45_000, trace("completed channel-timeline")],
        [89_000, trace("completed collection-pins")],
        [125_000, trace("completed own-presence-indicator")],
        [173_000, trace("started open-channel-events-typing")],
        [186_000, trace("completed open-channel-events-typing")],
        [225_000, signedCheckpoint],
        [250_000, trace("completed seed-offline-registry")],
        [251_000, viewerReady],
      ],
      "viewer-started",
    ),
    "125",
  );
});

for (const { limit, timeline, lastStage } of [
  {
    limit: 65_000,
    timeline: [[64_000, ""]],
    lastStage: "no browser stage reported",
  },
  {
    limit: 180_000,
    timeline: [
      [0, signedCheckpoint],
      [60_000, browserStart],
      [120_000, trace("completed browser-workspace-back")],
      [160_000, trace("started seed-offline-registry")],
      [179_000, ""],
    ],
    lastStage: "started seed-offline-registry",
  },
] as const) {
  test(`the ${limit} ms deadline terminates a real pending logcat poll`, async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "ummka-adb-deadline-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const executable = join(directory, "adb.cjs");
    const pidFile = join(directory, "pid");
    await writeFile(
      executable,
      `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { writeFileSync } = require("node:fs");
assert.deepEqual(process.argv.slice(2, 7), ["-s", "emulator-test", "logcat", "-d", "--pid=125"]);
process.on("SIGTERM", () => {});
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
// Bound this synthetic child even when the cancellation under test regresses.
setTimeout(() => process.exit(44), 5_000);
`,
      { mode: 0o700 },
    );
    const realAdb = createAdb(executable, "emulator-test");
    let now = 0;
    t.mock.method(performance, "now", () => now);
    // The host adjusts wall time just before the last second of either budget.
    t.mock.method(Date, "now", () =>
      now < limit - 1_000 ? now : now - 30_000,
    );
    const reads = [...timeline];
    let stalledPolls = 0;
    const adb: TimedAdb = Object.assign(
      async (...args: string[]) => {
        if (args[1] === "am") return "Status: ok";
        assert.deepEqual(args, ["shell", "pidof", "-s", "fixture"]);
        return "125";
      },
      {
        async within(timeout: number, ...args: string[]) {
          assert.deepEqual(args.slice(0, 3), ["logcat", "-d", "--pid=125"]);
          const sample = reads.shift();
          if (sample) {
            now = sample[0];
            return sample[1];
          }
          assert.equal(++stalledPolls, 1);
          assert.equal(timeout, 1_000);
          try {
            return await realAdb.within(timeout, ...args);
          } finally {
            now = limit;
          }
        },
      },
    );
    await assert.rejects(
      launchWebview(adb, "fixture", "fixture/Main", "viewer-started"),
      (error: unknown) => {
        assert(error instanceof Error);
        assert(
          error.message.includes(`timed out after ${limit} ms; ${lastStage}`),
        );
        assert.equal((error.cause as { signal?: string })?.signal, "SIGKILL");
        return true;
      },
    );
    assert.equal(stalledPolls, 1);
    const childPid = Number(await readFile(pidFile, "utf8"));
    assert(childPid > 0);
    assert.throws(() => process.kill(childPid, 0), { code: "ESRCH" });
  });
}

test("an in-budget ADB subprocess can complete or report its own error", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "ummka-adb-receipt-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const executable = join(directory, "adb.cjs");
  await writeFile(
    executable,
    `#!/usr/bin/env node
const [,, , device, group, action] = process.argv;
if (action === "am") console.log("Status: ok");
else if (action === "pidof") console.log("125");
else if (group === "logcat" && device === "emulator-test") console.log("UMMKA_WEBVIEW_CHECK PASS");
else process.exit(23);
`,
    { mode: 0o700 },
  );
  const launch = (device: string) =>
    launchWebview(
      createAdb(executable, device),
      "fixture",
      "fixture/Main",
      "PASS",
    );
  assert.equal(await launch("emulator-test"), "125");
  await assert.rejects(launch("adb-command-error"), { code: 23 });
});

test("a started signed checkpoint cannot rescue a stalled first phase", async (t) => {
  const started = trace("started recipient-window");
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [40_000, started],
        [104_999, started],
        [105_000, [started, signedCheckpoint, browserStart].join("\n")],
      ],
      "viewer-started",
    ),
    /timed out after 105000 ms; started browser-workspace-back/u,
  );
});

test("replayed signed checkpoint and browser start cannot rescue a stalled second phase", async (t) => {
  const log = [signedCheckpoint, browserStart].join("\n");
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [45_000, trace("completed channel-timeline")],
        [92_000, log],
        [156_999, log],
        [157_000, [log, viewerReady].join("\n")],
      ],
      "viewer-started",
    ),
    /timed out after 157000 ms; started browser-workspace-back/u,
  );
});

test("the viewer marker cannot skip the signed checkpoint or unfinished browser checks", async (t) => {
  await assert.rejects(
    runBrowserTimeline(t, [[1000, viewerReady]], "viewer-started"),
    /viewer started before the signed and browser checks completed/u,
  );
  await assert.rejects(
    runBrowserTimeline(
      t,
      [[1000, [signedCheckpoint, viewerReady].join("\n")]],
      "viewer-started",
    ),
    /viewer started before the signed and browser checks completed/u,
  );
});

test("later log records cannot authorize a viewer result issued too early", async (t) => {
  const seeded = trace("completed seed-offline-registry");
  for (const log of [
    [seeded, signedCheckpoint, viewerReady],
    [signedCheckpoint, viewerReady, seeded],
  ]) {
    await assert.rejects(
      runBrowserTimeline(t, [[1000, log.join("\n")]], "viewer-started"),
      /viewer started before the signed and browser checks completed/u,
    );
  }
});

test("continuous progress remains bounded before and after the signed checkpoint", async (t) => {
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [45_000, trace("completed channel-timeline")],
        [90_000, trace("completed result-traversal")],
        [135_000, trace("started recipient-window")],
        [180_000, signedCheckpoint],
      ],
      "viewer-started",
    ),
    /timed out after 180000 ms/u,
  );
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [45_000, signedCheckpoint],
        [90_000, browserStart],
        [135_000, trace("completed team-choice-native-back")],
        [180_000, trace("completed own-published-reply")],
        [
          225_000,
          [trace("completed seed-offline-registry"), viewerReady].join("\n"),
        ],
      ],
      "viewer-started",
    ),
    /timed out after 225000 ms/u,
  );
});

test("a fresh stage after idle expiry cannot renew the Android deadline", async (t) => {
  await assert.rejects(
    runBrowserTimeline(t, [
      [40_000, trace("completed channel-timeline")],
      [105_000, trace("started result-traversal")],
    ]),
    /timed out after 105000 ms; started result-traversal/u,
  );
});

test("a short Android restart does not renew its startup budget", async (t) => {
  await assert.rejects(
    runBrowserTimeline(
      t,
      [
        [40_000, trace("started seed-offline-registry")],
        [65_000, trace("completed seed-offline-registry")],
      ],
      "registry-confirmed",
    ),
    /timed out after 65000 ms; completed seed-offline-registry/u,
  );
});

test("Android injects the exact hardware key requested by the running document", async () => {
  const events: string[] = [];
  let logReads = 0;
  let keyboardVisible = true;
  let ready!: SendAndroidKey;
  async function adb(...args: string[]) {
    if (args[1]?.includes("dumpsys input_method |")) {
      events.push(keyboardVisible ? "IME shown" : "IME hidden");
      const state = `mInputShown=${keyboardVisible}`;
      keyboardVisible = false;
      return state;
    }
    if (args[1] === "input") {
      assert.deepEqual(args.slice(0, 3), ["shell", "input", "keyevent"]);
      events.push(args[3]);
      return "";
    }
    if (args[1] === "am") {
      events.push("launch");
      return "Status: ok";
    }
    if (args[1] === "pidof") return "125";
    assert.equal(args[0], "logcat");
    events.push("log");
    logReads++;
    if (logReads === 2) {
      await ready("KEYCODE_TAB");
      await ready("KEYCODE_BACK");
    }
    return logReads === 3 ? "UMMKA_WEBVIEW_CHECK browser-checked" : "";
  }
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (send) => {
      ready = send;
    },
  );
  assert.deepEqual(events, [
    "launch",
    "log",
    "log",
    "KEYCODE_TAB",
    "IME shown",
    "IME hidden",
    "KEYCODE_BACK",
    "log",
  ]);
});

for (const scenario of [
  {
    name: "requires the keyboard to appear before sending its Back",
    events: ["IME false"],
    error: /shown after tapping the editor field \(mInputShown=false\)/u,
  },
  {
    name: "requires that keyboard Back to hide the keyboard",
    events: ["IME true", "IME true", "keyevent KEYCODE_BACK", "IME true"],
    error: /hidden after the keyboard's Back \(mInputShown=true\)/u,
  },
  {
    name: "requires that the keyboard is still up before sending its Back",
    events: ["IME true", "IME false"],
    error: /shown before keyboard Back \(mInputShown=false\)/u,
  },
  {
    name: "permits app Back only after keyboard Back hid a visible keyboard",
    events: [
      "IME true",
      "IME true",
      "keyevent KEYCODE_BACK",
      "IME false",
      "IME false",
      "keyevent KEYCODE_BACK",
    ],
    error: null,
  },
]) {
  test(scenario.name, async (t) => {
    let now = 0;
    t.mock.method(Date, "now", () => now);
    const states = scenario.events
      .filter((event) => event.startsWith("IME "))
      .map((event) => event.slice(4));
    const events: string[] = [];
    let appBack!: SendAndroidKey;
    let ime!: AndroidIme;
    const adb = async (...args: string[]) => {
      if (args[1] === "am") return "Status: ok";
      if (args[1] === "pidof") return "125";
      if (args[1] === "dumpsys" && args[2] === "activity")
        return "ACTIVITY app/.MainActivity 123 pid=125\n  Top Callback: ImeCallback=ImeOnBackInvokedCallback@42";
      if (args[1]?.includes("dumpsys input_method |")) {
        assert.equal(args.length, 2);
        assert.match(args[1], /^set -o pipefail; dumpsys input_method \| /u);
        const state = states.shift();
        assert.notEqual(state, undefined);
        events.push(`IME ${state}`);
        now += 5000;
        return `mInputShown=${state}`;
      }
      if (args[1] === "input") {
        const event = args.slice(2).join(" ");
        assert.ok(event === "tap 200 330" || event === "keyevent KEYCODE_BACK");
        events.push(event);
        return "";
      }
      assert.equal(args[0], "logcat");
      if (args.includes("ImeTracker:I")) {
        assert.ok(scenario.error);
        return "I ImeTracker: app:123: onRequestShow reason SHOW_SOFT_INPUT";
      }
      async function dismiss() {
        await ime.show(200, 330);
        await ime.back();
      }
      if (scenario.error) {
        const expected = scenario.error;
        await assert.rejects(dismiss(), (error: Error) => {
          assert.match(error.message, expected);
          assert.match(error.message, /onRequestShow reason SHOW_SOFT_INPUT/u);
          return true;
        });
      } else {
        await dismiss();
        await appBack("KEYCODE_BACK");
      }
      return "UMMKA_WEBVIEW_CHECK browser-checked";
    };
    await launchWebview(
      testAdb(adb),
      "app",
      "app/.MainActivity",
      "browser-checked",
      (send, _swipe, _rotate, _clipboard, _swipePreview, _tap, inputMethod) => {
        appBack = send;
        ime = inputMethod;
      },
    );
    assert.equal(states.length, 0);
    assert.deepEqual(events, ["tap 200 330", ...scenario.events]);
  });
}

test("channel edit can wait for the docked keyboard without tapping the focused field again", async () => {
  let ime!: AndroidIme;
  const frames = [
    "InsetsSource id=3 type=ime frame=[0,2400][1080,2400] visibleFrame=[0,2400][1080,2400] visible=true flags=",
    "InsetsSource id=3 type=ime frame=[0,1500][1080,2400] visibleFrame=[0,1500][1080,2400] visible=true flags=",
    "InsetsSource id=3 type=ime frame=[0,2400][1080,2400] visibleFrame=[0,2400][1080,2400] visible=true flags=",
    "InsetsSource id=3 type=ime frame=[0,1500][1080,2400] visibleFrame=[0,1500][1080,2400] visible=true flags=",
  ];
  let taps = 0;
  const adb = async (...args: string[]) => {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    if (args[1] === "input") {
      assert.deepEqual(args, ["shell", "input", "tap", "200", "330"]);
      taps++;
      return "";
    }
    if (args[1]?.includes("dumpsys input_method |")) return "mInputShown=true";
    if (args[2] === "window") {
      assert.deepEqual(args, ["shell", "dumpsys", "window", "displays"]);
      const frame =
        frames.shift() ?? assert.fail("read beyond the docked frame");
      return `mDisplayFrame=Rect(0, 0 - 1080, 2400)\n${frame}`;
    }
    assert.equal(args[0], "logcat");
    await ime.show(200, 330, "docked");
    await ime.docked();
    return "UMMKA_WEBVIEW_CHECK browser-checked";
  };
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (_send, _swipe, _rotate, _clipboard, _swipePreview, _tap, inputMethod) => {
      ime = inputMethod;
    },
  );
  assert.equal(taps, 1);
  assert.equal(frames.length, 0);
});

test("one keyboard Back waits for the IME to own the visible editor", async () => {
  let ime!: AndroidIme;
  let shown = true;
  const owners = [
    "ActivityCallback@24",
    "ImeCallback=ImeOnBackInvokedCallback@42",
  ];
  let count = 0;
  const adb = async (...args: string[]) => {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    if (args[1]?.includes("dumpsys input_method |"))
      return `mInputShown=${shown}`;
    if (args[2] === "activity") {
      assert.deepEqual(args, ["shell", "dumpsys", "activity", "top"]);
      return `ACTIVITY app/.MainActivity 123 pid=125\n  Top Callback: ${owners.shift() ?? assert.fail("The IME already owned Back")}`;
    }
    if (args[1] === "input") {
      assert.deepEqual(args, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
      assert.equal(
        owners.length,
        0,
        "Back was dispatched while the Activity still owned it",
      );
      count++;
      shown = false;
      return "";
    }
    assert.equal(args[0], "logcat");
    await ime.back();
    return "UMMKA_WEBVIEW_CHECK browser-checked";
  };
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (_send, _swipe, _rotate, _clipboard, _swipePreview, _tap, inputMethod) => {
      ime = inputMethod;
    },
  );
  assert.equal(count, 1);
});

async function checkBackHandoff(
  back: (ime: AndroidIme, send: SendAndroidKey) => Promise<void>,
) {
  const snapshots = [
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "null",
    "ActivityCallback@24",
  ];
  const input: string[] = [];
  let ime!: AndroidIme;
  let send!: SendAndroidKey;
  let imeVisible = true;
  const adb = async (...args: string[]) => {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    if (args[1] === "log") return "";
    if (args[1]?.includes("dumpsys input_method |")) {
      input.push(`mInputShown=${imeVisible}`);
      return input.at(-1) ?? "";
    }
    if (args[1] === "dumpsys" && args[2] === "activity") {
      assert.deepEqual(args, ["shell", "dumpsys", "activity", "top"]);
      const callback = snapshots.shift();
      assert(callback, "the driver continued polling after the handoff");
      input.push(callback);
      return [
        "  ACTIVITY launcher/.Launcher 456 pid=4",
        "    Top Callback: LauncherCallback@56",
        "  ACTIVITY app/app.MainActivity 123 pid=125",
        `    Top Callback: ${callback}`,
      ].join("\n");
    }
    if (args[1] === "input") {
      assert.deepEqual(args, ["shell", "input", "keyevent", "KEYCODE_BACK"]);
      input.push("BACK");
      imeVisible = false;
      return "";
    }
    assert.equal(args[0], "logcat");
    await back(ime, send);
    return "UMMKA_WEBVIEW_CHECK browser-checked";
  };
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (key, _swipe, _rotate, _clipboard, _swipePreview, _tap, inputMethod) => {
      send = key;
      ime = inputMethod;
    },
  );
  return input;
}

test("Directory sends separate Back events to the owners of the activity window", async () => {
  const input = await checkBackHandoff((ime) => ime.back(2));
  assert.deepEqual(input, [
    "mInputShown=true",
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "BACK",
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "null",
    "ActivityCallback@24",
    "BACK",
    "mInputShown=false",
  ]);
});

test("Quick Switch waits for its activity callback even after the IME is hidden", async () => {
  const input = await checkBackHandoff(async (ime, send) => {
    await ime.back();
    await send("KEYCODE_BACK", "Activity");
  });
  assert.deepEqual(input, [
    "mInputShown=true",
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "BACK",
    "mInputShown=false",
    "mInputShown=false",
    "ImeCallback=ImeOnBackInvokedCallback@42",
    "null",
    "ActivityCallback@24",
    "BACK",
  ]);
});

test("rotation waits for WindowManager to finish the requested transition", async () => {
  let rotate!: RotateAndroid;
  let reads = 0;
  const requested = (id: number) =>
    `Transition requested (#${id}): DisplayChange { displayId = 0, startRotation = 0, endRotation = 1, physicalDisplayChanged = false }`;
  const old = `${requested(4)}\nFinish Transition (#4):`;
  const states = [
    old,
    `${old}\n${requested(5)}\nFinish Transition (#6):`,
    `${requested(5)}\nFinish Transition (#5):`,
  ];
  async function adb(...args: string[]) {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    if (args[0] === "shell") {
      assert.deepEqual(args, [
        "shell",
        "cmd",
        "window",
        "user-rotation",
        "lock",
        "1",
      ]);
      assert.equal(reads, 1);
      return "";
    }
    if (args.includes("--pid=125")) {
      await rotate("landscape");
      assert.equal(reads, states.length);
      return "UMMKA_WEBVIEW_CHECK browser-checked";
    }
    assert.equal(args[0], "logcat");
    assert.ok(reads < states.length);
    return states[reads++];
  }
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (_, __, rotateDisplay) => {
      rotate = rotateDisplay;
    },
  );
});

test("a preview swipe sends actual motion points between DOWN and UP", async () => {
  let swipe!: PreviewSwipeAndroid;
  const points: string[][] = [];
  async function adb(...args: string[]) {
    if (args[1] === "am") return "Status: ok";
    if (args[1] === "pidof") return "125";
    if (args[0] === "shell") {
      assert.deepEqual(args.slice(0, 3), ["shell", "input", "motionevent"]);
      points.push(args.slice(3));
      return "";
    }
    assert.equal(args[0], "logcat");
    await swipe(475, 552, 200);
    return "UMMKA_WEBVIEW_CHECK browser-checked";
  }
  await launchWebview(
    testAdb(adb),
    "app",
    "app/.MainActivity",
    "browser-checked",
    (_, __, ___, ____, previewSwipe) => {
      swipe = previewSwipe;
    },
  );
  assert.deepEqual(points, [
    ["DOWN", "475", "552"],
    ["MOVE", "475", "464"],
    ["MOVE", "475", "376"],
    ["MOVE", "475", "288"],
    ["MOVE", "475", "200"],
    ["UP", "475", "200"],
  ]);
});

test("the new document receives its control response only after the keyboard event is delivered", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-keyboard-"));
  try {
    const fixture = await startFixture(dir);
    const [dataPort, controlPort] = fixture.webviewPorts;
    const options = {
      hostname: "127.0.0.1",
      ca: fixture.ca,
      agent: false as const,
    };
    function control(step: string) {
      return new Promise<number | undefined>((resolve, reject) => {
        const request = get(
          {
            ...options,
            port: controlPort,
            path: `/api/v4/system/ping?step=${step}&case=reload`,
          },
          (response) => {
            response.resume();
            resolve(response.statusCode);
          },
        );
        request.setTimeout(5000, () =>
          request.destroy(Error("Fixture control response timed out")),
        );
        request.once("error", reject);
      });
    }
    const held = get({
      ...options,
      port: dataPort,
      path: "/team/chat/api/v4/system/ping?check=reload",
    });
    held.on("error", () => {}); // Closing the held request is the reload under test.
    let entered!: () => void;
    const sending = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let delivered!: () => void;
    const delivery = new Promise<void>((resolve) => {
      delivered = resolve;
    });
    let keys = 0;
    fixture.onAndroidInputReady(
      async (key) => {
        assert.equal(key, "KEYCODE_TAB");
        keys++;
        entered();
        await delivery;
      },
      async () => {
        assert.fail("The reload check does not swipe");
      },
      async () => {
        assert.fail("The reload check does not rotate");
      },
      async () => {
        throw Error("unexpected clipboard policy request");
      },
      async () => {
        assert.fail("The reload check does not swipe a preview");
      },
      async () => {
        assert.fail("The reload check does not tap");
      },
      {
        async show() {
          assert.fail("The reload check does not open the keyboard");
        },
        async back() {
          assert.fail("The reload check does not use keyboard Back");
        },
        async docked() {
          assert.fail("The reload check does not wait for a docked keyboard");
        },
        async inspect() {
          assert.fail("The reload check does not inspect the keyboard");
        },
      },
    );
    let first: Promise<number | undefined> | undefined;
    try {
      assert.equal(await control("received"), 204);
      assert.equal(keys, 0);
      held.destroy();
      let answered = false;
      first = control("closed").then((code) => {
        answered = true;
        return code;
      });
      await Promise.race([
        sending,
        first.then(() => {
          throw Error("Reload was acknowledged before keyboard input");
        }),
      ]);
      assert.equal(await control("closed"), 204);
      assert.equal(keys, 1);
      assert.equal(answered, false);
      delivered();
      assert.equal(await first, 204);
    } finally {
      delivered();
      held.destroy();
      await first?.catch(() => {});
      await fixture.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a failure marker without details still fails immediately", async () => {
  const run = fixture(["UMMKA_WEBVIEW_CHECK FAIL"]);
  await assert.rejects(run.launch(), /^Error: The WebView fixture failed/u);
  assert.equal(run.reads(), 1);
});

test("a wrong terminal marker fails immediately", async () => {
  const run = fixture(["UMMKA_WEBVIEW_CHECK viewer-started"]);
  await assert.rejects(run.launch(), {
    actual: "viewer-started",
    expected: "PASS",
  });
  assert.equal(run.reads(), 1);
});

const policyMarker = "Finished calculating hasIncompatibleAccountsTask";
const pixelOverlays = [
  "com.android.internal.emulation.pixel_6",
  "com.android.systemui.emulation.pixel_6",
];

test("boot uses the policy receipt captured before ADB connects", async () => {
  const commands: string[][] = [];
  let policyReads = 0;
  await waitForAndroidBoot(
    async (...args) => {
      commands.push(args);
      return args[0] === "wait-for-device" ? "" : "1";
    },
    { exitCode: null },
    async () => {
      policyReads++;
      return policyMarker;
    },
  );
  assert.equal(policyReads, 1);
  assert.deepEqual(commands, [
    ["wait-for-device"],
    ["shell", "getprop", "sys.boot_completed"],
  ]);
});

test("boot waits until the emulator records the policy event", async () => {
  let policyReads = 0;
  await waitForAndroidBoot(
    async (...args) => {
      if (args[0] === "wait-for-device") return "";
      assert.equal(policyReads, 2);
      assert.deepEqual(args, ["shell", "getprop", "sys.boot_completed"]);
      return "1";
    },
    { exitCode: null },
    async () => (++policyReads === 1 ? "" : policyMarker),
  );
});

test("boot fails when the emulator exits before the policy event", async () => {
  await assert.rejects(
    waitForAndroidBoot(
      async (...args) => {
        assert.deepEqual(args, ["wait-for-device"]);
        return "";
      },
      { exitCode: 1 },
      async () => "DevicePolicyManager: starting",
    ),
    /device policy/,
  );
});

test("the harness rejects different configured hardware and a different connected AVD", async () => {
  assert.doesNotThrow(() =>
    assertAndroidDeviceProfile("hw.device.name = pixel_6\n"),
  );
  assert.throws(
    () => assertAndroidDeviceProfile("hw.device.name = pixel_7\n"),
    /different hardware profile/u,
  );
  const commands: string[][] = [];
  await assert.rejects(
    applyAndroidDeviceProfile(async (...args) => {
      commands.push(args);
      return "different-avd\nOK";
    }, "fixture-avd"),
    /different AVD/u,
  );
  assert.deepEqual(commands, [["emu", "avd", "name"]]);
});

test("the harness applies and verifies both overlays of its own AVD", async () => {
  const commands: string[][] = [];
  const active = new Set<string>();
  await applyAndroidDeviceProfile(async (...args) => {
    commands.push(args);
    if (args[0] === "emu") return "fixture-avd\r\nOK";
    const name = args.at(-1) ?? assert.fail("missing overlay");
    if (args[3] === "enable-exclusive") {
      active.add(name);
      return "";
    }
    return `[${active.has(name) ? "x" : " "}] ${name}\n`;
  }, "fixture-avd");
  assert.deepEqual(commands, [
    ["emu", "avd", "name"],
    ...pixelOverlays.flatMap((name) => [
      [
        "shell",
        "cmd",
        "overlay",
        "enable-exclusive",
        "--user",
        "0",
        "--category",
        name,
      ],
      ["shell", "cmd", "overlay", "list", "--user", "0", name],
    ]),
  ]);
});

test("an inactive System UI overlay still fails provisioning", async () => {
  await assert.rejects(
    applyAndroidDeviceProfile(async (...args) => {
      if (args[0] === "emu") return "fixture-avd";
      if (args[3] !== "list") return "";
      const name = args.at(-1);
      return `[${name === pixelOverlays[0] ? "x" : " "}] ${name}`;
    }, "fixture-avd"),
    /did not activate com\.android\.systemui/u,
  );
});

test("native instrumentation reports the last safe stage, local probe and PID on command failure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "ummka-instrumentation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fixture = await startFixture(dir);
  t.after(() => fixture.close());
  await new Promise<void>((resolve, reject) => {
    get(
      {
        host: "127.0.0.1",
        port: fixture.ports[0],
        ca: fixture.ca,
        path: "/team/chat/one?sensitive=fixture-secret",
      },
      (res) => {
        res.resume();
        res.on("end", resolve);
      },
    ).on("error", reject);
  });
  // execFile includes argv, stderr and all stdout on the rejected Error.
  // The failing process deliberately puts a sentinel in each of these fields.
  const run = () =>
    promisify(execFile)(process.execPath, [
      "-e",
      'console.log("INSTRUMENTATION_STATUS: ummka_stage=sqlite\\nINSTRUMENTATION_STATUS: ummka_stage=transport\\nfixture-secret"); console.error("fixture-secret"); process.kill(process.pid, "SIGTERM");',
      "fixture-secret",
    ]).then(({ stdout }) => stdout);
  let pidReads = 0;
  await assert.rejects(
    checkNativeInstrumentation(
      run,
      async () => {
        pidReads++;
        return "1357\n";
      },
      fixture.lastNativeProbe,
    ),
    {
      message:
        "Android native HTTP check failed (SIGTERM). Stage: transport. Last local probe: 1 https/one. App process: PID 1357.",
    },
  );
  assert.equal(pidReads, 1);
});

test("a successful native run skips diagnostics; a non-passing result reports an absent process", async () => {
  const unused = (): never => {
    throw new Error("unexpected diagnostic read");
  };
  await checkNativeInstrumentation(
    async () =>
      "INSTRUMENTATION_RESULT: result=PASS\r\nINSTRUMENTATION_CODE: -1\r\n",
    unused,
    unused,
  );
  await assert.rejects(
    checkNativeInstrumentation(
      async () =>
        "INSTRUMENTATION_RESULT: result=PASS\nINSTRUMENTATION_CODE: 0\n",
      async () => {
        throw Object.assign(new Error("pidof"), { code: 1, stderr: "" });
      },
      () => "none",
    ),
    {
      message:
        "Android native HTTP check failed (invalid instrumentation result). Stage: not reported. Last local probe: none. App process: absent.",
    },
  );
});
