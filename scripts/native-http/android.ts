import assert from "node:assert/strict";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

import {
  checkNativeInstrumentation,
  NativeInstrumentationError,
} from "./android-instrumentation.ts";
import { viewerAutomationComponent } from "./android-original-viewer.ts";
import { checkAndroidPdfService } from "./android-pdf.ts";
import {
  checkWebviewProcesses,
  type OnAndroidInputReady,
  type TimedAdb,
} from "./android-webview.ts";

const exec = promisify(execFile);
const app = "muxx.ummka";
const deviceProfile = "pixel_6";

export function createAdb(executable: string, device: string): TimedAdb {
  const run = async (
    args: string[],
    timeout: number,
    killSignal: NodeJS.Signals = "SIGTERM",
  ) =>
    (
      await exec(executable, ["-s", device, ...args], {
        timeout,
        maxBuffer: 2 << 20,
        killSignal,
      })
    ).stdout;
  return Object.assign(
    (...args: string[]) =>
      run(
        args,
        args[0] === "wait-for-device" ||
          args.at(-1) === viewerAutomationComponent
          ? 180_000
          : 90_000,
      ),
    {
      within: (timeout: number, ...args: string[]) =>
        run(args, timeout, "SIGKILL"),
    },
  );
}

export async function waitForAndroidBoot(
  adb: (...args: string[]) => Promise<string>,
  emulator: { exitCode: number | null },
  readPolicyLog: () => Promise<string>,
) {
  const policyDeadline = Date.now() + 180_000;
  await adb("wait-for-device");
  while (
    !(await readPolicyLog()).includes(
      "Finished calculating hasIncompatibleAccountsTask",
    )
  ) {
    assert(
      Date.now() < policyDeadline && emulator.exitCode === null,
      "Android device policy did not report account readiness",
    );
    await delay(500);
  }

  const deadline = Date.now() + 90_000;
  while ((await adb("shell", "getprop", "sys.boot_completed")).trim() !== "1") {
    assert(
      Date.now() < deadline && emulator.exitCode === null,
      "emulator did not complete boot",
    );
    await delay(500);
  }
}

export function assertAndroidDeviceProfile(config: string) {
  const name = /^hw\.device\.name\s*=\s*(\S+)\s*$/mu.exec(config)?.[1];
  assert.equal(name, deviceProfile, "The AVD has a different hardware profile");
}

export async function applyAndroidDeviceProfile(
  adb: (...args: string[]) => Promise<string>,
  avdName: string,
) {
  assert.equal(
    (await adb("emu", "avd", "name")).split(/\r?\n/u)[0],
    avdName,
    "ADB connected to a different AVD",
  );
  // Apply the emulator skin's two categories after the guest is ready.
  for (const target of ["internal", "systemui"]) {
    const overlay = `com.android.${target}.emulation.${deviceProfile}`;
    await adb(
      "shell",
      "cmd",
      "overlay",
      "enable-exclusive",
      "--user",
      "0",
      "--category",
      overlay,
    );
    const state = (
      await adb("shell", "cmd", "overlay", "list", "--user", "0", overlay)
    ).trim();
    assert.equal(
      state,
      `[x] ${overlay}`,
      `Android hardware profile did not activate ${overlay}`,
    );
  }
}

export async function checkAndroid(
  dir: string,
  ports: number[],
  webviewPorts: number[],
  ca: Buffer,
  config: string,
  onAndroidInputReady: OnAndroidInputReady,
  lastNativeProbe: () => string,
  webviewProgress: () => string,
) {
  const sdk = process.env.ANDROID_HOME;
  assert(sdk, "ANDROID_HOME is required");
  assert(
    process.arch === "arm64" || process.arch === "x64",
    "an ARM64 or x86_64 emulator host is required",
  );
  const arm = process.arch === "arm64";
  const abi = arm ? "arm64-v8a" : "x86_64";
  const ndk = process.env.NDK_HOME;
  assert(ndk, "NDK_HOME is required");
  assert(
    process.platform === "darwin" || process.platform === "linux",
    "run the emulator check on macOS or Linux",
  );
  const target = arm ? "aarch64-linux-android" : "x86_64-linux-android";
  const llvm = join(
    ndk,
    "toolchains/llvm/prebuilt",
    process.platform === "darwin" ? "darwin-x86_64" : "linux-x86_64",
    "bin",
  );
  const cargoTarget = target.replaceAll("-", "_");
  execFileSync(
    "cargo",
    [
      "clippy",
      "--locked",
      "--lib",
      "--target",
      target,
      "--features",
      "native-http-check,webview-check",
      "--",
      "-D",
      "warnings",
    ],
    {
      cwd: "src-tauri",
      stdio: "inherit",
      env: {
        ...process.env,
        [`CC_${cargoTarget}`]: join(llvm, `${target}24-clang`),
        [`AR_${cargoTarget}`]: join(llvm, "llvm-ar"),
        [`CARGO_TARGET_${cargoTarget.toUpperCase()}_LINKER`]: join(
          llvm,
          `${target}24-clang`,
        ),
      },
    },
  );
  execFileSync(
    "npm",
    [
      "run",
      "tauri",
      "--",
      "android",
      "build",
      "--ci",
      "--apk",
      "--target",
      arm ? "aarch64" : "x86_64",
      "--config",
      config,
      "--features",
      "native-http-check,webview-check",
      "--",
      "--locked",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        ORG_GRADLE_PROJECT_ummkaNativeHttpCheck: "true",
      },
    },
  );
  const gradle = "src-tauri/gen/android";
  execFileSync(
    join(process.cwd(), gradle, "gradlew"),
    [
      ":viewer-check:lintDebug",
      ":viewer-check:assembleDebug",
      "-PummkaNativeHttpCheck=true",
      "--max-workers=2",
    ],
    { cwd: gradle, stdio: "inherit" },
  );
  const viewerApk = join(
    gradle,
    "viewer-check/build/outputs/apk/debug/viewer-check-debug.apk",
  );
  const apk =
    "src-tauri/gen/android/app/build/native-http-check/outputs/apk/universal/release/app-universal-release.apk";
  const activitySource =
    "src-tauri/gen/android/app/src/main/java/muxx/ummka/MainActivity.kt";
  for (const file of [apk, activitySource]) {
    const sha = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
    console.log(`Android HTTP check SHA-256 ${sha} ${file}`);
  }
  for (const sdkPackage of [
    "emulator",
    `system-images/android-36/default/${abi}`,
  ]) {
    const info = await readFile(
      join(sdk, sdkPackage, "source.properties"),
      "utf8",
    );
    const revision = /^Pkg\.Revision\s*=\s*(.+)$/mu.exec(info)?.[1]?.trim();
    console.log(`Android HTTP check SDK ${sdkPackage} revision=${revision}`);
  }
  execFileSync("sh", ["scripts/check-pdfium-apk.sh", apk, abi], {
    stdio: "inherit",
  });
  const env = { ...process.env, ANDROID_AVD_HOME: join(dir, "avd") };
  await mkdir(env.ANDROID_AVD_HOME);
  const name = `ummka_http_${process.pid}`;
  execFileSync(
    join(sdk, "cmdline-tools/latest/bin/avdmanager"),
    [
      "create",
      "avd",
      "-n",
      name,
      "-k",
      `system-images;android-36;default;${abi}`,
      "-d",
      deviceProfile,
    ],
    { input: "no\n", env },
  );

  assertAndroidDeviceProfile(
    await readFile(
      join(env.ANDROID_AVD_HOME, `${name}.avd`, "config.ini"),
      "utf8",
    ),
  );

  const control = createServer();
  control.listen(0, "127.0.0.1");
  await once(control, "listening");
  const address = control.address();
  assert(address && typeof address !== "string");
  // Capture boot readiness and guest diagnostics independently of the ADB transport.
  const guestLog = join(dir, "guest-services.log");
  await writeFile(guestLog, "", { flag: "wx" });
  const log = join(dir, "emulator.log");
  const fd = openSync(log, "w");
  const emulator = spawn(
    join(sdk, "emulator/emulator"),
    [
      "-avd",
      name,
      "-no-window",
      "-no-snapshot",
      "-no-audio",
      "-gpu",
      "swiftshader",
      "-camera-back",
      "emulated",
      "-camera-front",
      "none",
      "-show-kernel",
      "-logcat",
      "*:s DevicePolicyManager:i adbd:i init:i lmkd:i libc:f Watchdog:e UmmkaPostLink:i",
      "-logcat-output",
      guestLog,
      "-report-console",
      `tcp:${address.port},max=30`,
    ],
    { env, stdio: ["ignore", fd, fd] },
  );
  closeSync(fd);
  const stopOnExit = () => emulator.kill("SIGKILL");
  const stopOnSignal = (signal: NodeJS.Signals) => {
    stopOnExit();
    // The once listener has been removed. Preserve the caller's signal status.
    process.kill(process.pid, signal);
  };
  process.once("exit", stopOnExit);
  process.once("SIGINT", stopOnSignal);
  process.once("SIGTERM", stopOnSignal);
  let device: TimedAdb | undefined;
  const ended = new Promise<void>((resolve) =>
    emulator.once("close", () => resolve()),
  );
  try {
    await once(emulator, "spawn");
    const [socket] = await once(control, "connection", {
      signal: AbortSignal.timeout(45_000),
    });
    let reported = "";
    for await (const part of socket) reported += part;
    assert.match(reported, /^\d{4,5}$/);
    const adb = createAdb(
      join(sdk, "platform-tools/adb"),
      `emulator-${reported}`,
    );
    device = adb;
    await waitForAndroidBoot(adb, emulator, () => readFile(guestLog, "utf8"));
    await applyAndroidDeviceProfile(adb, name);
    console.log(
      "Android HTTP check build fingerprint:",
      (await adb("shell", "getprop", "ro.build.fingerprint")).trim(),
    );
    const settings = ["shell", "settings", "--user", "0"];
    // SystemUI's first-use immersive prompt can take focus from the app.
    const immersive = ["secure", "immersive_mode_confirmations"];
    await adb(...settings, "put", ...immersive, "confirmed");
    assert.equal(
      (await adb(...settings, "get", ...immersive)).trim(),
      "confirmed",
      "The disposable emulator must have acknowledged the immersive tutorial",
    );
    // Keep hardware key injection and explicitly enable the software keyboard
    // in this disposable AVD. A visible IME window can otherwise contain no keys.
    const imeSetting = ["secure", "show_ime_with_hard_keyboard"];
    await adb(...settings, "put", ...imeSetting, "1");
    assert.equal(
      (await adb(...settings, "get", ...imeSetting)).trim(),
      "1",
      "The Android test emulator must show software keys with hardware input",
    );
    await adb("shell", "wm", "dismiss-keyguard");
    for (const port of [...ports, ...webviewPorts])
      await adb("reverse", `tcp:${port}`, `tcp:${port}`);
    assert.match(await adb("install", "-t", apk), /Success/);
    assert.match(await adb("install", "-t", viewerApk), /Success/);
    const component = `${app}.httpcheck/${app}.`;
    assert.match(
      await adb(
        "shell",
        "dpm",
        "set-device-owner",
        `${component}HttpCheckAdmin`,
      ),
      /Success/,
    );
    await checkAndroidPdfService(adb, component);
    const vaultProcesses = new Set<string>();
    for (const phase of ["seed", "reject", "remove", "confirm"]) {
      const result = await adb(
        "shell",
        "am",
        "instrument",
        "-w",
        "-r",
        "-e",
        "vault",
        phase,
        `${component}HttpCheckInstrumentation`,
      );
      const verified = /^INSTRUMENTATION_RESULT: phase=(\w+) (\d+)\r?$/m.exec(
        result,
      );
      assert(verified && verified[1] === phase, result);
      assert.match(result, /^INSTRUMENTATION_CODE: -1\r?$/m);
      vaultProcesses.add(verified[2]);
      console.log(
        `Android credential process ${verified[2]} verified ${phase}.`,
      );
    }
    assert.equal(vaultProcesses.size, 4);
    await adb(
      "shell",
      "pm",
      "grant",
      `${app}.httpcheck`,
      "android.permission.POST_NOTIFICATIONS",
    );
    await checkNativeInstrumentation(
      () =>
        adb(
          "shell",
          "am",
          "instrument",
          "-w",
          "-r",
          "-e",
          "ca",
          ca.toString("base64"),
          "-e",
          "ports",
          ports.join(","),
          "-e",
          "accountPort",
          String(webviewPorts[0]),
          `${component}HttpCheckInstrumentation`,
        ),
      async () =>
        (
          await exec(
            join(sdk, "platform-tools/adb"),
            [
              "-s",
              `emulator-${reported}`,
              "shell",
              "pidof",
              `${app}.httpcheck`,
            ],
            { timeout: 2000 },
          )
        ).stdout,
      lastNativeProbe,
    );
    await checkWebviewProcesses(
      adb,
      `${app}.httpcheck`,
      component,
      onAndroidInputReady,
      webviewPorts[0],
      webviewProgress,
      () => readFile(guestLog, "utf8"),
    );

    // A fresh instrumentation process must load PDFium with neither a fixture
    // port nor a default network. Android can keep Wi-Fi on in airplane mode.
    await adb("reverse", "--remove-all");
    await adb("shell", "svc", "wifi", "disable");
    await adb("shell", "cmd", "connectivity", "airplane-mode", "enable");
    const offlineDeadline = Date.now() + 15_000;
    for (;;) {
      const state = await adb("shell", "dumpsys", "connectivity");
      const network = /^Active default network: (.+)\r?$/mu
        .exec(state)?.[1]
        ?.trim();
      if (network === "none") break;
      assert(
        Date.now() < offlineDeadline,
        `The disposable emulator kept a default network: ${network ?? "unknown"}`,
      );
      await delay(250);
    }
    const offlinePdfium = await adb(
      "shell",
      "am",
      "instrument",
      "-w",
      "-r",
      "-e",
      "checkpoint",
      "pdfium-offline",
      `${component}HttpCheckInstrumentation`,
    );
    assert.match(
      offlinePdfium,
      /^INSTRUMENTATION_RESULT: pdfium=loaded-offline\r?$/m,
    );
    assert.match(
      offlinePdfium,
      /^INSTRUMENTATION_RESULT: webp=frames-offline\r?$/m,
    );
    assert.match(offlinePdfium, /^INSTRUMENTATION_CODE: -1\r?$/m);
    console.log(
      `The installed ${abi} APK loaded PDFium and read oriented WebP frames with no active network.`,
    );
  } catch (error) {
    if (!(error instanceof NativeInstrumentationError)) {
      // Capture transport and host process state before finally stops the emulator.
      const transport = device
        ? await device.within(1500, "get-state").then(
            (state) => state.trim(),
            (reason: unknown) => String(reason),
          )
        : "console port not registered";
      if (device && transport !== "device") {
        // ADB can disconnect before the host receives the emulator's exit event.
        await Promise.race([ended, delay(2000)]);
      }
      console.error("Android emulator before teardown:", {
        pid: emulator.pid,
        exitCode: emulator.exitCode,
        signal: emulator.signalCode,
        transport,
      });
      const emulatorLog = await readFile(log, "utf8");
      if (device && transport !== "device") {
        const kernel = emulatorLog
          .split(/\r?\n/u)
          .filter((line) => /\[\s*\d+\.\d+\]/u.test(line));
        console.error(
          "Guest kernel before ADB disconnect:",
          kernel.slice(-40).join("\n").slice(-6000),
        );
        console.error(
          "Guest services before ADB disconnect:",
          (await readFile(guestLog, "utf8")).slice(-6000),
        );
      }
      console.error(emulatorLog.slice(-1500));
    }
    throw error;
  } finally {
    control.close();
    if (emulator.exitCode === null) emulator.kill();
    const kill = setTimeout(() => emulator.kill("SIGKILL"), 8000);
    try {
      await ended;
    } finally {
      clearTimeout(kill);
      process.off("exit", stopOnExit);
      process.off("SIGINT", stopOnSignal);
      process.off("SIGTERM", stopOnSignal);
    }
  }
}
