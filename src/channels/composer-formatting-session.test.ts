import { expect, test, vi } from "vitest";
import {
  type FormattingVerifications,
  observeComposerFormatting,
} from "./composer-formatting-preferences.ts";

test.each([true, false])(
  "switching saved servers retains a reversal for Check (first write applied: %s)",
  async (applied) => {
    const pending: FormattingVerifications = new Map();
    const saved = () => ({
      formattingBarHidden: { post: hidden, comment: false, edit: false },
    });
    let hidden = false;
    let complete!: () => void;
    const update = vi
      .fn<
        Parameters<
          typeof observeComposerFormatting
        >[0]["updateFormattingBarPreference"]
      >()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            complete = () => resolve("confirmed");
          }),
      )
      .mockResolvedValueOnce("confirmed");
    const account = {
      readSavedComposerPreferences: async () => saved(),
      refreshComposerPreferences: async () => saved(),
      updateFormattingBarPreference: update,
      subscribeToWorkspacePreferences: () => () => {},
    };
    const editor = observeComposerFormatting(account, pending);
    await Promise.resolve();
    const first = editor.toggle("post", Symbol(), true);
    editor.toggle("post", Symbol(), true);
    hidden = applied;
    editor.close();
    complete();
    await first;
    const reopened = observeComposerFormatting(account, pending);
    await Promise.resolve();
    expect(reopened.snapshot("post").attempt?.kind).toBe("unknown");
    expect(reopened.snapshot("comment").attempt).toBeNull();
    expect(update).toHaveBeenCalledOnce();
    await reopened.verify("post", Symbol(), true, vi.fn());
    expect(update.mock.calls.map(([, value]) => value)).toEqual(
      applied ? [true, false] : [true],
    );
    expect(reopened.snapshot("post").attempt).toBeNull();
    reopened.close();
    expect(pending.size).toBe(0);
  },
);
