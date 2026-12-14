// The same short indent occurs in messages authored in Mattermost Web.
export const listSample =
  "99. Previous\n\n100. Current\n  - [x] Checked task\n  - [ ] Next task";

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
