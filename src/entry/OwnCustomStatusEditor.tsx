import { useId, useLayoutEffect, useRef, useState } from "react";
import { isMobile } from "../build-platform.ts";
import { ComposerEmojiPicker } from "../channels/ComposerEmojiPicker.tsx";
import {
  StatusEmoji,
  statusEmojiName,
  statusExpiryLabel,
} from "../channels/CustomUserStatus.tsx";
import {
  useAccountHourCycle,
  useAccountTimeZone,
} from "../channels/display-preferences.ts";
import { useMinuteClock } from "../channels/use-minute-clock.ts";
import { useDialogViewport, WindowDialog } from "../controls/WindowDialog.tsx";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { CustomUserStatus } from "../mattermost/custom-user-status.ts";
import type { StatusDuration } from "../mattermost/own-custom-status.ts";
import { statusDurations } from "../mattermost/own-custom-status.ts";
import { deviceTimezone } from "../mattermost/profile-timezone.ts";
import type { StatusSuggestion } from "../mattermost/recent-custom-statuses.ts";
import type { TeamWorkspace } from "./AccountTeamWindow.tsx";
import {
  customStatusDateInput,
  customStatusExpiry,
  nextCustomStatusDate,
} from "./custom-status-expiry.ts";
import type { EntryLanguage } from "./language.ts";
import { OwnProfileHeading } from "./OwnProfileHeading.tsx";
import { ownStatusCopy } from "./own-status-copy.ts";
import { useOwnCustomStatusEditor } from "./use-own-custom-status-editor.ts";
import "./own-custom-status.css";

const presets = [
  ["calendar", "one_hour"],
  ["hamburger", "thirty_minutes"],
  ["sneezing_face", "today"],
  ["house", "today"],
  ["palm_tree", "this_week"],
] as const;
type Draft = {
  emoji: string;
  text: string;
  when: StatusDuration | "keep";
  exact: string;
  exactAt?: number;
  keptUntil?: number;
};

export function StatusFace() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M8.2 14a4.2 4.2 0 0 0 7.6 0M9 9h.01M15 9h.01" />
    </svg>
  );
}
export function OwnCustomStatusEditor({
  workspace,
  language,
  profileTimeZone,
  cached,
  back,
  close,
  completed,
  announce,
}: {
  workspace: TeamWorkspace;
  language: EntryLanguage;
  profileTimeZone?: string;
  cached?: CustomUserStatus | null;
  back: () => void;
  close: () => void;
  completed: (cleared: boolean, detached: boolean) => void;
  announce: (message: string) => void;
}) {
  const c = ownStatusCopy[language],
    id = useId();
  const accountTimeZone = useAccountTimeZone();
  const [timeZone] = useState(
    () => accountTimeZone ?? profileTimeZone ?? deviceTimezone(),
  );
  const model = useOwnCustomStatusEditor(workspace, completed, (issue) =>
    announce(c.errors[issue]),
  );
  const observed = model.current === undefined ? cached : model.current?.status;
  const [edits, setEdits] = useState<Partial<Draft>>();
  const [plainDate, setPlainDate] = useState(false);
  const deadlines = [
    edits?.keptUntil,
    edits?.exactAt,
    observed?.expiresAt,
  ].filter((at): at is number => typeof at === "number" && at > Date.now());
  const now = useMinuteClock(
    true,
    deadlines.length ? Math.min(...deadlines) : null,
  );
  const original =
    observed && (observed.expiresAt === null || observed.expiresAt > now)
      ? observed
      : undefined;
  const values: Draft = {
    emoji: observed?.emoji ?? "",
    text: observed?.text ?? "",
    when: observed?.expiresAt ? "keep" : observed ? "" : "today",
    keptUntil: observed?.expiresAt ?? undefined,
    exact:
      model.current?.duration === "date_and_time" && original?.expiresAt
        ? customStatusDateInput(original.expiresAt, timeZone)
        : "",
    exactAt:
      model.current?.duration === "date_and_time"
        ? (original?.expiresAt ?? undefined)
        : undefined,
    ...edits,
  };
  const expired =
    values.when === "keep" &&
    values.keptUntil !== undefined &&
    values.keptUntil <= now;
  const draft: Draft = expired
    ? { ...values, when: "today" }
    : values.when === "keep" &&
        values.keptUntil &&
        values.keptUntil !== original?.expiresAt
      ? {
          ...values,
          when: "date_and_time",
          exact: customStatusDateInput(values.keptUntil, timeZone),
          exactAt: values.keptUntil,
        }
      : values;
  const [clipped, setClipped] = useState(false);
  const [picker, setPicker] = useState<{
    button: HTMLButtonElement;
    keyboard: boolean;
  }>();
  const dialog = useRef<HTMLDialogElement>(null),
    input = useRef<HTMLInputElement>(null);
  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const node = dialog.current;
    node?.showModal();
    if (
      isMobile &&
      !document.documentElement.hasAttribute("data-keyboard-navigation")
    )
      node
        ?.querySelector<HTMLElement>(".modal-scroll")
        ?.focus({ preventScroll: true });
    else input.current?.focus({ preventScroll: true });
    return () => node?.close();
  }, []);
  const paletteHost = useRef<HTMLDivElement>(null);
  const emojiButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (model.issue === "emoji") emojiButton.current?.focus();
  }, [model.issue]);
  function dismissOutsidePalette(target: EventTarget | null) {
    if (
      picker &&
      target instanceof Node &&
      !paletteHost.current?.contains(target) &&
      !emojiButton.current?.contains(target)
    )
      setPicker(undefined);
  }
  const primary = useRef<HTMLButtonElement>(null);
  const clearAction = useRef<HTMLButtonElement>(null);
  const submittedFocus = useRef<{
    button: HTMLButtonElement;
    clear: boolean;
  } | null>(null);
  const suggestionFocus = useRef<"save" | "text" | null>(null);
  function rememberAction(button: HTMLButtonElement | null, clear: boolean) {
    submittedFocus.current =
      button && document.activeElement === button ? { button, clear } : null;
  }
  useLayoutEffect(() => {
    if (model.busy || !model.issue) return;
    const origin = submittedFocus.current;
    if (
      !origin ||
      !["uncertain", "refused", "changed", "unchanged"].includes(model.issue)
    )
      return;
    const active = document.activeElement;
    if (
      active &&
      active !== origin.button &&
      active !== document.body &&
      active !== dialog.current
    ) {
      submittedFocus.current = null;
      return;
    }
    const target =
      model.issue !== "uncertain" && origin.clear && clearAction.current
        ? clearAction.current
        : primary.current;
    if (!workspace.online || !target || target.disabled) return;
    submittedFocus.current = null;
    target.focus({ preventScroll: true });
  }, [model.busy, model.issue, workspace.online]);
  useLayoutEffect(() => {
    const target = suggestionFocus.current;
    suggestionFocus.current = null;
    if (target === "save") {
      const button = primary.current;
      if (button && !button.disabled) button.focus({ preventScroll: true });
      else
        dialog.current
          ?.querySelector<HTMLElement>(".modal-scroll")
          ?.focus({ preventScroll: true });
    } else if (target === "text") {
      const field = input.current;
      field?.focus({ preventScroll: true });
      field?.setSelectionRange(field.value.length, field.value.length);
    }
  });
  const locked = model.busy || Boolean(model.attempt);
  const canType = !locked && model.issue !== "disabled";
  const editable =
    canType && (model.current !== undefined || !workspace.online);
  const set = (change: Partial<Draft>) => {
    if (!editable) return;
    if (model.issue !== "load") model.edit();
    setEdits({ ...(model.current === undefined ? edits : draft), ...change });
  };
  const text = draft.text.trim(),
    emoji = draft.emoji || (text ? "speech_balloon" : "");
  const count = Array.from(draft.text).length,
    has = Boolean(emoji || text);

  const end =
    draft.when === "keep"
      ? (original?.expiresAt ?? undefined)
      : draft.when === "date_and_time"
        ? draft.exactAt
        : customStatusExpiry(draft.when, now, timeZone, language, draft.exact);
  const dirty =
    has &&
    (original?.emoji !== emoji ||
      original?.text !== text ||
      (draft.when !== "keep" &&
        (draft.when !== "" || original?.expiresAt !== null)));
  const invalidDate =
    draft.when === "date_and_time" && (end === undefined || end <= now);
  const valid =
    editable &&
    workspace.online &&
    model.current !== undefined &&
    dirty &&
    count <= 100 &&
    (draft.when === "" || (end !== undefined && end > now));
  const options: { value: Draft["when"]; label: string }[] =
    statusDurations.map((value) => ({ value, label: c.durations[value] }));
  if (original?.expiresAt) options.unshift({ value: "keep", label: c.keep });
  const hourCycle = useAccountHourCycle();
  const endLabel =
    end === undefined
      ? undefined
      : statusExpiryLabel(end, now, language, timeZone, hourCycle);
  const serverStatus = model.issue === "changed" ? model.current?.status : null;
  const serverExpiry = serverStatus?.expiresAt
    ? statusExpiryLabel(
        serverStatus.expiresAt,
        now,
        language,
        timeZone,
        hourCycle,
      )
    : c.brief[""];
  function save() {
    rememberAction(primary.current, model.attempt?.value === null);
    if (model.attempt) {
      void model.submit(model.attempt.value, true);
      return;
    }
    if (!valid) return;
    setPicker(undefined);
    const at = Date.now();
    const deadline =
      draft.when === "keep"
        ? (original?.expiresAt ?? undefined)
        : draft.when === "date_and_time"
          ? end
          : customStatusExpiry(draft.when, at, timeZone, language, draft.exact);
    if (draft.when !== "" && (deadline === undefined || deadline <= at)) return;
    const duration =
      draft.when === "keep"
        ? model.current?.duration || "date_and_time"
        : draft.when;
    setEdits(draft);
    void model.submit({
      emoji,
      text,
      duration,
      ...(deadline !== undefined && {
        expiresAt: new Date(deadline).toISOString(),
      }),
    });
  }
  function chosenDate(exact: string, at = Date.now()) {
    return {
      exact,
      exactAt: customStatusExpiry(
        "date_and_time",
        at,
        timeZone,
        language,
        exact,
      ),
    };
  }
  function futureExact(previous?: Draft) {
    const at = Date.now();
    // A local time can identify two instants when the clock moves back.
    if (previous?.exactAt !== undefined && previous.exactAt > at)
      return { exact: previous.exact, exactAt: previous.exactAt };
    return chosenDate(nextCustomStatusDate(at, timeZone), at);
  }
  const choose = (row: StatusSuggestion, keyboard: boolean) => {
    suggestionFocus.current = isMobile && !keyboard ? "save" : "text";
    set({
      emoji: row.emoji,
      text: row.text,
      when: row.duration,
      keptUntil: undefined,
      exact: "",
      exactAt: undefined,
      ...(row.duration === "date_and_time" && futureExact()),
    });
  };
  function group(title: string, rows: StatusSuggestion[]) {
    return (
      rows.length > 0 && (
        <section aria-label={title} className="own-status-group">
          <h3>{title}</h3>
          {rows.map((row) => (
            <button
              type="button"
              className="own-status-choice"
              key={row.text + row.emoji}
              aria-label={
                row.text
                  ? undefined
                  : [
                      c.emojiOnly,
                      statusEmojiName(row.emoji),
                      c.brief[row.duration],
                    ].join(", ")
              }
              disabled={!editable}
              onClick={(event) =>
                choose(
                  row,
                  event.detail === 0 ||
                    document.documentElement.hasAttribute(
                      "data-keyboard-navigation",
                    ),
                )
              }
            >
              <span aria-hidden="true">
                <StatusEmoji name={row.emoji} />
              </span>
              <span>{row.text || c.emojiOnly}</span>
              <small>{c.brief[row.duration]}</small>
            </button>
          ))}
        </section>
      )
    );
  }
  return (
    <WindowDialog
      ref={dialog}
      presentation="screen"
      className="directory-join-dialog create-channel-dialog own-profile-dialog own-status-editor modal-layout"
      aria-labelledby={id}
      onClickCapture={(event) => {
        if (event.target !== event.currentTarget)
          dismissOutsidePalette(event.target);
      }}
      onFocusCapture={(event) => {
        if (document.documentElement.hasAttribute("data-keyboard-navigation"))
          dismissOutsidePalette(event.target);
        if (
          submittedFocus.current &&
          document.activeElement !== submittedFocus.current.button
        )
          submittedFocus.current = null;
      }}
      onCancel={(event) => {
        event.preventDefault();
        back();
      }}
    >
      <OwnProfileHeading
        title={c.title}
        id={id}
        back={back}
        dismiss={close}
        backLabel={c.back}
        closeLabel={c.close}
      />
      <form
        className="modal-form"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <div
          tabIndex={-1}
          className="modal-scroll create-channel-fields own-profile-fields own-status-fields"
        >
          <label htmlFor={id + "-status"}>{c.field}</label>
          <div className="own-status-input">
            <button
              type="button"
              ref={emojiButton}
              aria-invalid={model.issue === "emoji" || undefined}
              aria-describedby={
                model.issue === "emoji" ? id + "-emoji-error" : undefined
              }
              aria-label={
                draft.emoji
                  ? c.selectedEmoji(statusEmojiName(draft.emoji))
                  : text
                    ? c.defaultEmoji
                    : c.emoji
              }
              aria-controls={id + "-palette"}
              aria-expanded={Boolean(picker && editable)}
              disabled={!editable}
              onClick={(event) =>
                setPicker(
                  picker
                    ? undefined
                    : {
                        button: event.currentTarget,
                        keyboard: event.detail === 0,
                      },
                )
              }
            >
              {emoji ? <StatusEmoji name={emoji} /> : <StatusFace />}
            </button>
            <input
              ref={input}
              id={id + "-status"}
              value={draft.text}
              readOnly={!canType}
              placeholder={c.placeholder}
              autoComplete="off"
              onChange={(event) => {
                const characters = Array.from(event.target.value);
                setClipped(characters.length > 100);
                const text = characters.slice(0, 100).join("");
                if (model.current === undefined && canType)
                  setEdits({ ...edits, text });
                else set({ text });
              }}
              aria-invalid={count > 100 || undefined}
              aria-describedby={count >= 80 ? id + "-count" : undefined}
            />
            {has && (
              <button
                type="button"
                aria-label={c.reset}
                disabled={!editable}
                onClick={() => {
                  set({
                    emoji: "",
                    text: "",
                    when: "today",
                    exact: "",
                    exactAt: undefined,
                    keptUntil: undefined,
                  });
                  input.current?.focus();
                }}
              >
                ×
              </button>
            )}
          </div>
          {model.issue === "emoji" && (
            <small
              className="create-channel-error"
              role="alert"
              id={id + "-emoji-error"}
            >
              {c.errors.emoji}
            </small>
          )}
          {count >= 80 && (
            <small id={id + "-count"}>
              <span aria-live="polite">
                {clipped ? c.limit : `${count} ${c.count}`}
              </span>
            </small>
          )}
          {has ? (
            <>
              <WindowSelect<Draft["when"]>
                label={c.when}
                value={draft.when}
                options={options}
                disabled={!editable}
                onChange={(when) =>
                  set({
                    when,
                    keptUntil:
                      when === "keep"
                        ? (original?.expiresAt ?? undefined)
                        : undefined,
                    ...(when === "date_and_time" && futureExact(draft)),
                  })
                }
              />
              {draft.when === "date_and_time" && (
                <label className="own-status-date">
                  {c.exact}
                  <input
                    type="datetime-local"
                    ref={(field) => {
                      if (field) setPlainDate(field.type === "text");
                    }}
                    aria-invalid={invalidDate || undefined}
                    aria-describedby={
                      [
                        plainDate && id + "-format",
                        invalidDate && id + "-date-error",
                      ]
                        .filter(Boolean)
                        .join(" ") || undefined
                    }
                    value={draft.exact}
                    disabled={!editable}
                    onChange={(event) => set(chosenDate(event.target.value))}
                  />
                </label>
              )}
              {draft.when === "date_and_time" && plainDate && (
                <small id={id + "-format"}>{c.dateFormat}</small>
              )}
              {endLabel && !invalidDate ? (
                <small>
                  {c.until}{" "}
                  {endLabel.charAt(0).toLocaleLowerCase(language) +
                    endLabel.slice(1)}
                </small>
              ) : (
                draft.when === "" && <small>{c.noDeadline}</small>
              )}
              {invalidDate && (
                <span
                  className="create-channel-error"
                  role="status"
                  id={id + "-date-error"}
                >
                  {c.badDate}
                </span>
              )}
            </>
          ) : (
            <>
              {group(c.recent, model.recent)}
              {model.recentFailed && (
                <p role="status">
                  {c.recentFailed}{" "}
                  <button type="button" onClick={model.retry}>
                    {c.retry}
                  </button>
                </p>
              )}
              {group(
                c.suggested,
                presets
                  .map(([face, duration], i) => ({
                    emoji: face,
                    duration,
                    text: c.presets[i],
                  }))
                  .filter(
                    (row) => !model.recent.some((r) => r.text === row.text),
                  ),
              )}
            </>
          )}
        </div>
        <footer className="own-profile-footer">
          <p role="status" className="create-channel-status">
            {!workspace.online
              ? c.offline
              : model.busy
                ? model.phase === "checking"
                  ? c.checking
                  : model.phase === "clearing"
                    ? c.clearing
                    : c.saving
                : expired
                  ? c.expired
                  : model.current === undefined && !model.issue
                    ? c.loading
                    : ""}
          </p>
          {model.issue && model.issue !== "emoji" && (
            <p role="alert" className="create-channel-error">
              {c.errors[model.issue]}{" "}
              {model.issue === "changed" &&
                (serverStatus
                  ? [
                      serverStatus.emoji && `:${serverStatus.emoji}:`,
                      serverStatus.text,
                      serverExpiry,
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : c.noStatus)}{" "}
              {model.issue === "load" && (
                <button type="button" onClick={model.retry}>
                  {c.retry}
                </button>
              )}
            </p>
          )}
          <div className="own-profile-actions">
            {original && !model.attempt && (
              <button
                type="button"
                ref={clearAction}
                className="form-action own-status-clear"
                disabled={
                  !editable || !workspace.online || model.current === undefined
                }
                onClick={() => {
                  setPicker(undefined);
                  rememberAction(clearAction.current, true);
                  setEdits(draft);
                  void model.submit(null);
                }}
              >
                {c.clear}
              </button>
            )}
            <button type="button" className="form-action" onClick={back}>
              {c.cancel}
            </button>
            <button
              type="submit"
              ref={primary}
              className="form-action"
              data-tone="primary"
              disabled={
                model.attempt ? model.busy || !workspace.online : !valid
              }
            >
              {model.attempt && !model.busy ? c.check : c.save}
            </button>
          </div>
        </footer>
      </form>
      <div
        className="own-status-palette-host"
        id={id + "-palette"}
        ref={paletteHost}
      >
        {picker && editable && (
          <ComposerEmojiPicker
            anchored
            title={c.emoji}
            account={workspace.connection}
            anchor={picker.button}
            keyboard={picker.keyboard}
            language={language}
            online={workspace.online}
            close={(choice) => {
              setPicker(undefined);
              if (choice) set({ emoji: choice.reference.name });
              picker.button.focus({ preventScroll: true });
              picker.button.scrollIntoView({
                block: "nearest",
                inline: "nearest",
              });
              return Boolean(choice);
            }}
          />
        )}
      </div>
    </WindowDialog>
  );
}
