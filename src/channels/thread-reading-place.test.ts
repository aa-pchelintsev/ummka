import { expect, onTestFinished, test } from "vitest";
import { firstVisibleThreadReply } from "./thread-reading-place.ts";

function replies() {
  const pane = document.createElement("section");
  let reads = 0;
  let y = 16;
  const rows = Array.from({ length: 240 }, (_, index) => {
    const reply = document.createElement("div");
    reply.className = "thread-reply";
    const row = document.createElement("article");
    row.dataset.postId = String(index);
    reply.append(row);
    pane.append(reply);
    const box = new DOMRect(0, y, 400, 18 + (index % 9) * 4.5);
    y = box.bottom + (index % 5 === 0 ? 24 : 0);
    row.getBoundingClientRect = () => {
      reads++;
      return box;
    };
    return { row, box };
  });
  return { pane, rows, reads: () => reads };
}

test("thread anchors match a forward scan across gaps, partial rows and exact edges", () => {
  const { pane, rows } = replies();
  for (const { box } of rows) {
    for (const top of [box.top, box.bottom - 0.25, box.bottom]) {
      const bounds = new DOMRect(0, top, 400, 12);
      const expected = rows.find(
        ({ box }) => box.bottom > top && box.top < bounds.bottom,
      );
      const actual = firstVisibleThreadReply(pane, bounds);
      expect(actual?.row).toBe(expected?.row);
      expect(actual?.top).toBe(expected?.box.top);
    }
  }
});

test("finding a late reply takes logarithmically many measurements, and the first takes one", () => {
  const { pane, rows, reads } = replies();
  expect(firstVisibleThreadReply(pane, rows[0].box)?.row).toBe(rows[0].row);
  expect(reads()).toBe(1);
  const last = rows[rows.length - 1];
  expect(firstVisibleThreadReply(pane, last.box)?.row).toBe(last.row);
  expect(reads() - 1).toBeLessThanOrEqual(
    1 + Math.ceil(Math.log2(rows.length)),
  );
});

test("selection motion does not change the stored offset of an entering reply", () => {
  const { pane, rows } = replies();
  const { row, box } = rows[120];
  document.body.append(pane);
  onTestFinished(() => pane.remove());
  const wrapper = row.parentElement as HTMLElement;
  wrapper.dataset.selectionEnter = "";
  wrapper.style.translate = "0px 32px";
  row.getBoundingClientRect = () =>
    new DOMRect(0, box.top + 32, 400, box.height);
  const found = firstVisibleThreadReply(
    pane,
    new DOMRect(0, box.top + 2, 400, 20),
  );
  expect(found?.row).toBe(row);
  expect(found?.top).toBe(box.top);
  expect(found?.shift).toBe(32);
});

test("a reply without a layout box cannot hide an earlier visible reply", () => {
  const { pane, rows } = replies();
  rows[120].row.getBoundingClientRect = () => new DOMRect();
  expect(firstVisibleThreadReply(pane, rows[56].box)?.row).toBe(rows[56].row);
});

test("the compact drawer hides the thread without measuring its mounted replies", () => {
  const { pane, rows, reads } = replies();
  pane.style.display = "none";
  for (const { box } of rows) {
    box.y = 0;
    box.height = 0;
  }
  expect(
    firstVisibleThreadReply(pane, pane.getBoundingClientRect()),
  ).toBeUndefined();
  expect(reads()).toBe(0);
});
