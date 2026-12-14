import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { isAndroid } from "../../src/build-platform.ts";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";

async function nativeInput(
  port: string,
  step:
    | "account-language-start"
    | "account-language-finish"
    | "account-notifications-start"
    | "account-notifications-finish"
    | "custom-status-start"
    | "custom-status-finish"
    | "custom-status-suggestion"
    | "custom-status-palette-tap"
    | "custom-status-palette-back"
    | "own-profile-start"
    | "own-profile-finish"
    | "own-profile-ime"
    | "own-profile-ime-back"
    | "own-profile-dialog-back",
  target?: HTMLElement,
) {
  const query = new URLSearchParams({ step });
  if (target) {
    const rect = target.getBoundingClientRect();
    const pixel = (position: number) => Math.round(position * devicePixelRatio);
    query.set(
      "case",
      `${pixel(rect.x + rect.width / 2)},${pixel(rect.y + rect.height / 2)}`,
    );
  }
  const connection = await openNativeRestConnection(
    `https://127.0.0.1:${port}`,
  );
  try {
    const response = await connection.fetchApi(
      `${connection.basePath}/api/v4/system/ping?${query}`,
    );
    if (response.status !== 204)
      throw Error(`Native profile input failed at ${step}`);
  } finally {
    await connection.close();
  }
}

function checkMobileHeading(surface: ReturnType<typeof within>) {
  if (!isAndroid) return;
  for (const name of ["Back", "Close"]) {
    const button = surface.getByRole("button", { name });
    const { width, height, left, top } = button.getBoundingClientRect();
    const x = left + width / 2;
    const y = top + height / 2;
    const corners = [
      [x - 21, y - 21],
      [x + 21, y - 21],
      [x - 21, y + 21],
      [x + 21, y + 21],
    ] as const;
    if (
      width < 44 ||
      height < 44 ||
      corners.some(
        ([x, y]) =>
          document.elementFromPoint(x, y)?.closest("button") !== button,
      )
    ) {
      throw Error(`Own profile ${name} has no 44px mobile touch target`);
    }
  }
}

export async function checkBrowserAccountLanguage(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  port: string,
) {
  const ui = within(host);
  const before = draft.value;
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  await nativeInput(port, "account-language-start");
  window.dispatchEvent(new Event("focus"));
  click(ui.getByRole("button", { name: "Settings" }));
  const settings = within(await ui.findByRole("dialog", { name: "Settings" }));
  const displayTab = settings.queryByRole("tab", { name: "Display" });
  click(displayTab ?? settings.getByRole("button", { name: /^Display/u }));
  const choose = async (label: string, from: string, to: string) => {
    const trigger = await settings.findByRole("button", { name: from });
    await waitFor(() => {
      if (trigger.getAttribute("aria-disabled") === "true")
        throw Error("The signed account language choices are not ready");
    });
    click(trigger);
    const list = within(
      await within(document.body).findByRole("listbox", { name: label }),
    );
    click(list.getByRole("option", { name: to }));
  };
  await settings.findByText(/using English for the interface and dates/u);
  const picker = await settings.findByRole("button", { name: /^Time zone /u });
  await waitFor(() => {
    if (picker.getAttribute("aria-disabled") === "true")
      throw Error("The signed time zones are not ready");
  });
  click(picker);
  const search = await within(document.body).findByRole("combobox", {
    name: "City, time zone or UTC",
  });
  flushSync(() => fireEvent.input(search, { target: { value: "new york" } }));
  const options = within(
    await within(document.body).findByRole("listbox", { name: "Time zone" }),
  );
  options.getByRole("option", { name: "New York" });
  if (options.queryByRole("option", { name: "Kathmandu" }))
    throw Error("Filtering retained an unrelated time zone");
  flushSync(() => fireEvent.keyDown(search, { key: "Escape" }));
  if (document.activeElement !== picker)
    throw Error("Time zone search lost focus on cancellation");
  await choose("Language", "Language Español (not supported)", "English");
  await settings.findByText("Saved “Language”.");
  await choose("Language", "Language English", "Русский");
  await ui.findByRole("dialog", { name: /^(Настройки|Отображение)$/u });
  if (document.documentElement.getAttribute("lang") !== "ru")
    throw Error("The confirmed Russian locale did not reach the interface");
  await choose("Язык", "Язык Русский", "English");
  await ui.findByRole("dialog", { name: /^(Settings|Display)$/u });
  await settings.findByRole("button", { name: "Language English" });
  click(settings.getByRole("button", { name: "Close" }));
  if (
    document.documentElement.getAttribute("lang") !== "en" ||
    draft.value !== before ||
    !draft.isConnected
  )
    throw Error(
      "Restoring English changed the draft or failed to localize the interface",
    );
  await nativeInput(port, "account-language-finish");
}

export async function checkOwnProfileEditor(
  host: HTMLElement,
  channelDraft: HTMLTextAreaElement,
  controlPort: string,
) {
  const ui = within(host);
  const avatar = await ui.findByRole("button", { name: "Account" });
  const original = channelDraft.value;
  await nativeInput(controlPort, "own-profile-start");
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const enter = (node: HTMLInputElement, value: string) =>
    flushSync(() => fireEvent.input(node, { target: { value } }));
  click(avatar);
  click(await ui.findByRole("button", { name: "My profile" }));
  const card = async () =>
    within(await ui.findByRole("dialog", { name: "My profile" }));
  checkMobileHeading(await card());
  const openEditor = async () => {
    click((await card()).getByRole("button", { name: "Edit profile" }));
    const dialog = await ui.findByRole<HTMLDialogElement>("dialog", {
      name: "Edit profile",
    });
    const form = within(dialog);
    checkMobileHeading(form);
    const field = (name: string) =>
      form.getByRole<HTMLInputElement>("textbox", { name });
    await waitFor(() => {
      if (field("Last name").readOnly || !form.queryByText("@fixture-author")) {
        throw Error(
          "The signed own profile has not confirmed its permissions and login",
        );
      }
    });
    return { dialog, form, field };
  };
  const first = await openEditor();
  enter(first.field("Nickname"), "Trail");
  const submit = first.form.getByRole("button", { name: "Save" });
  click(submit);
  click(submit);
  await (await card()).findByText("Profile saved");
  await waitFor(async () => {
    if (
      document.activeElement !==
      (await card()).getByRole("button", { name: "Edit profile" })
    )
      throw Error(
        "The profile card did not regain focus after the confirmed write",
      );
  });

  const second = await openEditor();
  if (second.field("Nickname").value !== "Trail")
    throw Error("The profile reopened without its signed nickname");
  enter(second.field("Last name"), "Lake");
  enter(second.field("Position"), "");
  click(second.form.getByRole("button", { name: "Save" }));
  await second.form.findByText(
    "We couldn’t confirm whether the profile was saved",
  );
  const check = await waitFor(() => {
    const button = second.form.getByRole<HTMLButtonElement>("button", {
      name: "Check",
    });
    if (button.disabled || button.getAttribute("aria-disabled") === "true")
      throw Error("The profile result check is still disabled");
    return button;
  });
  click(check);
  click(check);
  await waitFor(
    () => {
      if (second.dialog.isConnected)
        throw Error(
          `The profile editor did not return after checking the lost response: ${second.form.queryByRole("alert")?.textContent ?? second.form.getByRole("status").textContent}`,
        );
    },
    { onTimeout: (error) => error },
  );
  await (await card()).findByText("Irina Lake");
  const third = await openEditor();
  const last = third.field("Last name");
  if (third.field("Position").value !== "")
    throw Error("The explicit clear was lost on profile reopen");
  enter(last, "Kept draft");
  click(third.form.getByRole("button", { name: "Save" }));
  await third.form.findByText(
    "This field is managed by your sign-in provider. On the server now: “Lake”",
  );
  if (last.value !== "Kept draft" || document.activeElement !== last)
    throw Error(
      "A confirmed field refusal lost the text or chose the wrong field",
    );

  if (isAndroid) {
    const viewport = window.visualViewport;
    if (!viewport) throw Error("Missing Android visual viewport");
    const safeHeight = viewport.height;
    third.form
      .getByRole("button", { name: "Save" })
      .focus({ preventScroll: true });
    await nativeInput(controlPort, "own-profile-ime", last);
    await waitFor(() => {
      const save = third.form
        .getByRole("button", { name: "Save" })
        .getBoundingClientRect();
      if (
        document.activeElement !== last ||
        viewport.height >= safeHeight - 40 ||
        save.bottom > viewport.offsetTop + viewport.height + 1
      ) {
        throw Error(
          `Own profile lost its focused field or footer above Android IME (viewport ${viewport.height}/${safeHeight}, footer ${save.bottom})`,
        );
      }
    });
    await nativeInput(controlPort, "own-profile-ime-back");
    if (!third.dialog.open || last.value !== "Kept draft")
      throw Error("The first Android Back must only close the keyboard");
  }
  last.focus();
  last.setSelectionRange(0, 4);
  await nativeInput(controlPort, "own-profile-dialog-back");
  const discardPrompt = async () =>
    within(await ui.findByRole("dialog", { name: "Discard profile changes?" }));
  const discard = await discardPrompt();
  if (
    isAndroid &&
    (!third.dialog.open ||
      third.dialog.dataset.presentation !== "screen" ||
      discard.getByRole("button", { name: "Keep editing" }).closest("dialog")
        ?.dataset.presentation !== "alert")
  )
    throw Error("Profile discard must open as a compact confirmation");
  const keep = discard.getByRole("button", { name: "Keep editing" });
  if (document.activeElement !== keep)
    throw Error("Discard profile changes did not focus the safe action");
  click(keep);
  if (
    document.activeElement !== last ||
    last.selectionStart !== 0 ||
    last.selectionEnd !== 4
  )
    throw Error("Returning from profile discard lost the field's selection");
  click(third.form.getByRole("button", { name: "Cancel" }));
  click(
    (await discardPrompt()).getByRole("button", { name: "Discard changes" }),
  );
  click((await card()).getByRole("button", { name: "Back" }));
  const mine = await ui.findByRole("button", { name: "My profile" });
  if (document.activeElement !== mine)
    throw Error("Back did not restore the account's profile action");
  const accountMenu = within(await ui.findByRole("dialog"));
  click(accountMenu.getByRole("button", { name: "Close account menu" }));
  if (
    document.activeElement !== avatar ||
    channelDraft.value !== original ||
    ui.getByRole("textbox", { name: "Message #Town Square…" }) !== channelDraft
  )
    throw Error(
      "Closing the profile changed the current channel draft or avatar focus",
    );
  await nativeInput(controlPort, "own-profile-finish");
}

export async function checkCustomStatusEditor(host: HTMLElement, port: string) {
  const ui = within(host);
  const avatar = await ui.findByRole("button", { name: "Account" });
  const click = (target: HTMLElement) =>
    flushSync(() => fireEvent.click(target));
  await nativeInput(port, "custom-status-start");
  click(avatar);
  click(await ui.findByRole("button", { name: "Set a custom status" }));
  const form = within(await ui.findByRole("dialog", { name: "Custom status" }));
  const preset = await form.findByRole("button", { name: /In a meeting/u });
  await waitFor(() => {
    if (preset.hasAttribute("disabled")) throw Error("Loading status");
  });
  if (isAndroid) {
    await nativeInput(port, "custom-status-suggestion", preset);
    await waitFor(() => {
      if (document.activeElement !== form.getByRole("button", { name: "Save" }))
        throw Error("Tapping a status suggestion should focus Save");
    });
  } else click(preset);
  const trigger = form.getByRole("button", { name: /Emoji: calendar/ });
  const geometry = () =>
    [
      trigger.closest("dialog"),
      form.getByRole("textbox", { name: "Status" }),
      form.getByRole("button", { name: /Clear after/ }),
      form.getByRole("button", { name: "Save" }),
    ].map((node) => node?.getBoundingClientRect().toJSON());
  const before = JSON.stringify(geometry());
  if (isAndroid) await nativeInput(port, "custom-status-palette-tap", trigger);
  else click(trigger);
  const palette = await form.findByRole("group", { name: "Choose emoji" });
  if (
    document.querySelectorAll("dialog[open]").length !== 1 ||
    palette.closest("form") ||
    palette.closest("dialog") !== trigger.closest("dialog")
  )
    throw Error(
      "Status emoji search must stay in the editor without submitting its form",
    );
  if (JSON.stringify(geometry()) !== before)
    throw Error("The floating palette moved the status form");
  for (const action of [
    form.getByRole("button", { name: /Clear after/ }),
    form.getByRole("button", { name: "Save" }),
  ]) {
    const rect = action.getBoundingClientRect();
    const hit = document.elementFromPoint(
      rect.right - 22,
      rect.top + rect.height / 2,
    );
    if (!action.contains(hit))
      throw Error(`The picker covers ${action.textContent}`);
  }
  if (isAndroid) await nativeInput(port, "custom-status-palette-back");
  else
    fireEvent.keyDown(within(palette).getByRole("combobox"), { key: "Escape" });
  await waitFor(() => {
    if (
      palette.isConnected ||
      !trigger.isConnected ||
      document.activeElement !== trigger
    )
      throw Error("Back must collapse the picker and focus the status emoji");
  });
  const field = form.getByRole("textbox", { name: "Status" });
  flushSync(() => fireEvent.change(field, { target: { value: "On duty" } }));
  click(form.getByRole("button", { name: "Save" }));
  await waitFor(() => {
    if (ui.queryByRole("dialog", { name: "Custom status" }))
      throw Error("Saving status");
  });
  await ui.findByText("Status saved", {
    selector: '.workspace-feedback[data-shown="true"] span',
  });
  await waitFor(() => {
    const emoji = avatar.querySelector(".custom-user-status-mark");
    const portrait = avatar.querySelector(".channels-account-glyph");
    if (
      !emoji ||
      !portrait ||
      getComputedStyle(emoji).backgroundColor !== "rgba(0, 0, 0, 0)" ||
      portrait.getBoundingClientRect().left -
        emoji.getBoundingClientRect().right <
        5
    )
      throw Error("Status emoji should sit on the toolbar before the avatar");
  });
  click(avatar);
  await ui.findByRole("button", { name: /On duty/u });
  click(ui.getByRole("button", { name: "My profile" }));
  click(await ui.findByRole("button", { name: "Edit custom status" }));
  const again = within(
    await ui.findByRole("dialog", { name: "Custom status" }),
  );
  const clear = await again.findByRole("button", { name: "Clear status" });
  await waitFor(() => {
    if (clear.hasAttribute("disabled")) throw Error("Reading status");
  });
  click(clear);
  click(again.getByRole("button", { name: "Back" }));
  const card = within(await ui.findByRole("dialog", { name: "My profile" }));
  const setStatus = await card.findByRole("button", {
    name: "Set a custom status",
  });
  if (document.activeElement !== setStatus)
    throw Error("The confirmed clear moved focus away from the card action");
  const toast = { selector: '.workspace-feedback[data-shown="true"] span' };
  if (ui.queryByText("Status cleared", toast))
    throw Error("The workspace started the notice while the card was open");
  click(card.getByRole("button", { name: "Close" }));
  await ui.findByText("Status cleared", toast);
  click(avatar);
  await ui.findByRole("button", { name: "Set a custom status" });
  click(
    within(await ui.findByRole("dialog")).getByRole("button", {
      name: "Close account menu",
    }),
  );
  await nativeInput(port, "custom-status-finish");
}

async function checkCompactSettings(host: HTMLElement, gear: HTMLElement) {
  const workspace = gear.closest<HTMLElement>(".workspace-window");
  if (!workspace) throw Error("Missing workspace around Settings");
  const width = workspace.style.maxWidth;
  const original = workspace.dataset.widthClass;
  workspace.style.maxWidth = "638px";
  try {
    // Opening before ResizeObserver commits would preserve the wide section.
    await waitFor(() => {
      if (workspace.dataset.widthClass !== "compact")
        throw Error("Waiting for compact workspace navigation");
    });
    flushSync(() => fireEvent.click(gear));
    const dialog = await within(host).findByRole("dialog", {
      name: "Settings",
    });
    const panel = within(dialog);
    const section = await panel.findByRole("button", { name: "Appearance" });
    const body = dialog.querySelector<HTMLElement>(".workspace-settings__body");
    if (!body || body.clientHeight < 44 || !section.clientHeight)
      throw Error("Compact Settings collapsed its section list");
    const height = dialog.getBoundingClientRect().height;
    if (
      isAndroid &&
      Math.abs(height - (window.visualViewport?.height ?? innerHeight)) > 1
    )
      throw Error("Phone Settings did not fill the viewport");
    flushSync(() => fireEvent.click(section));
    await panel.findByRole("heading", { name: "Appearance" });
    if (
      body.clientHeight < 44 ||
      Math.abs(dialog.getBoundingClientRect().height - height) > 1
    )
      throw Error(
        "Opening compact Appearance changed the Settings card height",
      );
    flushSync(() =>
      fireEvent.click(panel.getByRole("button", { name: "Close" })),
    );
  } finally {
    workspace.style.maxWidth = width;
    await waitFor(() => {
      if (workspace.dataset.widthClass !== original)
        throw Error("Waiting for the original workspace layout");
    });
  }
}

const postPresenceLabel = "Show online availability on profile images";

async function displaySettings(host: HTMLElement) {
  const settings = within(
    await within(host).findByRole("dialog", { name: "Settings" }),
  );
  flushSync(() =>
    fireEvent.click(
      settings.queryByRole("tab", { name: "Display" }) ??
        settings.getByRole("button", { name: "Display" }),
    ),
  );
  return settings;
}

async function saveDisplayCheckbox(
  settings: Awaited<ReturnType<typeof displaySettings>>,
  name: string,
  checked: boolean,
) {
  const toggle = await settings.findByRole<HTMLInputElement>("checkbox", {
    name,
  });
  if (toggle.checked === checked)
    throw Error(
      `The display setting “${name}” already had the requested value`,
    );
  flushSync(() => fireEvent.click(toggle));
  await settings.findByText(`Saved “${name}”.`);
  if (toggle.checked !== checked)
    throw Error(`The display setting “${name}” was not saved`);
  flushSync(() =>
    fireEvent.click(settings.getByRole("button", { name: "Close" })),
  );
}

async function setDisplayCheckbox(
  host: HTMLElement,
  name: string,
  checked: boolean,
) {
  flushSync(() =>
    fireEvent.click(within(host).getByRole("button", { name: "Settings" })),
  );
  await saveDisplayCheckbox(await displaySettings(host), name, checked);
}

export function setAvatarPresence(host: HTMLElement, checked: boolean) {
  return setDisplayCheckbox(host, postPresenceLabel, checked);
}

export function setClickToReply(host: HTMLElement, checked: boolean) {
  return setDisplayCheckbox(
    host,
    "Open threads by clicking a message",
    checked,
  );
}

export async function checkEmoticonDisplay(
  host: HTMLElement,
  field: HTMLTextAreaElement,
) {
  const editor = field.closest<HTMLElement>(".draft-box");
  if (!editor) throw Error("Missing message composer");
  const ui = within(editor);
  const name = "Render emoticons as emojis";
  const original = field.value;
  const draft = "Ready :) `:)` :tada:";
  flushSync(() => fireEvent.input(field, { target: { value: draft } }));

  async function checkPreview(expected: string) {
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Preview" })),
    );
    const preview = await ui.findByRole("region", { name: "Message preview" });
    await waitFor(() => {
      if (preview.textContent !== expected || field.value !== draft)
        throw Error(
          "The signed emoticon setting disagrees with the preview or draft text",
        );
    });
    flushSync(() =>
      fireEvent.click(ui.getByRole("button", { name: "Back to text" })),
    );
  }

  await checkPreview("Ready 🙂 :) 🎉");
  await setDisplayCheckbox(host, name, false);
  await checkPreview("Ready :) :) 🎉");
  await setDisplayCheckbox(host, name, true);
  await checkPreview("Ready 🙂 :) 🎉");
  flushSync(() => fireEvent.input(field, { target: { value: original } }));
}

export async function checkPostPresenceSetting(host: HTMLElement) {
  const ui = within(host);
  const authorAvatar = () => {
    const post = ui.getByText("Town fixture message").closest("article");
    const portrait = post?.querySelector(".message-author-avatar");
    if (!post || !(portrait instanceof HTMLDivElement))
      throw Error("Missing block-level message author avatar");
    const bounds = () => {
      const { x, y, width, height } = portrait.getBoundingClientRect();
      const frame = post.getBoundingClientRect();
      return [x - frame.x, y - frame.y, width, height] as const;
    };
    return { portrait, bounds };
  };
  const { portrait, bounds } = authorAvatar();
  portrait.scrollIntoView({ block: "nearest" });
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const checkSearch = async (enabled: boolean) => {
    click(ui.getByRole("button", { name: /^Search$/u }));
    const form = within(
      await ui.findByRole("dialog", { name: "What are you looking for?" }),
    );
    flushSync(() =>
      fireEvent.input(form.getByRole("combobox"), {
        target: { value: "author availability fixture" },
      }),
    );
    const submit = form.getByRole<HTMLButtonElement>("button", {
      name: "Search",
    });
    await waitFor(() => {
      if (submit.disabled)
        throw Error("The presence fixture search is not ready");
    });
    click(submit);
    const results = await ui.findByRole("complementary", {
      name: "Search results",
    });
    const result = within(results);
    const post = (
      await result.findByRole("button", {
        name: "Presence fixture peer message",
      })
    ).closest("li");
    if (!post) throw Error("The presence fixture result is outside its list");
    await within(post).findByText("fixture-presence-peer");
    await waitFor(() => {
      const peer = post.querySelector(".message-author-avatar");
      if (
        !peer ||
        peer.getAttribute("data-presence") !== (enabled ? "online" : null)
      )
        throw Error("The peer badge disagrees with the account preference");
      if (
        results.closest(".search-drawer-layer")?.getAttribute("data-layout") ===
          "screen" &&
        portrait.hasAttribute("data-presence")
      )
        throw Error(
          "Full-screen search kept the covered timeline badge active",
        );
    });
    click(result.getByRole("button", { name: "Close search" }));
    await waitFor(() => {
      if (results.isConnected)
        throw Error("The presence fixture search did not close");
    });
  };
  const account = await ui.findByRole("button", { name: "Account" });
  await waitFor(() => {
    if (!portrait.hasAttribute("data-presence"))
      throw Error("Waiting for the signed message author presence");
  });
  const badge = account.querySelector(".channels-account-glyph");
  const old = badge?.getAttribute("data-presence");
  if (!old) throw Error("Missing signed account badge");
  const originalBounds = bounds();
  await checkSearch(true);
  const gear = ui.getByRole("button", { name: "Settings" });
  click(gear);
  const opened = await ui.findByRole("dialog", { name: "Settings" });
  if (opened.getAttribute("data-presentation") === "screen") {
    await waitFor(() => {
      if (authorAvatar().portrait.hasAttribute("data-presence"))
        throw Error("Full-screen Settings kept the covered author active");
    });
    click(within(opened).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      if (!authorAvatar().portrait.hasAttribute("data-presence"))
        throw Error("Author presence did not resume after closing Settings");
    });
    click(gear);
  }
  const settings = await displaySettings(host);
  const title = settings.getByText(postPresenceLabel);
  const description = settings.getByText("Online, away, do not disturb");
  const copy = title.parentElement;
  if (!copy) throw Error("Missing status setting label wrapper");
  const checkDescription = () => {
    if (
      description.getBoundingClientRect().top <
      title.getBoundingClientRect().bottom
    )
      throw Error("The status setting description overlaps its title");
  };
  checkDescription();
  // Android 7's initial WebView does not apply the label wrapper's grid.
  copy.style.display = "block";
  try {
    checkDescription();
  } finally {
    copy.style.removeProperty("display");
  }
  await saveDisplayCheckbox(settings, postPresenceLabel, false);
  await waitFor(() => {
    const current = authorAvatar();
    if (current.portrait.hasAttribute("data-presence"))
      throw Error("The message author badge is still visible");
    const accountBadge = ui
      .getByRole("button", { name: "Account" })
      .querySelector(".channels-account-glyph");
    if (accountBadge?.getAttribute("data-presence") !== old)
      throw Error("Hiding message author presence changed the account badge");
    const currentBounds = current.bounds();
    if (
      currentBounds.some(
        (value, index) => Math.abs(value - originalBounds[index]) > 0.01,
      )
    )
      throw Error(
        `The author portrait moved from [${originalBounds}] to [${currentBounds}]`,
      );
  });
  await checkSearch(false);
}

export async function checkAccountNotifications(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  port: string,
) {
  const ui = within(host);
  const original = draft.value;
  const gear = ui.getByRole("button", { name: "Settings" });
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const open = async () => {
    click(gear);
    const panel = within(await ui.findByRole("dialog", { name: "Settings" }));
    const section = panel.queryByRole("button", { name: /^Notifications/ });
    if (section) click(section);
    return panel;
  };
  const readySound = (panel: typeof ui, name: string) =>
    waitFor(() => {
      const button = panel.getByRole<HTMLButtonElement>("button", { name });
      if (button.disabled || button.getAttribute("aria-disabled") === "true")
        throw Error(`The notification form has not confirmed ${name}`);
      return button;
    });
  await checkCompactSettings(host, gear);
  await nativeInput(port, "account-notifications-start");
  const panel = await open();
  click(await readySound(panel, "Sound Bing"));
  click(await within(document.body).findByRole("option", { name: "Ripple" }));
  await panel.findByText("Saved “Sound”.");
  click(panel.getByRole("button", { name: "Close" }));
  const reopened = await open();
  await readySound(reopened, "Sound Ripple");
  click(reopened.getByRole("button", { name: "Close" }));
  if (document.activeElement !== gear || draft.value !== original)
    throw Error("Notification settings changed the draft or lost gear focus");
  await nativeInput(port, "account-notifications-finish");
}
