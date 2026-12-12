import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { isMobile } from "../../src/build-platform.ts";
import { workspaceWidthClass } from "../../src/channels/pane-widths.ts";
import { TeamProfileDialog } from "../../src/channels/TeamProfileDialog.tsx";
import type { WorkspaceConnection } from "../../src/channels/use-workspace-read.ts";
import "../../src/channels/channel-directory.css";

export async function checkTeamSettingsSections() {
  const host = document.createElement("div");
  const opener = document.createElement("button");
  opener.type = "button";
  document.body.append(opener, host);
  const root = createRoot(host);
  const ui = within(host);
  const compact =
    isMobile || workspaceWidthClass(window.innerWidth) === "compact";
  const teamId = "t".repeat(26);
  const original = {
    displayName: "Север",
    description: "Общие каналы команды.",
  };
  const firstLink = "https://chat.example.test/invite/before";
  const updatedLink = "https://chat.example.test/invite/after";
  const iconUrl = URL.createObjectURL(
    new Blob(
      [
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#1466bb"/></svg>',
      ],
      { type: "image/svg+xml" },
    ),
  );
  const iconAddress = { url: iconUrl, result: async () => null };
  const iconAccount = {
    lifetime: new AbortController().signal,
    imageSources: {
      peek: () => iconAddress,
      acquire: async () => iconAddress,
    },
    async readTeamIconVersion() {
      return 1;
    },
    async chooseTeamIcon() {
      throw Error("The sections fixture must not upload an icon");
    },
    async removeTeamIcon() {
      throw Error("The sections fixture must not remove an icon");
    },
  };
  let invitationUrl = firstLink;
  const verifications = new Map();
  const invalidatedLinks = new Map();
  const iconVerifications = new Map();
  const linkVerifications = new Map();
  let profile = original;
  let membership = {
    allowOpenInvite: true,
    allowedDomains: "example.test",
    groupConstrained: false,
    policyEnforced: false,
  };
  let accessWrites = 0;
  let profileWrites = 0;
  const account = {
    async readTeamProfile() {
      return profile;
    },
    async patchTeamProfile(_teamId, changes) {
      profile = { ...profile, ...changes };
      profileWrites++;
      return { kind: "applied", profile };
    },
    async readTeamAccess() {
      return { ...membership, invitationUrl };
    },
    async readTeamInviteLink() {
      return invitationUrl;
    },
    async regenerateTeamInviteLink() {
      throw Error("The access fixture must not regenerate an invitation");
    },
    async patchTeamAccess(_teamId, _original, draft) {
      membership = { ...membership, ...draft };
      invitationUrl = updatedLink;
      accessWrites++;
      return { kind: "unconfirmed" };
    },
  } satisfies Pick<
    WorkspaceConnection,
    | "readTeamProfile"
    | "patchTeamProfile"
    | "readTeamAccess"
    | "patchTeamAccess"
    | "readTeamInviteLink"
    | "regenerateTeamInviteLink"
  >;
  const open = () =>
    flushSync(() =>
      root.render(
        <TeamProfileDialog
          teamId={teamId}
          account={account}
          menuName={original.displayName}
          language="ru"
          allowed
          compact={compact}
          online
          icon={{
            account: iconAccount,
            name: original.displayName,
            version: 1,
            verifications: iconVerifications,
          }}
          access={{
            account,
            verifications,
            invalidatedLinks,
          }}
          inviteRotation={{
            account,
            verifications: linkVerifications,
            invalidatedLinks,
          }}
          refresh={async () => true}
          opener={opener}
          close={() => root.render(null)}
          sessionIssue={() => {
            throw Error("Unexpected settings session error");
          }}
        />,
      ),
    );
  function section(name: string) {
    if (compact) {
      const back = ui.queryByRole("button", {
        name: "Назад к разделам настроек команды",
      });
      if (back) flushSync(() => back.click());
    }
    const option = ui.getByRole(compact ? "button" : "tab", { name });
    flushSync(() => option.click());
  }
  try {
    open();
    let dialog = ui.getByRole("dialog");
    if (compact && ui.queryByRole("button", { name: "Сохранить" }))
      throw Error("The section list has a save action");
    const icon = compact
      ? undefined
      : await waitFor(() => {
          const image = dialog.querySelector(".team-icon-editor img");
          if (
            !(image instanceof HTMLImageElement) ||
            !image.naturalWidth ||
            getComputedStyle(image).visibility !== "visible"
          )
            throw Error("The team icon did not appear in Info");
          return image;
        });
    section("Доступ");
    if (icon && getComputedStyle(icon).visibility !== "hidden")
      throw Error("The loaded team icon is visible in Access");
    const checkbox = await ui.findByRole<HTMLInputElement>("checkbox", {
      name: "Разрешить открытое вступление",
    });
    await ui.findByText(firstLink);
    checkbox.click();
    section("О команде");
    if (icon && getComputedStyle(icon).visibility !== "visible")
      throw Error("The loaded team icon did not return in Info");
    const description = await ui.findByDisplayValue(original.description);
    fireEvent.input(description, { target: { value: "Новое описание." } });
    ui.getByRole("button", { name: "Сохранить" }).click();
    await ui.findByText("Сведения сохранены.");
    if (accessWrites > 0 || profileWrites !== 1)
      throw Error("Saving the profile sent a write for another section");

    section("Доступ");
    const save = ui.getByRole("button", { name: "Сохранить" });
    if (checkbox.checked || !checkbox.isConnected)
      throw Error("Changing sections lost the membership draft");
    const originalHeight = dialog.getBoundingClientRect().height;
    // Keep the footer in view when space is limited by the window or keyboard.
    dialog.style.height = "min(225px, 100dvh)";
    const sheet = dialog.getBoundingClientRect();
    const action = save.getBoundingClientRect();
    if (
      action.height < (compact ? 44 : 1) ||
      action.top < sheet.top ||
      action.bottom > sheet.bottom
    )
      throw Error("The access save action is clipped in a short dialog");
    if (originalHeight > 225 && sheet.height >= originalHeight)
      throw Error("The short settings layout was not exercised");
    save.click();
    const verificationMessage =
      "Нет ответа. Проверьте, сохранились ли настройки.";
    await ui.findByText(verificationMessage);
    flushSync(() => ui.getByRole("button", { name: "Закрыть" }).click());
    open();
    dialog = ui.getByRole("dialog");
    dialog.style.height = "min(225px, 100dvh)";
    section("Доступ");
    const check = ui.getByRole("button", {
      name: "Проверить",
      description: verificationMessage,
    });
    const notice = ui.getByText(verificationMessage);
    await waitFor(() => {
      const scroll = notice
        .closest(".create-channel-fields")
        ?.getBoundingClientRect();
      const feedback = notice.getBoundingClientRect();
      if (
        !scroll ||
        feedback.top >= scroll.bottom ||
        feedback.bottom <= scroll.top
      )
        throw Error(
          "The verification notice is outside the visible form after reopening",
        );
    });
    const rootStyle = document.documentElement.style;
    const font = rootStyle.fontSize;
    const insetName = "--android-navigation-bottom";
    const inset = rootStyle.getPropertyValue(insetName);
    rootStyle.fontSize = "200%";
    rootStyle.setProperty(insetName, "24px");
    try {
      const viewport = dialog.getBoundingClientRect();
      const bounds = check.getBoundingClientRect();
      if (
        bounds.height < (compact ? 44 : 1) ||
        bounds.top < viewport.top ||
        bounds.bottom >
          viewport.bottom -
            Number.parseFloat(getComputedStyle(dialog).paddingBottom)
      )
        throw Error(
          "The access check action is clipped by verification feedback",
        );
    } finally {
      rootStyle.fontSize = font;
      if (inset) rootStyle.setProperty(insetName, inset);
      else rootStyle.removeProperty(insetName);
      dialog.style.removeProperty("height");
    }
    check.click();
    await ui.findByText("Доступ сохранён.");
    await ui.findByText(updatedLink);
    if (membership.allowOpenInvite || accessWrites !== 1)
      throw Error("Saving access did not commit the membership change");
    flushSync(() => ui.getByRole("button", { name: "Закрыть" }).click());
    open();
    section("Доступ");
    const stored = await ui.findByRole<HTMLInputElement>("checkbox");
    if (stored.checked)
      throw Error("Reopening settings lost the saved membership");
  } finally {
    root.unmount();
    URL.revokeObjectURL(iconUrl);
    opener.remove();
    host.remove();
  }
}
