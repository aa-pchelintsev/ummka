import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PublishedPostBody } from "../../src/channels/PublishedPostBody.tsx";

// SVG dimensions still decode when CSP strips the original palette and
// turns both text and backgrounds black. Sample the painted result.
function checkColors(image: HTMLImageElement) {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw Error("Missing pixel buffer");
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let labels = 0,
    nodes = 0,
    lines = 0;
  const dark = document.documentElement.dataset.appearance === "dark";
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2];
    if (data[i + 3] < 80) continue;
    if (dark ? r > 100 && g - r > 40 : g - r > 40) labels++;
    if (dark ? r < 40 && g - r > 28 : r > 200 && g - r > 7) nodes++;
    if (r > 100 && r < 190 && b - r > 15 && b - r < 37) lines++;
  }
  if (labels < 100 || nodes < 500 || lines < 100)
    throw Error(`Missing diagram colors: ${labels}/${nodes}/${lines}`);
}

export async function checkDiagram(
  checkCopyCode: (scope: HTMLElement, source: string) => Promise<void>,
) {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;overflow:auto";
  document.body.append(host);
  const root = createRoot(host);
  const source =
    "flowchart LR\n A[Request] --> B{Ready?}\n B -->|Yes| C[Done]\n B -->|No| A";
  try {
    flushSync(() =>
      root.render(
        <div className="media-doc-body" style={{ height: 140, padding: 0 }}>
          <div style={{ height: 290 }} />
          <PublishedPostBody
            message={`~~~mermaid\n${source}\n~~~\n\n~~~mermaid\ngraph LR\nA-->B[\n~~~`}
            locale="en"
            authorName="Ada"
          />
        </div>,
      ),
    );
    const button = await within(host).findByRole(
      "button",
      { name: "Open diagram" },
      { timeout: 5000 },
    );
    const pane = host.querySelector(".media-doc-body");
    if (
      !pane ||
      button.getBoundingClientRect().top <
        pane.getBoundingClientRect().bottom + 140
    )
      throw Error("Expected diagram prefetch below the document viewport");
    button.scrollIntoView({ block: "start" });
    await waitFor(() => {
      const img = button.querySelector("img");
      if (
        !img?.naturalWidth ||
        !img.naturalHeight ||
        !img.getBoundingClientRect().width
      )
        throw Error("Diagram did not load");
      checkColors(img);
      within(host).getByText("Invalid Mermaid syntax");
    });
    fireEvent.click(button);
    const dialog = await within(document.body).findByRole("dialog", {
      name: "Diagram",
    });
    const ui = within(dialog);
    const divider = dialog
      .querySelector(".diagram-divider")
      ?.getBoundingClientRect();
    const plus = ui
      .getByRole("button", { name: "Zoom in" })
      .getBoundingClientRect();
    if (matchMedia("(max-width: 32.5em)").matches) {
      if (divider?.width || Math.round(Math.min(plus.width, plus.height)) < 44)
        throw Error("Unexpected divider or small floating zoom target");
    } else {
      const copy = dialog
        .querySelector(".post-code-copy")
        ?.getBoundingClientRect();
      if (
        !divider ||
        !copy ||
        Math.round(divider.width) !== 1 ||
        Math.round(divider.height) !== 18 ||
        Math.round(divider.left - plus.right) !== 8 ||
        Math.round(copy.left - divider.right) !== 8
      )
        throw Error("Uneven spacing around the diagram zoom divider");
    }
    if (!matchMedia("(max-width: 45em)").matches) {
      await checkCopyCode(dialog, source);
      const header = dialog.querySelector("header");
      const modes = dialog.querySelector(".media-modes");
      const actions = dialog.querySelector(".media-actions");
      const feedback = actions?.querySelector(".post-code-copy-feedback");
      const button = actions?.querySelector(".post-code-copy-button");
      if (!header || !modes || !actions || !feedback || !button)
        throw Error("Missing diagram copy feedback");
      const label = document.createRange();
      label.selectNodeContents(feedback);
      if (
        Math.round(
          button.getBoundingClientRect().left -
            label.getBoundingClientRect().right,
        ) !== 8
      )
        throw Error("Missing gap between the copy feedback and its button");
      // Reproduce a single-row header just too narrow for centered modes.
      header.style.width = `${modes.clientWidth + actions.clientWidth * 2}px`;
      if (
        modes.getBoundingClientRect().right >
        actions.getBoundingClientRect().left
      )
        throw Error("Diagram copy feedback pushed zoom over Source");
      header.style.removeProperty("width");
    }
    for (const name of [
      "Zoom in",
      /^Fit or show at original size/,
      "Zoom out",
    ]) {
      const control = ui.getByRole("button", { name });
      const rect = control.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        rect.bottom > innerHeight + 1 ||
        control.tabIndex < 0
      )
        throw Error("Inaccessible diagram zoom control");
      control.focus();
      if (document.activeElement !== control)
        throw Error("Diagram zoom could not receive focus");
      fireEvent.click(control);
    }
    const reset = new CustomEvent("ummka-zoom", {
      cancelable: true,
      detail: "zoom-reset",
    });
    if (document.dispatchEvent(reset)) throw Error("Diagram lost native zoom");
    await waitFor(() => ui.getByText("100%"));
    fireEvent.click(ui.getByRole("button", { name: "Source" }));
    await waitFor(() => {
      if (dialog.querySelector("code")?.textContent !== source)
        throw Error("Wrong Mermaid source");
    });
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await waitFor(() => {
      if (dialog.isConnected) throw Error("Diagram remained open");
    });
  } finally {
    root.unmount();
    host.remove();
  }
}
