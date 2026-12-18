import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { buildWebviewFixture } from "../webview-check/build.ts";
import { checkMacWebview } from "../webview-check/macos.ts";
import { checkAndroid } from "./android.ts";
import { macExternalLinkReceiver } from "./external-link.ts";
import { startFixture } from "./fixture.ts";

const platform = process.argv[2];
assert(
  platform === "macos" || platform === "android",
  "expected macos or android",
);
const workspaceBackOnly = process.argv[3] === "workspace-back";
const inboxOnly = process.argv[3] === "thread-inbox";
const desktopBackgroundOnly = process.argv[3] === "desktop-background";
const fullSuite = !workspaceBackOnly && !inboxOnly && !desktopBackgroundOnly;
assert(
  process.argv.length === 3 ||
    (process.argv.length === 4 && platform === "macos" && !fullSuite),
  "expected optionally 'workspace-back', 'thread-inbox' or 'desktop-background' for macOS",
);
const dir = await mkdtemp(join(tmpdir(), "ummka-http-"));
const external =
  platform === "macos" && fullSuite ? await macExternalLinkReceiver() : null;
try {
  const fixture = await startFixture(dir, external?.receipt);
  try {
    const fixtureConfig = await buildWebviewFixture(
      dir,
      fixture.webviewPorts,
      platform,
      external?.href,
      workspaceBackOnly,
    );
    // Focused Mac checks run in the developer session. Their disposable bundle
    // must not register the installed application's URL scheme.
    const config =
      platform === "macos" && !fullSuite
        ? JSON.stringify({
            ...JSON.parse(fixtureConfig),
            bundle: { macOS: { infoPlist: null } },
          })
        : fixtureConfig;
    if (platform === "android")
      await checkAndroid(
        dir,
        fixture.ports,
        fixture.webviewPorts,
        fixture.ca,
        config,
        fixture.onAndroidInputReady,
        fixture.lastNativeProbe,
        fixture.webviewProgress,
      );
    else {
      if (fullSuite) {
        const result = await promisify(execFile)(
          "cargo",
          [
            "test",
            "--locked",
            "--features",
            "native-http-check",
            "--lib",
            "native_http::checks::wire",
            "--",
            "--exact",
            "--ignored",
            "--nocapture",
          ],
          {
            cwd: "src-tauri",
            timeout: 300_000,
            env: {
              ...process.env,
              UMMKA_HTTP_PORTS: fixture.ports.join(","),
              UMMKA_HTTP_TEST_CA: join(dir, "trusted.pem"),
            },
          },
        );
        assert.match(result.stdout, /1 passed/);
      }
      try {
        await checkMacWebview(
          fixture.webviewPorts,
          dir,
          config,
          {
            registerKey: fixture.onMacInputReady,
            registerFullscreenPointer: fixture.onMacFullscreenPointerReady,
            progress: fixture.webviewProgress,
          },
          {
            workspaceBackOnly,
            inboxOnly,
            desktopBackgroundOnly,
            externalHandoff: external !== null,
          },
        );
      } catch (error) {
        console.error("macOS WebView fixture:", fixture.webviewProgress());
        throw error;
      }
    }
    if (fullSuite) {
      external?.verify();
      fixture.verify(platform === "android");
      console.log(
        `Generated Mattermost requests verified in the ${platform} WebView: installation profile, users, team channels, channel history and JSON profile batches, HTTP states, TLS and abort.`,
      );
      console.log(
        `Native HTTP verified on ${platform}: installation scope, TLS, connection reuse, HTTP/2 streams, redirects, cookies, cancellation and disconnects.`,
      );
    }
  } finally {
    fixture.close();
  }
} finally {
  external?.close();
  await rm(dir, { recursive: true, force: true });
}
