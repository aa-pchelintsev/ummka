import { expect, test } from "vitest";
import {
  appendSearchFilter,
  changeSearchScope,
  hasSubmittedSearchDate,
  insertSearchValue,
  mattermostSearchTerms,
  removeSearchConditions,
  searchConditions,
  searchFilterAt,
} from "./search-conditions.ts";
import { searchDays } from "./search-days.ts";

test("reads submitted date flags the same way as the Mattermost server", () => {
  expect(hasSubmittedSearchDate('"summer on:2026-07-01')).toBe(true);
  expect(hasSubmittedSearchDate('"summer on:2026-07-01"')).toBe(false);
  expect(hasSubmittedSearchDate("from: on:2026-07-01 summer")).toBe(false);
  expect(hasSubmittedSearchDate("summer -Before: 2026-07-01")).toBe(true);
});

test("finds Mattermost qualifiers at their real offsets and leaves literal text intact", () => {
  const raw =
    '"обзор  in:literal" from: "someone else" free In:#room -channel:old on:2026-11-17 ext:pdf -"some words"';
  const chips = searchConditions(raw);
  expect(
    chips.map(({ key, value, excluded }) => [key, value, excluded]),
  ).toEqual([
    ["from", "someone else", false],
    ["in", "#room", false],
    ["channel", "old", true],
    ["on", "2026-11-17", false],
    ["ext", "pdf", false],
    ["word", "some words", true],
  ]);
  expect(changeSearchScope(raw)).toEqual({
    terms: '"обзор  in:literal" free on:2026-11-17 ext:pdf -"some words"',
    removed: ['from: "someone else"', "In:#room", "-channel:old"],
  });
  const duplicate = "in:release alpha in:release beta";
  expect(
    removeSearchConditions(duplicate, [searchConditions(duplicate)[1]]),
  ).toBe("in:release alpha beta");
});

test("fills only the qualifier at the caret and keeps its sign, quotes and suffix", () => {
  const text = '"from:bogus" from:ann -from:"bo an" end';
  expect(searchFilterAt(text, 7)).toBeNull();
  const token = searchFilterAt(text, text.indexOf("bo an") + 2);
  if (!token) throw Error("Missing active filter");
  expect(token.prefix).toBe("bo");
  const next = insertSearchValue(text, token, "bob");
  expect(next.terms).toBe('"from:bogus" from:ann -from:"bob" end');
  expect(next.terms.slice(next.caret)).toBe("end");
  expect(changeSearchScope("text on:2026-01-01 in:")).toEqual({
    terms: "text on:2026-01-01",
    removed: ["in:"],
  });
});

test("completes a spaced value from the colon and preserves the next condition", () => {
  for (const caret of [6, 7, 8, 10]) {
    const terms = '-from:  "bo an" end';
    const token = searchFilterAt(terms, caret);
    if (!token) throw Error("Missing spaced author");
    expect(insertSearchValue(terms, token, "bob")).toEqual({
      terms: '-from:  "bob" end',
      caret: 14,
    });
  }
  const terms = "from: in:town";
  const token = searchFilterAt(terms, 5);
  if (!token) throw Error("Missing incomplete author");
  expect(insertSearchValue(terms, token, "bob").terms).toBe("from:bob in:town");
});

test("refining replaces only the unfinished suffix", () => {
  expect(appendSearchFilter('release "from:"   -from:"" in:  ', "on:")).toBe(
    'release "from:"   on:',
  );
  expect(appendSearchFilter('release from: "anna"  ', "in:")).toBe(
    'release from: "anna"  in:',
  );
  expect(appendSearchFilter('release "literal from:"', "in:")).toBe(
    'release "literal from:" in:',
  );
});

test("sends single-token flag values unquoted without editing literal phrases or merging their neighbors", () => {
  expect(
    mattermostSearchTerms(
      '"from:literal" -on: "2024-02-29"after:"2024-01-01" before:"2024-03-01" from:"anna" in:"general" ext:"pdf"',
    ),
  ).toBe(
    '"from:literal" -on: 2024-02-29 after:2024-01-01 before:2024-03-01 from:anna in:general ext:pdf',
  );
  expect(mattermostSearchTerms('release -"two words" in:"two words"')).toBe(
    'release -"two words" in:"two words"',
  );
});

test("date choices use the calendar even for months without loaded messages", () => {
  expect(searchDays("2024-02-2", "2026-12-04")).toEqual([
    "2024-02-29",
    "2024-02-28",
    "2024-02-27",
    "2024-02-26",
    "2024-02-25",
    "2024-02-24",
  ]);
  expect(searchDays("2026-12", "2026-12-04")).toHaveLength(4);
  expect(searchDays("2024-02-30", "2026-12-04")).toEqual([]);
  expect(searchDays("2026-13", "2026-12-04")).toEqual([]);
});
