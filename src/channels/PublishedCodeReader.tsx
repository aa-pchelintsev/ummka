import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { readClipboardAllowed } from "../device/clipboard-policy.ts";
import type { EntryLanguage } from "../entry/language.ts";
import { CodeSyntax } from "./CodeSyntax.tsx";
import { CopyMark } from "./CopyMark.tsx";
import { formulaLabels, PublishedFormula } from "./PublishedFormula.tsx";
import {
  type CodeSource,
  PublishedReaderDialog,
  PublishedReaderWindow,
  type ReaderClipboard,
  type ReaderOrigin,
  type ReaderWindow,
} from "./PublishedReaderWindow.tsx";
import { copyToClipboard } from "./post-action-scope.ts";
import "./published-code-reader.css";

const previewLimit = 4;
const copy = {
  en: {
    code: "Code",
    open: "Open code",
    full: "Full code",
    action: "Copy code",
    copied: "Copied",
    failed: "Not copied",
    success: "Code copied.",
    failure: "Could not copy code.",
    blocked: "Copying code is restricted.",
    clipboardNotice: "Copying code is disabled on this device.",
    lines: { one: "line", few: "lines", other: "lines" },
  },
  ru: {
    code: "Код",
    open: "Открыть код",
    full: "Код целиком",
    action: "Копировать код",
    copied: "Скопировано",
    failed: "Не скопировано",
    success: "Код скопирован.",
    failure: "Не удалось скопировать код.",
    blocked: "Копирование кода запрещено.",
    clipboardNotice: "Копирование кода запрещено на этом устройстве.",
    lines: { one: "строка", few: "строки", other: "строк" },
  },
};
const linkCopy = {
  en: {
    action: "Copy link",
    success: "Link copied",
    failure: "Couldn’t copy the link.",
  },
  ru: {
    action: "Скопировать ссылку",
    success: "Ссылка скопирована.",
    failure: "Не удалось скопировать ссылку.",
  },
};
const plurals = {
  en: new Intl.PluralRules("en"),
  ru: new Intl.PluralRules("ru"),
};

function lineCount(locale: EntryLanguage, n: number) {
  const category = plurals[locale].select(n);
  const forms = copy[locale].lines;
  return `${n} ${forms[category === "one" || category === "few" ? category : "other"]}`;
}

export function CodePreview({
  source,
  locale,
  origin,
}: {
  source: CodeSource;
  locale: EntryLanguage;
  origin: ReaderOrigin;
}) {
  const reader = useContext(PublishedReaderWindow);
  const { formula } = source;
  if (!reader) throw Error("Mobile code requires its workspace");
  const blockId = useId();
  const dismiss = useRef<() => void>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The reader belongs to the text and language snapshot opened from this block.
  useLayoutEffect(
    () => () => dismiss.current?.(),
    [source.text, source.language, formula],
  );
  const lines = source.text.split("\n");
  const preview = lines.slice(0, previewLimit);
  return (
    <button
      className="post-code-preview"
      data-preview-formula={formula || undefined}
      type="button"
      aria-label={
        formula
          ? formulaLabels[locale].open
          : `${copy[locale].open}: ${lineCount(locale, lines.length)}`
      }
      onClick={(event) => {
        dismiss.current = reader.open({
          kind: "code",
          source,
          blockId,
          locale,
          button: event.currentTarget,
          ...origin,
        });
      }}
    >
      {formula ? (
        <span className="post-formula-preview">
          <PublishedFormula {...source} />
        </span>
      ) : (
        <>
          <span className="post-code-preview-box">
            <code style={{ minBlockSize: `${preview.length}lh` }}>
              <CodeSyntax {...source} limit={preview.join("\n").length} />
            </code>
          </span>
          {lines.length > previewLimit && (
            <span className="post-code-remaining">
              +{lineCount(locale, lines.length - previewLimit)}
            </span>
          )}
        </>
      )}
    </button>
  );
}

type CopyStatus = "ready" | "writing" | "copied" | "failed" | "blocked";

export function CodeCopy({
  source,
  locale,
  permission,
  kind = "code",
}: {
  source: string;
  locale: EntryLanguage;
  permission?: ReaderClipboard;
  kind?: "code" | "link" | "formula";
}) {
  const words = copy[locale];
  const announcementCopy =
    kind === "link"
      ? linkCopy[locale]
      : kind === "formula"
        ? formulaLabels[locale]
        : words;
  const [result, setResult] = useState<{ status: CopyStatus; attempt: number }>(
    {
      status: "ready",
      attempt: 0,
    },
  );
  const { status } = result;
  const attempt = useRef(0);
  const writing = useRef(false);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (result.status === "ready" || result.status === "writing") return;
    const timer = setTimeout(
      () => setResult({ status: "ready", attempt: result.attempt }),
      result.status === "failed" ? 4000 : 2000,
    );
    return () => clearTimeout(timer);
  }, [result]);
  async function write() {
    const owner = container.current;
    const started = permission?.snapshot();
    if (!owner || writing.current || (started && !started.allowed)) return;
    const currentAttempt = ++attempt.current;
    writing.current = true;
    setResult({ status: "writing", attempt: currentAttempt });
    try {
      if (permission && started) {
        const checked = await readClipboardAllowed();
        if (!owner.isConnected) return;
        const current = permission.snapshot();
        // A re-grant cannot resume an action that predates an observed denial.
        if (
          !checked ||
          !current.allowed ||
          current.lastDenial > started.revision
        ) {
          setResult({ status: "blocked", attempt: currentAttempt });
          if (!checked) permission.restrictIfCurrent(started.revision);
          return;
        }
      }
      if (kind === "link") {
        if (!(await copyToClipboard(source, () => owner.isConnected))) return;
      } else {
        await navigator.clipboard.writeText(source);
      }
      if (owner.isConnected)
        setResult({ status: "copied", attempt: currentAttempt });
    } catch {
      if (owner.isConnected)
        setResult({ status: "failed", attempt: currentAttempt });
    } finally {
      writing.current = false;
    }
  }
  const label = status === "copied" || status === "failed" ? words[status] : "";
  const announcement =
    status === "copied"
      ? announcementCopy.success
      : status === "failed"
        ? announcementCopy.failure
        : status === "blocked" && permission?.allowed
          ? kind === "formula"
            ? formulaLabels[locale].blocked
            : words.blocked
          : "";
  return (
    <div className="post-code-copy" data-state={status} ref={container}>
      {(!permission || permission.allowed) && (
        <>
          {label && (
            <span className="post-code-copy-feedback" aria-hidden="true">
              {label}
            </span>
          )}
          <button
            className="post-code-copy-button"
            type="button"
            aria-label={announcementCopy.action}
            aria-disabled={status === "writing" || undefined}
            data-tooltip={announcementCopy.action}
            onKeyDown={guardButtonActivation}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => void write()}
          >
            <CopyMark status={status} />
          </button>
        </>
      )}
      <span className="post-code-copy-status" role="status">
        {announcement && <span key={result.attempt}>{announcement}</span>}
      </span>
    </div>
  );
}

function CodeScreen({
  reader,
  opening,
}: {
  reader: ReaderWindow;
  opening: Extract<NonNullable<ReaderWindow["opening"]>, { kind: "code" }>;
}) {
  const { locale, source } = opening;
  const formula = source.formula ? formulaLabels[locale] : undefined;
  const lines = source.text.split("\n").length;
  return (
    <PublishedReaderDialog
      reader={reader}
      opening={opening}
      title={formula?.title ?? copy[locale].code}
      className="post-code-reader"
      regionClass="post-code-reader-content"
      regionLabel={
        formula?.title ?? `${copy[locale].full}, ${lineCount(locale, lines)}`
      }
      clipboardNotice={formula?.notice ?? copy[locale].clipboardNotice}
      actions={(permission) => (
        <CodeCopy
          source={source.text}
          locale={locale}
          kind={formula ? "formula" : "code"}
          permission={permission}
        />
      )}
    >
      {formula ? (
        <PublishedFormula {...source} />
      ) : (
        <>
          <span className="post-code-line-numbers" aria-hidden="true">
            {Array.from({ length: lines }, (_, i) => i + 1).join("\n")}
          </span>
          <pre>
            <code>
              <CodeSyntax {...source} />
            </code>
          </pre>
        </>
      )}
    </PublishedReaderDialog>
  );
}

export function PublishedCodeReader({ reader }: { reader: ReaderWindow }) {
  const opening = reader.opening;
  return opening?.kind === "code" ? (
    <CodeScreen key={opening.blockId} reader={reader} opening={opening} />
  ) : null;
}
