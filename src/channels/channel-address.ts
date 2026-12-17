import { latinChannelLetters } from "./channel-address-letters.ts";

let latinReplacements: Map<string, string> | undefined;

function foldLetter(char: string) {
  if (!latinReplacements) {
    latinReplacements = new Map();
    for (const [folded, letters] of Object.entries(latinChannelLetters)) {
      for (const letter of letters) latinReplacements.set(letter, folded);
    }
  }
  return latinReplacements.get(char) ?? char;
}

export function suggestChannelAddress(title: string): string {
  return title
    .replace(/\P{ASCII}/gu, foldLetter)
    .trim()
    .replace(/-/g, " ")
    .replace(/[^\w\s]/g, "")
    .toLowerCase()
    .replace(/\s/g, "-")
    .replace(/^-+|-+$/g, "");
}

export type ChannelAddressIssue = "empty" | "reserved" | "invalid";

export function channelAddressIssue(value: string): ChannelAddressIssue | null {
  if (!value) return "empty";
  if (/^.{26}__.{26}$/.test(value)) return "reserved";
  return value.length <= 64 &&
    /^[a-z0-9]/.test(value) &&
    /[a-z0-9]$/.test(value) &&
    !/[^a-z0-9_-]/.test(value)
    ? null
    : "invalid";
}
