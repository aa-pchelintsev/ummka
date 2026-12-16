import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import {
  asUmmkaLink,
  coldLink,
  postLinks,
  warmLink,
} from "../webview-check/link-examples.ts";
import { checkWebviewFailure } from "../webview-check/webview-receipt.ts";
import {
  checkDocumentPicker,
  driveAndroidMedia,
} from "./android-document-picker.ts";
import {
  mediaBackTimeout,
  mediaSelectionTimeout,
} from "./android-media-timing.ts";
import { checkAndroidViewerGrant } from "./android-original-viewer.ts";

type Adb = (...args: string[]) => Promise<string>;
export type TimedAdb = Adb & {
  within(timeout: number, ...args: string[]): Promise<string>;
};
export type SendAndroidKey = (
  key: "KEYCODE_TAB" | "KEYCODE_BACK" | "KEYCODE_DPAD_RIGHT" | "KEYCODE_ENTER",
  backOwner?: "Activity",
) => Promise<void>;
export const clipboardPolicySteps = [
  "true",
  "resume",
  "false",
  "malformed",
  "boolean",
  "unset",
] as const;
export type ClipboardPolicyStep = (
  step: (typeof clipboardPolicySteps)[number],
) => Promise<void>;
export type SwipeAndroid = (
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  duration?: number,
) => Promise<void>;
export type PreviewSwipeAndroid = (
  x: number,
  start: number,
  end: number,
) => Promise<void>;
export type RotateAndroid = (
  orientation: "landscape" | "portrait",
) => Promise<void>;
export type TapAndroid = (x: number, y: number) => Promise<void>;
export type AndroidIme = {
  show: (x: number, y: number, mode?: "docked") => Promise<void>;
  back: (presses?: 1 | 2) => Promise<void>;
  docked(): Promise<void>;
  inspect(): Promise<void>;
};
export type AssertAndroidIme = (shown: boolean, phase: string) => Promise<void>;
export type AndroidForeground = (visible: boolean) => Promise<void>;
export type DriveAndroidMedia = (
  media: "gallery" | "camera",
  accept: boolean,
  expiresAt: number,
) => Promise<void>;
export type OnAndroidInputReady = (
  send: SendAndroidKey,
  swipe: SwipeAndroid,
  rotate: RotateAndroid,
  clipboard: ClipboardPolicyStep,
  swipePreview: PreviewSwipeAndroid,
  tap: TapAndroid,
  ime: AndroidIme,
  assertIme: AssertAndroidIme,
  foreground: AndroidForeground,
  driveMedia: DriveAndroidMedia,
) => void;

export async function launchWebview(
  adb: TimedAdb,
  app: string,
  activity: string,
  expected: string,
  onAndroidInputReady?: OnAndroidInputReady,
  webviewProgress?: () => string,
  runningPid?: string,
) {
  let handoffBackStart: number | undefined;
  async function waitForIme(shown: boolean, phase: string) {
    const deadline = Date.now() + 5_000;
    for (;;) {
      // Read the same native state without streaming the entire IME service dump through ADB.
      const input = await adb(
        "shell",
        "set -o pipefail; dumpsys input_method | sed -nE '/^[[:space:]]*mInputShown=(true|false)[[:space:]]*$/p'",
      );
      const state = /\bmInputShown=(true|false)\b/u.exec(input)?.[1];
      if (state === String(shown)) return;
      if (Date.now() >= deadline) {
        const trace = await adb
          .within(
            1500,
            "logcat",
            "-d",
            "-t",
            "32",
            "-v",
            "threadtime",
            "-s",
            "ImeTracker:I",
          )
          .catch(() => "");
        const events = trace
          .split("\n")
          .filter((line) => line.includes("ImeTracker:"))
          .slice(-12);
        assert.fail(
          [
            `Expected the Android IME to be ${shown ? "shown" : "hidden"} ${phase} (mInputShown=${state ?? "missing"})`,
            ...events,
          ].join("\n"),
        );
      }
      await delay(50);
    }
  }
  async function waitForDockedIme() {
    const deadline = Date.now() + 5_000;
    for (;;) {
      const dump = await adb("shell", "dumpsys", "window", "displays");
      const display =
        /mDisplayFrame=Rect\((-?\d+), -?\d+ - (-?\d+), (-?\d+)\)/u.exec(dump);
      const source = dump
        .split("\n")
        .find((line) => /InsetsSource id=\S+ type=ime /u.test(line));
      const frame =
        /frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\].*\bvisible=true\b/u.exec(
          source ?? "",
        );
      if (
        display &&
        frame &&
        frame[1] === display[1] &&
        frame[3] === display[2] &&
        frame[4] === display[3] &&
        Number(frame[4]) > Number(frame[2])
      ) {
        console.log(`Android channel edit docked keyboard: ${source?.trim()}`);
        return;
      }
      assert(
        Date.now() < deadline,
        `Android channel edit needs a docked keyboard: ${source?.trim() ?? "missing IME source"}`,
      );
      await delay(50);
    }
  }
  const keyevent = async (key: Parameters<SendAndroidKey>[0]) => {
    await adb("shell", "input", "keyevent", key);
  };
  function componentName(component: string) {
    const [pkg, name] = component.split("/");
    return name?.startsWith(".") ? `${pkg}/${pkg}${name}` : component;
  }
  async function waitForBackOwner(owner: "IME" | "Activity") {
    const target = componentName(activity);
    const deadline = Date.now() + 5_000;
    for (;;) {
      const dump = await adb("shell", "dumpsys", "activity", "top");
      let selected = false;
      let callback: string | undefined;
      for (const line of dump.split("\n")) {
        const component = /^\s*ACTIVITY\s+(\S+)/u.exec(line)?.[1];
        if (component) selected = componentName(component) === target;
        else if (selected) {
          callback = /^\s*Top Callback:\s*(.+)/u.exec(line)?.[1];
          if (callback) break;
        }
      }
      if (callback && callback !== "null") {
        const current = callback.startsWith("ImeCallback=")
          ? "IME"
          : "Activity";
        if (owner === current) return callback;
      }
      assert(
        Date.now() < deadline,
        `Android Back did not reach ${owner} in ${activity} (Top Callback: ${callback ?? "missing"})`,
      );
    }
  }
  const send: SendAndroidKey = async (key, backOwner) => {
    let callback: string | undefined;
    if (key === "KEYCODE_BACK") {
      await waitForIme(false, "before app navigation");
      if (backOwner) callback = await waitForBackOwner(backOwner);
    }
    await keyevent(key);
    if (callback) console.log(`Android app Back owner: ${callback}`);
  };
  const tap: TapAndroid = async (x, y) => {
    await adb("shell", "input", "tap", String(x), String(y));
  };
  let backgroundPid: string | undefined;
  const foreground: AndroidForeground = async (visible) => {
    const pid = (await adb("shell", "pidof", "-s", app)).trim();
    assert.match(pid, /^\d+$/u);
    if (visible)
      assert.equal(pid, backgroundPid, "Returning changed the Android process");
    const target = visible
      ? ["-n", activity]
      : [
          "-a",
          "android.intent.action.MAIN",
          "-c",
          "android.intent.category.HOME",
        ];
    assert.match(
      await adb("shell", "am", "start", "-W", ...target),
      /Status: ok/u,
    );
    assert.equal((await adb("shell", "pidof", "-s", app)).trim(), pid);
    backgroundPid = visible ? undefined : pid;
  };
  onAndroidInputReady?.(
    send,
    async (x1, y1, x2, y2, duration = 320) => {
      await adb(
        "shell",
        "input",
        "swipe",
        String(x1),
        String(y1),
        String(x2),
        String(y2),
        String(duration),
      );
    },
    async (orientation) => {
      const target = orientation === "landscape" ? "1" : "0";
      const log = () =>
        adb(
          "logcat",
          "-d",
          "-v",
          "brief",
          "-s",
          "WindowManagerShell:V",
          "WindowManager:V",
        );
      const requested = new RegExp(
        `Transition requested \\(#(\\d+)\\):.*displayId = 0,.*endRotation = ${target},`,
        "gu",
      );
      const transition = (state: string) =>
        [...state.matchAll(requested)].at(-1)?.[1];
      const previous = transition(await log());
      await adb("shell", "cmd", "window", "user-rotation", "lock", target);

      // WebView resizes while Android is still transforming touch coordinates.
      // Wait for WindowManager to finish the specific physical rotation.
      const deadline = Date.now() + 5000;
      for (;;) {
        const state = await log();
        const id = transition(state);
        if (
          id &&
          id !== previous &&
          state.includes(`Finish Transition (#${id}):`)
        )
          break;
        assert(
          Date.now() < deadline,
          `Android did not finish rotating to ${orientation}`,
        );
        await delay(50);
      }
    },
    async (step) => {
      if (step === "resume") {
        await foreground(false);
        await foreground(true);
        return;
      }
      assert.match(
        await adb(
          "shell",
          "am",
          "broadcast",
          "-n",
          `${app}/muxx.ummka.ClipboardPolicyCheckReceiver`,
          "--es",
          "value",
          step,
        ),
        /Broadcast completed: result=-1/u,
      );
    },
    async (x, start, end) => {
      const motion = async (action: string, y: number) => {
        await adb(
          "shell",
          "input",
          "motionevent",
          action,
          String(x),
          String(y),
        );
      };
      // input swipe can spend its entire duration delivering DOWN on a slow emulator.
      await motion("DOWN", start);
      for (const step of [1, 2, 3, 4])
        await motion("MOVE", Math.round(start + ((end - start) * step) / 4));
      await motion("UP", end);
    },
    tap,
    {
      async inspect() {
        // Read while the dialog still owns focus. Keep only layout and IME
        // configuration from dumpsys, which otherwise includes editor data.
        const readings: { name: string; args: string[]; lines?: RegExp }[] = [
          {
            name: "app layout",
            args: [
              "am",
              "broadcast",
              "--receiver-foreground",
              "-n",
              `${app}/muxx.ummka.ImeLayoutCheckReceiver`,
            ],
          },
          {
            name: "window display",
            args: ["dumpsys", "window", "displays"],
            lines:
              /mDisplayInfo=|mDisplayFrame=|mRotation=|mCurrentFocus=|mIme(?:Insets|Input|Control|Layering|Source|Showing)|mInputMethodWindow=|InsetsSource.*(?:type=ime|type=IME)|ImeInsetsSourceProvider|m(?:Source|Ime|LastIme|Override)Frame=/u,
          },
          {
            name: "IME window",
            args: ["dumpsys", "window", "windows", "InputMethod"],
            lines:
              /Window #|mAttrs=|mViewVisibility=|mHasSurface=|mFrame=|Frames:|mSurfacePosition=|mRequestedVisibleTypes=/u,
          },
          {
            name: "input method",
            args: ["dumpsys", "input_method"],
            lines:
              /mCur(?:MethodId|Id|TokenDisplayId|FocusedWindowSoftInputMode)=|mInputShown=|mShowRequested=|mShowImeWithHardKeyboard=|mImeWindowVis=|mImeDisplayId=|mIsFullscreenMode=|mIsInputViewShown=|mWindowVisible=|mShowInputRequested=|mExtractViewHidden=/u,
          },
          {
            name: "input devices",
            args: ["dumpsys", "input"],
            lines:
              /KeyboardType:|keyboard\.type|IsExternal:|IsVirtual:|Configuration:/u,
          },
          {
            name: "show IME with physical keyboard",
            args: ["settings", "get", "secure", "show_ime_with_hard_keyboard"],
          },
        ];
        const snapshots = await Promise.allSettled(
          readings.map(({ args }) => adb("shell", ...args)),
        );
        for (const [index, result] of snapshots.entries()) {
          const { name, lines } = readings[index];
          const output =
            result.status === "rejected"
              ? String(result.reason)
              : lines
                ? result.value
                    .split("\n")
                    .filter((line) => lines.test(line))
                    .join("\n")
                : result.value.trim();
          console.log(`Android edit IME ${name}:\n${output}`);
        }
      },
      async show(x, y, mode) {
        await tap(x, y);
        await waitForIme(true, "after tapping the editor field");
        if (mode === "docked") await waitForDockedIme();
      },
      async docked() {
        await waitForIme(true, "after opening the channel editor");
        await waitForDockedIme();
      },
      async back(presses = 1) {
        if (presses === 2) {
          handoffBackStart = Date.now();
          await adb(
            "shell",
            "log",
            "-t",
            "UmmkaDirectoryBack",
            `directory-handoff-back-${handoffBackStart}`,
          );
        }
        await waitForIme(true, "before keyboard Back");
        const firstOwner = await waitForBackOwner("IME");
        await keyevent("KEYCODE_BACK");
        if (presses === 2) {
          const firstBack = Date.now();
          const secondOwner = await waitForBackOwner("Activity");
          const handoffMs = Date.now() - firstBack;
          await keyevent("KEYCODE_BACK");
          console.log(
            `Directory Back owners: ${firstOwner} → ${secondOwner}. Observed the handoff after ${handoffMs} ms and sent the second Back immediately.`,
          );
        } else {
          console.log(`Android keyboard Back owner: ${firstOwner}`);
        }
        await waitForIme(false, "after the keyboard's Back");
      },
    },
    waitForIme,
    foreground,
    (media, accept, expiresAt) =>
      driveAndroidMedia(adb, app, media, accept, expiresAt),
  );
  if (runningPid === undefined) {
    assert.match(
      await adb("shell", "am", "start", "-W", "-n", activity),
      /Status: ok/,
    );
  }
  const pid = (await adb("shell", "pidof", "-s", app)).trim();
  assert.match(pid, /^\d+$/);
  if (runningPid !== undefined)
    assert.equal(pid, runningPid, "the Android viewer source process changed");
  // Node subprocess timeouts take whole milliseconds.
  const elapsedMillis = () => Math.floor(performance.now());
  const launched = elapsedMillis();
  const idleBudget = 65_000;
  const viewerRun = expected === "viewer-started";
  const tracksProgress = viewerRun || expected === "browser-checked";
  // The initial checks, live channel events, remaining signed account checks,
  // and Browser/viewer share a PID. Each phase gets its own absolute deadline.
  const phaseBudget = viewerRun ? 180_000 : 240_000;
  let phaseDeadline = launched + phaseBudget;
  let deadline = launched + idleBudget;
  let browserStarted = false;
  let browserFinished = false;
  const seenStages = new Set<string>();
  let browserStage = "no browser stage reported";
  const progress = () =>
    [
      `after ${elapsedMillis() - launched} ms`,
      browserStage,
      webviewProgress?.(),
    ]
      .filter(Boolean)
      .join("; ");
  let output = "";
  let logSince: string | undefined;
  let diagnostic = "";
  const timedOut = (cause?: unknown) =>
    Error(`Android WebView check timed out ${progress()}.\n${diagnostic}`, {
      cause,
    });
  while (true) {
    const remaining = deadline - elapsedMillis();
    if (remaining <= 0) throw timedOut();
    try {
      output = await adb.within(
        remaining,
        "logcat",
        "-d",
        `--pid=${pid}`,
        "-v",
        "threadtime",
        // Keep the last timestamp inclusive so receipts in the same
        // millisecond are still read. Repeated stage names get no new budget.
        ...(logSince ? ["-t", logSince] : []),
        "-s",
        "RustStdoutStderr:I",
        "AndroidRuntime:E",
      );
    } catch (error) {
      if (
        elapsedMillis() >= deadline &&
        error instanceof Error &&
        "killed" in error &&
        error.killed === true &&
        "signal" in error &&
        error.signal === "SIGKILL"
      )
        throw timedOut(error);
      throw error;
    }
    const lastRecord = Array.from(
      output.matchAll(/^(\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}) +\d+ +\d+ /gmu),
    ).at(-1)?.[1];
    if (output && !diagnostic.endsWith(output))
      diagnostic = `${diagnostic}${output}`.slice(-64_000);
    logSince = lastRecord ?? logSince;
    // Chromium's native fatal log can precede both the Android exception and our result marker.
    assert.doesNotMatch(output, /FATAL EXCEPTION|\[[^\]\r\n]*\bFATAL:/u);
    const now = elapsedMillis();
    const result = /UMMKA_WEBVIEW_CHECK ([\w-]+)/u.exec(output);
    let latest = browserStage;
    for (const marker of output.matchAll(
      /^\d\d-\d\d \d\d:\d\d:\d\d\.\d{3} +\d+ +\d+ I RustStdoutStderr: UMMKA_WEBVIEW_STEP (started|completed) ([a-z-]{1,60})\r?$/gmu,
    )) {
      const [, state, name] = marker;
      latest = `${state} ${name}`;
      // Progress must precede both the deadline and the reported result.
      if (
        !tracksProgress ||
        seenStages.has(latest) ||
        now >= deadline ||
        (viewerRun && result && marker.index > result.index)
      )
        continue;
      seenStages.add(latest);
      if (
        viewerRun &&
        !browserStarted &&
        (latest === "completed own-presence-indicator" ||
          latest === "completed open-channel-events-typing")
      ) {
        phaseDeadline = now + phaseBudget;
        console.log(
          `Android WebView process ${pid}: ${latest}, next signed phase begins after ${now - launched} ms.`,
        );
      }
      if (viewerRun && latest === "completed recipient-window") {
        browserStarted = true;
        phaseDeadline = now + phaseBudget;
        console.log(
          `Android WebView process ${pid}: signed checks completed, Browser/viewer begins after ${now - launched} ms.`,
        );
      }
      if (viewerRun && latest === "completed seed-offline-registry")
        browserFinished = browserStarted;
      const picker =
        state === "started" &&
        /^android-(?:gallery|camera)-(back|selection)$/u.exec(name);
      // The WebView is in the background while Android handles the picker.
      // Credit each distinct operation once and allow it to report its timeout.
      const pickerBudget =
        picker &&
        (picker[1] === "back" ? mediaBackTimeout : mediaSelectionTimeout);
      if (pickerBudget) phaseDeadline += pickerBudget;
      const stageBudget = pickerBudget ? pickerBudget + 5_000 : idleBudget;
      deadline = Math.min(phaseDeadline, now + stageBudget);
    }
    if (latest !== browserStage) {
      browserStage = latest;
      console.log(`Android WebView process ${pid}: ${progress()}.`);
    }
    if (result && (result[1] !== expected || now < deadline)) {
      const diagnosticBudget = deadline - now;
      if (
        result[1] !== expected &&
        diagnosticBudget > 0 &&
        handoffBackStart !== undefined &&
        webviewProgress?.().includes("directory-handoff-back")
      ) {
        const marker = `directory-handoff-back-${handoffBackStart}`;
        const [ime, input] = await Promise.allSettled([
          adb.within(
            diagnosticBudget,
            "logcat",
            "-d",
            "-v",
            "threadtime",
            "-s",
            "UmmkaDirectoryBack:I",
            "ImeTracker:I",
            "InputMethodService:E",
          ),
          adb.within(diagnosticBudget, "shell", "dumpsys", "input"),
        ]);
        if (ime.status === "fulfilled") {
          const lines = ime.value.split("\n");
          const start = lines.findIndex((line) => line.includes(marker));
          if (start >= 0) {
            const records = lines
              .slice(start + 1)
              .filter((line) =>
                /ImeTracker:|Back callback invoked on a hidden IME/u.test(line),
              );
            console.log([lines[start], ...records.slice(0, 23)].join("\n"));
          }
        }
        if (input.status === "fulfilled") {
          const elapsed = Date.now() - handoffBackStart;
          const backKeys = input.value.split("\n").filter((line) => {
            const match =
              /\b(?:KeyEvent|KeyEntry)\b.*\b(?:KEYCODE_BACK|keyCode=(?:4|BACK\(4\)))(?=[,\s]|$).*\bage=(\d+)ms/u.exec(
                line,
              );
            return match && Number(match[1]) <= elapsed;
          });
          if (backKeys.length) console.log(backKeys.slice(-4).join("\n"));
        }
      }
      if (result[1] === "FAIL") {
        checkWebviewFailure(
          output,
          `Android WebView check failed while waiting for ${expected} ${progress()}.`,
        );
      }
      assert.equal(result[1], expected, `${progress()}\n${output}`);
      assert(
        !viewerRun || browserFinished,
        `Android viewer started before the signed and browser checks completed; ${progress()}.\n${output}`,
      );
      console.log(`Android WebView process ${pid} verified ${expected}.`);
      return pid;
    }
    if (now >= deadline) throw timedOut();
    await delay(Math.min(500, deadline - now));
  }
}

async function stop(adb: Adb, app: string) {
  await adb("shell", "am", "force-stop", app);
  await waitForStop(adb, app);
}
async function waitForStop(adb: Adb, app: string) {
  const deadline = Date.now() + 8_000;
  while (
    (await adb("shell", "ps", "-A", "-o", "NAME")).split(/\s+/u).includes(app)
  ) {
    assert(Date.now() < deadline, "the fixture process did not stop");
    await delay(100);
  }
}

async function isOffline(adb: Adb) {
  return /^\s*Active default network: none\s*$/mu.test(
    await adb("shell", "dumpsys", "connectivity"),
  );
}

async function openSystemLink(
  adb: Adb,
  app: string,
  activity: string,
  href: string,
  id: number,
  requireShown = false,
) {
  // Custom links must resolve through the manifest even when scoped to the fixture package.
  const receiver = href.startsWith("ummka:")
    ? ["-p", app, "-c", "android.intent.category.BROWSABLE"]
    : ["-n", activity];
  const result = await adb(
    "shell",
    "am",
    "start",
    "-W",
    ...receiver,
    "-a",
    "android.intent.action.VIEW",
    "-d",
    href,
  );
  assert.match(result, /Status: ok/u);
  const pid = (await adb("shell", "pidof", "-s", app)).trim();
  assert.match(pid, /^\d+$/u);
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const output = await adb(
      "logcat",
      "-d",
      `--pid=${pid}`,
      "-s",
      "RustStdoutStderr:I",
      "AndroidRuntime:E",
    );
    checkWebviewFailure(
      output,
      `Waiting for Android ACTION_VIEW acknowledgement ${id}.`,
    );
    assert.doesNotMatch(output, /FATAL EXCEPTION/u);
    if (
      (!requireShown ||
        output.includes("UMMKA_WEBVIEW_CHECK system-posts-shown")) &&
      output
        .split(/\r?\n/u)
        .some((line) => line.endsWith(`UMMKA_LINK_ACK ${id} ${pid}`))
    )
      return pid;
    await delay(100);
  }
  throw Error(`Android ACTION_VIEW link ${id} was not acknowledged`);
}

export function assertExternalPostLinks(log: string, pid: string) {
  const receipts = Array.from(
    log.matchAll(/UMMKA_EXTERNAL_LINK (web|mail|phone) pid=(\d+)\r?$/gmu),
    ([, kind, owner]) => ({ kind, owner }),
  );
  for (const kind of ["web", "mail", "phone"]) {
    assert.deepEqual(
      receipts.filter((receipt) => receipt.kind === kind),
      [{ kind, owner: pid }],
      `Android must deliver exactly one external ${kind} link from fixture process ${pid}`,
    );
  }
}

export async function checkWebviewProcesses(
  adb: TimedAdb,
  app: string,
  component: string,
  onAndroidInputReady: OnAndroidInputReady,
  dataPort: number,
  webviewProgress: () => string,
  readGuestLog: () => Promise<string>,
) {
  const activity = `${component}MainActivity`;
  await adb(
    "shell",
    "cmd",
    "role",
    "add-role-holder",
    "--user",
    "0",
    "android.app.role.BROWSER",
    app,
  );
  // Only the disposable API 36 emulator. Keep the system dialer out of the chooser.
  await adb("shell", "pm", "disable-user", "--user", "0", "com.android.dialer");
  // These synthetic addresses may only reach the test activity or have no receiver.
  const resolve = (href: string) =>
    adb(
      "shell",
      "cmd",
      "package",
      "resolve-activity",
      "--brief",
      "-a",
      "android.intent.action.VIEW",
      "-d",
      href,
    );
  for (const href of [
    "https://external.ummka.invalid",
    "mailto:probe@ummka.invalid",
    "tel:+15550101001",
  ])
    assert(
      (await resolve(href)).trim().endsWith(`${component}BrowserCheckActivity`),
      "Fixture is not the selected external link handler",
    );
  assert.match(
    await resolve("mailto:unhandled@ummka.invalid"),
    /No activity found/u,
  );
  // Instrumentation may outlast the screen timeout on the disposable emulator.
  await adb("shell", "svc", "power", "stayon", "true");
  await adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  await adb("shell", "wm", "dismiss-keyguard");
  const first = await launchWebview(
    adb,
    app,
    activity,
    "viewer-started",
    onAndroidInputReady,
    webviewProgress,
  );
  const afterViewer = await checkAndroidViewerGrant(adb, app, activity, first);
  // The last viewer tap launches Browser in the same task. Starting MainActivity
  // again would clear its sign-in and browser Activities.
  const seeded = await launchWebview(
    adb,
    app,
    activity,
    "browser-checked",
    onAndroidInputReady,
    webviewProgress,
    afterViewer,
  );
  assert.notEqual(first, seeded);
  await checkDocumentPicker(adb, component, seeded);
  // The first browser receipt can precede the document picker by several
  // minutes. The emulator's live log capture survives logcat buffer rotation.
  assertExternalPostLinks(await readGuestLog(), first);
  // Instrumentation starts and ends a fresh fixture process even while its test CA is owned by the device admin.
  const restart = await adb(
    "shell",
    "am",
    "instrument",
    "-w",
    "-r",
    "-e",
    "checkpoint",
    "permalink",
    component + "HttpCheckInstrumentation",
  );
  assert.match(restart, /^INSTRUMENTATION_RESULT: checkpoint=permalink\r?$/mu);
  await waitForStop(adb, app);
  const posts = postLinks(dataPort);
  const systemPid = await openSystemLink(adb, app, activity, posts.group, 1);
  assert.notEqual(systemPid, seeded);
  const following = [
    posts.direct,
    posts.channel,
    posts.cold,
    posts.channel,
    posts.warmNamedReply,
    posts.classic,
    posts.request,
    posts.denied,
  ];
  for (const [index, href] of following.entries())
    assert.equal(
      await openSystemLink(
        adb,
        app,
        activity,
        href,
        index + 2,
        href === posts.denied,
      ),
      systemPid,
    );
  console.log(
    `Android opened the group at cold launch and a personal conversation in process ${systemPid}. Nine deliveries were acknowledged, including submitting and withdrawing a private access request.`,
  );
  // Android protects the device owner from force-stop. TLS checks have finished
  // using its test CA, so release ownership before testing process restarts.
  assert.match(
    await adb(
      "shell",
      "dpm",
      "remove-active-admin",
      `${component}HttpCheckAdmin`,
    ),
    /Success/,
  );
  await stop(adb, app);
  await adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
  await adb("shell", "svc", "wifi", "disable");
  const deadline = Date.now() + 20_000;
  while (!(await isOffline(adb))) {
    assert(Date.now() < deadline, "the emulator still has a default network");
    await delay(250);
  }
  const removed = await launchWebview(adb, app, activity, "registry-removed");
  await stop(adb, app);
  const confirmed = await launchWebview(
    adb,
    app,
    activity,
    "registry-confirmed",
  );
  assert.equal(new Set([seeded, removed, confirmed]).size, 3);
  await stop(adb, app);
  const linkProcess = await openSystemLink(
    adb,
    app,
    activity,
    asUmmkaLink(coldLink),
    1,
  );
  assert.notEqual(linkProcess, confirmed);
  assert.equal(
    await openSystemLink(adb, app, activity, asUmmkaLink(warmLink), 2),
    linkProcess,
  );
  console.log(
    "The manifest resolved both ummka:// links to one offline Android WebView process.",
  );
  await stop(adb, app);
  const browserLink =
    "https://external.ummka.invalid/team/channels/town-square";
  let browserLinkPid: string | undefined;
  for (const [part, suffix] of [
    ["query", "?action=open_invitation_modal"],
    ["fragment", "#anchor"],
  ]) {
    const result = await adb(
      "shell",
      "am",
      "start",
      "-W",
      "-n",
      activity,
      "-a",
      "android.intent.action.VIEW",
      "-d",
      `${browserLink}${suffix}`,
    );
    assert.match(result, /Status: ok/u);
    const pid = (await adb("shell", "pidof", "-s", app)).trim();
    assert.match(pid, /^\d+$/u);
    browserLinkPid ??= pid;
    assert.equal(pid, browserLinkPid);
    const deadline = Date.now() + 10_000;
    while (true) {
      const log = await adb(
        "logcat",
        "-d",
        `--pid=${pid}`,
        "-s",
        "UmmkaPostLink:I",
      );
      if (log.includes(`UMMKA_EXTERNAL_LINK incoming ${part} pid=${pid}`))
        break;
      assert(
        Date.now() < deadline,
        `The browser did not receive the HTTPS link with a ${part}`,
      );
      await delay(100);
    }
  }
  console.log(
    "Incoming Android HTTPS links with a query or fragment reached the browser unchanged.",
  );
  assert(
    await isOffline(adb),
    "network isolation ended before reading the registry",
  );
}
