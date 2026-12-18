import { act, renderHook } from "@testing-library/react";
import type { ClipboardEvent } from "react";
import { expect, test, vi } from "vitest";
import { readClipboardPaste } from "./read-clipboard-paste.ts";
import { useComposerTools } from "./use-composer-tools.ts";

vi.mock("../build-platform.ts", () => ({
  hasComposerImagePaste: true,
  targetPlatform: "linux",
}));
vi.mock("./read-clipboard-paste.ts", () => ({ readClipboardPaste: vi.fn() }));

test.each([
  "switch",
  "move caret",
  "focus Save",
  "focus another editor",
  "switch and return",
  "close edit",
  "text after Tab",
  "unmount during staging",
  "HTML table",
  "plain whitespace",
  "direct image",
])(
  "settles a delayed image against the current composer and policy: %s",
  async (action) => {
    const first = document.createElement("textarea");
    const second = document.createElement("textarea");
    const form = document.createElement("form");
    const save = document.createElement("button");
    save.type = "submit";
    form.append(first, save);
    document.body.append(form, second);
    try {
      first.focus();
      const field = { current: first };
      const initialAttach = vi.fn();
      const latestAttach = vi.fn();
      const { result, rerender, unmount } = renderHook(
        ({ attach }) =>
          useComposerTools({
            field,
            attach,
            unreadable: vi.fn(),
            message: "",
            change: vi.fn(),
            onEdit: vi.fn(),
            emojiAccount: {
              readRecentEmoji: vi.fn(),
              rememberRecentEmoji: vi.fn(),
            },
            formattingKey: "post",
            online: true,
            disabled: false,
            readyFiles: false,
            linkLabel: "Link",
            submit: vi.fn(),
          }),
        { initialProps: { attach: initialAttach } },
      );
      if (action === "plain whitespace") {
        const preventDefault = vi.fn();
        act(() =>
          result.current.paste({
            currentTarget: first,
            nativeEvent: { isTrusted: true },
            clipboardData: {
              types: ["text/plain"],
              files: [],
              getData: (type: string) => (type === "text/plain" ? " \n " : ""),
            },
            preventDefault,
          } as unknown as ClipboardEvent<HTMLTextAreaElement>),
        );
        expect(preventDefault).not.toHaveBeenCalled();
        expect(readClipboardPaste).not.toHaveBeenCalled();
        return;
      }
      if (action === "direct image") {
        let complete!: () => void;
        initialAttach.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              complete = resolve;
            }),
        );
        act(() =>
          result.current.paste({
            currentTarget: first,
            nativeEvent: { isTrusted: true },
            clipboardData: {
              types: ["Files"],
              getData: () => "",
              files: [new File(["pixels"], "photo.png", { type: "image/png" })],
            },
            preventDefault: vi.fn(),
          } as unknown as ClipboardEvent<HTMLTextAreaElement>),
        );
        expect(initialAttach).toHaveBeenCalledOnce();
        expect(result.current.readingPaste).toBe(true);
        const signal = initialAttach.mock.calls[0][1] as AbortSignal;
        expect(signal.aborted).toBe(false);
        act(() => second.focus());
        expect(signal.aborted).toBe(true);
        expect(result.current.readingPaste).toBe(false);
        await act(async () => complete());
        expect(result.current.readingPaste).toBe(false);
        return;
      }
      if (action === "HTML table") {
        const insert = vi.fn(() => true);
        const previous = Object.getOwnPropertyDescriptor(
          document,
          "execCommand",
        );
        Object.defineProperty(document, "execCommand", {
          configurable: true,
          value: insert,
        });
        try {
          const preventDefault = vi.fn();
          act(() =>
            result.current.paste({
              currentTarget: first,
              nativeEvent: { isTrusted: true },
              clipboardData: {
                types: ["text/html"],
                files: [],
                getData: (type: string) =>
                  type === "text/html"
                    ? "<table><tr><th>Month</th></tr><tr><td>June</td></tr></table>"
                    : "",
              },
              preventDefault,
            } as unknown as ClipboardEvent<HTMLTextAreaElement>),
          );
          expect(insert).toHaveBeenCalledWith(
            "insertText",
            false,
            "| Month |\n| --- |\n| June |",
          );
          expect(preventDefault).toHaveBeenCalledOnce();
          expect(readClipboardPaste).not.toHaveBeenCalled();
        } finally {
          if (previous)
            Object.defineProperty(document, "execCommand", previous);
          else Reflect.deleteProperty(document, "execCommand");
        }
        return;
      }
      type ClipboardResult = Awaited<ReturnType<typeof readClipboardPaste>>;
      let deliver!: (data: ClipboardResult) => void;
      const pending = new Promise<ClipboardResult>((resolve) => {
        deliver = resolve;
      });
      vi.mocked(readClipboardPaste).mockReturnValueOnce(pending);
      act(() =>
        result.current.paste({
          currentTarget: first,
          nativeEvent: { isTrusted: true },
          clipboardData:
            action === "move caret"
              ? { types: ["text/html"], getData: () => "", files: [] }
              : { types: [] },
          preventDefault: vi.fn(),
        } as unknown as ClipboardEvent<HTMLTextAreaElement>),
      );
      expect(result.current.readingPaste).toBe(true);
      expect(readClipboardPaste).toHaveBeenCalledOnce();
      rerender({ attach: latestAttach });
      if (action === "switch") {
        field.current = second;
        second.focus();
      } else if (action === "focus Save" || action === "text after Tab") {
        save.focus();
      } else if (
        action === "focus another editor" ||
        action === "switch and return"
      ) {
        act(() => {
          second.focus();
        });
        expect(result.current.readingPaste).toBe(false);
        if (action === "switch and return") first.focus();
      } else if (action === "close edit") {
        form.remove();
      } else {
        first.value = "Still editing";
        first.setSelectionRange(2, 5);
      }
      const getData = vi.fn(() => "sample");
      let finishStaging: (() => void) | undefined;
      if (action === "unmount during staging") {
        latestAttach.mockImplementation(
          () =>
            new Promise<void>((resolve) => {
              finishStaging = resolve;
            }),
        );
      }
      await act(async () => {
        deliver(
          action === "text after Tab"
            ? { files: [], getData }
            : {
                images: [new File(["png"], "image.png", { type: "image/png" })],
              },
        );
        await pending;
      });
      if (action === "unmount during staging") {
        expect(latestAttach).toHaveBeenCalledOnce();
        const signal = latestAttach.mock.calls[0][1] as AbortSignal;
        expect(signal.aborted).toBe(false);
        unmount();
        expect(signal.aborted).toBe(true);
        await act(async () => finishStaging?.());
        return;
      }
      expect(result.current.readingPaste).toBe(false);
      expect(initialAttach).not.toHaveBeenCalled();
      expect(getData).not.toHaveBeenCalled();
      expect(latestAttach).toHaveBeenCalledTimes(
        ["focus Save", "move caret"].includes(action) ? 1 : 0,
      );
      if (action === "move caret") {
        expect(first.value).toBe("Still editing");
        expect([first.selectionStart, first.selectionEnd]).toEqual([2, 5]);
      }
    } finally {
      form.remove();
      second.remove();
    }
  },
);
