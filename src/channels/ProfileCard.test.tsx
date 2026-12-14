import "./workspace-dom.test-utils.ts";
import { render, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { channelProfile } from "../mattermost/channel-profiles.ts";
import { ProfileCard } from "./ProfileCard.tsx";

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
