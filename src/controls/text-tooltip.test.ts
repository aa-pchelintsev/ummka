import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { observeTextTooltips } from "./text-tooltip";

let stop: () => void;
let tip: HTMLElement;
let content: HTMLElement;

function installTooltip() {
  stop = observeTextTooltips(window);
  const element = document.querySelector<HTMLElement>(".text-tooltip");
  if (!element) throw new Error("Text tooltip was not installed");
  tip = element;
  const body = tip.querySelector<HTMLElement>(".text-tooltip__content");
  if (!body) throw new Error("Text tooltip body was not installed");
  content = body;
  vi.spyOn(tip, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(content, "offsetHeight", "get").mockReturnValue(28);
  vi.spyOn(tip, "offsetHeight", "get").mockImplementation(
    () =>
      content.offsetHeight +
      (parseFloat(tip.style.paddingTop) || 0) +
      (parseFloat(tip.style.paddingBottom) || 0),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(360);
  installTooltip();
});

afterEach(() => {
  stop();
  document.body.replaceChildren();
  document.documentElement.removeAttribute("data-keyboard-navigation");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function button(
  text: string,
  rect = new DOMRect(120, 160, 24, 24),
  host: HTMLElement = document.body,
) {
  const node = document.createElement("button");
  node.textContent = text;
  node.dataset.tooltip = text;
  vi.spyOn(node, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(node, "getClientRects").mockReturnValue(
    Object.assign([rect], {
      item: (index: number) => (index === 0 ? rect : null),
    }),
  );
  host.append(node);
  return node;
}

function pointer(
  node: Element,
  type:
    | "pointerover"
    | "pointerout"
    | "pointerdown"
    | "pointermove"
    | "pointerup",
  relatedTarget?: Element,
  pointerType = "mouse",
  point?: Pick<MouseEventInit, "clientX" | "clientY" | "buttons">,
) {
  const event = new MouseEvent(type, {
    bubbles: true,
    relatedTarget,
    ...point,
  });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  node.dispatchEvent(event);
}

test.each(["pointerover", "pointermove"] as const)(
  "hover restarts after %s with a mouse button down",
  (action) => {
    const trigger = button("Clipped");
    if (action === "pointermove") {
      pointer(trigger, "pointerover");
      vi.advanceTimersByTime(600);
      expect(tip.hidden).toBe(false);
      pointer(trigger, "pointerdown", undefined, "mouse", { buttons: 1 });
    }
    pointer(trigger, action, undefined, "mouse", { buttons: 1, clientX: 16 });
    vi.advanceTimersByTime(600);
    expect(tip.hidden).toBe(true);
    pointer(trigger, "pointerup");
    vi.advanceTimersByTime(499);
    expect(tip.hidden).toBe(true);
    vi.advanceTimersByTime(1);
    expect(tip.textContent).toBe("Clipped");
    expect(tip.hidden).toBe(false);
    pointer(trigger, "pointerdown", undefined, "mouse", { buttons: 1 });
    pointer(trigger, "pointerup");
    vi.advanceTimersByTime(600);
    expect(tip.hidden).toBe(true);
  },
);

test("waits on first hover, lets the pointer enter the hint, and switches to a neighbor immediately", () => {
  const first = button("First");
  const second = button("Second");
  pointer(first, "pointerover");
  vi.advanceTimersByTime(499);
  expect(tip.hidden).toBe(true);
  vi.advanceTimersByTime(1);
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("First");
  expect(tip.getAttribute("aria-hidden")).toBe("true");
  pointer(first, "pointerout", tip);
  pointer(tip, "pointerover", first);
  vi.advanceTimersByTime(120);
  expect(tip.hidden).toBe(false);
  pointer(tip, "pointerout", second);
  pointer(second, "pointerover", tip);
  expect(tip.textContent).toBe("Second");
  pointer(second, "pointerout", document.body);
  vi.advanceTimersByTime(100);
  expect(tip.hidden).toBe(true);
});

test("keyboard focus opens a tooltip immediately during the mouse hover delay", () => {
  const trigger = button("Close");
  pointer(trigger, "pointerover");
  vi.advanceTimersByTime(100);
  expect(tip.hidden).toBe(true);
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  trigger.focus();
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("Close");
});

test("crossing a label that fits keeps the keyboard tooltip open", () => {
  const reaction = button("Reaction participants");
  const channel = button("# General");
  channel.dataset.tooltipOverflow = "";
  vi.spyOn(channel, "clientWidth", "get").mockReturnValue(80);
  const width = vi.spyOn(channel, "scrollWidth", "get").mockReturnValue(80);
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  reaction.focus();
  pointer(channel, "pointerover");
  vi.advanceTimersByTime(150);
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("Reaction participants");

  width.mockReturnValue(120);
  pointer(channel, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.textContent).toBe("# General");
});

test("an empty tooltip can gain text after the hover delay while its source stays active", async () => {
  const trigger = button("Reaction");
  trigger.dataset.tooltip = "";
  pointer(trigger, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.hidden).toBe(true);
  trigger.dataset.tooltip = "Alyssa";
  await Promise.resolve();
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("Alyssa");
});

test("mouse scrolling a keyboard hint does not take a subsequent touch on a hybrid device", () => {
  stop();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(any-pointer: coarse)",
  }));
  installTooltip();
  const trigger = button("A long list of participants");
  const covered = button("Covered");
  const bounds = new DOMRect(100, 100, 200, 40);
  vi.spyOn(tip, "getBoundingClientRect").mockReturnValue(bounds);
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue(bounds);
  vi.spyOn(content, "clientHeight", "get").mockReturnValue(40);
  vi.spyOn(content, "scrollHeight", "get").mockReturnValue(280);
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  trigger.focus();
  expect(tip.hidden).toBe(false);
  expect(tip.dataset.tooltipTrigger).toBe("keyboard");
  expect(tip.hasAttribute("data-tooltip-pass-through")).toBe(true);
  pointer(document.body, "pointerover");
  vi.advanceTimersByTime(150);
  expect(tip.hidden).toBe(false);
  pointer(document.body, "pointermove", undefined, "mouse", {
    clientX: 110,
    clientY: 120,
  });
  const wheel = new WheelEvent("wheel", {
    clientX: 110,
    clientY: 120,
    deltaY: 20,
    bubbles: true,
    cancelable: true,
  });
  covered.dispatchEvent(wheel);
  expect(wheel.defaultPrevented).toBe(true);
  expect(content.scrollTop).toBe(20);
  const clicked = vi.fn();
  covered.addEventListener("click", clicked);
  pointer(covered, "pointerdown", undefined, "mouse", {
    clientX: 110,
    clientY: 120,
  });
  covered.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }),
  );
  expect(clicked).not.toHaveBeenCalled();
  expect(tip.hidden).toBe(false);
  expect(document.activeElement).toBe(trigger);
  const context = vi.fn();
  covered.addEventListener("contextmenu", context);
  for (const pointerType of ["mouse", undefined]) {
    const point = { clientX: 110, clientY: 120 };
    pointer(covered, "pointerdown", undefined, "mouse", point);
    const menu = new MouseEvent("contextmenu", {
      ...point,
      button: 2,
      bubbles: true,
      cancelable: true,
    });
    if (pointerType)
      Object.defineProperty(menu, "pointerType", { value: pointerType });
    expect(covered.dispatchEvent(menu)).toBe(false);
    expect(tip.hidden).toBe(false);
  }
  expect(context).not.toHaveBeenCalled();
  const linked = vi.fn();
  covered.addEventListener("auxclick", linked);
  const point = { clientX: 110, clientY: 120 };
  pointer(covered, "pointerdown", undefined, "mouse", point);
  const middle = new MouseEvent("auxclick", {
    ...point,
    button: 1,
    detail: 1,
    bubbles: true,
    cancelable: true,
  });
  expect(covered.dispatchEvent(middle)).toBe(false);
  expect(linked).not.toHaveBeenCalled();
  for (const detail of [1, 2]) {
    pointer(covered, "pointerdown", undefined, "mouse", point);
    covered.dispatchEvent(
      new MouseEvent("click", {
        ...point,
        detail,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  const reset = vi.fn();
  covered.addEventListener("dblclick", reset);
  const double = new MouseEvent("dblclick", {
    ...point,
    detail: 2,
    bubbles: true,
    cancelable: true,
  });
  expect(covered.dispatchEvent(double)).toBe(false);
  expect(reset).not.toHaveBeenCalled();
  pointer(covered, "pointerdown", undefined, "touch", {
    clientX: 110,
    clientY: 120,
  });
  expect(tip.hidden).toBe(true);
  covered.click();
  expect(clicked).toHaveBeenCalledOnce();

  trigger.blur();
  trigger.focus();
  expect(tip.hidden).toBe(false);
  vi.spyOn(tip, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 94, 200, 46),
  );
  const press = vi.fn();
  covered.addEventListener("pointerdown", press);
  pointer(covered, "pointerdown", undefined, "mouse", {
    clientX: 110,
    clientY: 97,
  });
  expect(press).toHaveBeenCalledOnce();
});

test("native scrollbar focus returns to the previous control for a pointer-only source", () => {
  const previous = button("Previous control");
  const source = document.createElement("span");
  source.dataset.tooltip = "A read-only reaction";
  const rect = new DOMRect(120, 160, 24, 24);
  vi.spyOn(source, "getBoundingClientRect").mockReturnValue(rect);
  vi.spyOn(source, "getClientRects").mockReturnValue(
    Object.assign([rect], {
      item: (index: number) => (index === 0 ? rect : null),
    }),
  );
  document.body.append(source);
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 200, 40),
  );
  vi.spyOn(content, "clientWidth", "get").mockReturnValue(185);
  vi.spyOn(content, "clientHeight", "get").mockReturnValue(40);
  vi.spyOn(content, "scrollHeight", "get").mockReturnValue(280);

  previous.focus();
  pointer(source, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.hidden).toBe(false);
  const gutter = new MouseEvent("mousedown", {
    clientX: 295,
    clientY: 120,
    bubbles: true,
    cancelable: true,
  });
  expect(content.dispatchEvent(gutter)).toBe(true);
  content.focus();
  expect(document.activeElement).toBe(previous);
  expect(tip.hidden).toBe(false);

  previous.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(tip.hidden).toBe(true);
  expect(document.activeElement).toBe(previous);
});

test("shows only the innermost clipped source, clamps to viewport edges, and closes on scroll", () => {
  const parent = button("Outer");
  const child = document.createElement("span");
  child.dataset.tooltip = "Inner";
  child.dataset.tooltipOverflow = "";
  vi.spyOn(child, "clientWidth", "get").mockReturnValue(12);
  const contentWidth = vi
    .spyOn(child, "scrollWidth", "get")
    .mockReturnValue(12);
  vi.spyOn(child, "getBoundingClientRect").mockReturnValue(
    new DOMRect(344, 2, 12, 26),
  );
  parent.append(child);
  pointer(child, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.hidden).toBe(true);

  contentWidth.mockReturnValue(24);
  pointer(child, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.textContent).toBe("Inner");
  expect(tip.style.left).toBe("152px");
  expect(tip.style.top).toBe("28px");
  expect(tip.style.paddingTop).toBe("6px");
  expect(document.querySelectorAll(".text-tooltip")).toHaveLength(1);
  child.dispatchEvent(new Event("scroll"));
  expect(tip.hidden).toBe(true);
});

test("uses the actual dialog for keyboard focus and lets the next Escape reach that dialog", () => {
  const dialog = document.createElement("dialog");
  dialog.open = true;
  document.body.append(dialog);
  const trigger = button("Close", undefined, dialog);
  pointer(trigger, "pointerover", undefined, "touch");
  vi.advanceTimersByTime(500);
  expect(tip.hidden).toBe(true);
  vi.spyOn(trigger, "matches").mockReturnValue(true);
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  trigger.focus();
  expect(tip.parentElement).toBe(dialog);
  expect(tip.hidden).toBe(false);
  const dialogKey = vi.fn();
  dialog.addEventListener("keydown", dialogKey);
  trigger.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(dialogKey).not.toHaveBeenCalled();
  expect(tip.hidden).toBe(true);
  expect(document.activeElement).toBe(trigger);
  trigger.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(dialogKey).toHaveBeenCalledOnce();
});

test("updates a visible label at its current scroll position and resets for a new source", async () => {
  const trigger = button("Old");
  pointer(trigger, "pointerover");
  vi.advanceTimersByTime(500);
  expect(tip.textContent).toBe("Old");
  content.scrollTop = 90;
  trigger.dataset.tooltip = "New";
  await Promise.resolve();
  expect(tip.textContent).toBe("New");
  expect(content.scrollTop).toBe(90);
  trigger.remove();
  await Promise.resolve();
  expect(tip.hidden).toBe(true);
  const replacement = button("Replacement");
  pointer(replacement, "pointerover");
  expect(tip.textContent).toBe("Replacement");
  expect(content.scrollTop).toBe(0);
});

test("keeps tall content reachable in a short window without moving source focus", () => {
  vi.stubGlobal("visualViewport", {
    offsetLeft: 0,
    offsetTop: 0,
    width: 360,
    height: 360,
  });
  vi.spyOn(content, "offsetHeight", "get").mockImplementation(() =>
    Math.min(500, Number.parseFloat(content.style.maxHeight) || Infinity),
  );
  vi.spyOn(content, "clientHeight", "get").mockReturnValue(162);
  vi.spyOn(content, "scrollHeight", "get").mockReturnValue(500);
  vi.spyOn(content, "clientWidth", "get").mockReturnValue(185);
  vi.spyOn(content, "getBoundingClientRect").mockReturnValue(
    new DOMRect(32, 190, 200, 162),
  );
  const trigger = button("A long list of participants");
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  trigger.focus();
  expect(tip.hidden).toBe(false);
  expect(content.getAttribute("tabindex")).toBe("-1");
  expect(content.style.maxHeight).toBe("162px");
  expect(tip.style.top).toBe("184px");
  expect(tip.style.paddingTop).toBe("6px");
  const press = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    clientX: 140,
  });
  content.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(trigger);
  const gutter = new MouseEvent("mousedown", {
    bubbles: true,
    cancelable: true,
    clientX: 224,
  });
  content.dispatchEvent(gutter);
  expect(gutter.defaultPrevented).toBe(false);
  content.focus();
  expect(document.activeElement).toBe(trigger);
  expect(tip.hidden).toBe(false);
  for (const [key, top] of [
    ["PageDown", 162],
    ["PageUp", 0],
  ] as const) {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    trigger.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(content.scrollTop).toBe(top);
    expect(document.activeElement).toBe(trigger);
  }
  content.dispatchEvent(new Event("scroll"));
  expect(tip.hidden).toBe(false);
  trigger.dispatchEvent(new Event("scroll"));
  expect(tip.hidden).toBe(true);
});

test.each([
  { x: 180, edge: "right", left: "190px", top: "66px", y: 80 },
  { x: 980, edge: "left", left: "780px", top: "444px", y: 470 },
])(
  "places a full-height divider hint to the $edge and hides it on press",
  ({ x, edge, left, top, y }) => {
    vi.stubGlobal("visualViewport", {
      offsetLeft: 0,
      offsetTop: 0,
      width: 1180,
      height: 480,
    });
    const grip = button(
      "Drag to resize. Double-click to reset.",
      new DOMRect(x, 46, 10, 434),
    );
    grip.dataset.tooltipPlacement = "side";
    pointer(grip, "pointerover", undefined, "mouse", { clientY: 165 });
    pointer(grip, "pointermove", undefined, "mouse", { clientY: y });
    vi.advanceTimersByTime(500);
    expect(tip.hidden).toBe(false);
    expect(content.style.maxHeight).toBe("464px");
    expect(tip.style.left).toBe(left);
    expect(tip.style.top).toBe(top);
    expect(
      edge === "right" ? tip.style.paddingLeft : tip.style.paddingRight,
    ).toBe("6px");
    pointer(grip, "pointermove", undefined, "mouse", { clientY: 230 });
    expect(tip.style.top).toBe(top);
    pointer(grip, "pointerdown");
    expect(tip.hidden).toBe(true);
    pointer(grip, "pointerover");
    vi.advanceTimersByTime(500);
    expect(tip.hidden).toBe(true);
  },
);

test("repositions the hint after a keyboard resize without moving focus", async () => {
  const grip = button("Drag to resize", new DOMRect(80, 46, 10, 302));
  grip.dataset.tooltipPlacement = "side";
  document.documentElement.setAttribute("data-keyboard-navigation", "");
  grip.focus();
  expect(tip.hidden).toBe(false);
  expect(tip.style.top).toBe("183px");
  expect(tip.style.left).toBe("90px");
  pointer(grip, "pointerover", undefined, "mouse", { clientY: 215 });
  vi.mocked(grip.getBoundingClientRect).mockReturnValue(
    new DOMRect(96, 46, 10, 302),
  );
  grip.setAttribute("aria-valuenow", "260");
  await Promise.resolve();
  expect(tip.style.left).toBe("106px");
  expect(tip.style.top).toBe("183px");
  expect(tip.getAttribute("data-tooltip-trigger")).toBe("keyboard");
  const escapePress = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  grip.dispatchEvent(escapePress);
  expect(escapePress.defaultPrevented).toBe(true);
  expect(tip.hidden).toBe(true);
  expect(document.activeElement).toBe(grip);
});

test.each([true, false])(
  "only a completed tap opens an opted-in explanation (pointer events %s)",
  (pointers) => {
    const ordinary = button("Ordinary");
    const disabled = button("Check-in closed");
    disabled.setAttribute("data-tooltip-tap", "");
    function start(node: HTMLElement) {
      if (pointers) pointer(node, "pointerdown", undefined, "touch");
      node.dispatchEvent(new Event("touchstart", { bubbles: true }));
    }
    function finish(node: HTMLElement) {
      node.dispatchEvent(new Event("touchend", { bubbles: true }));
      node.click();
    }
    start(ordinary);
    finish(ordinary);
    expect(tip.hidden).toBe(true);
    for (const reason of ["touchcancel", "scroll"]) {
      start(disabled);
      disabled.dispatchEvent(new Event(reason, { bubbles: true }));
      finish(disabled);
      expect(tip.hidden).toBe(true);
    }
    start(disabled);
    expect(tip.hidden).toBe(true);
    finish(disabled);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("Check-in closed");
    expect(tip.dataset.tooltipTrigger).toBe("touch");
    start(content);
    expect(tip.hidden).toBe(false);
    finish(content);
    expect(tip.hidden).toBe(true);
    start(disabled);
    finish(disabled);
    expect(tip.hidden).toBe(false);
    start(ordinary);
    expect(tip.hidden).toBe(true);
    pointer(disabled, "pointerdown");
    disabled.click();
    expect(tip.hidden).toBe(true);
  },
);
