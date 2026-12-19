import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";

type Point = { x: number; y: number };
type RGB = [number, number, number];

async function waitFor<T>(
  read: () => T | Promise<T>,
  description: string,
  timeout = 8_000,
) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await read();
    if (result) return result;
    await delay(25);
  }
  throw Error(`Missing ${description}`);
}

function connection(socket: WebSocket) {
  let nextId = 0;
  return function command<T = unknown>(method: string, params = {}) {
    const id = ++nextId;
    return new Promise<T>((resolve, reject) => {
      const receive = (event: MessageEvent<string>) => {
        const reply = JSON.parse(event.data);
        if (reply.id !== id) return;
        clearTimeout(timeout);
        socket.removeEventListener("message", receive);
        if (reply.error) reject(Error(`${method}: ${reply.error.message}`));
        else resolve(reply.result);
      };
      const timeout = setTimeout(() => {
        socket.removeEventListener("message", receive);
        reject(Error(`${method} did not complete`));
      }, 8_000);
      socket.addEventListener("message", receive);
      socket.send(JSON.stringify({ id, method, params }));
    });
  };
}

function color(actual: RGB, expected: RGB, label: string) {
  assert.ok(
    actual.every((channel, index) => Math.abs(channel - expected[index]) <= 1),
    `${label}: got RGB ${actual}, expected RGB ${expected}`,
  );
}

function readableCount(foreground: string, background: RGB, label: string) {
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/u.exec(foreground);
  assert.ok(rgb, `Unexpected count foreground: ${foreground}`);
  const linear = (component: number) => {
    const channel = component / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]: RGB) =>
    0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  const text = luminance([Number(rgb[1]), Number(rgb[2]), Number(rgb[3])]);
  const fill = luminance(background);
  const ratio = (Math.max(text, fill) + 0.05) / (Math.min(text, fill) + 0.05);
  assert.ok(ratio >= 4.5, `${label}: count contrast ${ratio.toFixed(2)}:1`);
  return ratio.toFixed(2);
}

const browser = process.env.CHROME_BIN;
assert.ok(browser, "Set CHROME_BIN as described in docs/build-from-source.md");
const pen = process.argv.includes("--pen");
const profile = await mkdtemp(join(tmpdir(), "ummka-reaction-browser-"));
const vite = await createServer({
  cacheDir: join(profile, "vite"),
  server: { host: "127.0.0.1", port: 0 },
});
const androidVite = pen
  ? null
  : await createServer({
      cacheDir: join(profile, "vite-android"),
      define: { "import.meta.env.UMMKA_PLATFORM": JSON.stringify("android") },
      server: { host: "127.0.0.1", port: 0 },
    });
const chrome = spawn(
  browser,
  [
    "--headless",
    "--disable-background-networking",
    "--no-first-run",
    "--no-default-browser-check",
    "--force-color-profile=srgb",
    "--remote-debugging-port=0",
    // Both profiles use fine-pointers. Only the mouse can hover.
    `--blink-settings=primaryHoverType=${pen ? 1 : 2},availableHoverTypes=${pen ? 1 : 2},primaryPointerType=4,availablePointerTypes=4`,
    `--user-data-dir=${profile}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);
const closed = new Promise((resolve) => chrome.once("close", resolve));
let spawnError: Error | undefined;
let diagnostics = "";
chrome.stderr.setEncoding("utf8").on("data", (chunk: string) => {
  diagnostics = (diagnostics + chunk).slice(-2000);
});
chrome.on("error", (error) => {
  spawnError = error;
});
let socket: WebSocket | undefined;
try {
  await vite.listen();
  const port = await waitFor(async () => {
    if (spawnError) throw spawnError;
    const exit = chrome.exitCode ?? chrome.signalCode;
    if (exit !== null) {
      await closed;
      throw Error(`Chromium exited (${exit})`);
    }
    const ready = await readFile(
      join(profile, "DevToolsActivePort"),
      "utf8",
    ).catch(() => null);
    return ready?.split("\n")[0];
  }, "Chromium debugging endpoint").catch((cause) => {
    throw new Error(`${String(cause)}\n${diagnostics.trim()}`, { cause });
  });
  const target = await waitFor(async () => {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`);
    const pages = (await response.json()) as {
      type: string;
      webSocketDebuggerUrl: string;
    }[];
    return pages.find(({ type }) => type === "page");
  }, "Chromium page");
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  const cdp = connection(socket);
  const { product } = await cdp<{ product: string }>("Browser.getVersion");
  console.log(`Reaction surfaces: ${product}`);
  const evaluate = async <T, A>(
    fn: (value: A) => T,
    value: A,
  ): Promise<Awaited<T>> => {
    const result = await cdp<{
      result: { value: Awaited<T> };
      exceptionDetails?: { exception?: { description?: string }; text: string };
    }>("Runtime.evaluate", {
      expression: `(${fn})(${JSON.stringify(value)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails)
      throw Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    return result.result.value;
  };
  async function checkRenameField(size: number, minHeight: number) {
    const field = await evaluate(() => {
      const input = document.querySelector(".sidebar-rename input");
      const label = input?.closest("label");
      if (!input || !label) return null;
      const text = getComputedStyle(input);
      const caption = getComputedStyle(label);
      const root = getComputedStyle(document.documentElement);
      const rem = Number.parseFloat(root.fontSize);
      return {
        labelSize: Number.parseFloat(caption.fontSize) / rem,
        labelWeight: caption.fontWeight,
        inputSize: Number.parseFloat(text.fontSize) / rem,
        usesAppFont: text.fontFamily === root.fontFamily,
        height: input.getBoundingClientRect().height,
      };
    }, null);
    assert.ok(field);
    assert.equal(field.labelWeight, "600");
    assert.ok(Math.abs(field.labelSize - 0.84) < 0.001);
    assert.ok(field.usesAppFont);
    assert.ok(Math.abs(field.inputSize - size) < 0.001);
    assert.ok(field.height >= minHeight);
  }
  async function checkPrimaryButton(selector: string, minHeight: number) {
    const button = await evaluate((selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      const root = getComputedStyle(document.documentElement);
      return {
        family: style.fontFamily,
        appFamily: root.fontFamily,
        weight: style.fontWeight,
        rem:
          Number.parseFloat(style.fontSize) / Number.parseFloat(root.fontSize),
        height: element.getBoundingClientRect().height,
      };
    }, selector);
    assert.ok(button, selector);
    assert.equal(button.family, button.appFamily, selector);
    assert.equal(button.weight, "650", selector);
    assert.ok(Math.abs(button.rem - 0.81) < 0.001, selector);
    assert.ok(button.height >= minHeight, selector);
  }
  const point = (selector: string) =>
    evaluate((selector) => {
      const target = document.querySelector(selector)?.getBoundingClientRect();
      return target && target.height > 0
        ? { x: target.x + target.width / 2, y: target.y + target.height / 2 }
        : null;
    }, selector);
  const move = (at: Point) =>
    cdp("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  const button = (at: Point, type: "mousePressed" | "mouseReleased") =>
    cdp("Input.dispatchMouseEvent", {
      type,
      ...at,
      button: "left",
      clickCount: 1,
    });
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd",
    touchPoints: Point[],
  ) => cdp("Input.dispatchTouchEvent", { type, touchPoints });
  const key = async (value: "Tab" | "Escape", backwards = false) => {
    const data = {
      key: value,
      code: value,
      windowsVirtualKeyCode: value === "Tab" ? 9 : 27,
      modifiers: backwards ? 8 : 0,
    };
    await cdp("Input.dispatchKeyEvent", { type: "rawKeyDown", ...data });
    await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...data });
  };
  const painted = () =>
    evaluate(
      () =>
        new Promise<void>((ready) => {
          requestAnimationFrame(() => requestAnimationFrame(() => ready()));
        }),
      null,
    );
  const pixels = async (positions: Point[]) => {
    await painted();
    const { data } = await cdp<{ data: string }>("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
    });
    return evaluate(
      async ({ data, positions }) => {
        const image = await createImageBitmap(
          await fetch(`data:image/png;base64,${data}`).then((res) =>
            res.blob(),
          ),
        );
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext("2d");
        if (!context) throw Error("Missing pixel reader");
        context.drawImage(image, 0, 0);
        image.close();
        return positions.map(
          ({ x, y }) =>
            Array.from(context.getImageData(x, y, 1, 1).data).slice(
              0,
              3,
            ) as RGB,
        );
      },
      { data, positions },
    );
  };
  const tones = {
    light: {
      ink: [24, 34, 47] as RGB,
      canvas: [255, 255, 255] as RGB,
      row: [243, 246, 249] as RGB,
      own: [225, 241, 233] as RGB,
      alpha: [0.06, 0.1, 0.14],
    },
    dark: {
      ink: [232, 237, 243] as RGB,
      canvas: [18, 26, 37] as RGB,
      row: [21, 29, 40] as RGB,
      own: [27, 51, 50] as RGB,
      alpha: [0.08, 0.12, 0.16],
    },
  };
  const row = ".timeline-post";
  const channel = `.channel-timeline ${row}`;
  const thread = `.thread-window .thread-root ${row}`;
  const badge = (surface: string, name: string) =>
    `${surface} [data-reaction-name="${name}"]`;
  const neutral = (surface: string) => badge(surface, "tada");
  const tool = (surface: string, selector: string) =>
    `${surface} .timeline-post-tools ${selector}`;
  const toolStyle = (selector: string) =>
    evaluate((selector) => {
      const control = document.querySelector(selector);
      const glyph =
        control?.querySelector("img") ??
        control?.querySelector(".post-reaction-face, svg");
      if (!control || !glyph) return null;
      const box = control.getBoundingClientRect();
      const face = glyph.getBoundingClientRect();
      const style = getComputedStyle(control);
      return {
        hit: [
          box.width,
          box.height,
          style.padding,
          style.borderRadius,
          style.backgroundColor,
          style.borderTopColor,
          style.color,
        ],
        glyph: [face.width, face.height],
        fitted:
          glyph instanceof HTMLImageElement &&
          getComputedStyle(glyph).objectFit === "contain",
        centered:
          Math.abs(box.x + box.width / 2 - face.x - face.width / 2) <= 0.5 &&
          Math.abs(box.y + box.height / 2 - face.y - face.height / 2) <= 0.5,
        hovered: control.matches(":hover"),
        focused:
          control === document.activeElement &&
          control.matches(":focus-visible"),
        outline: [style.outlineWidth, style.outlineStyle, style.outlineColor],
        pressed: control.getAttribute("aria-pressed"),
        pixel: {
          x: Math.floor(box.x + 4),
          y: Math.floor(box.y + box.height / 2),
        },
        insetPixel: {
          x: Math.floor(box.x + box.width / 2),
          y: Math.floor(box.top + 1),
        },
      };
    }, selector);
  const controlHover = async (selector: string) => {
    const at = await waitFor(() => point(selector), selector);
    await move(at);
    return waitFor(async () => {
      const style = await toolStyle(selector);
      return style?.hovered ? style : null;
    }, `trusted hover on ${selector}`);
  };
  const checkToolbar = async (surface: string, label: string, own: RGB) => {
    const selected = tool(surface, '.post-reaction-quick[aria-pressed="true"]');
    const custom = tool(
      surface,
      '.post-reaction-quick[aria-label*=":aurora:"]',
    );
    await waitFor(() => point(`${custom} img`), `${label} custom emoji image`);
    const more = await controlHover(tool(surface, ".timeline-post-actions"));
    assert.deepEqual(more.hit.slice(0, 4), [27, 25, "0px", "7px"]);
    assert.deepEqual(more.glyph, [15, 15]);
    const [reference] = await pixels([more.pixel]);
    for (const [selector, size] of [
      [custom, 16],
      [tool(surface, '.post-reaction-quick[aria-label*=":wave:"]'), 16],
      [tool(surface, ".post-reaction-palette"), 15],
      [tool(surface, ".timeline-post-save"), 15],
      ...(surface === channel
        ? [[tool(surface, ".timeline-open-thread"), 15] as const]
        : []),
    ] as const) {
      const action = await controlHover(selector);
      assert.deepEqual(action.hit, more.hit, `${label} ${selector} hover`);
      assert.deepEqual(
        action.glyph,
        [size, size],
        `${label} ${selector} glyph`,
      );
      assert.ok(action.centered, `${label} ${selector} glyph center`);
      if (selector === custom) assert.ok(action.fitted, `${label} custom fit`);
      const [paint] = await pixels([action.pixel]);
      color(paint, reference, `${label} ${selector} hover surface`);
    }
    const pressed = await controlHover(selected);
    assert.equal(pressed.pressed, "true");
    const [selectedPaint] = await pixels([pressed.pixel]);
    color(selectedPaint, own, `${label} selected quick reaction`);
  };
  const checkContinuedTools = async (label: string) => {
    const surface = `${channel}[data-continuation]`;
    const text = `${surface} .published-post p`;
    await move(await waitFor(() => point(text), `${label} continuation`));
    for (const name of [".timeline-open-thread", ".timeline-post-actions"]) {
      const style = await controlHover(tool(surface, name));
      assert.deepEqual(
        style.hit.slice(0, 4),
        [27, 25, "0px", "7px"],
        `${label} continuation ${name}`,
      );
      assert.deepEqual(style.glyph, [15, 15], `${label} continuation ${name}`);
      assert.ok(style.centered, `${label} continuation ${name} center`);
    }
  };
  const checkSelectedToolbarOutline = async (
    surface: string,
    label: string,
  ) => {
    const selected = tool(surface, '.post-reaction-quick[aria-pressed="true"]');
    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "forced-colors", value: "active" }],
    });
    const idle = await controlHover(selected);
    const [withoutFocus] = await pixels([idle.insetPixel]);
    await evaluate(
      (selector) => document.querySelector<HTMLElement>(selector)?.focus(),
      tool(surface, '.post-reaction-quick[aria-label*=":aurora:"]'),
    );
    await key("Tab", true);
    const focused = await toolStyle(selected);
    assert.ok(
      focused?.focused,
      `${label} Shift+Tab reaches the selected quick reaction`,
    );
    const [withFocus] = await pixels([focused.insetPixel]);
    assert.notDeepEqual(
      withFocus,
      withoutFocus,
      `${label} forced-colors focus pixels`,
    );
    assert.equal(
      `rgb(${withFocus.join(", ")})`,
      focused.outline[2],
      `${label} visible HighlightText ring`,
    );
    await cdp("Emulation.setEmulatedMedia", { features: [] });
  };
  const checkSelectedMenu = async (
    surface: string,
    label: string,
    own: RGB,
  ) => {
    const text = `${surface} .published-post p`;
    const body = await waitFor(() => point(text), `${label} message`);
    await move(body);
    await button(body, "mousePressed");
    await button(body, "mouseReleased");
    const source = tool(surface, ".timeline-post-actions");
    await controlHover(source);
    const at = await waitFor(() => point(source), `${label} More`);
    await button(at, "mousePressed");
    await button(at, "mouseReleased");
    const dialog = ".post-actions-dialog[open]";
    const selected = `${dialog} .post-reaction-quick[aria-pressed="true"]`;
    const neutral = `${dialog} .post-reaction-quick[aria-pressed="false"]`;
    const check = () =>
      waitFor(() => toolStyle(selected), `${label} selection`);

    await move({ x: 1, y: 1 });
    const idle = await check();
    const [paint] = await pixels([idle.pixel]);
    color(paint, own, `${label} selected menu rest`);
    const hovering = await controlHover(selected);
    assert.equal(hovering.pressed, "true", label);
    const [hoverPaint] = await pixels([hovering.pixel]);
    color(hoverPaint, own, `${label} selected menu hover`);
    const neutralHover = await controlHover(neutral);
    assert.notEqual(neutralHover.hit[4], idle.hit[4], `${label} neutral hover`);

    await move({ x: 1, y: 1 });
    for (let step = 0; step < 16 && !(await check()).focused; step++)
      await key("Tab");
    const focused = await check();
    assert.ok(
      focused.focused,
      `${label} Tab reaches the selected quick reaction`,
    );
    const [focusPaint] = await pixels([focused.pixel]);
    color(focusPaint, own, `${label} selected menu keyboard focus`);
    assert.deepEqual(focused.outline.slice(0, 2), ["2px", "solid"], label);

    await cdp("Emulation.setEmulatedMedia", {
      features: [{ name: "forced-colors", value: "active" }],
    });
    const forcedFocus = await check();
    assert.equal(
      forcedFocus.outline[2],
      forcedFocus.hit[6],
      `${label} HighlightText ring`,
    );
    assert.notEqual(
      forcedFocus.outline[2],
      forcedFocus.hit[4],
      `${label} contrasting focus`,
    );
    const [forcedFocusPaint] = await pixels([forcedFocus.pixel]);
    await key("Tab");
    const forcedRest = await check();
    assert.equal(
      forcedRest.focused,
      false,
      `${label} focus leaves the selection`,
    );
    const [forcedRestPaint] = await pixels([forcedRest.pixel]);
    color(
      forcedRestPaint,
      forcedFocusPaint,
      `${label} selected forced colors rest`,
    );
    const forcedHover = await controlHover(selected);
    const [forcedHoverPaint] = await pixels([forcedHover.pixel]);
    color(
      forcedHoverPaint,
      forcedFocusPaint,
      `${label} selected forced colors hover`,
    );
    await move({ x: 1, y: 1 });
    await cdp("Emulation.setEmulatedMedia", { features: [] });
    await key("Escape");
    await waitFor(
      () => evaluate((selector) => !document.querySelector(selector), dialog),
      `${label} Escape closes More`,
    );
    console.log(
      `${label}: rest, hover and Tab retain selected menu fill, forced focus ${forcedFocus.outline[2]}`,
    );
  };
  const sample = (surface: string) =>
    evaluate(
      ({ neutral, own }) => {
        const element = document.querySelector<HTMLButtonElement>(neutral);
        const selected = document.querySelector<HTMLButtonElement>(own);
        const count = selected?.lastElementChild;
        const face = element?.querySelector('[data-face="standard"]');
        if (
          !element ||
          !face ||
          !selected ||
          !count ||
          !/^\d+$/u.test(count.textContent ?? "")
        )
          throw Error("Missing published reaction buttons");
        const box = element.getBoundingClientRect(),
          selectedBox = selected.getBoundingClientRect();
        const css = getComputedStyle(element),
          selectedCss = getComputedStyle(selected);
        const at = (box: DOMRect, offset: number) => ({
          x: Math.floor(box.left + offset),
          y: Math.floor(box.y + box.height / 2),
        });
        return {
          neutral: at(box, 5),
          row: at(box, -2),
          own: at(selectedBox, 5),
          neutralHovered: element.matches(":hover"),
          radius: css.borderTopLeftRadius,
          height: box.height,
          emojiOverflow: getComputedStyle(face).overflowY,
          neutralBorder: css.borderColor,
          ownBorder: selectedCss.borderColor,
          ownCountColor: getComputedStyle(count).color,
          pressed: selected.getAttribute("aria-pressed"),
        };
      },
      { neutral: neutral(surface), own: badge(surface, "eyes") },
    );
  const viewport = (width: number, height = 790, mobile = false) =>
    cdp("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile,
    });
  const address = vite.httpServer?.address();
  assert.ok(address && typeof address !== "string");

  const load = async (
    theme: string,
    appPort = address.port,
    params: Record<string, string> = {},
  ) => {
    const url = `http://127.0.0.1:${appPort}/scripts/webview-check/reaction-surface.html?${new URLSearchParams({ theme, ...params })}`;
    const previous = await evaluate(() => performance.timeOrigin, null);
    const { errorText } = await cdp<{ errorText?: string }>("Page.navigate", {
      url,
    });
    assert.equal(errorText, undefined, `Could not navigate to ${url}`);
    // The first page on each Vite server also waits for dependency optimization.
    await waitFor(
      () =>
        evaluate(
          ({ url, theme, previous }) =>
            location.href === url &&
            performance.timeOrigin !== previous &&
            document.documentElement?.dataset.appearance === theme &&
            Boolean(document.getElementById("root")?.firstElementChild),
          { url, theme, previous },
        ),
      `mounted ${theme} reaction fixture at ${url}`,
      30_000,
    );
  };
  const checkWideMore = async (input: "pen" | "touch", theme: string) => {
    await viewport(900);
    await cdp("Emulation.setTouchEmulationEnabled", {
      enabled: input === "touch",
      maxTouchPoints: 1,
    });
    await load(theme);
    const source = tool(channel, ".timeline-post-actions");
    const at = await waitFor(() => point(source), `${input} More`);
    const { inline, media } = await evaluate(
      (selector) => ({
        inline: Boolean(
          document.querySelector(selector)?.getClientRects().length,
        ),
        media: [
          matchMedia("(hover: none)").matches,
          matchMedia("(pointer: fine)").matches,
          matchMedia("(pointer: coarse)").matches,
        ],
      }),
      tool(channel, ".post-reaction-toolbar"),
    );
    assert.deepEqual(media, [true, input === "pen", input === "touch"]);
    assert.equal(inline, false, `${theme} ${input} has one reaction entry`);
    const idle = await toolStyle(source);
    assert.ok(idle);
    if (input === "touch") {
      await touch("touchStart", [at]);
      await touch("touchEnd", []);
    } else {
      for (const type of ["mousePressed", "mouseReleased"])
        await cdp("Input.dispatchMouseEvent", {
          type,
          ...at,
          button: "left",
          clickCount: 1,
          pointerType: "pen",
        });
    }
    const menu = ".post-actions-dialog[open] .post-reaction-menu-tools";
    await waitFor(() => point(menu), `${input} quick reactions in More`);
    // The local standard catalog can still be loading when More opens.
    await Promise.all(
      ["eyes", "aurora", "wave"].map((name) =>
        waitFor(
          () => point(`${menu} .post-reaction-quick[aria-label*=":${name}:"]`),
          `${input} recent reaction :${name}:`,
        ),
      ),
    );
    const opened = await toolStyle(source);
    assert.ok(opened);
    assert.notEqual(
      opened.hit[4],
      idle.hit[4],
      `${theme} ${input} expanded fill`,
    );
    assert.notEqual(
      opened.hit[5],
      idle.hit[5],
      `${theme} ${input} expanded border`,
    );
    if (input === "touch") {
      assert.equal(opened.hit[0], 44);
      assert.equal(opened.hit[1], 44);
    }
    const hit = await evaluate(
      (selector) =>
        [...document.querySelectorAll(`${selector} button`)].map(
          ({ clientWidth, clientHeight }) => [clientWidth, clientHeight],
        ),
      menu,
    );
    assert.equal(hit.length, 4);
    assert.ok(hit.every(([width, height]) => width >= 44 && height >= 44));
    console.log(
      `${theme} ${input} at 900px: quick reactions in More and expanded opener fill ${opened.hit[4]}`,
    );
  };
  const moreDialog = ".post-actions-dialog[open]";
  const checkZoomedMenu = async (
    selector: string,
    label: string,
    checkFocus = false,
  ) => {
    await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
    await waitFor(
      () =>
        evaluate((selector) => {
          const viewport = window.visualViewport;
          const node = document.querySelector(selector);
          const menu = node?.getBoundingClientRect();
          if (viewport?.scale !== 4 || !menu) return false;
          const right = viewport.offsetLeft + viewport.width;
          const bottom = viewport.offsetTop + viewport.height;
          return (
            menu.left >= viewport.offsetLeft + 7 &&
            menu.top >= viewport.offsetTop + 7 &&
            menu.right <= right - 7 &&
            menu.bottom <= bottom - 7
          );
        }, selector),
      `${label} fits the visual viewport at 4×`,
    );
    const scrolled = await evaluate(
      ({ selector, checkFocus }) => {
        const menu = document.querySelector(selector);
        const close = menu?.querySelector(
          ".anchored-menu__heading > button:last-of-type",
        );
        const scrollArea = menu?.querySelector(".anchored-menu__actions");
        const lastAction =
          scrollArea && [...scrollArea.querySelectorAll("button")].at(-1);
        if (!menu || !close || !lastAction || !scrollArea) return null;
        const receivesInput = (element: Element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(x + width / 2, y + height / 2),
          );
        };
        const active = document.activeElement;
        const focusVisible =
          !checkFocus ||
          Boolean(
            active && scrollArea.contains(active) && receivesInput(active),
          );
        lastAction.scrollIntoView({ block: "end" });
        const bounds = menu.getBoundingClientRect();
        const title = menu.querySelector(".anchored-menu__title");
        const titleRight = title?.getBoundingClientRect().right ?? 0;
        const button = close.getBoundingClientRect();
        return {
          focusVisible,
          labelsStayInsideHeader:
            Boolean(title) &&
            [
              ...menu.querySelectorAll(
                ".anchored-menu__heading :is(h2, small)",
              ),
            ].every(
              (label) => label.getBoundingClientRect().right <= titleRight + 1,
            ),
          fitsWidth: scrollArea.scrollWidth <= scrollArea.clientWidth + 1,
          lastActionReachable:
            scrollArea.scrollTop > 0 && receivesInput(lastAction),
          closeReachable:
            button.top >= bounds.top &&
            button.left >= bounds.left &&
            button.right <= bounds.right &&
            button.bottom <= bounds.bottom &&
            receivesInput(close),
        };
      },
      { selector, checkFocus },
    );
    assert.deepEqual(
      scrolled,
      {
        fitsWidth: true,
        focusVisible: true,
        labelsStayInsideHeader: true,
        lastActionReachable: true,
        closeReachable: true,
      },
      `${label} scrolls to the last action with Close reachable at 4×`,
    );
    console.log(`${label}: actions scroll and Close stays visible at 4×`);
  };
  const away = { x: 1170, y: 1 };
  for (const [theme, { ink, canvas, row, own, alpha }] of Object.entries(
    tones,
  )) {
    if (pen) {
      await checkWideMore("pen", theme);
      continue;
    }
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
    await viewport(1180);
    const composite = (base: RGB, weight: number) =>
      base.map((value, i) =>
        Math.round(value * (1 - weight) + ink[i] * weight),
      ) as RGB;
    await load(theme);
    assert.ok(
      await evaluate(
        () => matchMedia("(hover: hover) and (pointer: fine)").matches,
        null,
      ),
      "The desktop browser fixture requires a hover-capable pointer",
    );
    for (const [surface, label] of [
      [channel, "channel"],
      [thread, "thread root"],
    ]) {
      await waitFor(
        () => point(`${neutral(surface)} [data-face="standard"]`),
        `${theme} ${label} reaction`,
      );
      await move(away);
      await waitFor(
        () =>
          evaluate(
            (selector) =>
              document.querySelector(selector)?.matches(":hover") === false,
            surface,
          ),
        `${theme} ${label} without hover`,
      );
      const idle = await sample(surface);
      const [idleChip, idleRow] = await pixels([idle.neutral, idle.row]);
      color(idleRow, canvas, `${theme} ${label} idle background`);
      color(
        idleChip,
        composite(idleRow, alpha[0]),
        `${theme} neutral chip on the idle ${label}`,
      );

      const text = `${surface} .published-post p`;
      await move(await waitFor(() => point(text), `${label} text`));
      await waitFor(
        () =>
          evaluate(
            (selector) => document.querySelector(selector)?.matches(":hover"),
            text,
          ),
        `trusted hover on ${label} text`,
      );
      const check = await sample(surface);
      assert.equal(check.neutralHovered, false);
      assert.equal(check.radius, "12px");
      assert.equal(check.height, 24);
      assert.equal(
        check.emojiOverflow,
        "visible",
        `${theme} ${label} must allow emoji to paint beyond the line box`,
      );
      assert.equal(check.neutralBorder, "rgba(0, 0, 0, 0)");
      assert.notEqual(check.ownBorder, check.neutralBorder);
      assert.equal(check.pressed, "true");
      const [painted, neighboring, selected] = await pixels([
        check.neutral,
        check.row,
        check.own,
      ]);
      color(neighboring, row, `${theme} ${label} hover background`);
      color(
        painted,
        composite(neighboring, alpha[0]),
        `${theme} neutral chip on the hovered ${label}`,
      );
      color(selected, own, `${theme} selected chip on the hovered ${label}`);
      const selectedContrast = readableCount(
        check.ownCountColor,
        selected,
        `${theme} ${label} selected rest`,
      );

      const contrasts = [selectedContrast];
      const neutralFills: RGB[] = [];
      for (const [reaction, selector, pixel] of [
        ["neutral", neutral(surface), check.neutral],
        ["selected", badge(surface, "eyes"), check.own],
      ] as const) {
        const at = await waitFor(() => point(selector), `${reaction} location`);
        await move(at);
        for (const [state, weight] of [
          ["hover", alpha[1]],
          ["active", alpha[2]],
        ] as const) {
          if (state === "active") await button(at, "mousePressed");
          const detail = `${theme} ${label} ${reaction} ${state}`;
          await waitFor(
            () =>
              evaluate(
                ({ selector, state }) =>
                  document.querySelector(selector)?.matches(`:${state}`),
                { selector, state },
              ),
            detail,
          );
          const [fill, adjacent] = await pixels([pixel, check.row]);
          const style = await sample(surface);
          color(adjacent, row, `${detail} adjacent row`);
          color(
            fill,
            composite(reaction === "selected" ? own : adjacent, weight),
            detail,
          );
          if (reaction === "selected") {
            assert.equal(style.ownBorder, check.ownBorder);
            contrasts.push(readableCount(style.ownCountColor, fill, detail));
          } else {
            assert.equal(style.neutralBorder, check.neutralBorder);
            neutralFills.push(fill);
          }
        }
        await move(away);
        await button(away, "mouseReleased");
      }
      console.log(
        `${theme} ${label}: idle chip ${idleChip}, idle row ${idleRow}, neutral on hovered row ${painted}, hover ${neutralFills[0]}, press ${neutralFills[1]}, hovered row ${neighboring}, selected ${selected}, count contrast ${contrasts.join("/")}`,
      );

      await move(await waitFor(() => point(text), `${label} message`));
      await checkToolbar(surface, `${theme} ${label}`, own);
      if (surface === channel) {
        await checkContinuedTools(theme);
        await move(await waitFor(() => point(text), "channel message"));
        const at = await waitFor(
          () => point(`${channel} .timeline-open-thread`),
          "the normal thread opener",
        );
        await button(at, "mousePressed");
        await button(at, "mouseReleased");
      }
    }
    for (const [surface, label] of [
      [channel, "channel"],
      [thread, "thread root"],
    ] as const) {
      const text = `${surface} .published-post p`;
      const body = await waitFor(() => point(text), `${label} message`);
      await move(body);
      await button(body, "mousePressed");
      await button(body, "mouseReleased");
      await checkSelectedToolbarOutline(surface, `${theme} ${label}`);
    }
    const narrowWidth = 650;
    await viewport(narrowWidth);
    // The timelines keep their old line wrapping until ResizeObserver has
    // carried their reading positions into the narrower frames.
    await waitFor(
      () =>
        evaluate((width) => {
          const frames = document.querySelectorAll(".timeline-frame");
          return (
            innerWidth === width &&
            frames.length === 2 &&
            [...frames].every(
              (frame) =>
                frame.querySelector(".timeline-scroll")?.getBoundingClientRect()
                  .width === frame.getBoundingClientRect().width,
            )
          );
        }, narrowWidth),
      `${theme} channel and thread fitted to the narrow viewport`,
    );
    await checkSelectedMenu(channel, `${theme} channel`, own);
    await checkSelectedMenu(thread, `${theme} thread root`, own);
    await checkWideMore("touch", theme);
  }
  if (androidVite) {
    // Aurora light deliberately uses the same green for online and selection.
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
    await viewport(1180);
    await load("light", address.port, { menu: "presence" });
    const direct = (status: string) =>
      `.sidebar-conversation-row__initial[data-presence="${status}"]`;
    const mark = (selector: string) =>
      evaluate((selector) => {
        const avatar = document.querySelector(selector);
        const row = avatar?.closest("button");
        if (!avatar || !row) return null;
        const style = getComputedStyle(avatar, "::after");
        return {
          current: row.hasAttribute("aria-current"),
          picked: row.hasAttribute("data-picked"),
          fill: style.backgroundColor,
          edge: style.borderColor,
          ring: style.boxShadow,
        };
      }, selector);
    const online = await waitFor(() => mark(direct("online")), "online badge");
    const offline = await waitFor(
      () => mark(direct("offline")),
      "offline badge",
    );
    for (const status of ["online", "offline"]) {
      for (const picked of [false, true]) {
        const opposite = status === "online" ? "offline" : "online";
        await evaluate(
          ({ selector, picked }) => {
            document
              .querySelector(selector)
              ?.dispatchEvent(
                new MouseEvent("click", { bubbles: true, shiftKey: picked }),
              );
          },
          { selector: direct(picked ? opposite : status), picked },
        );
        for (const state of picked ? [status, opposite] : [status]) {
          const badge = await waitFor(async () => {
            const actual = await mark(direct(state));
            return actual?.current === (state === status) &&
              actual.picked === picked
              ? actual
              : null;
          }, `${state} highlighted badge`);
          assert.equal(badge.edge, online.edge);
          if (state === "online") assert.equal(badge.fill, online.fill);
          else {
            assert.equal(badge.fill, online.edge);
            assert.notEqual(badge.fill, offline.edge);
            assert.ok(
              badge.ring.includes("inset") && badge.ring.includes(offline.edge),
              "Missing offline ring on a highlighted DM",
            );
          }
        }
      }
    }
    console.log(
      "Direct conversation badges keep their fill and hollow ring on selection and multi-selection",
    );

    for (const [input, width, height] of [
      ["mouse", 650, 750],
      ["mouse", 400, 450],
      ["touch", 650, 750],
      ["touch", 400, 450],
      ["touch", 900, 450],
    ] as const) {
      await viewport(900, 1000, true);
      await cdp("Emulation.setTouchEmulationEnabled", {
        enabled: input === "touch",
        maxTouchPoints: 1,
      });
      await load("light", address.port, { longAuthor: "1" });
      const source = tool(channel, ".timeline-post-actions");
      if (input === "mouse") {
        const message = await waitFor(() => point(`${channel} p`), "message");
        await move(message);
      }
      const opener = await waitFor(() => point(source), `${input} More opener`);
      if (input === "mouse") {
        await button(opener, "mousePressed");
        await button(opener, "mouseReleased");
      } else {
        await touch("touchStart", [opener]);
        await touch("touchEnd", []);
      }
      await waitFor(() => point(moreDialog), "desktop More");
      await key("Tab");
      await key("Tab", true);
      await viewport(width, height, true);
      await checkZoomedMenu(
        moreDialog,
        `Desktop More with ${input} at ${width} × ${height}`,
        true,
      );
      await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    }
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
    await viewport(1000, 400);
    await load("light", address.port, { profile: "reader" });
    const sourceBadge = badge(channel, "eyes");
    await waitFor(() => point(sourceBadge), "participant badge");
    await evaluate(
      (selector) =>
        document.querySelector(selector)?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "F10",
            shiftKey: true,
            bubbles: true,
          }),
        ),
      sourceBadge,
    );
    const backToList = () =>
      evaluate(
        () =>
          document
            .querySelector<HTMLElement>(
              '.reaction-profile-dialog button[aria-label="Back"]',
            )
            ?.click(),
        null,
      );
    const openParticipant = async (target = "dialog[open] [data-reactor]") => {
      await waitFor(() => point(target), "participant row");
      await evaluate(
        (selector) => document.querySelector<HTMLElement>(selector)?.click(),
        target,
      );
      await waitFor(
        () => point(".profile-card-username"),
        "participant identity",
      );
      await painted();
      return waitFor(
        () => point(".reaction-profile-dialog[data-profile-anchor]"),
        "anchored participant profile",
      );
    };
    await waitFor(
      () => point(".post-reaction-people-rows"),
      "scrollable participants",
    );
    assert.ok(
      await evaluate(() => {
        const rows = document.querySelector<HTMLElement>(
          ".post-reaction-people-rows",
        );
        if (!rows) return false;
        rows.scrollTop = 24;
        return rows.scrollTop === 24;
      }, null),
    );
    let originalCard = await openParticipant();
    for (const width of [800, 700]) {
      const originalBadge = await point(sourceBadge);
      assert.ok(originalBadge);
      await viewport(width, 790);
      await waitFor(async () => {
        const badge = await point(sourceBadge);
        return badge && badge.x !== originalBadge.x;
      }, "resized badge");
      await painted();
      const moved = await waitFor(async () => {
        const card = await point(".reaction-profile-dialog");
        return card && card.x !== originalCard.x ? card : null;
      }, "profile following the resized roster");
      await backToList();
      const reopened = await openParticipant();
      assert.ok(
        Math.abs(moved.x - reopened.x) < 1 &&
          Math.abs(moved.y - reopened.y) < 1,
        `resizing and reopening must use the same participant anchor: ${JSON.stringify({ moved, reopened })}`,
      );
      originalCard = reopened;
    }
    await backToList();
    await viewport(1000, 790, true);
    const other = 'dialog[open] [data-reactor="' + "0".repeat(26) + '"]';
    await openParticipant(other);
    const hiddenRow = other.replace("dialog[open] ", "");
    const before = await point(hiddenRow);
    assert.ok(before);
    await evaluate(
      () => window.dispatchEvent(new Event("remove-reaction")),
      null,
    );
    await waitFor(async () => {
      const row = await point(hiddenRow);
      return row && row.y < before.y;
    }, "reaction removed ahead of the selected participant");
    const updated = await point(".reaction-profile-dialog");
    assert.ok(updated);
    await backToList();
    const after = await openParticipant(other);
    assert.ok(
      Math.abs(updated.x - after.x) < 1 && Math.abs(updated.y - after.y) < 1,
      `live reaction and reopening should agree: ${JSON.stringify({ updated, after })}`,
    );
    const next = await evaluate((selector) => {
      const list = [
        ...document.querySelectorAll<HTMLElement>("[data-reactor]"),
      ];
      return list[list.findIndex((item) => item.matches(selector)) + 1]?.dataset
        .reactor;
    }, hiddenRow);
    assert.ok(next);
    await evaluate(
      () =>
        window.dispatchEvent(
          new CustomEvent("remove-reaction", { detail: "0".repeat(26) }),
        ),
      null,
    );
    await waitFor(
      async () => !(await point(hiddenRow)),
      "selected reaction disappeared",
    );
    await viewport(800, 790, true);
    await painted();
    const placement = await evaluate((selector) => {
      const badge = document.querySelector(selector)?.getBoundingClientRect();
      const card = document
        .querySelector(".reaction-profile-dialog")
        ?.getBoundingClientRect();
      const handle = document.querySelector(
        ".profile-card-username bdi",
      )?.textContent;
      return (
        badge &&
        card && {
          handle,
          left: card.left - badge.left,
          gap: badge.top - card.bottom,
        }
      );
    }, sourceBadge);
    assert.equal(placement?.handle, "@selected");
    assert.ok(
      Math.abs(placement.left) < 1 && Math.abs(placement.gap - 4) < 1,
      `removed participant stays at the badge: ${JSON.stringify(placement)}`,
    );
    await backToList();
    await waitFor(
      () =>
        evaluate(
          (id) => document.activeElement?.getAttribute("data-reactor") === id,
          next,
        ),
      "Back focuses the neighboring participant",
    );
    for (const [width, scale] of [
      [400, 2.5],
      [1000, 1],
    ]) {
      await viewport(width, 790, true);
      await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
      await painted();
      const lower = await evaluate((scale) => {
        const row = document.querySelectorAll<HTMLElement>(
          "dialog[open] [data-reactor]",
        )[scale === 1 ? 6 : 5];
        return 'dialog[open] [data-reactor="' + row.dataset.reactor + '"]';
      }, scale);
      await openParticipant(lower);
      await waitFor(
        () => point(".reaction-profile-message"),
        "profile without email",
      );
      await checkPrimaryButton(
        ".reaction-profile-message",
        width <= 740 ? 44 : 30,
      );
      await backToList();
      await evaluate(
        () => window.dispatchEvent(new Event("hold-contact")),
        null,
      );
      await openParticipant(lower);
      const geometry = () =>
        Promise.all([
          point(".reaction-profile-dialog"),
          point(".profile-card-identity h3"),
          point(".reaction-profile-message"),
        ]);
      const loading = await geometry();
      assert.ok(loading.every(Boolean));
      await evaluate(
        () => window.dispatchEvent(new Event("show-contact")),
        null,
      );
      await waitFor(
        () => point(".profile-card-email"),
        "newly visible address",
      );
      await painted();
      assert.deepEqual(
        await geometry(),
        loading,
        "revealing a previously hidden email keeps the heading and action still",
      );
      if (scale !== 1) {
        await backToList();
        await evaluate(
          () => window.dispatchEvent(new Event("hide-contact")),
          null,
        );
      }
    }
    const addressSelector = ".profile-card-email bdi";
    const emailCenter = await waitFor(
      () => point(addressSelector),
      "long address",
    );
    const fullEmail = await evaluate((selector) => {
      const email = document.querySelector<HTMLElement>(selector);
      return (
        email &&
        email.scrollWidth > email.clientWidth &&
        email.tabIndex === 0 &&
        email.textContent
      );
    }, addressSelector);
    assert.equal(
      fullEmail,
      "release.infrastructure.customer.operations@internal.notifications.example.org",
    );
    const fullTip = () =>
      evaluate(
        () =>
          document.querySelector(".text-tooltip:not([hidden])")?.textContent,
        null,
      );
    await move(emailCenter);
    await waitFor(
      async () => (await fullTip()) === fullEmail,
      "full profile address on hover",
    );
    await move({ x: 4, y: 4 });
    await waitFor(async () => !(await fullTip()), "address tooltip dismissed");
    await evaluate(
      () =>
        document
          .querySelector<HTMLElement>(".reaction-profile-message")
          ?.focus(),
      null,
    );
    await key("Tab");
    await waitFor(
      async () => (await fullTip()) === fullEmail,
      "full profile address on focus",
    );
    await key("Escape");
    await waitFor(async () => !(await fullTip()), "keyboard tooltip dismissed");
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: true });
    await painted();
    const finger = await waitFor(() => point(addressSelector), "touch address");
    await touch("touchStart", [{ ...finger, x: finger.x + 60 }]);
    for (const distance of [30, 0, -30, -60]) {
      await touch("touchMove", [{ ...finger, x: finger.x + distance }]);
    }
    await touch("touchEnd", []);
    await waitFor(
      () =>
        evaluate(
          (selector) =>
            (document.querySelector<HTMLElement>(selector)?.scrollLeft ?? 0) >
            0,
          addressSelector,
        ),
      "address pans under a finger",
    );
    await waitFor(
      () =>
        evaluate((selector) => {
          const email = document.querySelector<HTMLElement>(selector);
          if (!email || getComputedStyle(email).overflowX !== "auto")
            return false;
          email.scrollLeft = email.scrollWidth;
          return (
            email.scrollLeft > 0 &&
            email.scrollLeft + email.clientWidth >= email.scrollWidth - 1
          );
        }, addressSelector),
      "long address scrolls to the end on touch",
    );
    await cdp("Emulation.setTouchEmulationEnabled", { enabled: false });
    for (const [width, height, scale] of [
      [1000, 790, 2],
      [400, 450, 2],
      [400, 450, 4],
    ]) {
      await viewport(width, height, true);
      await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: scale });
      await waitFor(
        () =>
          evaluate((scale) => {
            const view = window.visualViewport;
            const buttons = document.querySelectorAll(
              ".reaction-profile-dialog .profile-card-controls button",
            );
            const heading = document
              .querySelector(".profile-card-identity h3")
              ?.getBoundingClientRect();
            if (
              view?.scale !== scale ||
              buttons.length !== 2 ||
              !heading ||
              heading.width < 40 ||
              heading.height < 1 ||
              heading.top < view.offsetTop ||
              heading.bottom > view.offsetTop + view.height
            )
              return false;
            return [...buttons].every((button) => {
              const rect = button.getBoundingClientRect();
              return (
                (rect.bottom <= heading.top || rect.left >= heading.right) &&
                rect.left >= view.offsetLeft &&
                rect.top >= view.offsetTop &&
                rect.bottom <= view.offsetTop + view.height &&
                rect.right <= view.offsetLeft + view.width
              );
            });
          }, scale),
        `Back, Close and name at ${width} × ${height} and ${scale}× zoom`,
      );
      if (scale === 4) {
        await evaluate(
          () =>
            document
              .querySelector<HTMLElement>(
                '.reaction-profile-dialog button[aria-label="Close"]',
              )
              ?.focus(),
          null,
        );
        for (const [selector, reverse] of [
          [".reaction-profile-message", false],
          [addressSelector, false],
          [".profile-card-email button", false],
          [addressSelector, true],
          [".reaction-profile-message", true],
        ] as const) {
          await key("Tab", reverse);
          await painted();
          const bounds = await evaluate((selector) => {
            const focus = document.activeElement;
            const name = document
              .querySelector(".profile-card-identity h3")
              ?.getBoundingClientRect();
            const body = document
              .querySelector(".profile-card-body")
              ?.getBoundingClientRect();
            if (!focus?.matches(selector) || !name || !body) return null;
            const item = focus.getBoundingClientRect();
            return {
              top: item.top,
              bottom: item.bottom,
              heading: name.bottom,
              edge: body.bottom,
            };
          }, selector);
          assert.ok(bounds, `Focus should move to ${selector}`);
          // A multiline action can be taller than the available scrollport.
          const visible =
            Math.min(bounds.bottom, bounds.edge) -
            Math.max(bounds.top, bounds.heading);
          const available = Math.min(
            bounds.bottom - bounds.top,
            bounds.edge - bounds.heading,
          );
          assert.ok(
            visible >= available - 1,
            `${selector} behind the sticky name: ${JSON.stringify(bounds)}`,
          );
        }
      }
      await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    }
    await viewport(1000, 790);
    await load("light", address.port, { profile: "reader" });
    const author = ".channel-timeline .timeline-author-profile";
    const openAuthor = async () => {
      await evaluate(
        (selector) => document.querySelector<HTMLElement>(selector)?.click(),
        author,
      );
      await waitFor(() => point(".profile-card-username"), "author profile");
      await painted();
      return point(".reaction-profile-dialog");
    };
    const authorBeforeEdit = await waitFor(
      () => point(author),
      "message author",
    );
    const start = await openAuthor();
    assert.ok(start);
    await evaluate(
      () => window.dispatchEvent(new Event("edit-following-message")),
      null,
    );
    await waitFor(async () => {
      const row = await point(author);
      return row && row.y < authorBeforeEdit.y - 100;
    }, "author moved by edit");
    await painted();
    const movedAuthor = await point(".reaction-profile-dialog");
    await key("Escape");
    await waitFor(
      async () => !(await point(".reaction-profile-dialog")),
      "closed author profile",
    );
    const reopenedAuthor = await openAuthor();
    assert.notDeepEqual(reopenedAuthor, start);
    assert.deepEqual(
      movedAuthor,
      reopenedAuthor,
      "a live edit and reopening must use the same author anchor",
    );
    console.log(
      "The open profile follows the participant through resizing, live removal, a new address and zoom",
    );
    await load("light", address.port, { profile: "bot" });
    await waitFor(() => point(author), "bot author");
    await openAuthor();
    for (const width of [1000, 220]) {
      await viewport(width);
      await painted();
      assert.ok(
        await evaluate((compact) => {
          const heading = document.querySelector(".profile-card-identity h3");
          const login = document.querySelector(".profile-card-username bdi");
          const role = document.querySelector(
            ".profile-card-username .profile-card-badge",
          );
          if (!heading || !login || !role) return false;
          const line = login.getBoundingClientRect();
          const tag = role.getBoundingClientRect();
          return (
            heading.textContent === "AlertmanagerRelay" &&
            login.textContent === "@alertmanager-relay" &&
            login.scrollWidth > login.clientWidth === compact &&
            role.textContent === "Bot" &&
            getComputedStyle(role).backgroundColor !== "rgba(0, 0, 0, 0)" &&
            Math.abs(tag.left - line.right - 6) < 1 &&
            getComputedStyle(login).marginRight === "6px" &&
            tag.top < line.bottom &&
            tag.bottom > line.top
          );
        }, width === 220),
        `the bot badge stays 6px beside the handle at ${width}px without flex gap`,
      );
    }
    await viewport(900);
    await load("light", address.port, { menu: "topic" });
    await waitFor(() => point(".conversation-heading-topic"), "channel topic");
    await evaluate(() => {
      document
        .querySelector<HTMLElement>(".conversation-heading-topic")
        ?.focus();
    }, null);
    await key("Tab");
    assert.equal(
      await evaluate(async () => {
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
        const line = document.querySelector(".conversation-topic bdi");
        const link = line?.querySelector("a");
        return (
          line &&
          line.scrollLeft > 0 &&
          getComputedStyle(line).textOverflow === "clip" &&
          link === document.activeElement &&
          document.querySelector(".text-tooltip:not([hidden])")?.textContent
        );
      }, null),
      "https://example.test/guide",
      "Tab reveals the clipped link and keeps its destination visible",
    );
    for (const [menu, openerSelector, menuSelector] of [
      [
        "category",
        "#category-menu-trigger",
        "dialog.sidebar-action-menu[open]",
      ],
      [
        "channel",
        ".collection-channel-trigger",
        "div.collection-channel-popover",
      ],
      ["bookmark", ".channel-bookmark-row", "dialog.bookmark-actions[open]"],
    ] as const) {
      await viewport(900, 1000, true);
      await load("light", address.port, { menu });
      const opener = await waitFor(
        () => point(openerSelector),
        `${menu} menu opener`,
      );
      await button(opener, "mousePressed");
      await button(opener, "mouseReleased");
      await waitFor(() => point(menuSelector), `${menu} menu`);
      const heading = `${menuSelector} h2`;
      const at = await waitFor(() => point(heading), `${menu} menu heading`);
      await move(at);
      await waitFor(
        () =>
          evaluate((selector) => {
            const heading = document.querySelector(selector);
            const tooltip = document.querySelector(
              ".text-tooltip:not([hidden])",
            );
            return Boolean(
              heading && tooltip?.textContent === heading.textContent,
            );
          }, heading),
        `the full ${menu} heading in the shared tooltip`,
      );
      if (menu === "channel") {
        const focusBeforePress = await evaluate(
          () => document.activeElement?.textContent,
          null,
        );
        const tip = ".text-tooltip:not([hidden]) > .text-tooltip__content";
        const at = await waitFor(
          () => point(tip),
          "the channel heading tooltip",
        );
        await move(at);
        assert.ok(
          await evaluate(
            ({ selector, x, y }) =>
              document
                .querySelector(selector)
                ?.contains(document.elementFromPoint(x, y)),
            { selector: tip, ...at },
          ),
          "the heading tooltip receives the pointer press",
        );
        await button(at, "mousePressed");
        await button(at, "mouseReleased");
        assert.ok(
          await point(menuSelector),
          "pressing the tooltip keeps the channel menu open",
        );
        assert.ok(
          await point(tip),
          "the tooltip stays visible after the press",
        );
        assert.equal(
          await evaluate(() => document.activeElement?.textContent, null),
          focusBeforePress,
          "pressing the tooltip preserves the focused menu item",
        );
      }
      await move({ x: 880, y: 980 });
      await waitFor(
        () =>
          evaluate(
            () => !document.querySelector(".text-tooltip:not([hidden])"),
            null,
          ),
        "pointer tooltip dismissal",
      );
      for (let step = 0; step < 16; step++) {
        const focusedHeading = await evaluate(
          (selector) =>
            document.activeElement === document.querySelector(selector),
          heading,
        );
        if (focusedHeading) break;
        await key("Tab", true);
      }
      await waitFor(
        () =>
          evaluate((selector) => {
            const label = document.querySelector(selector);
            const tooltip = document.querySelector(
              '.text-tooltip[data-tooltip-trigger="keyboard"]:not([hidden])',
            );
            return Boolean(
              label &&
                document.activeElement === label &&
                tooltip?.textContent === label.textContent,
            );
          }, heading),
        `the full ${menu} heading in a focused tooltip`,
      );
      if (menu === "channel") {
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await waitFor(
          () =>
            evaluate((selector) => {
              const menu = document.querySelector(selector);
              const label = menu?.querySelector("h2");
              const close = menu?.querySelector(
                ".anchored-menu__heading > button",
              );
              const tooltip = document.querySelector(
                ".text-tooltip:not([hidden])",
              );
              const viewport = window.visualViewport;
              if (!label || !close || !tooltip || viewport?.scale !== 4)
                return false;
              const tip = tooltip.getBoundingClientRect();
              const button = close.getBoundingClientRect();
              const hit = document.elementFromPoint(
                button.x + button.width / 2,
                button.y + button.height / 2,
              );
              return (
                document.activeElement === label &&
                tip.left >= viewport.offsetLeft &&
                tip.right <= viewport.offsetLeft + viewport.width &&
                tip.top >= viewport.offsetTop &&
                tip.bottom <= viewport.offsetTop + viewport.height &&
                close.contains(hit)
              );
            }, menuSelector),
          "the open heading tooltip fits after visual zoom while Close remains reachable",
        );
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
      }
      await key("Escape");
      await waitFor(
        () =>
          evaluate(
            (selector) =>
              document.activeElement === document.querySelector(selector) &&
              !document.querySelector(".text-tooltip:not([hidden])"),
            heading,
          ),
        "Escape hides the tooltip and retains menu focus",
      );
      await viewport(400, 450, true);
      if (menu === "channel") {
        await waitFor(
          () => point(".collection-channel-menu [data-compact-heading]"),
          "the channel heading crosses the workspace compact breakpoint",
        );
        assert.ok(
          await point(menuSelector),
          "the open desktop channel menu remains anchored",
        );
        assert.ok(
          await evaluate((selector) => {
            const row = document.querySelector(
              `${selector} .collection-channel-action`,
            );
            return (row?.getBoundingClientRect().height ?? 0) >= 44;
          }, menuSelector),
          "the compact desktop channel menu keeps 44px action targets",
        );
      }
      await checkZoomedMenu(menuSelector, `Desktop ${menu} menu at 400 × 450`);
      if (menu === "category") {
        const openRename = () =>
          evaluate((selector) => {
            document
              .querySelector<HTMLButtonElement>(
                `${selector} [data-sidebar-menu-option="rename"]`,
              )
              ?.click();
          }, menuSelector);
        const visibleAtZoom = (scenario: string, minTitleWidth = 30) =>
          waitFor(
            () =>
              evaluate(
                ({ selector, minTitleWidth }) => {
                  const menu = document.querySelector(selector);
                  const field = menu?.querySelector(".sidebar-rename input");
                  const heading = menu?.querySelector(".anchored-menu__title");
                  const controls = menu?.querySelectorAll(
                    ".anchored-menu__heading > button",
                  );
                  const body = menu?.querySelector(".anchored-menu__actions");
                  if (!field || !heading || controls?.length !== 2 || !body)
                    return false;
                  const receivesInput = (element: Element) => {
                    const { x, y, width, height } =
                      element.getBoundingClientRect();
                    return element.contains(
                      document.elementFromPoint(x + width / 2, y + height / 2),
                    );
                  };
                  return (
                    window.visualViewport?.scale === 4 &&
                    document.activeElement === field &&
                    body.scrollTop > 0 &&
                    body.scrollWidth <= body.clientWidth + 1 &&
                    heading.getBoundingClientRect().width > minTitleWidth &&
                    [field, ...controls].every(receivesInput)
                  );
                },
                { selector: menuSelector, minTitleWidth },
              ),
            `visible rename field, Back and Close at 4× ${scenario}`,
          );
        await openRename();
        await visibleAtZoom("when opening Rename");
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
        await viewport(900, 1000, true);
        await evaluate((selector) => {
          document
            .querySelector<HTMLButtonElement>(
              `${selector} .anchored-menu__heading > button:first-of-type`,
            )
            ?.click();
        }, menuSelector);
        await waitFor(
          () => point(`${menuSelector} [data-sidebar-menu-option="rename"]`),
          "return to category actions",
        );
        await openRename();
        await waitFor(
          () =>
            evaluate((selector) => {
              const field = document.querySelector(
                `${selector} .sidebar-rename input`,
              );
              return Boolean(field && document.activeElement === field);
            }, menuSelector),
          "focused rename field before resizing",
        );
        await checkRenameField(0.9, 32);
        await checkPrimaryButton(`${menuSelector} .sidebar-rename button`, 34);
        await viewport(400, 450, true);
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await visibleAtZoom("when resizing an open Rename form");
        await viewport(400, 320, true);
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await visibleAtZoom("when reducing the height to 320px", 8);
        await viewport(400, 250, true);
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await visibleAtZoom("when reducing the height to 250px", 8);
        await viewport(400, 450, true);
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await visibleAtZoom("before focusing the subtitle");
        const subtitle = `${menuSelector} .anchored-menu__heading small`;
        for (let step = 0; step < 8; step++) {
          if (
            await evaluate(
              (selector) =>
                document.activeElement === document.querySelector(selector),
              subtitle,
            )
          )
            break;
          await key("Tab", true);
        }
        assert.ok(
          await evaluate(
            (selector) =>
              document.activeElement === document.querySelector(selector),
            subtitle,
          ),
          "the clipped Rename subtitle can receive keyboard focus",
        );
        await viewport(400, 250, true);
        await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 4 });
        await waitFor(
          () =>
            evaluate((selector) => {
              const menu = document.querySelector(selector);
              const back = menu?.querySelector(
                ".anchored-menu__heading > button:first-of-type",
              );
              if (!back || document.activeElement !== back) return false;
              const { x, y, width, height } = back.getBoundingClientRect();
              return back.contains(
                document.elementFromPoint(x + width / 2, y + height / 2),
              );
            }, menuSelector),
          "visible Back focus after the short Rename layout hides its subtitle",
        );
      }
      await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
      if (menu === "channel") {
        const outside = { x: 395, y: 440 };
        await move(outside);
        await button(outside, "mousePressed");
        await button(outside, "mouseReleased");
        await waitFor(
          () =>
            evaluate(
              (selector) => !document.querySelector(selector),
              menuSelector,
            ),
          "pressing outside still closes the channel menu",
        );
      }
    }
    await cdp("Emulation.setTouchEmulationEnabled", {
      enabled: true,
      maxTouchPoints: 1,
    });
    await androidVite.listen();
    const androidAddress = androidVite.httpServer?.address();
    assert.ok(androidAddress && typeof androidAddress !== "string");
    const tap = async (selector: string) => {
      const target = await waitFor(() => point(selector), selector);
      await touch("touchStart", [target]);
      await touch("touchEnd", []);
    };
    await viewport(390, 800, true);
    await load("light", androidAddress.port, { menu: "category" });
    await tap("#category-menu-trigger");
    await tap('[data-sidebar-menu-option="rename"]');
    const done =
      '.sidebar-action-menu[data-presentation="actions"] .sidebar-rename button';
    await waitFor(() => point(done), "Android category Rename sheet");
    await checkRenameField(1, 44);
    await checkPrimaryButton(done, 44);
    await viewport(800, 390, true);
    await painted();
    await checkRenameField(0.9, 44);
    await checkPrimaryButton(done, 44);
    await viewport(390, 800, true);
    await load("light", androidAddress.port, { menu: "channel" });
    await tap(".collection-channel-trigger");
    await waitFor(
      () => point("dialog.collection-channel-sheet[open]"),
      "the compact Android channel title opens its modal sheet",
    );
    await viewport(900, 1000, true);
    await load("light", androidAddress.port);
    const source = tool(channel, ".timeline-post-actions");
    await tap(source);
    const dialog = '.post-actions-dialog[open][data-presentation="actions"]';
    await waitFor(() => point(dialog), "Android More");
    await viewport(900, 750, true);
    await checkZoomedMenu(dialog, "Android More");
    await cdp("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
    await viewport(390, 800, true);
    await waitFor(
      () =>
        evaluate((selector) => {
          const sheet = document
            .querySelector(selector)
            ?.getBoundingClientRect();
          return sheet && sheet.width >= 389 && sheet.bottom >= 799;
        }, dialog),
      "the open menu switches to a full-width bottom sheet",
    );
    const edge = await evaluate((selector) => {
      const node = document.querySelector<HTMLDialogElement>(selector);
      if (!node) throw Error("Missing message actions dialog");
      const { left, width, top } = node.getBoundingClientRect();
      const root = document.documentElement.dataset;
      node.addEventListener(
        "pointerup",
        (event) => {
          root.backdropRelease = String(event.clientY);
        },
        { once: true },
      );
      node.addEventListener(
        "click",
        (event) => {
          root.backdropClick = String(event.clientY);
        },
        { once: true },
      );
      return { x: Math.floor(left + width / 2), y: Math.floor(top) - 1 };
    }, dialog);
    assert.ok(edge.y > 0, "The dialog must have an exposed top backdrop");
    await touch("touchStart", [edge]);
    await touch("touchMove", [{ ...edge, y: edge.y + 6 }]);
    await touch("touchEnd", []);
    const release = await waitFor(
      () =>
        evaluate(() => {
          const root = document.documentElement.dataset;
          return root.backdropClick && root.backdropRelease
            ? {
                click: Number(root.backdropClick),
                release: Number(root.backdropRelease),
              }
            : null;
        }, null),
      "the touch release and its browser-generated click",
    );
    assert.equal(release.release, edge.y + 6);
    assert.ok(
      await point(dialog),
      `Releasing over More keeps it open (release ${release.release}, click ${release.click})`,
    );
    await touch("touchStart", [edge]);
    await touch("touchEnd", []);
    await waitFor(
      () => evaluate((selector) => !document.querySelector(selector), dialog),
      "a complete backdrop tap closes More",
    );
    console.log(
      `Android More: a short drag into the sheet keeps it open (release ${release.release}, click ${release.click}) and a backdrop tap dismisses it`,
    );
  }
} finally {
  socket?.close();
  chrome.kill();
  await closed;
  await Promise.all([vite.close(), androidVite?.close()]);
  await rm(profile, { recursive: true, force: true });
}
