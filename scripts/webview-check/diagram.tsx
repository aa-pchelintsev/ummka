import { fireEvent, waitFor, within } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { PublishedPostBody } from "../../src/channels/PublishedPostBody.tsx";

export async function checkDiagram() {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;inset:0;overflow:auto";
  document.body.append(host);
  const root = createRoot(host);
  const source =
    "flowchart LR\n A[Request] --> B{Ready?}\n B -->|Yes| C[Done]\n B -->|No| A";
  try {
    flushSync(() =>
      root.render(
        <PublishedPostBody
          message={`~~~mermaid\n${source}\n~~~\n\n~~~mermaid\ngraph LR\nA-->B[\n~~~`}
          locale="en"
          authorName="Ada"
        />,
      ),
    );
    const button = await within(host).findByRole(
      "button",
      { name: "Open diagram" },
      { timeout: 5000 },
    );
    await waitFor(() => {
      const img = button.querySelector("img");
      if (
        !img?.naturalWidth ||
        !img.naturalHeight ||
        !img.getBoundingClientRect().width
      )
        throw Error("Diagram did not load");
      within(host).getByText("Invalid Mermaid syntax");
    });
    fireEvent.click(button);
    const dialog = await within(document.body).findByRole("dialog", {
      name: "Diagram",
    });
    const ui = within(dialog);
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
