import katex from "katex";
import { createContext, useLayoutEffect, useRef } from "react";
import type { ServerPolicy } from "../mattermost/workspace-preferences.ts";
import { fencedMarkdown } from "./composer-markdown.ts";
import "katex/dist/katex.min.css";
import "./published-formula.css";

export const MarkdownMath = createContext<ServerPolicy["latex"]>(undefined);
export const formulaLabels = {
  en: {
    title: "Formula",
    open: "Open formula",
    action: "Copy formula",
    success: "Formula copied.",
    failure: "Could not copy formula.",
    blocked: "Copying formulas is restricted.",
    notice: "Copying formulas is disabled on this device.",
  },
  ru: {
    title: "Формула",
    open: "Открыть формулу",
    action: "Копировать формулу",
    success: "Формула скопирована.",
    failure: "Не удалось скопировать формулу.",
    blocked: "Копирование формул запрещено.",
    notice: "Копирование формул отключено на этом устройстве.",
  },
};

export function PublishedFormula({
  text,
  language,
  formulaSource,
}: {
  text: string;
  language?: string | null;
  formulaSource?: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const displayMode = !!language;
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    target.removeAttribute("title");
    try {
      katex.render(text, target, {
        displayMode,
        fleqn: displayMode,
        trust: false,
        throwOnError: true,
        errorColor: "var(--error)",
        maxExpand: 100,
        maxSize: 200,
      });
    } catch (error) {
      if (!(error instanceof katex.ParseError)) throw error;
      target.textContent = text;
      target.title = error.message;
    }
  }, [text, displayMode]);
  const source = language
    ? "\n\n" + fencedMarkdown(text, language, "post") + "\n\n"
    : "$" + text + "$";
  return (
    <span
      ref={element}
      className="post-formula"
      data-quote-source={source}
      data-formula={formulaSource ?? source}
    />
  );
}
