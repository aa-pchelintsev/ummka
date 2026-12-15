import { invoke } from "@tauri-apps/api/core";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import {
  isAndroid,
  isMobile,
  usesMacOSOverlay,
} from "../../src/build-platform.ts";
import {
  openAccountRestConnection,
  openNativeRestConnection,
} from "../../src/mattermost/native-rest.ts";
import { androidMediaPickerStep, fixtureDeadline } from "./fixture-step.ts";
import { systemRoot } from "./link-examples.ts";

const place = { channelId: "c".repeat(26) };
const sentText = "Sent with a file from the editor";

async function receipt(
  control: Awaited<ReturnType<typeof openNativeRestConnection>>,
  step: "received" | "closed",
  name: string,
) {
  const response = await control.fetchApi(
    `${control.basePath}/api/v4/system/ping?step=${step}&case=${name}`,
  );
  check(response.status === 204, `Fixture did not report ${step} for ${name}`);
}

function check(value: unknown, why: string): asserts value {
  if (!value) throw Error(why);
}

function editor(field: HTMLTextAreaElement) {
  const box = field.closest<HTMLElement>(".draft-wrap");
  check(box, "Missing file composer");
  return within(box);
}

async function choose(
  ui: ReturnType<typeof within>,
  choice: "composerExisting" | "composerPair" | "composerReply" | "cancel",
) {
  const attach = await ui.findByRole("button", { name: "Attach a file" });
  await invoke("prepare_draft_picker_fixture", { choice });
  flushSync(() => attach.click());
  return attach;
}

async function sent(
  server: string,
  field: HTMLTextAreaElement,
  rootId?: string,
) {
  const account = await openAccountRestConnection(server, "f".repeat(26));
  try {
    await waitFor(async () => {
      const id = (rootId ? "composerwindowreply" : "composerwindowpost").padEnd(
        26,
        "0",
      );
      const rows = await account.readPendingPosts({
        ...place,
        rootId,
        limit: 20,
      });
      check(
        rows.some((row) => row.confirmedPostId === id),
        "The attachment post has no confirmation",
      );
      check(
        !field.value && !editor(field).queryByRole("list"),
        "The accepted post didn’t clear its composer",
      );
    });
  } finally {
    await account.close();
  }
}

/** The shared macOS login session may contain personal clipboard data. Only a disposable Mac runs this test. */
export async function checkSystemPaste(
  field: HTMLTextAreaElement,
  checkSize = false,
) {
  if (!import.meta.env.UMMKA_SYSTEM_PASTE) return;
  const form = field.closest<HTMLElement>(".own-post-editor, .draft-wrap");
  check(form, "No active composer for system paste");
  const ui = within(form);
  const previousFiles = [...form.querySelectorAll(".draft-attachments li")];
  const old = field.value;
  field.focus();
  field.setSelectionRange(0, old.length);
  await invoke("prepare_draft_picker_fixture", {
    choice: { composerPaste: { mixed: true } },
  });
  await waitFor(() =>
    check(
      field.value === "clipboard mixed text",
      "System Paste lost the clipboard text",
    ),
  );
  const afterMixed = [...form.querySelectorAll(".draft-attachments li")];
  check(
    afterMixed.length === previousFiles.length &&
      previousFiles.every((row, index) => row === afterMixed[index]),
    "Mixed paste attached an image",
  );
  flushSync(() => fireEvent.input(field, { target: { value: old } }));
  field.setSelectionRange(Math.min(2, old.length), Math.min(6, old.length));
  const [start, end] = [field.selectionStart, field.selectionEnd];
  const outside = () =>
    [...document.querySelectorAll(".draft-attachment__remove")].filter(
      (button) => !form.contains(button),
    );
  const neighbors = outside();
  if (checkSize) {
    await invoke("prepare_draft_picker_fixture", {
      choice: { composerPaste: { mixed: false, oversized: true } },
    });
    await ui.findByText(/exceeds the server’s .* limit/);
    check(
      !ui.queryByRole("list", { name: "Message files" }),
      "Oversized paste attached a file",
    );
    check(
      document.activeElement === field &&
        field.value === old &&
        field.selectionStart === start &&
        field.selectionEnd === end,
      "Oversized paste changed the draft",
    );
    // The refusal is visible before the native workspace finishes rereading its snapshot.
    await waitFor(() =>
      check(
        ui
          .getByRole("button", { name: "Attach a file" })
          .getAttribute("aria-disabled") !== "true",
        "The refused paste did not release its workspace",
      ),
    );
  }
  await invoke("prepare_draft_picker_fixture", {
    choice: { composerPaste: { mixed: false } },
  });
  const retry = await waitFor(
    () => {
      const button = ui.queryByRole("button", { name: /^Retry uploading / });
      const feedback = [
        ...form.querySelectorAll(
          ".draft-attachments, .draft-attachment-note, .draft-submit-error",
        ),
      ]
        .map((node) => node.textContent)
        .join(" ");
      check(
        button,
        "Missing pasted-image retry control. Attachment state: " + feedback,
      );
      return button;
    },
    { timeout: 8000 },
  );
  check(
    document.activeElement === field &&
      field.value === old &&
      field.selectionStart === start &&
      field.selectionEnd === end,
    "System image paste lost the focused editor or its selection",
  );
  retry.click();
  const ready = await ui.findByText(/Uploaded/);
  const row = ready.closest("li");
  check(row, "System Paste produced no attachment in the focused editor");
  check(
    field.value === old &&
      field.selectionStart === start &&
      field.selectionEnd === end,
    "System image paste replaced the selection",
  );
  check(
    outside().length === neighbors.length &&
      neighbors.every((button) => button.isConnected),
    "System paste changed the neighboring draft",
  );
  within(row)
    .getByRole("button", { name: /^Remove / })
    .click();
  await waitFor(() =>
    check(!row.isConnected, "Pasted attachment survived removal"),
  );
}

async function driveComposerMedia(
  control: Awaited<ReturnType<typeof openNativeRestConnection>>,
  media: "gallery" | "camera",
  action: "selection" | "back",
) {
  const ping = control.basePath + "/api/v4/system/ping";
  const hostStart = await fixtureDeadline(
    "android-media-clock",
    async () => {
      const clock = await control.fetchApi(ping + "?step=composer-media-clock");
      const value = Number(await clock.text());
      check(
        clock.status === 200 && Number.isSafeInteger(value) && value > 0,
        "Invalid Android fixture clock",
      );
      return value;
    },
    5_000,
  );
  const step =
    action === "selection" ? "composer-media-select" : "composer-media-back";
  const result = await androidMediaPickerStep(
    media,
    action,
    hostStart,
    (expiresAt) =>
      control.fetchApi(
        `${ping}?step=${step}&case=${media}&expiresAt=${expiresAt}`,
      ),
  );
  if (result.status !== 204)
    throw Error(`Android ${media} ${action} failed: ${await result.text()}`);
}

async function acceptAndroidMedia(
  field: HTMLTextAreaElement,
  port: string,
  media: "gallery" | "camera",
) {
  const ui = editor(field);
  const scope = field.closest(".draft-wrap");
  const others = [
    ...document.querySelectorAll(".draft-attachment__remove"),
  ].filter((button) => !scope?.contains(button));
  const previous = new Set(scope?.querySelectorAll(".draft-attachments li"));
  const before = field.value;
  const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
  try {
    const opener = ui.getByRole<HTMLButtonElement>("button", {
      name: media === "gallery" ? "Open gallery" : "Take a photo",
    });
    opener.focus();
    if (media === "gallery") {
      await waitFor(() =>
        check(
          opener.getAttribute("aria-disabled") !== "true",
          "Gallery opener is busy",
        ),
      );
      await invoke("prepare_draft_picker_fixture", {
        choice: "composerGallery",
      });
      flushSync(() => opener.click());
    } else await driveComposerMedia(control, media, "selection");
    const rows = await waitFor(
      () => {
        const uploaded = ui
          .queryAllByText(/Uploaded/)
          .map((status) => {
            const row = status.closest("li");
            check(row, "Missing uploaded media row");
            return row;
          })
          .filter((row) => !previous.has(row));
        check(
          uploaded.length === (media === "gallery" ? 2 : 1),
          "Selected media did not finish uploading in its original draft",
        );
        return uploaded;
      },
      { timeout: 10000 },
    );
    check(before === field.value, "Media selection changed draft text");
    const after = [
      ...document.querySelectorAll(".draft-attachment__remove"),
    ].filter((button) => !scope?.contains(button));
    check(
      after.length === others.length &&
        others.every((button) => after.includes(button)),
      "Media changed the neighboring draft",
    );
    if (media === "gallery") {
      const full = "This message already has 10 files.";
      for (const action of ["Take a photo", "Open gallery"]) {
        const button = ui.getByRole("button", { name: action });
        await waitFor(() =>
          check(
            button.getAttribute("aria-disabled") !== "true",
            "The full composer did not accept the media action",
          ),
        );
        flushSync(() => button.click());
        check(
          !scope?.querySelector(".draft-attachment-note"),
          "The previous capacity notice was not cleared",
        );
        await waitFor(() => {
          check(
            scope?.querySelector(".draft-attachment-note")?.textContent ===
              full &&
              ui
                .queryAllByRole("status")
                .some((node) => node.textContent === full),
            "The media action did not explain the attachment limit",
          );
        });
        check(
          ui.queryAllByText(/Uploaded/).length === 10 && field.value === before,
          "Capacity refusal changed the draft",
        );
      }
      await waitFor(() =>
        check(
          ui
            .getByRole("button", { name: "Open gallery" })
            .getAttribute("aria-disabled") !== "true",
          "Capacity refusal did not release its workspace",
        ),
      );
    }
    for (const row of rows) {
      within(row)
        .getByRole("button", { name: /^Remove / })
        .click();
      await waitFor(() =>
        check(
          !row.isConnected && field.value === before,
          "Removing media changed the draft",
        ),
      );
    }
  } finally {
    await control.close();
  }
}

async function sendAfterRefresh(send: HTMLButtonElement, key: "Enter" | " ") {
  const row = send.closest(".draft-send-row");
  check(row, "Missing composer actions");
  send.focus({ preventScroll: true });
  const appearance = () => {
    const style = getComputedStyle(send);
    return [style.backgroundColor, style.color, style.opacity].join("/");
  };
  const before = appearance();
  const height = row.getBoundingClientRect().height;
  flushSync(() => window.dispatchEvent(new Event("focus")));
  check(
    send.getAttribute("aria-busy") === "true" &&
      send.getAttribute("aria-disabled") === "true" &&
      !send.disabled &&
      document.activeElement === send &&
      appearance() === before &&
      !row.querySelector("small") &&
      row.getBoundingClientRect().height === height,
    "Refreshing the ready file changed the send row",
  );
  check(
    !fireEvent.keyDown(send, { key }),
    "Send accepted a press during the check",
  );
  await waitFor(() =>
    check(
      !send.hasAttribute("aria-disabled") &&
        !send.disabled &&
        document.activeElement === send &&
        appearance() === before,
      "Send lost focus, changed appearance or remained blocked after the refresh",
    ),
  );
  check(
    !fireEvent.keyDown(send, { key, repeat: true }),
    "A held key activated Send after the check",
  );
  fireEvent.keyUp(send, { key });
  // Synthetic keyboard events have no default action. Only a fresh press may click.
  check(
    fireEvent.keyDown(send, { key }),
    "Send ignored a fresh press after the check",
  );
  fireEvent.keyUp(send, { key });
  send.click();
}

export async function checkChannelFilePicker(
  field: HTMLTextAreaElement,
  server: string,
  port: string,
) {
  const ui = editor(field);
  const attach = await choose(ui, "cancel");
  await waitFor(() => {
    check(
      !ui.queryByRole("list") &&
        attach.getAttribute("aria-disabled") !== "true",
      "Cancel must leave the composer empty",
    );
  });
  const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
  try {
    flushSync(() => fireEvent.input(field, { target: { value: sentText } }));
    if (isAndroid) {
      for (const [label, media] of [
        ["Open gallery", "gallery"],
        ["Take a photo", "camera"],
      ] as const) {
        const button = ui.getByRole<HTMLButtonElement>("button", {
          name: label,
        });
        button.focus();
        await driveComposerMedia(control, media, "back");
        await waitFor(
          () =>
            check(
              button.getAttribute("aria-disabled") !== "true" &&
                document.activeElement === button &&
                document.hasFocus(),
              "Android media Back lost its opener",
            ),
          { timeout: 8000 },
        );
        check(
          field.value === sentText && !ui.queryByRole("list"),
          "Cancelled media selection changed the draft",
        );
      }
    }
    if (isAndroid) {
      await choose(ui, "composerExisting");
      await waitFor(
        () =>
          check(
            ui.queryAllByText(/Uploaded/).length === 8,
            "Missing eight prior attachments",
          ),
        { timeout: 10000 },
      );
      await acceptAndroidMedia(field, port, "gallery");
      for (let slot = 1; slot <= 8; slot++) {
        const remove = ui.getByRole("button", {
          name: "Remove composer-slot" + slot + ".txt",
        });
        remove.click();
        await waitFor(() =>
          check(!remove.isConnected, "Existing attachment survived removal"),
        );
      }
    }
    await checkSystemPaste(field, true);

    await choose(ui, "composerPair");
    await receipt(control, "received", "composer-slow-1");
    const list = within(await ui.findByRole("list", { name: "Message files" }));
    await list.findByRole("button", { name: "Remove composer-ready.png" });
    const progress = list.getByRole("progressbar", {
      name: "Uploading composer-slow.bmp",
    });
    await waitFor(() =>
      check(
        progress.getAttribute("aria-valuetext") === "Processing",
        "The held upload must show processing",
      ),
    );
    const send = ui.getByRole<HTMLButtonElement>("button", {
      name: "Send message",
    });
    check(
      send.disabled && send.getAttribute("aria-describedby"),
      "Sending must wait for all files",
    );
    check(field.value === sentText, "A pending upload changed the draft text");
    const cancel = list.getByRole("button", {
      name: "Cancel uploading composer-slow.bmp",
    });
    for (const action of [
      cancel,
      list.getByRole("button", { name: "composer-ready.png" }),
    ]) {
      await waitFor(
        async () => {
          const tile = action.closest("li");
          const image = tile?.querySelector<HTMLImageElement>(
            ".draft-attachment__thumbnail img",
          );
          check(image, "The visible composer tile has no thumbnail");
          await image.decode();
          check(
            image.naturalWidth === 2 && image.naturalHeight === 1,
            "The composer did not decode the selected image",
          );
        },
        { timeout: 8000 },
      );
    }
    cancel.focus();
    const removeHeld = await list.findByRole("button", {
      name: "Remove composer-held.png",
    });
    removeHeld.scrollIntoView({ block: "nearest" });
    await receipt(control, "received", "composer-held-thumbnail");
    removeHeld.click();
    await receipt(control, "closed", "composer-held-thumbnail");
    cancel.click();
    await receipt(control, "closed", "composer-slow-1");
    const ready = list.getByRole("button", { name: "composer-ready.png" });
    await waitFor(() => {
      check(
        !list.queryByRole("progressbar") && !send.disabled,
        "Cancelling one request blocked the ready file",
      );
      check(
        document.activeElement === ready,
        "Cancelling didn’t focus the adjacent file",
      );
    });
    ready.click();
    const gallery = await within(document.body).findByRole("dialog", {
      name: "composer-ready.png",
    });
    await waitFor(
      async () => {
        const image = gallery.querySelector<HTMLImageElement>(
          ".file-image-preview img",
        );
        check(image, "The ready image did not open in the gallery");
        await image.decode();
        check(
          image.naturalWidth === 2 && image.naturalHeight === 1,
          "The gallery did not decode the uploaded image",
        );
      },
      { timeout: 8000 },
    );
    within(gallery).getByRole("button", { name: "Close" }).click();
    await waitFor(() =>
      check(
        document.activeElement === ready,
        "Closing the image gallery didn’t restore focus",
      ),
    );
    await sendAfterRefresh(send, "Enter");
    await sent(server, field);
  } finally {
    await control.close();
  }
}

export async function checkThreadFilePicker(
  field: HTMLTextAreaElement,
  server: string,
  port: string,
) {
  const ui = editor(field);
  if (isAndroid) await acceptAndroidMedia(field, port, "camera");
  await checkSystemPaste(field);
  if (usesMacOSOverlay) {
    await ui.findByRole("button", { name: "Attach a file" });
    field.scrollIntoView({ block: "nearest" });
    const bounds = field.getBoundingClientRect();
    const x = bounds.left + bounds.width / 2;
    const y = bounds.top + bounds.height / 2;
    check(
      document.elementFromPoint(x, y) === field,
      "The reply field must be under the cursor",
    );
    await invoke("prepare_draft_picker_fixture", {
      choice: { composerReplyDrop: { x, y } },
    });
  } else {
    await choose(ui, "composerReply");
  }
  const files = within(await ui.findByRole("list", { name: "Reply files" }));
  const retry = await files.findByRole("button", {
    name: "Retry uploading composer-reply.txt",
  });
  check(
    files.getByText(/Upload failed: connection lost/),
    "A lost reply upload must report the interruption",
  );
  const send = ui.getByRole<HTMLButtonElement>("button", {
    name: "Send message",
  });
  check(
    send.disabled && field.value === "",
    "The file-only reply must wait on failure",
  );
  if (!isMobile) {
    // A visible reply with its native failure has no channel-change Enter guard.
    fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
    await waitFor(() =>
      check(
        ui.queryByText("A file didn’t upload. Retry or remove it."),
        "Enter didn’t announce the upload block",
      ),
    );
  }
  retry.focus();
  retry.click();
  await files.findByText(/Uploaded/);
  await waitFor(() => {
    check(
      document.activeElement ===
        files.getByRole("button", { name: "Remove composer-reply.txt" }),
      "Retry lost the tile focus",
    );
    check(!send.disabled, "An uploaded file alone must enable Send");
  });
  await sendAfterRefresh(send, " ");
  await sent(server, field, systemRoot);
  // Keep the reply open until the ordinary acceptance handler reads the subscription.
  const control = await openNativeRestConnection(`https://127.0.0.1:${port}`);
  try {
    await receipt(control, "received", "composer-reply-follow-source");
  } finally {
    await control.close();
  }
}
