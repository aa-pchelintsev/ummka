import { useId, useLayoutEffect, useRef, useState } from "react";
import { StableActionLabel } from "../controls/StableActionLabel.tsx";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import type { CustomSidebarCategories } from "./use-custom-sidebar-categories.ts";

export function SidebarCategoryEditor({
  editor,
  language,
  submit,
  dismiss,
}: {
  editor: NonNullable<CustomSidebarCategories["editor"]>;
  language: EntryLanguage;
  submit: CustomSidebarCategories["submit"];
  dismiss: CustomSidebarCategories["dismiss"];
}) {
  const text = sidebarCategoryCopy[language];
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const secondary = useRef<HTMLButtonElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [name, setName] = useState("");
  const [changed, setChanged] = useState<string>();
  const { form, phase, note } = editor;
  const error = editor.error === changed ? undefined : editor.error;
  const create = form.kind === "create";
  const shownName = editor.operation?.name ?? name;
  const length = shownName.trim().length;
  const tooLong = length > categoryNameLimit;
  const busy = phase === "sending" || phase === "checking";
  const receipt =
    (phase === "receipt" || phase === "checking") && editor.operation?.receipt;
  const receivedName = editor.operation?.name ?? "";
  const primaryLabel =
    phase === "found"
      ? text.done
      : phase === "checking"
        ? text.checking
        : phase === "receipt" || (phase === "unknown" && create)
          ? text.check
          : busy
            ? create
              ? text.creating
              : text.removing
            : create
              ? text.createButton
              : text.removeButton;
  const heading = receipt
    ? create
      ? text.createdTitle(receivedName)
      : text.removedTitle(receivedName)
    : create
      ? text.create
      : text.deleteTitle(form.name);

  useLayoutEffect(() => {
    const box = dialog.current;
    if (!box) return;
    box.showModal();
    (field.current ?? secondary.current)?.focus({ preventScroll: true });
    return () => box.close();
  }, []);
  useLayoutEffect(() => {
    if (error || note) primary.current?.focus({ preventScroll: true });
  }, [error, note]);

  return (
    <WindowDialog
      presentation={create ? "task" : "alert"}
      ref={dialog}
      aria-labelledby={id}
      aria-describedby={create || receipt ? undefined : `${id}-note`}
      className="window-form window-form--editor sidebar-category-editor modal-layout"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) dismiss(true);
      }}
      onBackdropDismiss={() => {
        if (!busy) dismiss(false);
      }}
    >
      <header>
        <button
          type="button"
          className="window-form-close"
          aria-label={text.back}
          onClick={() => dismiss(true)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.65"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M19 12H5m7-7-7 7 7 7" />
          </svg>
        </button>
        <h2 id={id}>{heading}</h2>
        <button
          type="button"
          className="window-form-close"
          aria-label={text.close}
          onClick={() => dismiss(false)}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          >
            <path d="m3 3 10 10M13 3 3 13" />
          </svg>
        </button>
      </header>
      <form
        className="modal-form"
        noValidate
        aria-busy={busy || undefined}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setChanged(undefined);
          submit(name);
        }}
      >
        <div
          className="window-form-fields modal-scroll"
          data-confirmation={!create || undefined}
        >
          {create ? (
            <>
              <label>
                {text.name}
                <input
                  ref={field}
                  value={shownName}
                  required
                  autoComplete="off"
                  readOnly={phase !== "edit"}
                  aria-invalid={tooLong || undefined}
                  aria-describedby={`${id}-count`}
                  onChange={(event) => {
                    setName(event.target.value);
                    setChanged(editor.error);
                  }}
                />
              </label>
              <p
                className="sidebar-category-editor__count"
                id={`${id}-count`}
                data-over={tooLong || undefined}
              >
                {text.count(length)}
              </p>
            </>
          ) : receipt ? null : (
            <p className="sidebar-category-editor__note" id={`${id}-note`}>
              {text.deleteNote}
              {form.openRoom && text.keepDraft(form.openRoom)}
            </p>
          )}
          {note && (
            <p className="sidebar-category-editor__note" role="status">
              {note}
            </p>
          )}
          {error && (
            <p className="sidebar-category-editor__error" role="alert">
              {error}
            </p>
          )}
        </div>
        <footer>
          {phase !== "found" && (
            <button
              type="button"
              ref={secondary}
              onClick={() => dismiss(phase === "edit")}
            >
              <StableActionLabel labels={[text.cancel, text.close]}>
                {phase === "edit" ? text.cancel : text.close}
              </StableActionLabel>
            </button>
          )}
          <button
            type="submit"
            ref={primary}
            data-tone={!create && !receipt ? "danger" : "primary"}
            aria-disabled={busy || undefined}
          >
            <StableActionLabel
              labels={[
                create ? text.createButton : text.removeButton,
                create ? text.creating : text.removing,
                text.checking,
                text.check,
                text.done,
              ]}
            >
              {primaryLabel}
            </StableActionLabel>
          </button>
        </footer>
      </form>
    </WindowDialog>
  );
}
