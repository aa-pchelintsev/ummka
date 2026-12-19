import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { openNativeRestConnection } from "../../src/mattermost/native-rest.ts";

export async function checkOwnPresenceMenu(
  host: HTMLElement,
  draft: HTMLTextAreaElement,
  controlPort: string,
) {
  const ui = within(host);
  const signedResult = { container: host, timeout: 7000 };
  const original = draft.value;
  const avatar = await ui
    .findByRole("button", { name: "Account", description: "Out of office" })
    .catch(() => {
      const account = ui.queryByRole("button", { name: "Account" });
      throw Error(
        `Signed presence was not visible: document=${document.visibilityState}, online=${navigator.onLine}, profile=${account?.dataset.profile ?? "missing"}`,
      );
    });
  const click = (target: HTMLElement) =>
    flushSync(() => fireEvent.click(target));
  async function openPresence(status: string) {
    click(avatar);
    const account = within(await ui.findByRole("dialog"));
    click(account.getByRole("button", { name: "Status " + status }));
    return within(await ui.findByRole("dialog", { name: "Status" }));
  }
  async function openDuration(choices: ReturnType<typeof within>) {
    click(choices.getByRole("button", { name: "Do not disturb" }));
    return within(await ui.findByRole("dialog", { name: "Do not disturb" }));
  }
  const selections = await openPresence("Out of office");
  const duration = await openDuration(selections);
  const trigger = duration.getByRole("button", { name: "1 hour" });
  const android = navigator.userAgent.includes("Android");
  if (
    document.activeElement !== trigger ||
    trigger.getBoundingClientRect().height < (android ? 44 : 32)
  )
    throw Error("The status duration default, target or focus changed");

  const control = await openNativeRestConnection(
    `https://127.0.0.1:${controlPort}`,
  );

  async function pressBack(step: string) {
    const result = await control.fetchApi(
      `${control.basePath}/api/v4/system/ping?step=presence-back&case=${step}`,
    );
    if (result.status !== 204)
      throw Error(`Native presence Back was not delivered in ${step}`);
  }
  try {
    fireEvent.keyDown(trigger, { key: "End" });
    if (
      document.activeElement !==
      duration.getByRole("button", { name: "Until I turn it off" })
    )
      throw Error("End did not reach the final duration");
    click(duration.getByRole("button", { name: "2 hours" }));
    const warning = within(
      await ui.findByRole("dialog", { name: "Turn off automatic replies?" }),
    );
    if (
      document.activeElement !==
      warning.getByRole("button", { name: "Keep Out of Office" })
    )
      throw Error(
        "The safe action did not receive initial focus for timed DND",
      );
    await pressBack("warning");
    await waitFor(() => {
      if (
        document.activeElement !==
        within(ui.getByRole("dialog", { name: "Do not disturb" })).getByRole(
          "button",
          { name: "2 hours" },
        )
      )
        throw Error(
          "Native Back did not return from the warning to the chosen duration",
        );
    });
    await pressBack("form");
  } finally {
    await control.close();
  }
  const returned = within(await ui.findByRole("dialog", { name: "Status" }));
  if (
    document.activeElement !==
    returned.getByRole("button", { name: "Do not disturb" })
  )
    throw Error("Native Back did not restore the chosen presence option");
  flushSync(() =>
    fireEvent.click(returned.getByRole("button", { name: "Away" })),
  );
  const warning = within(
    await ui.findByRole("dialog", { name: "Turn off automatic replies?" }),
  );
  if (
    document.activeElement !==
    warning.getByRole("button", { name: "Keep Out of Office" })
  )
    throw Error("The safe action did not receive initial focus");
  flushSync(() =>
    fireEvent.click(warning.getByRole("button", { name: "Change to “Away”" })),
  );
  const check = await waitFor(() => {
    const button = warning.getByRole("button", { name: "Check" });
    if (button.getAttribute("aria-disabled") === "true")
      throw Error("The status result check is still disabled");
    return button;
  }, signedResult);
  if (
    !warning.getByRole("alert").textContent?.includes("unclear") ||
    !avatar.dataset.tooltip?.includes("Out of office")
  )
    throw Error(
      "The lost status reply was treated as a refusal or confirmation",
    );
  flushSync(() => fireEvent.click(check));
  await waitFor(() => {
    if (ui.queryByRole("dialog"))
      throw Error("The status confirmation did not close after checking Away");
    if (
      ui.getByRole("button", { name: "Account", description: "Away" }) !==
      avatar
    )
      throw Error("The confirmed status change replaced the account control");
    if (document.activeElement !== avatar)
      throw Error("The confirmed status change did not restore account focus");
    if (
      draft.value !== original ||
      ui.getByRole("textbox", { name: "Message #Town Square…" }) !== draft
    )
      throw Error(
        "The confirmed status change did not retain the channel draft",
      );
    if (!ui.queryByText("Status is “Away”. Automatic replies turned off."))
      throw Error("The confirmed status change did not announce Away");
  }, signedResult);

  const dnd = await openDuration(await openPresence("Away"));
  click(dnd.getByRole("button", { name: "Until I turn it off" }));
  await waitFor(() => {
    if (
      ui.queryByRole("dialog") ||
      ui.getByRole("button", {
        name: "Account",
        description: "Do not disturb",
      }) !== avatar ||
      document.activeElement !== avatar ||
      draft.value !== original
    )
      throw Error(
        "The signed DND change lost the account focus or original draft",
      );
  }, signedResult);
}
