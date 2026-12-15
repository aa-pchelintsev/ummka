import { act, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useComposerFileDrop } from "./use-composer-file-drop.ts";

const zoom = vi.hoisted(() => ({ percent: 100 }));
vi.mock("../desktop/zoom.ts", () => ({ currentZoom: () => zoom }));
const events = vi.hoisted(
  () => new Set<(event: { payload: object }) => void>(),
);
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true }));
vi.mock("../build-platform.ts", () => ({ hasComposerFileDrop: true }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_: string, handler: (event: { payload: object }) => void) => {
    events.add(handler);
    return () => events.delete(handler);
  },
}));

function Box({
  name,
  enabled,
  accept,
}: {
  name: string;
  enabled: boolean;
  accept: (id: string) => void;
}) {
  const drop = useComposerFileDrop(enabled, accept);
  return (
    <div
      className={name === "edit" ? "own-post-editor" : "draft-box"}
      ref={drop.box}
      data-hover={Boolean(drop.hover)}
      data-top={drop.hover?.top}
    >
      <textarea aria-label={name} />
    </div>
  );
}

afterEach(() => {
  events.clear();
  zoom.percent = 100;
  Reflect.deleteProperty(document, "elementFromPoint");
});

test("a drop goes to the visible editor under the pointer, independent of hover and focus", () => {
  const channel = vi.fn(),
    thread = vi.fn(),
    edit = vi.fn();
  const ui = (enabled: boolean) => (
    <>
      <main className="channels-conversation">
        <header className="channels-pane-head">Channel</header>
        <p>Message</p>
        <Box name="channel" enabled accept={channel} />
      </main>
      <aside className="channels-thread">
        <header className="channels-pane-head">Thread</header>
        <p>Reply</p>
        <Box name="edit" enabled={enabled} accept={edit} />
        <Box name="thread" enabled={enabled} accept={thread} />
        <div role="listbox" aria-label="Suggestions">
          Suggestions
        </div>
      </aside>
      <button type="button">Overlay</button>
    </>
  );
  const view = render(ui(true));
  const main = screen.getByRole("main");
  const side = screen.getByRole("complementary");
  const field = (name: string) => screen.getByRole("textbox", { name });
  const rect = (node: Element, x: number, y: number, height: number) =>
    vi
      .spyOn(node, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(x, y, 400, height));
  rect(main, 0, 0, 600);
  rect(side, 400, 0, 600);
  rect(screen.getByText("Thread"), 400, 0, 70);
  const channelBox = field("channel").parentElement;
  const replyBox = field("thread").parentElement;
  const editBox = field("edit").parentElement;
  if (!channelBox || !replyBox || !editBox) throw Error("Missing editor");
  const draft = rect(channelBox, 0, 500, 100);
  rect(replyBox, 400, 500, 100);
  rect(editBox, 400, 200, 100);

  let hit: Element;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => hit,
  });
  const send = (payload: object) =>
    act(() => {
      for (const receive of events) receive({ payload });
    });
  const point = (node: Element, x: number, y: number, token?: string) => {
    hit = node;
    send({ kind: token ? "drop" : "hover", x, y, token });
  };

  field("channel").focus();
  point(screen.getByText("Message"), 150, 180);
  expect(channelBox.dataset.hover).toBe("true");
  point(screen.getByText("Reply"), 600, 120);
  expect(channelBox.dataset.hover).toBe("false");
  expect(replyBox.dataset.hover).toBe("true");
  expect(replyBox.dataset.top).toBe("70");
  send({ kind: "leave" });
  expect(replyBox.dataset.hover).toBe("false");
  point(field("thread"), 600, 540);
  point(screen.getByText("Message"), 150, 180, "channel-file");
  expect(channel).toHaveBeenCalledExactlyOnceWith("channel-file");
  expect(thread).not.toHaveBeenCalled();
  zoom.percent = 125;
  point(screen.getByText("Reply"), 950, 150, "reply-file");
  zoom.percent = 100;
  point(field("edit"), 600, 240, "edit-file");
  expect(edit).toHaveBeenCalledExactlyOnceWith("edit-file");
  expect(thread).toHaveBeenCalledExactlyOnceWith("reply-file");

  point(screen.getByText("Thread"), 600, 25, "header");
  point(screen.getByText("Suggestions"), 600, 450, "popup");
  point(screen.getByText("Overlay"), 600, 120, "covered");
  draft.mockReturnValue(new DOMRect());
  point(screen.getByText("Message"), 150, 180, "hidden");
  view.rerender(ui(false));
  point(field("thread"), 600, 540, "disabled");
  point(field("edit"), 600, 240, "disabled-edit");
  expect(channel).toHaveBeenCalledTimes(1);
  expect(thread).toHaveBeenCalledTimes(1);
  expect(edit).toHaveBeenCalledTimes(1);
});
