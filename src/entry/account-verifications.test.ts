import { expect, test } from "vitest";
import { createAccountVerifications } from "./account-verifications.ts";

test("keeps team and formatting verifications with a single saved account session", () => {
  const verifications = createAccountVerifications();
  const server = "https://example.test";
  const account = verifications.bind(server, "admin");
  account.formatting.set("post", { hidden: true, queued: false });
  account.teams.icons.set("team", { action: "upload", applied: false });
  account.teams.invitationLinks.set("team", { previous: "link" });
  account.teams.invalidatedInvitationLinks.set("team", new Set(["link"]));

  expect(verifications.bind(`${server}/`, "admin")).toBe(account);
  expect(
    verifications.bind("https://other.example.test", "admin").teams.icons.size,
  ).toBe(0);
  expect(
    verifications.bind("https://other.example.test", "admin").teams
      .invalidatedInvitationLinks.size,
  ).toBe(0);
  verifications.retire(server, "previous-user");
  expect(verifications.bind(server, "admin").teams.icons.get("team")).toEqual({
    action: "upload",
    applied: false,
  });

  expect(
    verifications.bind("https://other.example.test", "admin").formatting.size,
  ).toBe(0);
  expect(
    verifications.bind(server, "admin").formatting.get("post")?.queued,
  ).toBe(false);
  const replacement = verifications.bind(server, "new-user");
  expect(replacement.formatting.size).toBe(0);
  expect(replacement.teams.icons.size).toBe(0);
  expect(replacement.teams.invitationLinks.size).toBe(0);
  expect(replacement.teams.invalidatedInvitationLinks.size).toBe(0);
  replacement.teams.icons.set("team", { action: "removal", applied: true });
  replacement.formatting.set("comment", { hidden: true });
  verifications.retire(server, "new-user");
  expect(verifications.bind(server, "new-user").formatting.size).toBe(0);
  expect(verifications.bind(server, "new-user").teams.icons.size).toBe(0);
});
