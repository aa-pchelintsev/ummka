import { expect, test } from "vitest";
import { conversationLabels, roomHeading } from "./conversation-labels.ts";

const user = "u".repeat(26);
const peer = "p".repeat(26);
const direct = {
  kind: "D",
  name: `${user}__${peer}`,
  displayName: "",
  deleteAt: 0,
};

test("a direct composer waits for a display name, including in Russian", () => {
  const opening = conversationLabels(direct, user, "ru", null);
  expect(opening.composer()).toBe("Написать сообщение…");
  const ready = conversationLabels(direct, user, "ru", () => "Мари");
  expect(ready.description).toBe("Личная переписка");
  expect(ready.composer()).toBe("Сообщение для Мари…");
  expect(ready.partner).toBe(peer);
});

test("archive takes priority over self in the description and hides the profile", () => {
  const archived = { ...direct, name: `${user}__${user}`, deleteAt: 1 };
  const labels = conversationLabels(archived, user, "ru", null);
  expect(labels.description).toBe("Канал в архиве");
  expect(labels.partner).toBeNull();
});

test("an unresolved group identifier never becomes the composer label", () => {
  const group = { ...direct, kind: "G", name: "group-id" };
  expect(conversationLabels(group, user, "en", (r) => r.name).composer()).toBe(
    "Write a message…",
  );
});

test.each([
  ["O", "# Home"],
  ["P", "# Home"],
  ["D", "Home"],
  ["G", "Home"],
])("only named channels get a hash in headings (%s)", (kind, expected) => {
  expect(roomHeading("Home", kind)).toBe(expected);
});
