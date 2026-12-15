import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import {
  hasPrimaryShortcutModifier,
  usesCommandKey,
} from "../build-platform.ts";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { ResultStepFailure } from "../entry/use-result-browser.ts";
import { useCollectionRefreshVisibility } from "./CollectionReadNotice.tsx";
import { CollectionReturnButton } from "./CollectionReturnBar.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { PaneActionIcon } from "./PaneActionIcon.tsx";

const copy = {
  en: {
    previous: "Previous in list",
    next: "Next in list",
    end: "Finish browsing the list",
    position: (index: number, total: number) => `${index} of ${total}`,
    partial: "The rest of the list hasn’t loaded yet.",
    first: "This is the first result.",
    last: "This is the last result.",
    more: "The next results haven’t loaded yet.",
    searchPrevious: "Previous result",
    searchNext: "Next result",
    searchEnd: "Finish browsing results",
    opening: (number: number, total: string) =>
      `Opening ${number} of ${total}…`,
    failures: {
      unavailable: (n: number) => `Result ${n} is unavailable`,
      deleted: (n: number) => `Result ${n} was deleted`,
      unattached: (n: number) =>
        `File ${n} is no longer attached to its message`,
      failed: (n: number) => `Couldn’t open result ${n}`,
    },
  },
  ru: {
    previous: "Предыдущее в списке",
    next: "Следующее в списке",
    end: "Закончить просмотр списка",
    position: (index: number, total: number) => `${index} из ${total}`,
    partial: "Список загружен не до конца",
    first: "Это первый результат",
    last: "Это последний результат",
    more: "Дальше результаты ещё не загружены",
    searchPrevious: "Предыдущий результат",
    searchNext: "Следующий результат",
    searchEnd: "Закончить просмотр результатов",
    opening: (number: number, total: string) =>
      `Открываем ${number} из ${total}…`,
    failures: {
      unavailable: (n: number) => `Результат ${n} недоступен`,
      deleted: (n: number) => `Результат ${n} удалён`,
      unattached: (n: number) => `Файл ${n} больше не в сообщении`,
      failed: (n: number) => `Не удалось открыть результат ${n}`,
    },
  },
};

export function CollectionResultSteps({
  name,
  icon,
  backLabel,
  language,
  steps,
  sourceTeam,
  remind,
  blocked,
  search,
  back,
  end,
  children,
}: {
  name: string;
  icon: ReactNode;
  backLabel: string;
  language: EntryLanguage;
  blocked: boolean;
  search?: {
    query: string;
    tab: string;
    backName: string;
    team?: string;
    attempt?: {
      direction: -1 | 1;
      number: number;
      failure?: ResultStepFailure;
    } | null;
  };
  back: (control: HTMLButtonElement) => void;
  end: (control: HTMLButtonElement) => void;
  children?: ReactNode;
} & (
  | {
      steps: {
        index: number;
        count: number;
        partial: boolean;
        rowId?: string;
        pending?: boolean;
        open: (delta: -1 | 1, control: HTMLElement, button: boolean) => void;
      };
      sourceTeam?: never;
      remind?: never;
    }
  | { steps?: never; sourceTeam: string; remind: () => void }
)) {
  const text = copy[language];
  const saved = collectionCopy[language];
  const [notice, setNotice] = useState<{ text: string; sequence: number }>();
  const controls = useRef<HTMLFieldSetElement>(null);
  const focusedStep = useRef<{
    rowId: string;
    control: HTMLButtonElement;
  }>(null);
  const rowId = steps?.rowId;
  const attempt = search?.attempt;
  const waiting = useCollectionRefreshVisibility(
    Boolean(attempt && !attempt.failure && steps?.pending),
  );
  useLayoutEffect(() => {
    const previous = focusedStep.current;
    if (!previous || !rowId || rowId === previous.rowId) return;
    focusedStep.current = null;
    const active = document.activeElement;
    if (
      (!previous.control.disabled && previous.control.isConnected) ||
      (active !== previous.control && active !== document.body)
    )
      return;
    controls.current
      ?.querySelector<HTMLButtonElement>(
        'button[data-result-action]:enabled:not([data-result-action="end"])',
      )
      ?.focus({ preventScroll: true });
  }, [rowId]);
  function move(delta: -1 | 1, control: HTMLElement, button = false) {
    if (!steps || steps.pending || blocked) return;
    const next = steps.index + delta;
    if (next >= 0 && next < steps.count) {
      setNotice(undefined);
      if (!search && rowId && button && control instanceof HTMLButtonElement)
        focusedStep.current = { rowId, control };
      steps.open(delta, control, button);
    } else if (rowId) {
      setNotice((previous) => ({
        text: next < 0 ? text.first : steps.partial ? text.more : text.last,
        sequence: (previous?.sequence ?? 0) + 1,
      }));
    }
  }
  const onStepKey = useEffectEvent((event: KeyboardEvent) => {
    if (
      blocked ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.code !== "KeyG" ||
      !hasPrimaryShortcutModifier(event) ||
      document.querySelector("dialog[open]")
    )
      return;
    event.preventDefault();
    if (!steps) {
      remind();
      return;
    }
    move(
      event.shiftKey ? -1 : 1,
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : document.body,
    );
  });
  useEffect(() => {
    const handle = (event: KeyboardEvent) => onStepKey(event);
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, []);
  const shortcut = usesCommandKey ? "Meta+G" : "Control+G";
  const explanation = useId();
  const prev = search ? text.searchPrevious : text.previous;
  const next = search ? text.searchNext : text.next;
  const finish = search ? text.searchEnd : text.end;
  const partialHint = steps?.partial ? text.partial : undefined;
  const previousReason = search && steps?.index === 0 ? text.first : undefined;
  const nextReason =
    search && steps && steps.index === steps.count - 1
      ? steps.partial
        ? text.more
        : text.last
      : undefined;
  const total = steps && `${steps.count}${steps.partial ? "+" : ""}`;
  const failed =
    attempt?.failure && text.failures[attempt.failure](attempt.number);
  const progress =
    waiting && attempt && total
      ? text.opening(attempt.number, total)
      : undefined;
  return (
    <fieldset
      className={
        search
          ? "collection-result-steps result-traversal result-traversal-search"
          : rowId
            ? "collection-result-steps result-traversal"
            : "collection-result-steps"
      }
      ref={controls}
      aria-label={name}
      aria-busy={(search && steps?.pending) || undefined}
      data-cross-team={Boolean(sourceTeam) || undefined}
    >
      {partialHint && (
        <span hidden id={`${explanation}-partial`}>
          {partialHint}
        </span>
      )}
      {previousReason && (
        <span hidden id={`${explanation}-prev`}>
          {previousReason}
        </span>
      )}
      {nextReason && (
        <span hidden id={`${explanation}-next`}>
          {nextReason}
        </span>
      )}
      <span className="collection-step-source" aria-hidden="true">
        {icon}
        <span>{search?.query ?? name}</span>
      </span>
      {steps ? (
        <>
          <span className="collection-step-position">
            {search && (
              <span className="collection-step-tab">· {search.tab} </span>
            )}
            <span
              className="collection-step-count"
              role="status"
              data-failed={failed ? true : undefined}
              data-waiting={progress ? true : undefined}
              aria-describedby={
                partialHint ? `${explanation}-partial` : undefined
              }
              data-tooltip={partialHint}
              aria-label={
                search?.team && !failed && !progress && !notice
                  ? `${text.position(steps.index + 1, steps.count)}${steps.partial ? "+" : ""}, ${saved.sourceTeam(search.team)}`
                  : undefined
              }
            >
              {failed ??
                progress ??
                (search ? notice?.text : undefined) ??
                `${text.position(steps.index + 1, steps.count)}${steps.partial ? "+" : ""}`}
            </span>
          </span>
          <button
            type="button"
            className="channels-icon-action"
            data-result-action="-1"
            aria-label={prev}
            aria-describedby={
              previousReason ? `${explanation}-prev` : undefined
            }
            data-tooltip={previousReason ?? prev}
            aria-keyshortcuts={`Shift+${shortcut}`}
            disabled={!search && (blocked || steps.index === 0)}
            aria-disabled={
              steps.pending ||
              Boolean(search && (blocked || steps.index === 0)) ||
              undefined
            }
            aria-busy={
              (steps.pending && attempt?.direction === -1) || undefined
            }
            onClick={(event) => move(-1, event.currentTarget, true)}
          >
            <StepIcon path="m14 5-7 7 7 7" />
          </button>
          <button
            type="button"
            className="channels-icon-action"
            data-result-action="1"
            aria-label={next}
            aria-describedby={nextReason ? `${explanation}-next` : undefined}
            data-tooltip={nextReason ?? next}
            aria-keyshortcuts={shortcut}
            disabled={!search && (blocked || steps.index === steps.count - 1)}
            aria-disabled={
              steps.pending ||
              Boolean(search && (blocked || steps.index === steps.count - 1)) ||
              undefined
            }
            aria-busy={(steps.pending && attempt?.direction === 1) || undefined}
            onClick={(event) => move(1, event.currentTarget, true)}
          >
            <StepIcon path="m10 5 7 7-7 7" />
          </button>
        </>
      ) : (
        <span className="collection-step-count">
          {saved.sourceTeam(sourceTeam)}
        </span>
      )}
      <CollectionReturnButton
        aria-label={
          search?.backName ?? (sourceTeam && saved.savedBackIn(sourceTeam))
        }
        disabled={Boolean(sourceTeam) && blocked}
        aria-disabled={(!search && steps?.pending) || undefined}
        onClick={(event) => {
          if (search || !steps?.pending) back(event.currentTarget);
        }}
      >
        {backLabel}
      </CollectionReturnButton>
      <button
        type="button"
        className="channels-icon-action"
        data-result-action="end"
        aria-label={finish}
        data-tooltip={finish}
        onClick={(event) => end(event.currentTarget)}
      >
        <PaneActionIcon name="close" />
      </button>
      {!search && notice && (
        <FeedbackNotice key={notice.sequence} role="status">
          {notice.text}
        </FeedbackNotice>
      )}
      {children}
    </fieldset>
  );
}

function StepIcon({ path }: { path: string }) {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
}
