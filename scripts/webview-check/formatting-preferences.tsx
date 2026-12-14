import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { App } from "../../src/App.tsx";
import {
  connectInstallation,
  forgetInstallation,
  readInstallationSelection,
  selectInstallation,
} from "../../src/mattermost/installation-registry.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { openChannelNavigation } from "./account-team-window.tsx";
import { fixtureStep } from "./fixture-step.ts";
import {
  formattingOwner,
  formattingPeer,
  formattingSaved,
} from "./formatting-fixture.ts";
import { openThreadFromMessageMenu } from "./published-post-actions.ts";

type Account = Awaited<ReturnType<typeof openAccountRestConnection>>;
const draftText = "Desktop formatting draft";
const registryKey = "formatting-fixture-previous-installation";
const channel = { channelId: "c".repeat(26) };

function check(condition: unknown, detail: string): asserts condition {
  if (!condition) throw Error(detail);
}

function click(node: HTMLElement) {
  flushSync(() => fireEvent.click(node));
}

function controls(field: HTMLTextAreaElement) {
  const editor = field.closest<HTMLElement>(".draft-box, .own-post-editor");
  check(editor, "Missing formatting editor");
  const ui = within(editor);
  return { ui, format: ui.getByRole("button", { name: "Formatting" }) };
}

async function panel(field: HTMLTextAreaElement, expanded: boolean) {
  return await waitFor(() => {
    const { ui, format } = controls(field);
    check(
      field.isConnected &&
        !format.hasAttribute("disabled") &&
        !format.hasAttribute("aria-disabled") &&
        !format.hasAttribute("aria-busy") &&
        format.getAttribute("aria-expanded") === String(expanded) &&
        Boolean(ui.queryByRole("group", { name: "Formatting" })) === expanded,
      `Expected confirmed formatting panel expanded=${expanded} in ${field.getAttribute("aria-label")}. ${format.outerHTML}`,
    );
    return format;
  });
}

async function toggle(field: HTMLTextAreaElement, expanded: boolean) {
  const format = await panel(field, expanded);
  field.focus();
  flushSync(() => fireEvent.input(field, { target: { value: draftText } }));
  field.setSelectionRange(2, 9, "backward");
  click(format);
  check(
    format.getAttribute("aria-expanded") === String(!expanded) &&
      Boolean(
        controls(field).ui.queryByRole("group", { name: "Formatting" }),
      ) === !expanded,
    "The panel must toggle before the server responds.",
  );
  await panel(field, !expanded);
  check(
    field.value === draftText &&
      field.selectionStart === 2 &&
      field.selectionEnd === 9 &&
      field.selectionDirection === "backward" &&
      document.activeElement === format,
    "The acknowledged formatting toggle moved the editor, the backward selection or focus",
  );
}

async function stored(account: Account, expected: Record<string, boolean>) {
  const actual = (await account.readSavedComposerPreferences())
    .formattingBarHidden;
  check(
    Object.keys(actual).length === Object.keys(expected).length &&
      Object.entries(expected).every(([key, value]) =>
        Object.entries(actual).some(
          ([storedKey, storedValue]) =>
            storedKey === key && storedValue === value,
        ),
      ),
    `Wrong saved formatting for ${account.basePath}: ${JSON.stringify(actual)}`,
  );
}

async function assertDisconnected(account: Account) {
  try {
    await account.fetchApi(`${account.basePath}/api/v4/users/me`, {
      headers: { "X-Test-Case": "formatting-offline" },
    });
  } catch (error) {
    if (error instanceof TypeError && error.cause === "network") return;
    throw error;
  }
  throw Error("The offline fixture account was still reachable");
}

export async function checkDesktopFormattingPreferences(
  port: string,
  cold: boolean,
) {
  const origin = `https://127.0.0.1:${port}`;
  const ownerUrl = origin + formattingOwner.path;
  const control = await openNativeRestConnection(origin);
  const host = document.createElement("div");
  document.body.append(host);
  const view = createRoot(host);
  const ui = within(host);
  const body = within(document.body);
  let owner: Account | undefined;
  let peer: Account | undefined;
  const originalOnline = Object.getOwnPropertyDescriptor(navigator, "onLine");
  let online = !cold;
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    get: () => online,
  });

  async function barrier(step: string) {
    const response = await control.fetchApi(
      `${origin}/api/v4/system/ping?step=formatting-${step}`,
    );
    check(
      response.status === 204,
      `Missing formatting fixture barrier ${step}`,
    );
  }

  async function townThread() {
    const article = (await ui.findByText("Town fixture message")).closest(
      "article",
    );
    check(article, "Missing Town post");
    openThreadFromMessageMenu(
      within(article).getByRole("button", { name: "Message actions" }),
    );
    const thread = within(
      await ui.findByRole("complementary", { name: "Thread" }),
    );
    const reply = await thread.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Reply in thread…",
    });
    return { thread, reply };
  }

  async function editMessage(post: HTMLElement) {
    const article = post.closest("article");
    check(article, "Missing published message");
    click(within(article).getByRole("button", { name: "Message actions" }));
    const menu = within(
      await body.findByRole("dialog", { name: "Message actions" }),
    );
    click(menu.getByRole("button", { name: "Edit" }));
    return ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Edit message",
    });
  }

  function restoredDraft(field: HTMLTextAreaElement) {
    return waitFor(() => {
      check(
        field.isConnected && field.value === draftText,
        "The channel editor lost its unsent draft",
      );
    });
  }

  try {
    await fixtureStep(
      cold ? "formatting-cold-start" : "formatting-warm-start",
      async () => {
        const registry = await readInstallationSelection();
        if (cold) {
          check(
            registry.selected === ownerUrl,
            "Cold launch selected the wrong installation",
          );
          await barrier("cold-start");
        } else {
          check(
            !registry.installations.includes(ownerUrl),
            "Formatting fixture installation was already registered",
          );
          localStorage.setItem(registryKey, registry.selected ?? "");
          await barrier("begin");
          await connectInstallation(ownerUrl);
        }
      },
    );

    const channelField = () =>
      ui.queryByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Town Square…",
      });
    const townRow = () => ui.findByRole("button", { name: "Town Square" });
    const field = await fixtureStep("formatting-open-channel", async () => {
      flushSync(() => view.render(<App language="en" />));
      if (!cold) {
        const teamChoice = await waitFor(() => {
          if (
            channelField() ||
            ui.queryByRole("button", { name: "Town Square" })
          )
            return null;
          return ui.getByRole("button", { name: "Browser team" });
        });
        if (teamChoice) click(teamChoice);
        if (!channelField()) click(await townRow());
      }
      return ui.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Town Square…",
      });
    });

    const signedOwner = await openAccountRestConnection(
      ownerUrl,
      formattingOwner.id,
    );
    owner = signedOwner;
    const signedPeer = await openAccountRestConnection(
      origin + formattingPeer.path,
      formattingPeer.id,
    );
    peer = signedPeer;

    if (cold) {
      await fixtureStep("formatting-cold-offline", async () => {
        await assertDisconnected(signedOwner);
        await assertDisconnected(signedPeer);
        await panel(field, false);
        await ui.findByText("Offline · Saved on this device", {
          selector: '[role="status"]',
        });
        await restoredDraft(field);
        const { reply } = await townThread();
        await panel(reply, true);
        await stored(signedOwner, formattingSaved);
        await stored(signedPeer, formattingPeer.initial);
        await barrier("verified");
      });
      return;
    }

    await fixtureStep("formatting-channel-and-inline-editor", async () => {
      await waitFor(() => stored(signedOwner, formattingOwner.initial));
      await panel(field, true);
      const edit = await editMessage(
        await ui.findByText("Town fixture message"),
      );
      await toggle(edit, true);
      await panel(field, false);
      click(controls(edit).ui.getByRole("button", { name: "Cancel" }));
      flushSync(() => fireEvent.input(field, { target: { value: draftText } }));
      await waitFor(async () => {
        const saved = await signedOwner.readDraft(channel);
        check(
          saved.message === draftText,
          "Channel draft has not reached SQLite",
        );
      });
    });

    await fixtureStep("formatting-reply-and-thread-edit", async () => {
      const { thread, reply } = await townThread();
      await toggle(reply, false);
      const edit = await editMessage(
        await thread.findByText("Earlier reply by the same author."),
      );
      await toggle(edit, true);
      click(controls(edit).ui.getByRole("button", { name: "Cancel" }));
      await panel(reply, true);
      click(thread.getByRole("button", { name: "Close thread" }));
    });

    await fixtureStep("formatting-inbox-editor-uses-post", async () => {
      openChannelNavigation(host, "Channels");
      click(await ui.findByRole("button", { name: /^Threads/ }));
      click(await ui.findByRole("tab", { name: "Followed threads" }));
      click(await ui.findByRole("button", { name: /Release checklist/ }));
      const thread = within(
        await ui.findByRole("complementary", { name: "Thread" }),
      );
      const reply = await thread.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Reply in thread…",
      });
      await panel(reply, false);
      click(thread.getByRole("button", { name: "Close thread" }));
      openChannelNavigation(host, "Channels");
      click(await townRow());
    });

    await fixtureStep("formatting-warm-offline", async () => {
      await signedPeer.refreshComposerPreferences();
      await stored(signedOwner, formattingSaved);
      await stored(signedPeer, formattingPeer.initial);
      const current = await ui.findByRole<HTMLTextAreaElement>("textbox", {
        name: "Message #Town Square…",
      });
      const format = await panel(current, false);
      await restoredDraft(current);
      await barrier("offline");
      online = false;
      flushSync(() => window.dispatchEvent(new Event("offline")));
      await assertDisconnected(signedOwner);
      await assertDisconnected(signedPeer);
      await ui.findByText("Offline · Saved on this device", {
        selector: '[role="status"]',
      });
      click(format);
      await controls(current).ui.findByText(
        "The formatting preference cannot be changed offline",
        { selector: "p" },
      );
      await panel(current, false);
      const { reply } = await townThread();
      await panel(reply, true);
      await restoredDraft(current);
    });
  } finally {
    flushSync(() => view.unmount());
    host.remove();
    if (originalOnline)
      Object.defineProperty(navigator, "onLine", originalOnline);
    else Reflect.deleteProperty(navigator, "onLine");
    await Promise.all([owner?.close(), peer?.close(), control.close()]);
    if (cold) {
      const selected = localStorage.getItem(registryKey);
      localStorage.removeItem(registryKey);
      await forgetInstallation(ownerUrl);
      if (selected) await selectInstallation(selected);
    }
  }
}
