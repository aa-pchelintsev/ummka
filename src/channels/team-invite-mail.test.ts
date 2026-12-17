import { expect, test } from "vitest";
import { type MailOutcome, mailOutcomes } from "./team-invite-mail.ts";

test("only attempted addresses change, regardless of receipt order", () => {
  const previous = new Map<string, MailOutcome>([
    ["earlier", "accepted"],
    ["retry", "unconfirmed"],
  ]);
  const next = mailOutcomes(previous, ["retry", "new", "missing"], {
    kind: "results",
    results: new Map([
      ["new", "accepted"],
      ["retry", "refused"],
    ]),
  });
  expect([...next]).toEqual([
    ["earlier", "accepted"],
    ["retry", "retryRefused"],
    ["new", "accepted"],
    ["missing", "unconfirmed"],
  ]);
  expect([...previous]).toEqual([
    ["earlier", "accepted"],
    ["retry", "unconfirmed"],
  ]);
});

test("a blanket refusal cannot settle a previous uncertain attempt", () => {
  const unknown = mailOutcomes(new Map(), ["retry"]);
  const refused = mailOutcomes(unknown, ["retry", "new"], { kind: "disabled" });
  expect([...refused]).toEqual([
    ["retry", "retryRefused"],
    ["new", "refused"],
  ]);
  expect(mailOutcomes(refused, ["retry"], { kind: "unauthorized" })).toEqual(
    refused,
  );
  expect(mailOutcomes(refused, ["new"]).get("new")).toBe("unconfirmed");
});
