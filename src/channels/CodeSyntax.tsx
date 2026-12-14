import { Fragment, memo, type ReactNode } from "react";
import { highlightCode } from "./code-languages.ts";
import { CardBodyText } from "./IntegrationCardDisclosure.tsx";
import type { CodeSource } from "./PublishedReaderWindow.tsx";

const colors = new Map([
  ["hljs-keyword", "keyword"],
  ["hljs-built_in", "keyword"],
  ["hljs-type", "keyword"],
  ["hljs-meta", "keyword"],
  ["hljs-selector-tag", "keyword"],
  ["hljs-name", "name"],
  ["hljs-title", "name"],
  ["hljs-attr", "name"],
  ["hljs-attribute", "name"],
  ["hljs-section", "name"],
  ["hljs-selector-class", "name"],
  ["hljs-string", "string"],
  ["hljs-regexp", "string"],
  ["hljs-addition", "string"],
  ["hljs-link", "string"],
  ["hljs-number", "value"],
  ["hljs-literal", "value"],
  ["hljs-symbol", "value"],
  ["hljs-deletion", "value"],
  ["hljs-comment", "comment"],
  ["hljs-quote", "comment"],
]);

export const CodeSyntax = memo(function CodeSyntax({
  text,
  language,
  clipText,
  limit = text.length,
}: CodeSource & { clipText?: boolean; limit?: number }) {
  const part = (value: string) =>
    clipText ? <CardBodyText>{value}</CardBodyText> : value;
  const nodes = language && highlightCode(language, text);
  if (!nodes) return part(text.slice(0, limit));

  // Tokenize the whole block so multiline tokens keep their color in the preview.
  const result: ReactNode[] = [];
  let offset = 0;
  function paint(
    children: NonNullable<ReturnType<typeof highlightCode>>,
    color?: string,
  ) {
    for (const node of children) {
      if (offset >= limit) break;
      if (node.type === "element") {
        const classes = node.properties.className;
        const role = Array.isArray(classes)
          ? colors.get(String(classes[0]))
          : undefined;
        paint(node.children, role ?? color);
      } else if (node.type === "text") {
        const value = part(node.value.slice(0, limit - offset));
        result.push(
          color ? (
            <span key={offset} className={"syntax-" + color}>
              {value}
            </span>
          ) : (
            <Fragment key={offset}>{value}</Fragment>
          ),
        );
        offset += node.value.length;
      }
    }
  }
  paint(nodes);
  return result;
});
