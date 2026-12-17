// The same short indent occurs in messages authored in Mattermost Web.
export const listSample =
  "99. Previous\n\n    Details\n\n100. Current\n  - [x] Checked task\n  - [ ] Show the report to the team and agree on the next steps before publishing\n\nAnother list\n\n7. Parent\n   - One\n   - Two\n8. Next\n\nClosing paragraph\n\n3. Parent\n\n   - Child\n\n   After\n4. Next\n\n   - Child\n\n   ### Heading after\n\n   - Another child";

export function checkPostLists(host: HTMLElement) {
  const list = host.querySelector<HTMLOListElement>(
    '.published-post ol[start="99"]',
  );
  const last = list?.lastElementChild;
  if (
    !list ||
    !(last instanceof HTMLLIElement) ||
    last.value !== 100 ||
    last.querySelectorAll(":scope > ul > li.post-task").length !== 2
  )
    throw Error("Missing numbered parent or nested tasks");

  const nested = last.querySelector(":scope > ul");
  if (
    !list.classList.contains("post-loose-list") ||
    !nested ||
    getComputedStyle(last).marginBlockStart !== "0px" ||
    getComputedStyle(nested).marginBlockStart !== "0px" ||
    getComputedStyle(nested).marginBlockEnd !== "0px"
  )
    throw Error("Extra space between list items or around nested tasks");

  for (const task of nested.children) {
    const checkbox = task.querySelector("label > input");
    const text = checkbox?.nextSibling;
    if (!checkbox || !text) throw Error("Missing task marker or label");

    const fontSize = Number.parseFloat(getComputedStyle(task).fontSize);
    const size = 0.95 * fontSize;
    const { top, width, height } = checkbox.getBoundingClientRect();
    if (Math.abs(width - size) > 0.5 || Math.abs(height - size) > 0.5)
      throw Error("Task marker does not scale with its label");

    // Measure the optical lift from the first line's x-height midpoint.
    const midpoint = document.createElement("span");
    midpoint.style.cssText = "display:inline-block;vertical-align:middle";
    checkbox.after(midpoint);
    const expected = midpoint.getBoundingClientRect().top - 0.1 * fontSize;
    midpoint.remove();
    if (Math.abs(top + height / 2 - expected) > 0.75)
      throw Error("Task marker is vertically misaligned with the first line");

    const range = document.createRange();
    range.selectNodeContents(text);
    const left = task.getBoundingClientRect().left;
    if (
      Array.from(range.getClientRects()).some(
        (line) => Math.abs(line.left - left) > 1,
      )
    )
      throw Error("Task label is offset from the list's text edge");
  }

  const details = list.querySelector(":scope > li:first-child > p + p");
  if (!details) throw Error("Missing second paragraph of a loose list item");
  const style = getComputedStyle(details);
  const gap = Number.parseFloat(style.marginBlockStart);
  if (!(Math.abs(gap - 0.48 * Number.parseFloat(style.fontSize)) < 0.1))
    throw Error("Missing paragraph gap within a list item");

  const tight = host.querySelector('.published-post ol[start="7"]');
  const parent = tight?.firstElementChild;
  const children = parent?.querySelectorAll(":scope > ul > li");
  const next = parent?.nextElementSibling;
  if (
    !parent ||
    !children ||
    children.length !== 2 ||
    !next ||
    tight?.classList.contains("post-loose-list")
  )
    throw Error("Missing tight list with a nested bullet list");
  const step = Number.parseFloat(getComputedStyle(parent).lineHeight);
  const rows = [parent, ...children, next].map(
    (row) => row.getBoundingClientRect().top,
  );
  for (let i = 1; i < rows.length; i++) {
    if (!(Math.abs(rows[i] - rows[i - 1] - step) < 1))
      throw Error("Extra space entering or leaving a tight sublist");
  }

  const after = host.querySelector(
    '.published-post ol[start="3"] > li > ul + p',
  );
  if (!after || getComputedStyle(after).marginTop !== "0px")
    throw Error("Extra space returning from a sublist to the same item");

  const heading = host.querySelector(
    '.published-post ol[start="3"] > li > ul + h3',
  );
  if (!heading || getComputedStyle(heading).marginTop !== "0px")
    throw Error("Extra space returning from a sublist to a heading");

  const child = heading.nextElementSibling;
  if (
    child?.tagName !== "UL" ||
    Math.abs(
      child.getBoundingClientRect().top -
        heading.getBoundingClientRect().bottom,
    ) > 0.5
  )
    throw Error("Extra space entering a sublist after a heading");

  // Measure the actual WebView font at the active text size.
  const marker = document.createElement("span");
  marker.style.cssText = "position:absolute;white-space:pre";
  marker.textContent = "100. ";
  last.append(marker);
  const markerWidth = marker.getBoundingClientRect().width;
  marker.remove();
  if (
    !markerWidth ||
    Number.parseFloat(getComputedStyle(list).paddingInlineStart) < markerWidth
  )
    throw Error("Ordered list marker exceeds the post's left edge");
}
