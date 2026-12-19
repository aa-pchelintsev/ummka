import "./workspace-dom.test-utils.ts";
import { render, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { HideGuestTags } from "./display-preferences.ts";
import { ProfileCard } from "./ProfileCard.tsx";

afterEach(() => {
  vi.restoreAllMocks();
});

test("the last activity and pending status scroll with profile actions", () => {
  const view = render(
    <ProfileCard
      name="Vera"
      title="Vera"
      username="vera"
      language="en"
      note="Refreshing profile"
      lastActiveTime
      lastActivityAt={1700000000000}
    >
      <button type="button">Send message</button>
    </ProfileCard>,
  );
  const details = view
    .getByRole("button", { name: "Send message" })
    .closest<HTMLElement>(".profile-card-details");
  if (!details) throw Error("Missing scrollable profile details");
  expect(within(details).getByText(/Last online/)).toBeTruthy();
  expect(within(details).getByRole("status").textContent).toBe(
    "Refreshing profile",
  );
  expect(within(details).queryByRole("heading")).toBeNull();
});

test("bot profiles keep their activity without reserving an email row", () => {
  const view = render(
    <ProfileCard
      name="Builder"
      title="Builder"
      language="en"
      profile={channelProfile({
        id: "b".repeat(26),
        username: "build",
        isBot: true,
      })}
      presence="online"
      refreshing
    >
      <button type="button">Send message</button>
    </ProfileCard>,
  );
  expect(within(view.container).getByRole("heading").textContent).toBe(
    "Builder",
  );
  expect(
    within(view.container).getByText("Bot").parentElement?.textContent,
  ).toBe("Bot");
  const facts = within(view.container)
    .getByText("Online")
    .closest(".profile-card-facts");
  expect(facts?.hasAttribute("data-rows")).toBe(false);
  expect(facts?.childElementCount).toBe(1);
});

test("the guest role follows the handle and respects the workspace policy", () => {
  const card = (
    <ProfileCard
      name="Vera"
      title="Vera"
      username="vera"
      language="en"
      profile={channelProfile({
        id: "v".repeat(26),
        username: "vera",
        roles: "system_guest",
      })}
    >
      <button type="button">Send message</button>
    </ProfileCard>
  );
  const view = render(<HideGuestTags value={false}>{card}</HideGuestTags>);
  const ui = within(view.container);
  expect(ui.getByRole("heading", { name: "Vera Guest" }).textContent).toBe(
    "Vera",
  );
  expect(ui.getByText("Guest").previousElementSibling).toBe(
    ui.getByText("@vera"),
  );
  view.rerender(<HideGuestTags value>{card}</HideGuestTags>);
  expect(ui.queryByText("Guest")).toBeNull();
  expect(ui.getByRole("heading", { name: "Vera" })).toBeTruthy();
  expect(ui.getByText("@vera")).toBeTruthy();
});

test.each(["vera@example.org", undefined])(
  "the contact read keeps the same action and only exposes a confirmed address (%s)",
  (email) => {
    const profile = channelProfile({ id: "v".repeat(26), username: "vera" });
    const renderCard = (pending: boolean) => (
      <ProfileCard
        name="Vera"
        title="Vera"
        username="vera"
        language="en"
        presence="online"
        timeZone="UTC"
        lastActiveTime
        refreshing={pending}
        profile={
          pending
            ? profile
            : {
                ...profile,
                cardDetails: { email, systemAdmin: true, showLastActive: true },
              }
        }
      >
        <button type="button">Message Vera</button>
      </ProfileCard>
    );
    const view = render(renderCard(true));
    const button = within(view.container).getByRole("button", {
      name: "Message Vera",
    });
    button.focus();
    const facts = view.container.querySelector(".profile-card-facts");
    expect(facts?.getAttribute("data-rows")).toBe("2");
    expect(view.container.querySelector(".profile-card-pending")).toBeTruthy();
    expect(view.container.querySelector(".profile-card-email")).toBeNull();
    view.rerender(renderCard(false));
    expect(document.activeElement).toBe(button);
    expect(facts?.getAttribute("data-rows")).toBe("2");
    expect(view.container.querySelector(".profile-card-pending")).toBeNull();
    expect(
      view.container.querySelector(".profile-card-email bdi")?.textContent,
    ).toBe(email);
    expect(
      view.container.querySelector(".profile-card-last-active")?.textContent,
    ).toBe("Online");
    expect(
      view.container.querySelector(".profile-card-username")?.textContent,
    ).toContain("System Admin");
  },
);

test("losing profile access returns focus from a clipped address to the heading", () => {
  vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(
    function (this: Element) {
      return this.matches(".profile-card-email bdi") ? 480 : 0;
    },
  );
  const email = "vera.operations@example.org";
  const profile = {
    ...channelProfile({ id: "v".repeat(26), username: "vera" }),
    cardDetails: { email, systemAdmin: false, showLastActive: false },
  };
  const view = render(
    <ProfileCard name="Vera" title="Vera" language="en" profile={profile}>
      <button type="button">Message Vera</button>
    </ProfileCard>,
  );
  const target = within(view.container).getByText(email);
  expect(target.tabIndex).toBe(0);
  target.focus();
  expect(document.activeElement).toBe(target);
  view.rerender(
    <ProfileCard title="Profile unavailable" language="en">
      {null}
    </ProfileCard>,
  );
  expect(document.activeElement).toBe(
    within(view.container).getByRole("heading", {
      name: "Profile unavailable",
    }),
  );
});
