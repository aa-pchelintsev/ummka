import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { isAndroid } from "../../src/build-platform.ts";

export async function checkComposerTools({
  reply,
  channel,
  dismissKeyboard,
  dismissPicker,
}: {
  reply: HTMLTextAreaElement;
  channel: HTMLTextAreaElement;
  dismissKeyboard?: (field: HTMLInputElement) => Promise<void>;
  dismissPicker: (dialog: HTMLDialogElement) => Promise<void>;
}) {
  const editor = reply.closest<HTMLElement>(".draft-box");
  if (!editor) throw Error("The thread composer has no toolbar");
  const ui = within(editor);
  const start = reply.value;
  const neighbor = channel.value;
  const initialHeight = reply.clientHeight;
  const long = "One line of the reply\n".repeat(60);
  flushSync(() => fireEvent.input(reply, { target: { value: long } }));
  await waitFor(() => {
    if (
      reply.clientHeight <= initialHeight ||
      reply.scrollHeight <= reply.clientHeight ||
      reply.scrollHeight - reply.scrollTop - reply.clientHeight > 2
    )
      throw Error("The reply must grow and keep the last line visible");
  });
  flushSync(() => fireEvent.click(ui.getByRole("button", { name: "Preview" })));
  const longPreview = ui.getByRole("region", { name: "Message preview" });
  await waitFor(() => {
    const limit = parseFloat(
      editor.style.getPropertyValue("--draft-text-limit"),
    );
    if (
      !(longPreview.offsetHeight <= limit && longPreview.scrollHeight > limit)
    )
      throw Error("The preview including padding must fit the draft limit");
  });
  const line = Math.ceil(parseFloat(getComputedStyle(reply).lineHeight));
  longPreview.style.setProperty("--draft-text-limit", `${line}px`);
  if (longPreview.offsetHeight > line)
    throw Error("The minimum preview height exceeds one line");
  flushSync(() => fireEvent.keyDown(longPreview, { key: "Escape" }));
  flushSync(() => fireEvent.input(reply, { target: { value: start } }));
  await waitFor(() => {
    if (reply.clientHeight !== initialHeight || channel.value !== neighbor)
      throw Error(
        "Shrinking the reply changed its layout or the channel draft",
      );
  });
  const selected = start.slice(0, 6);
  const marked = `**${selected}**${start.slice(6)}`;
  reply.focus({ preventScroll: true });
  reply.setSelectionRange(0, 6, "backward");
  flushSync(() => fireEvent.keyDown(reply, { key: "b", ctrlKey: true }));
  if (
    reply.value !== marked ||
    reply.selectionStart !== 2 ||
    reply.selectionEnd !== 8
  )
    throw Error("Formatting lost the source text or selection");
  flushSync(() => fireEvent.click(ui.getByRole("button", { name: "Preview" })));
  const preview = ui.getByRole("region", { name: "Message preview" });
  if (
    preview.querySelector("strong")?.textContent !== selected ||
    document.activeElement !== preview
  )
    throw Error("Preview did not render and focus the formatted reply");
  flushSync(() => fireEvent.keyDown(preview, { key: "Escape" }));
  if (
    document.activeElement !== reply ||
    reply.selectionDirection !== "backward"
  )
    throw Error("Leaving preview lost the editor’s focus or selection");

  async function open(confirmedImage?: string) {
    // Preview unmounts the composer controls. Activate the current button.
    const emojiButton = ui.getByRole("button", { name: "Insert emoji" });
    flushSync(() =>
      fireEvent.click(emojiButton, {
        detail: dismissKeyboard ? 1 : 0,
      }),
    );
    const dialog = within(document.body).getByRole<HTMLDialogElement>(
      "dialog",
      {
        name: "Insert emoji",
      },
    );
    const search = within(dialog).getByRole<HTMLInputElement>("combobox");
    if ((document.activeElement === search) === Boolean(dismissKeyboard))
      throw Error("The picker focused the wrong control on open");
    within(dialog).getByRole("button", { name: /^Close$/u });
    if (dialog.querySelector("h2"))
      throw Error("The compact picker contains a visible heading");
    if (within(dialog).queryByText("Loading server emoji…"))
      throw Error("The emoji catalog added a visible waiting row");
    const catalog = within(dialog).getByRole("rowgroup", { name: "Custom" });
    if (confirmedImage) {
      const cell = within(catalog).getByRole("gridcell", {
        name: "fixture_wave",
      });
      cell.scrollIntoView({ block: "nearest" });
      await waitFor(
        () => {
          const image = cell.querySelector("img");
          if (image?.src !== confirmedImage)
            throw Error(
              "The visible reopened tile must reuse its confirmed image URL",
            );
          if (
            !image.complete ||
            !image.naturalWidth ||
            !image.getBoundingClientRect().width
          )
            throw Error(
              "The reopened emoji did not paint at its expected size",
            );
        },
        { timeout: 8000 },
      );
    }
    await waitFor(
      () => {
        if (catalog.getAttribute("aria-busy") === "true")
          throw Error("Waiting for the signed emoji catalog");
      },
      { timeout: 8000 },
    );
    return { dialog, search, emojiButton };
  }
  const { dialog, search } = await open();
  flushSync(() =>
    fireEvent.input(search, { target: { value: "fixture_wave" } }),
  );
  const item = await within(dialog).findByRole("gridcell", {
    name: "fixture_wave",
  });
  flushSync(() => fireEvent.pointerMove(item));
  await waitFor(
    () => {
      const image = item.querySelector("img");
      if (
        !image?.complete ||
        !image.naturalWidth ||
        !image.src.includes("ummka-image")
      )
        throw Error(
          `The signed catalog image has not loaded (node=${Boolean(image)}, complete=${image?.complete}, pixels=${image?.naturalWidth}, internal=${image?.src.includes("ummka-image")})`,
        );
      const strip = dialog.querySelector(".composer-emoji-preview");
      const previewImage = strip?.querySelector("img");
      if (!strip || !previewImage?.complete || !previewImage.naturalWidth)
        throw Error("Waiting for the signed emoji in the preview");
      const band = strip.getBoundingClientRect();
      const style = getComputedStyle(strip);
      const top =
        band.top +
        parseFloat(style.borderTopWidth) +
        parseFloat(style.paddingTop);
      const bottom =
        band.bottom -
        parseFloat(style.borderBottomWidth) -
        parseFloat(style.paddingBottom);
      const picture = previewImage.getBoundingClientRect();
      const offset = picture.top + picture.height / 2 - (top + bottom) / 2;
      if (!picture.height || Math.abs(offset) > 1)
        throw Error(`Custom emoji preview is ${offset}px from its center`);
    },
    { timeout: 8000 },
  );
  const confirmedImage = item.querySelector("img")?.src;
  if (!confirmedImage) throw Error("The signed emoji image was not confirmed");
  flushSync(() => fireEvent.click(item));
  const withEmoji = `** :fixture_wave: **${start.slice(6)}`;
  const caret = "** :fixture_wave: ".length;
  if (
    reply.value !== withEmoji ||
    Number(reply.selectionStart) !== caret ||
    Number(reply.selectionEnd) !== caret ||
    document.activeElement !== reply ||
    channel.value !== neighbor
  )
    throw Error(
      "Picking the signed emoji changed the wrong field or selection",
    );

  reply.setSelectionRange(3, 8, "backward");
  const next = await open(confirmedImage);
  await within(
    within(next.dialog).getByRole("rowgroup", { name: "Recent" }),
  ).findByRole("gridcell", { name: "fixture_wave" });
  if (dismissKeyboard) {
    await dismissKeyboard(next.search);
    if (!next.dialog.open || document.activeElement !== next.search)
      throw Error("IME Back closed the emoji picker");
  }
  await dismissPicker(next.dialog);
  await waitFor(() => {
    if (
      next.dialog.isConnected ||
      document.activeElement !== next.emojiButton ||
      reply.selectionStart !== 3 ||
      reply.selectionEnd !== 8 ||
      reply.selectionDirection !== "backward" ||
      reply.value !== withEmoji ||
      channel.value !== neighbor
    )
      throw Error(
        "Closing the picker altered either draft or lost the reply selection",
      );
  });
  flushSync(() => fireEvent.input(reply, { target: { value: start } }));
}

export async function checkAndroidMentionSelection(field: HTMLTextAreaElement) {
  const box = field.closest<HTMLElement>(".draft-box");
  if (!box) throw Error("Missing Android quick actions");
  const ui = within(box);
  const old = field.value;
  flushSync(() =>
    fireEvent.input(field, { target: { value: "pre old tail" } }),
  );
  field.setSelectionRange(4, 7);
  const button = ui.getByRole("button", { name: "Mention someone" });
  // Move focus as a toolbar activation does so the prior soft-keyboard composition ends.
  button.focus();
  button.click();
  await ui.findByRole("option", { name: /@fixture-author/ });
  const current = () =>
    field.value === "pre @ tail" &&
    field.selectionStart === 5 &&
    field.selectionEnd === 5 &&
    document.activeElement === field;
  if (!current())
    throw Error(
      "Replacing a mention selection changed neighboring text or caret",
    );
  // Moving focus out of the editor dismisses the picker even while the IME is active.
  button.focus();
  await waitFor(() => {
    if (ui.queryByRole("listbox")) throw Error("Mention list did not dismiss");
  });
  button.click();
  await ui.findByRole("option", { name: /@fixture-author/ });
  if (!current())
    throw Error(
      "Repeating a mention action did not restore the list at the same caret",
    );
  flushSync(() => fireEvent.input(field, { target: { value: old } }));
}

export async function checkComposerMentionPicker(
  host: HTMLElement,
  field: HTMLTextAreaElement,
) {
  if (isAndroid) {
    await checkAndroidMentionSelection(field);
    const box = field.closest<HTMLElement>(".draft-box");
    if (!box) throw Error("Missing Android quick actions");
    const toolbar = within(box);
    flushSync(() => fireEvent.input(field, { target: { value: "" } }));
    toolbar.getByRole("button", { name: "Start a command" }).click();
    await waitFor(() => {
      if (field.value !== "/" || document.activeElement !== field)
        throw Error("Command action lost the editor");
    });
    flushSync(() => fireEvent.input(field, { target: { value: "Hello" } }));
    field.setSelectionRange(5, 5);
    toolbar.getByRole("button", { name: "Mention someone" }).click();
    await waitFor(() => {
      if (field.value !== "Hello @" || document.activeElement !== field)
        throw Error("Mention action lost the caret");
    });
    const repeated = toolbar.getByRole("button", { name: "Mention someone" });
    repeated.click();
    if (
      field.value !== "Hello @" ||
      !(
        toolbar.getByRole("button", {
          name: "Start a command",
        }) as HTMLButtonElement
      ).disabled
    )
      throw Error("Quick actions changed existing input");
    flushSync(() => fireEvent.input(field, { target: { value: "Hello ＠" } }));
    field.setSelectionRange(7, 7);
    repeated.click();
    if (String(field.value) !== "Hello ＠")
      throw Error("Duplicated full-width mention trigger");
    flushSync(() => fireEvent.input(field, { target: { value: "alice@" } }));
    field.setSelectionRange(6, 6);
    repeated.click();
    await waitFor(() => {
      if (field.value !== "alice@ @" || document.activeElement !== field)
        throw Error("Mention action reused an email boundary");
    });
  }
  field.focus();
  flushSync(() =>
    fireEvent.input(field, { target: { value: "See ~fixture-room" } }),
  );
  const others = await within(host).findByRole(
    "group",
    { name: "Other channels" },
    { timeout: 8000 },
  );
  flushSync(() =>
    fireEvent.click(
      within(others).getByRole("option", { name: /~fixture-room/ }),
    ),
  );
  await waitFor(() => {
    if (
      field.value !== "See ~fixture-room " ||
      document.activeElement !== field
    )
      throw Error("Channel completion lost its slug or the editor focus");
  });
  field.focus();
  flushSync(() =>
    fireEvent.input(field, { target: { value: "Hello @fixture" } }),
  );
  const outside = await within(host).findByRole(
    "group",
    { name: "Not in channel" },
    { timeout: 8000 },
  );
  const peer = within(outside).getByRole("option", { name: /@fixture-peer/ });
  flushSync(() => fireEvent.click(peer));
  await waitFor(() => {
    if (
      field.value !== "Hello @fixture-peer " ||
      document.activeElement !== field
    )
      throw Error(
        "Picking a person outside the channel did not preserve the draft and focus",
      );
  });
}
