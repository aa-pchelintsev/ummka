import { Fragment, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import { RenderPostEmoticons } from "./PublishedInlineEmoji.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";

function csvDelimiter(text: string) {
  const separators = [",", ";", "\t"];
  const records: number[][] = [];
  let counts = [0, 0, 0];
  let quoted = false;
  let start = 0;
  // Sample complete records so quoted line breaks and punctuation are data.
  for (let i = 0; i <= text.length && records.length < 8; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted) {
      if (c === "\n" || c === "\r" || i === text.length) {
        if (i > start) records.push(counts);
        counts = [0, 0, 0];
        start = i + 1;
      } else {
        const index = separators.indexOf(c);
        if (index >= 0) counts[index]++;
      }
    }
  }
  const header = records[0];
  if (!header) return ",";
  let best = 0;
  let bestScore = 0;
  for (const [index, count] of header.entries()) {
    if (!count) continue;
    const score = records.filter((row) => row[index] === count).length;
    if (score > bestScore || (score === bestScore && count > header[best])) {
      best = index;
      bestScore = score;
    }
  }
  return separators[best];
}

// Bound the number of DOM cells separately from the byte limit on the native reader.
export function csvRows(source: string): string[][] {
  const text = source.replace(/^\uFEFF/, "");
  const delimiter = csvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false,
    cells = 0;
  function cell() {
    if (++cells > 12000) throw new RangeError("CSV cell limit");
    row.push(field);
    field = "";
    closed = false;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === delimiter) cell();
    else if (c === "\r" || c === "\n") {
      cell();
      rows.push(row);
      row = [];
      if (c === "\r" && text[i + 1] === "\n") i++;
    } else if (c === '"' && !field && !closed) quoted = true;
    else if (closed || c === '"') throw new Error("Invalid CSV");
    else field += c;
  }
  if (quoted) throw new Error("Unclosed quotation");
  if (field || closed || row.length) {
    cell();
    rows.push(row);
  }
  return rows;
}

function Csv({ text, language }: { text: string; language: EntryLanguage }) {
  const rows = useMemo(() => {
    try {
      return csvRows(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!rows)
    return (
      <p role="status">
        {language === "ru"
          ? "Не удалось показать таблицу. Доступен исходник."
          : "Can’t display this table. The source is available."}
      </p>
    );
  return (
    <table>
      <tbody>
        {rows.map((row, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: Rows and columns have fixed positions in the original file.
          <tr key={i}>
            {row.map((cell, j) => {
              const Cell = i ? "td" : "th";
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: Positional columns have no independent identity.
                <Cell key={j} scope={i ? undefined : "col"}>
                  {cell}
                </Cell>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function MarkdownSource({ text }: { text: string }) {
  const tokens = useMemo(
    () =>
      text.split(
        /(^ {0,3}#{1,6}[^\n]*|^ {0,3}(?:[-*+] |\d+\. |> )|\*\*[^*\n]+\*\*|`[^`\n]*`)/gm,
      ),
    [text],
  );
  return (
    <pre>
      {tokens.map((part, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: Tokens are fixed spans in an immutable file.
        <Fragment key={index}>
          {index % 2 ? <span className="media-syntax">{part}</span> : part}
        </Fragment>
      ))}
    </pre>
  );
}

function MarkdownDocument({
  name,
  text,
  language,
}: {
  name: string;
  text: string;
  language: EntryLanguage;
}) {
  // Only a closed block on the first line is document metadata. A later rule is Markdown.
  const front =
    /^(?:\uFEFF)?---[ \t]*\r?\n(?:[\s\S]*?\n)?(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(
      text,
    );
  const yaml = front?.[0];
  return (
    <>
      {yaml && (
        <pre className="media-front-matter">
          <code>
            {Array.from(
              yaml.matchAll(
                /(?<comment>#[^\n]*)|(?<key>[\w.-]+)(?=:[ \t\r\n])|(?<literal>"(?:[^"\\\n]|\\.)*"|'(?:[^'\n]|'')*'|\b(?:true|false|null|\d+(?:\.\d+)?)\b)|[^\s\w"'#.-]+|[\w.-]+|\s+|./g,
              ),
              (match) => {
                const kind = Object.keys(match.groups ?? {}).find(
                  (key) => match.groups?.[key] !== undefined,
                );
                return kind ? (
                  <span className={`yaml-${kind}`} key={match.index}>
                    {match[0]}
                  </span>
                ) : (
                  match[0]
                );
              },
            )}
          </code>
        </pre>
      )}
      <RenderPostEmoticons value={false}>
        <PublishedPostBody
          documentName={name}
          documentSpacing
          message={text.slice(yaml?.length ?? 0)}
          locale={language}
          authorName=""
          inlineBlocks
        />
      </RenderPostEmoticons>
    </>
  );
}

export function MediaDocument({
  name,
  read,
  onPresent,
  signedDescriptor = false,
  postId,
  workspace,
  fileId,
  online,
  language,
  format,
  raw,
}: {
  name?: string;
  onPresent?: (error?: boolean) => void;
  signedDescriptor?: boolean;
  read: (
    postId: string | null,
    fileId: string,
    online: boolean,
    signal: AbortSignal,
    workspace?: number,
  ) => Promise<string>;
  postId: string | null;
  fileId: string;
  workspace?: number;
  online: boolean;
  language: EntryLanguage;
  format: "md" | "csv";
  raw: boolean;
}) {
  const obtain = workspace === undefined && online;
  const [result, setResult] = useState<
    { fileId: string; text: string } | { error: true }
  >();
  useLayoutEffect(() => {
    if (result) onPresent?.("error" in result);
  }, [result, onPresent]);
  const confirmed = Boolean(
    signedDescriptor && result && "text" in result && result.fileId === fileId,
  );
  useEffect(() => {
    // A Mattermost file ID identifies immutable bytes. The owner revalidates
    // the descriptor on reconnect and unmounts this reader on revoked access.
    if (confirmed) return;
    const needsSignedAccess =
      workspace === undefined && (signedDescriptor || postId === null);
    // A server descriptor can refer to a post absent from local history.
    // The open reader keeps its confirmed text until signed access is rechecked.
    if (needsSignedAccess && !obtain) {
      setResult((current) => current ?? { error: true });
      return;
    }
    const owner = new AbortController();
    setResult(undefined);
    void read(postId, fileId, obtain, owner.signal, workspace).then(
      (text) => {
        if (!owner.signal.aborted) setResult({ fileId, text });
      },
      () => {
        if (!owner.signal.aborted) setResult({ error: true });
      },
    );
    return () => owner.abort();
  }, [read, postId, fileId, obtain, workspace, signedDescriptor, confirmed]);
  return (
    <section
      key={String(raw)}
      className="media-doc-body"
      data-table={(format === "csv" && !raw) || undefined}
      aria-label={language === "ru" ? "Содержимое файла" : "File contents"}
      // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard readers need a scroll target even when a document contains no links.
      tabIndex={0}
    >
      <article className="media-paper">
        {!result ? (
          <p role="status">
            {language === "ru" ? "Загружаем файл…" : "Loading file…"}
          </p>
        ) : "error" in result ? (
          <p role="alert">
            {language === "ru"
              ? "Предпросмотр недоступен."
              : "Preview unavailable."}
          </p>
        ) : raw ? (
          format === "md" ? (
            <MarkdownSource text={result.text} />
          ) : (
            <pre>{result.text}</pre>
          )
        ) : format === "csv" ? (
          <Csv text={result.text} language={language} />
        ) : (
          <MarkdownDocument
            name={name ?? fileId}
            text={result.text}
            language={language}
          />
        )}
      </article>
    </section>
  );
}
