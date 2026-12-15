import "../../src/appearance/window.ts";
import { invoke } from "@tauri-apps/api/core";
import { configure } from "@testing-library/dom";
import { openExternalPostLink } from "../../src/mattermost/external-post-link.ts";
import {
  forgetLocalAccount,
  getCurrentAccountId,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { findStandardEmoji } from "../../src/mattermost/standard-emoji.ts";
import { checkAccountHistory } from "./account-history.tsx";
import { resumeAndroidOriginalViewer } from "./android-original-viewer.ts";
import { checkAppearance, checkDesktopZoom } from "./appearance.ts";
import { checkAttachmentWidth } from "./attachment-width.tsx";
import { checkBrowserAction } from "./browser-action.ts";
import { checkCardImageFrames } from "./card-image-frames.ts";
import { checkChannelTimeline } from "./channel-timeline.tsx";
import { checkChannelsFrame } from "./channels-frame.tsx";
import { checkClipboardPolicy } from "./clipboard-policy.ts";
import { checkDesktopFileExport } from "./desktop-file-export.ts";
import { checkDestinationConsent } from "./destination-consent.tsx";
import { checkEntryWindow } from "./entry-window.tsx";
import { beginExchanges, finishExchangesAfterReload } from "./exchanges.ts";
import { androidFixtureStep, fixtureStep } from "./fixture-step.ts";
import { checkDesktopFormattingPreferences } from "./formatting-preferences.tsx";
import {
  checkDesktopFormatting,
  checkGeneratedRequests,
  controlObservation,
} from "./generated.ts";
import { checkNotificationSoundAssets } from "./notification-sounds.ts";
import { checkOpenChannelEvents } from "./open-channel-events.tsx";
import { checkPaletteSurfaces } from "./palette.ts";
import { checkPublishedCardImages } from "./published-card-images.tsx";
import { checkRecipientWindow } from "./recipient-window.tsx";
import {
  checkSystemPostWindowRestore,
  resumeRegistryCheck,
  seedRegistry,
} from "./registry.ts";
import { checkColdReminderReceiptHistory } from "./reminder-receipts.ts";
import { checkTeamInviteLinkLayouts } from "./team-invite-link.tsx";
import { checkTeamSettingsSections } from "./team-settings.tsx";
import { checkThreadInboxWindow } from "./thread-inbox-window.tsx";
import { withVisibleTestWindow } from "./visible-window.ts";

const fetch = window.fetch.bind(window);
let direct = 0;
let blocked = 0;
let androidBinary = 0;
window.fetch = async (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.startsWith("https://127.0.0.1:"))
    throw Error("unexpected-webview-network");
  const androidChannel = url.startsWith("http://ipc.localhost/");
  if (!androidChannel && !url.startsWith("ipc://localhost/"))
    return fetch(input, init);
  try {
    const response = await fetch(input, init);
    if (androidChannel) androidBinary++;
    else direct++;
    return response;
  } catch (error) {
    blocked++;
    throw error;
  }
};

function checkRoute(expected: number) {
  // Ordinary Android commands use Tauri's native postMessage bridge.
  const onAndroid = navigator.userAgent.includes("Android");
  if (blocked !== 0 || direct !== (onAndroid ? 0 : expected)) {
    throw Error("ipc-route");
  }
}

// WebKit reads autocorrect from the editor or its form, including for controls
// React mounts after startup. Configure the focused test field before typing.
document.addEventListener(
  "focus",
  (event) => {
    if (
      event.target instanceof HTMLInputElement ||
      event.target instanceof HTMLTextAreaElement
    )
      event.target.setAttribute("autocorrect", "off");
  },
  true,
);

// A native UI transition can cross IPC, SQLite and a cold WebView chunk.
// Keep the DOM assertion pending until the transition actually appears.
configure({ asyncUtilTimeout: 10_000 });

async function expectClosed(close: () => Promise<void>) {
  try {
    await close();
  } catch (error) {
    if (error === "unknown_connection") return;
    throw Error("unexpected-close-error");
  }
  throw Error("handle-still-open");
}

async function checkResources() {
  // WKWebView can execute the entry module before the bundled stylesheet has loaded.
  if (document.readyState !== "complete") {
    await new Promise<void>((resolve) =>
      window.addEventListener("load", () => resolve(), { once: true }),
    );
  }
  const ports = String(import.meta.env.VITE_UMMKA_CHECK_PORTS).split(",");
  const parameters = new URLSearchParams(location.search);
  const desktopExport = parameters.get("file-export");
  if (desktopExport) {
    await checkDesktopFileExport(desktopExport);
    location.replace("/ipc-result.html?file-export");
    return;
  }
  const scenario = parameters.get("fixture");
  if (scenario === "formatting-320" || scenario === "formatting-820") {
    await checkDesktopFormatting(
      scenario === "formatting-320" ? 320 : 820,
      ports[1],
    );
    location.replace(`/ipc-result.html?${scenario}`);
    return;
  }
  if (
    scenario === "formatting-preferences" ||
    scenario === "formatting-preferences-cold"
  ) {
    await checkDesktopFormattingPreferences(
      ports[0],
      scenario === "formatting-preferences-cold",
    );
    if (scenario === "formatting-preferences-cold")
      await fixtureStep("cold-reminder-receipt-history", () =>
        checkColdReminderReceiptHistory(
          `https://127.0.0.1:${ports[0]}`,
          "Abc01234567890123456789012",
        ),
      );
    location.replace(`/ipc-result.html?${scenario}`);
    return;
  }
  const inboxWindow = () =>
    checkThreadInboxWindow(`https://127.0.0.1:${ports[0]}/inbox-window`);
  const unopenedHistory = () =>
    fixtureStep("unopened-account-history", () =>
      checkAccountHistory(`https://127.0.0.1:${ports[0]}/account-history`),
    );
  if (scenario === "thread-inbox") {
    await unopenedHistory();
    await inboxWindow();
    location.replace("/ipc-result.html?thread-inbox");
    return;
  }
  if (
    import.meta.env.UMMKA_PHYSICAL_FULLSCREEN &&
    scenario === "fullscreen-chrome"
  ) {
    const base = `https://127.0.0.1:${ports[0]}/team/chat/secondary`;
    const control = await openNativeRestConnection(
      `https://127.0.0.1:${ports[1]}`,
    );
    try {
      await checkOpenChannelEvents(
        base,
        async (step) => {
          const response = await control.fetchApi(
            `${control.basePath}/api/v4/system/ping?step=${step}`,
          );
          if (response.status !== 204)
            throw Error(`Fullscreen fixture could not complete ${step}`);
        },
        "fullscreen",
      );
    } finally {
      await Promise.all([
        control.close(),
        forgetLocalAccount(base, "b".repeat(26)),
      ]);
    }
    if ((await getCurrentAccountId(base)) !== null)
      throw Error("The fullscreen fixture retained its disposable account");
    location.replace("/ipc-result.html?fullscreen-chrome");
    return;
  }
  if (scenario === "desktop-background") {
    await fixtureStep("desktop-background", async () => {
      const control = await openNativeRestConnection(
        `https://127.0.0.1:${ports[1]}`,
      );
      try {
        await checkOpenChannelEvents(
          `https://127.0.0.1:${ports[0]}/team/chat/background`,
          controlObservation(control),
          "background",
        );
      } finally {
        await control.close();
      }
    });
    location.replace("/ipc-result.html?desktop-background");
    return;
  }
  if (scenario === "workspace-back") {
    await fixtureStep("attachment-width", checkAttachmentWidth);
    await checkBrowserAction(ports[0], ports[1]);
    if (import.meta.env.VITE_UMMKA_CHECK_WORKSPACE_BACK !== true)
      await fixtureStep("seed-offline-registry", seedRegistry);
    location.replace("/ipc-result.html?workspace-back");
    return;
  }
  if (scenario === "external-handoff") {
    await fixtureStep("open-external-link", async () => {
      const browserHref = import.meta.env.VITE_UMMKA_CHECK_EXTERNAL_HREF;
      if (!browserHref) throw Error("Missing external-link receiver");
      await openExternalPostLink(browserHref);
    });
    await fixtureStep("wait-for-external-link-receipt", async () => {
      const control = await openNativeRestConnection(
        `https://127.0.0.1:${ports[1]}`,
      );
      try {
        const response = await control.fetchApi(
          `${control.basePath}/api/v4/system/ping?step=external-handoff`,
        );
        if (response.status !== 204)
          throw Error("The default macOS handler did not acknowledge the link");
      } finally {
        await control.close();
      }
    });
    location.replace("/ipc-result.html?external-handoff");
    return;
  }
  if (
    scenario === "system-post-hidden" ||
    scenario === "system-post-minimized"
  ) {
    await checkSystemPostWindowRestore(
      ports[0],
      scenario === "system-post-hidden" ? "hidden" : "minimized",
    );
    return;
  }
  if (scenario !== null) throw Error("Unknown native fixture scenario");
  await checkNotificationSoundAssets();
  if (await resumeAndroidOriginalViewer(ports[0])) return;
  // A fresh offline process resumes the saved registry before the first-run UI probes.
  if (await resumeRegistryCheck()) return;
  await androidFixtureStep("entry-window", checkEntryWindow);
  checkPaletteSurfaces();
  if (checkAppearance()) return;
  if (await finishExchangesAfterReload()) {
    if (findStandardEmoji("thumbsup")?.glyph !== "👍")
      throw Error("standard-emoji-directory");
    if (navigator.userAgent.includes("Android")) await unopenedHistory();
    await androidFixtureStep("channels-frame", checkChannelsFrame);
    await androidFixtureStep("channel-timeline", () =>
      withVisibleTestWindow(checkChannelTimeline),
    );
    await androidFixtureStep("destination-consent", checkDestinationConsent);
    await androidFixtureStep("attachment-width", checkAttachmentWidth);
    await fixtureStep("team-invite-link-layout", checkTeamInviteLinkLayouts);
    await fixtureStep("team-settings-sections", checkTeamSettingsSections);
    await androidFixtureStep("clipboard-policy", () =>
      checkClipboardPolicy(ports[1]),
    );
    await fixtureStep("card-image-frames", () =>
      checkCardImageFrames(ports[0]),
    );
    await fixtureStep("published-card-images", () =>
      checkPublishedCardImages(ports[0]),
    );
    await checkGeneratedRequests(ports);
    await fixtureStep("recipient-window", () =>
      checkRecipientWindow(ports[0], ports[1]),
    );
    const invalid = await fixtureStep("reject-relative-external-link", () =>
      openExternalPostLink("/relative").catch((reason: unknown) => reason),
    );
    if (invalid !== "invalid_url")
      throw Error("External URL validation failed");
    const android = navigator.userAgent.includes("Android");
    if (android) {
      await inboxWindow();
      await openExternalPostLink(
        "https://external.ummka.invalid/post/@bear?value=a%2Fb#anchor",
      );
      // Browser sign-in and the subsequent App scenarios have their own deadlines.
      await checkBrowserAction(ports[0], ports[1]);
      await openExternalPostLink("mailto:probe@ummka.invalid");
      await openExternalPostLink("tel:+15550101001");
      const missing = await openExternalPostLink(
        "mailto:unhandled@ummka.invalid",
      ).catch((reason: unknown) => reason);
      if (missing !== "handler_unavailable")
        throw Error("Missing Android mail handler was not reported");
      await fixtureStep("seed-offline-registry", seedRegistry);
    }
    location.replace("/ipc-result.html?pass");
    return;
  }
  const old = sessionStorage.getItem("rest-connection");
  const server = "https://chat.example.test:8443/Team/";
  if (old === null) {
    const first = await openNativeRestConnection(server);
    const second = await openNativeRestConnection(
      "https://second.example.test",
    );
    if (first.rid === second.rid) throw Error("shared-handle");
    await first.close();
    await expectClosed(first.close);
    checkRoute(5);
    sessionStorage.setItem("rest-connection", String(second.rid));
    location.reload();
    return;
  }
  await expectClosed(() =>
    invoke("close_rest_connection", { rid: Number(old) }),
  );
  const next = await openNativeRestConnection(server);
  await next.close();
  checkRoute(4);
  // Zoom and menu subscriptions use the same bridge as the measured REST calls.
  await checkDesktopZoom();
  sessionStorage.removeItem("rest-connection");
  await beginExchanges(() => {
    if (
      blocked !== 0 ||
      (navigator.userAgent.includes("Android") && androidBinary === 0)
    )
      throw Error("binary-ipc-route");
  });
}

checkResources().catch((error: unknown) => {
  const reason = error instanceof Error ? error.message : String(error);
  location.replace(`/ipc-result.html?fail=${encodeURIComponent(reason)}`);
});
