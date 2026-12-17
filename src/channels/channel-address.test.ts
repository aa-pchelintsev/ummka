import { expect, test } from "vitest";
import {
  channelAddressIssue,
  suggestChannelAddress,
} from "./channel-address.ts";

test.each([
  ["  Café Déjà-Vu  ", "cafe-deja-vu"],
  ["Straẞe · Æther", "strasse--aether"],
  ["Release  /  QA", "release----qa"],
  ["Design_2", "design_2"],
  ["- Channel -", "channel"],
  ["Только кириллица", ""],
  ["🧊 北海道", ""],
])("suggests the WebApp address for %s", (title, expected) => {
  expect(suggestChannelAddress(title)).toBe(expected);
});

test.each([
  ["a", null],
  ["0", null],
  ["v2_api-ui", null],
  ["a".repeat(64), null],
  ["a".repeat(65), "invalid"],
  [`${"a".repeat(26)}__${"b".repeat(26)}`, "reserved"],
  [`${"A".repeat(26)}__${"b".repeat(26)}`, "reserved"],
  ["ops__archive", null],
  ["_a", "invalid"],
  ["z-", "invalid"],
  ["", "empty"],
  ["one\n", "invalid"],
  ["A", "invalid"],
  ["альфа", "invalid"],
  ["a.b", "invalid"],
])("validates the explicit channel address %s", (value, expected) => {
  expect(channelAddressIssue(value)).toBe(expected);
});
