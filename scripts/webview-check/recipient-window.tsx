import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsWorkspace } from "../../src/channels/ChannelsWorkspace.tsx";
import { AccountTeamWindow } from "../../src/entry/AccountTeamWindow.tsx";
import { createAccountDisplayLanguages } from "../../src/entry/account-display-language.ts";
import { emptyTeamSettingsVerifications } from "../../src/entry/team-settings-verifications.ts";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";
import { createThreadReadCoordination } from "../../src/mattermost/thread-read-coordination.ts";
import { openChannelNavigation } from "./account-team-window.tsx";
import { withVisibleTestWindow } from "./visible-window.ts";

export async function checkRecipientWindow(port: string, controlPort: string) {
  const serverUrl = `https://127.0.0.1:${port}/recipient-window`;
  const userId = "f".repeat(26);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const control = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );
  const click = (node: HTMLElement) => flushSync(() => fireEvent.click(node));
  const type = (node: HTMLElement, value: string) =>
    flushSync(() => fireEvent.input(node, { target: { value } }));
  const android = navigator.userAgent.includes("Android");
  async function press(step: string) {
    const response = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=${step}`,
    );
    if (response.status !== 204)
      throw Error(`Recipient window control failed at ${step}`);
  }
  try {
    flushSync(() =>
      root.render(
        <AccountTeamWindow
          language="en"
          serverUrl={serverUrl}
          userId={userId}
          displayLanguages={createAccountDisplayLanguages()}
          threadReads={createThreadReadCoordination()}
          onSessionEnded={() => {
            throw Error("Recipient-window account unexpectedly ended");
          }}
        >
          {(workspace) => (
            <ChannelsWorkspace
              teamVerifications={emptyTeamSettingsVerifications()}
              key={`${workspace.connection.rid}:${workspace.team.id}`}
              workspace={workspace}
              language="en"
            />
          )}
        </AccountTeamWindow>,
      ),
    );
    const ui = within(host);
    const draft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    const message = "Keep this draft while choosing recipients";
    type(draft, message);
    openChannelNavigation(host, "Channels");
    const trigger = await ui.findByRole("button", {
      name: "Direct message actions",
    });
    async function pick() {
      click(trigger);
      click(ui.getByRole("button", { name: "Write a message" }));
      const dialog = await ui.findByRole("dialog", {
        name: "New direct message",
      });
      const picker = within(dialog);
      const field = picker.getByRole("searchbox", { name: "Find people" });
      if (document.activeElement !== field)
        throw Error("Recipient search did not receive focus");
      return { dialog, picker, field };
    }
    const first = await pick();
    if (android) {
      const { left, top, width, height } = first.field.getBoundingClientRect();
      const x = Math.round((left + width / 2) * devicePixelRatio);
      const y = Math.round((top + height / 2) * devicePixelRatio);
      await press(`recipient-picker-ime-back&case=${x},${y}`);
      if (!first.dialog.hasAttribute("open"))
        throw Error("Back from the keyboard dismissed the recipient picker");
    }
    await press("recipient-picker-back");
    await waitFor(() => {
      if (first.dialog.isConnected || document.activeElement !== trigger)
        throw Error("Back did not restore the category trigger");
    });
    const readingHeight = window.visualViewport?.height;
    const { picker, field } = await pick();
    const local = await picker.findByRole<HTMLInputElement>("checkbox", {
      name: "north",
    });
    click(local);
    local.focus();
    picker.getByText("Checking people from other installations…");
    if (picker.queryByRole("checkbox", { name: "remote" }))
      throw Error("Remote recipient was shown before permission was confirmed");
    await press("recipient-picker-confirm");
    await picker.findByRole("checkbox", { name: "remote" });
    const order = picker
      .getAllByRole("checkbox")
      .map((entry) => entry.getAttribute("aria-label"));
    if (
      order.indexOf("remote") + 1 !== order.indexOf("north") ||
      !local.checked ||
      document.activeElement !== local
    )
      throw Error(
        "Remote confirmation lost the catalog order, local selection or focus",
      );
    type(field, "@south");
    click(await picker.findByRole("checkbox", { name: "south" }));
    click(picker.getByRole("button", { name: "Open conversation" }));
    await picker.findByText("Group conversations are restricted.");
    if (
      !picker.getByRole<HTMLInputElement>("checkbox", { name: "south" }).checked
    )
      throw Error("A refused group lost its recipient");
    click(picker.getByRole("checkbox", { name: "south" }));
    type(field, "");
    click(await picker.findByRole("checkbox", { name: "north" }));
    click(
      await picker.findByRole("checkbox", { name: "fixture-author (you)" }),
    );
    click(picker.getByRole("button", { name: "Open conversation" }));
    await picker.findByText(
      "Conversation created. Couldn’t refresh the sidebar to open it.",
    );
    if (!field.hasAttribute("readonly"))
      throw Error(
        "A confirmed conversation allowed another search before retrying",
      );
    click(picker.getByRole("button", { name: "Retry opening" }));
    await ui.findByText("Personal fixture message");
    await waitFor(() => {
      const focused = document.activeElement;
      const tag = innerWidth <= 740 ? "H1" : "TEXTAREA";
      if (focused?.tagName !== tag || !host.contains(focused))
        throw Error(`The destination should focus its ${tag.toLowerCase()}`);
      if (android && window.visualViewport?.height !== readingHeight)
        throw Error(
          "Opening the conversation changed the Android keyboard viewport",
        );
    });
    openChannelNavigation(host, "Channels");
    click(await ui.findByRole("button", { name: "Town Square" }));
    const restored = await ui.findByRole<HTMLTextAreaElement>("textbox", {
      name: "Message #Town Square…",
    });
    await waitFor(() => {
      if (restored.value !== message)
        throw Error("Recipient window lost the original draft");
    });
    openChannelNavigation(host, "Channels");
    const navigation = within(ui.getByRole("navigation", { name: "Channels" }));
    await navigation.findByRole("button", { name: "fixture-author" });
    await verifyGroup();
    await withVisibleTestWindow(verifyParticipantBack);
    await press("recipient-picker-complete");

    async function verifyParticipantBack() {
      openChannelNavigation(host, "Channels");
      click(await ui.findByRole("button", { name: "north, south" }));
      const origin = (await ui.findByText("Original group history")).closest(
        "article",
      );
      if (!origin) throw Error("Missing original reaction source");
      const badge = await within(origin).findByRole("button", {
        name: /^Reaction heart, 1/,
      });
      await waitFor(() => {
        const face = badge.querySelector(".post-reaction-face");
        if (face?.textContent !== "❤️")
          throw Error(
            "The published reaction did not render its standard emoji",
          );
        const count = badge.querySelector(":scope > span:last-child");
        if (count?.textContent !== "1")
          throw Error("The published reaction did not render its count");
        const expectedSize =
          0.78 *
          parseFloat(getComputedStyle(document.documentElement).fontSize);
        const style = getComputedStyle(badge);
        const box = badge.getBoundingClientRect();
        const gap =
          count.getBoundingClientRect().left -
          face.getBoundingClientRect().right;
        if (style.columnGap !== "4px" || Math.abs(gap - 4) > 0.05)
          throw Error(
            `The published reaction gap is ${gap}px (CSS ${style.columnGap}), expected 4px`,
          );
        const touch = matchMedia(
          "(max-width: 740px), (pointer: coarse)",
        ).matches;
        if (
          Math.abs(parseFloat(style.fontSize) - expectedSize) > 0.05 ||
          Math.abs(parseFloat(getComputedStyle(face).fontSize) - expectedSize) >
            0.05 ||
          box.height < (touch ? 36 : 24) ||
          (touch && box.width < 36)
        )
          throw Error("The published reaction lost its compact metrics");
      });
      const field = await ui.findByRole<HTMLTextAreaElement>("textbox", {
        name: /^Message .*north, south/,
      });
      const previousReply = field.value;
      const opener = within(origin).getByRole("button", {
        name: /^Message actions/,
      });
      click(opener);
      click(
        await within(document.body).findByRole("button", {
          name: "Reaction participants",
        }),
      );
      const roster = await within(document.body).findByRole("dialog", {
        name: "Reaction participants",
      });
      const person = await within(roster).findByRole("button", {
        name: "north @north",
      });
      click(person);
      const card = await within(document.body).findByRole("dialog", {
        name: "Profile",
      });
      if (card.hasAttribute("data-profile-anchor") === android)
        throw Error(
          "Reaction profiles must anchor on desktop and open in a phone sheet on Android",
        );
      await within(card).findByText("@north", { exact: true });
      await within(card).findByText("Away", { exact: true });
      const inset = window.innerWidth <= 740 ? 16 : 20;
      const body = card
        .querySelector(".profile-card-body")
        ?.getBoundingClientRect();
      const avatar = card
        .querySelector(".profile-card-avatar")
        ?.getBoundingClientRect();
      const name = within(card)
        .getByRole("heading", { level: 3 })
        .getBoundingClientRect();
      const facts = card
        .querySelector(".profile-card-facts")
        ?.getBoundingClientRect();
      const action = within(card)
        .getByRole("button", { name: "Send message" })
        .getBoundingClientRect();
      if (
        !body ||
        !avatar ||
        [
          avatar.top - body.top - inset,
          avatar.left - body.left - inset,
          body.right - action.right - inset,
          body.bottom - (facts ?? action).bottom - inset,
          avatar.top - name.top,
          avatar.width - 54,
          avatar.height - 54,
        ].some((difference) => Math.abs(difference) > 1)
      )
        throw Error(
          "The participant card lost its uniform insets or top-aligned avatar",
        );
      const details = card.querySelector<HTMLElement>(".profile-card-details");
      if (!details) throw Error("Missing scrollable profile details");
      const heading = within(card).getByRole("heading", { level: 3 });
      const close = within(card).getByRole("button", { name: "Close" });
      if (card.dataset.presentation === "task") {
        const back = within(card).getByRole("button", { name: "Back" });
        const oldDir = card.getAttribute("dir");
        const oldStyle = card.style.cssText;
        try {
          card.style.setProperty("--window-dialog-safe-left", "44px");
          card.style.setProperty("--window-dialog-safe-right", "44px");
          for (const dir of ["ltr", "rtl"]) {
            card.dir = dir;
            const sheet = card.getBoundingClientRect();
            for (const action of [back, close]) {
              const box = action.getBoundingClientRect();
              if (
                box.width < 44 ||
                box.height < 44 ||
                box.left < sheet.left + 44 ||
                box.right > sheet.right - 44
              )
                throw Error("Profile controls must fit inside the safe area");
            }
          }
        } finally {
          card.style.cssText = oldStyle;
          if (oldDir === null) card.removeAttribute("dir");
          else card.dir = oldDir;
        }
      }
      const oldMaxHeight = card.style.maxHeight;
      try {
        card.style.maxHeight = `${body.height - 32}px`;
        const headingTop = heading.getBoundingClientRect().top;
        const closeTop = close.getBoundingClientRect().top;
        details.scrollTop = details.scrollHeight;
        if (
          details.scrollTop < 1 ||
          Math.abs(heading.getBoundingClientRect().top - headingTop) > 1 ||
          Math.abs(close.getBoundingClientRect().top - closeTop) > 1
        )
          throw Error(
            "Scrolling profile details moved the name or dismissal control",
          );
      } finally {
        card.style.maxHeight = oldMaxHeight;
        details.scrollTop = 0;
      }
      await press("reaction-profile-back-list");
      await waitFor(() => {
        if (
          roster.getAttribute("aria-label") !== "Reaction participants" ||
          document.activeElement?.getAttribute("aria-label") !== "north @north"
        )
          throw Error(
            "Back did not restore the exact participant in the same reaction list",
          );
      });
      await press("reaction-profile-back-post");
      await waitFor(() => {
        if (
          roster.isConnected ||
          document.activeElement !== opener ||
          field.value !== previousReply
        )
          throw Error(
            "Back did not restore the published message and its draft",
          );
      });
    }

    async function verifyGroup() {
      async function visitSource() {
        openChannelNavigation(host, "Channels");
        click(await ui.findByRole("button", { name: "north, south" }));
        await ui.findByText("Original group history");
        return ui.findByRole<HTMLTextAreaElement>("textbox", {
          name: /^Message .*north, south/,
        });
      }
      const sourceDraft = await visitSource();
      type(sourceDraft, "This draft belongs to the original group");
      const heading = await ui.findByRole<HTMLButtonElement>("button", {
        name: /^Channel menu, .*north, south/,
      });
      const initialHeight = window.visualViewport?.height;
      async function openGroup() {
        click(heading);
        const regroup = await ui.findByRole("menuitem", {
          name: "Conversation with different people…",
        });
        const previous = regroup.previousElementSibling;
        if (previous?.textContent !== "Members")
          throw Error("Group action must follow Members");
        click(regroup);
        const panel = await ui.findByRole("dialog", {
          name: "Conversation with different people",
        });
        const controls = within(panel);
        const search = controls.getByRole<HTMLInputElement>("searchbox", {
          name: "Find people",
        });
        if (android && document.activeElement === search)
          throw Error(
            "Opening the group picker focused Android search without a tap",
          );
        return { panel, controls, search };
      }
      function checkSelected(panel: HTMLElement) {
        const selected = within(panel)
          .getAllByRole<HTMLInputElement>("checkbox")
          .filter((input) => input.checked);
        if (
          selected
            .map((input) => input.getAttribute("aria-label"))
            .join(",") !== "north,south"
        )
          throw Error("The confirmed North and South roster was not selected");
      }
      async function atSource() {
        await waitFor(() => {
          if (
            document.activeElement !== heading ||
            sourceDraft.value !== "This draft belongs to the original group"
          )
            throw Error(
              "Group cancel lost the original heading focus or draft",
            );
        });
      }
      const firstGroup = await openGroup();
      const retry = await firstGroup.controls.findByRole("button", {
        name: "Retry",
      });
      if (
        firstGroup.controls.queryByRole("checkbox") ||
        document.activeElement !== retry
      )
        throw Error("A partial roster showed a name or lost Retry focus");
      click(retry);
      await firstGroup.controls.findByText("Same people · this conversation");
      checkSelected(firstGroup.panel);
      if (
        android &&
        (document.activeElement === firstGroup.search ||
          window.visualViewport?.height !== initialHeight)
      )
        throw Error("Roster retry opened the Android keyboard");
      click(
        firstGroup.controls.getByRole("button", {
          name: "Return to the conversation",
        }),
      );
      await atSource();

      const keyboardGroup = await openGroup();
      await keyboardGroup.controls.findByText(
        "Same people · this conversation",
      );
      if (android) {
        const { left, top, width, height } =
          keyboardGroup.search.getBoundingClientRect();
        const x = Math.round((left + width / 2) * devicePixelRatio);
        const y = Math.round((top + height / 2) * devicePixelRatio);
        await press(`recipient-picker-ime-back&case=${x},${y}`);
        if (!keyboardGroup.panel.hasAttribute("open"))
          throw Error("Android IME Back closed the group picker");
      }
      await press("recipient-picker-back");
      await atSource();

      const nextGroup = await openGroup();
      await nextGroup.controls.findByText("Same people · this conversation");
      checkSelected(nextGroup.panel);
      click(
        await nextGroup.controls.findByRole("checkbox", { name: "remote" }),
      );
      click(
        nextGroup.controls.getByRole("button", { name: "Open conversation" }),
      );
      await nextGroup.controls.findByText(
        "Conversation created. Couldn’t refresh the sidebar to open it.",
      );
      click(nextGroup.controls.getByRole("button", { name: "Retry opening" }));
      await ui.findByText("Different group history");
      if (ui.queryByText("Original group history"))
        throw Error("Opening a different group kept the old history visible");
      const newDraft = await ui.findByRole<HTMLTextAreaElement>("textbox", {
        name: /^Message .*north, remote, south/,
      });
      if (
        newDraft.value ||
        (android && window.visualViewport?.height !== initialHeight)
      )
        throw Error(
          "The new group inherited the source draft or opened Android IME",
        );
      const restoredGroup = await visitSource();
      await waitFor(() => {
        if (restoredGroup.value !== "This draft belongs to the original group")
          throw Error(
            "The original group's composer did not restore its draft",
          );
      });
    }
  } finally {
    root.unmount();
    host.remove();
    await control.close();
  }
}
