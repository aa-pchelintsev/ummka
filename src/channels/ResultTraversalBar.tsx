import type { ReactNode } from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type {
  ResultSource,
  useResultBrowser,
} from "../entry/use-result-browser.ts";
import { CollectionResultSteps } from "./CollectionResultSteps.tsx";
import {
  CollectionReturnBar,
  CollectionReturnButton,
} from "./CollectionReturnBar.tsx";
import { collectionCopy } from "./collection-copy.ts";
import { MentionMark, mentionCopy } from "./MentionsPane.tsx";
import { CollectionMark } from "./PostCollectionPane.tsx";
import { ReactionIcon } from "./PublishedPostReactions.tsx";
import { reactionCopy } from "./ReactionsPane.tsx";
import { SearchMark } from "./SearchMark.tsx";
import { searchCopy } from "./search-copy.ts";
import type { useCollectionNavigation } from "./use-collection-navigation.ts";

type Position = NonNullable<ReturnType<typeof useResultBrowser>["position"]>;
type Attempt = ReturnType<typeof useResultBrowser>["attempt"];

type LocalCollection = NonNullable<
  ReturnType<typeof useCollectionNavigation>["local"]
>;

export function resultBackLabel(
  language: EntryLanguage,
  kind: ResultSource["kind"] | LocalCollection["kind"] | undefined,
) {
  switch (kind) {
    case "search":
      return searchCopy[language].back;
    case "pins":
      return collectionCopy[language].pinsBack;
    case "reactions":
      return reactionCopy[language].back;
    case "mentions":
      return mentionCopy[language].back;
    default:
      return collectionCopy[language].savedBack;
  }
}

export function LocalCollectionBar({
  collection: { kind, steps },
  language,
  blocked,
  back,
  end,
  children,
}: {
  collection: LocalCollection;
  language: EntryLanguage;
  blocked: boolean;
  back: () => void;
  end: (control: HTMLButtonElement) => void;
  children?: ReactNode;
}) {
  const backLabel = resultBackLabel(language, kind);
  if (kind === "pins")
    return (
      <CollectionReturnBar>
        <CollectionReturnButton onClick={back}>
          {backLabel}
        </CollectionReturnButton>
      </CollectionReturnBar>
    );
  const heading =
    kind === "reactions"
      ? { name: reactionCopy[language].title, icon: <ReactionIcon /> }
      : kind === "mentions"
        ? { name: mentionCopy[language].title, icon: <MentionMark /> }
        : {
            name: collectionCopy[language].saved,
            icon: <CollectionMark kind="all" />,
          };
  return (
    <CollectionResultSteps
      {...heading}
      backLabel={backLabel}
      language={language}
      steps={steps}
      blocked={blocked}
      back={back}
      end={end}
    >
      {children}
    </CollectionResultSteps>
  );
}

export function ResultTraversalBar({
  source,
  position,
  language,
  team,
  attempt,
  blocked,
  open,
  back,
  end,
  children,
}: {
  source: ResultSource;
  position: Position;
  language: EntryLanguage;
  team: string;
  attempt: Attempt;
  blocked: boolean;
  open: (delta: -1 | 1, control: HTMLElement, fromButton: boolean) => void;
  back: (control: HTMLButtonElement) => void;
  end: (control: HTMLButtonElement) => void;
  children?: ReactNode;
}) {
  const collection = collectionCopy[language];
  const search = searchCopy[language];
  const searching = source.kind === "search";
  const pins = source.kind === "pins";
  const query = searching ? `«${source.query.terms}»` : "";
  const tab = searching && source.tab === "files" ? search.files : search.posts;
  const scope = searching && source.query.scope;
  const scopeName = scope ? scope.displayName || scope.name : search.all;
  const name = searching
    ? `${query}${source.tab === "files" ? ` · ${tab}` : ""}`
    : pins
      ? [language === "ru" ? "Закреплённые" : collection.pins, source.title]
          .filter(Boolean)
          .join(" · ")
      : collection.saved;
  return (
    <CollectionResultSteps
      name={name}
      icon={
        searching ? (
          <SearchMark />
        ) : (
          <CollectionMark kind={pins ? "pins" : "all"} />
        )
      }
      search={
        searching
          ? {
              query,
              tab,
              team,
              attempt,
              backName:
                language === "ru"
                  ? `${search.back} ${query}: ${tab.toLowerCase()}, ${scope ? scopeName : scopeName.toLowerCase()}`
                  : `${search.back} for ${query}: ${tab.toLowerCase()}, ${scope ? scopeName : scopeName.toLowerCase()}`,
            }
          : undefined
      }
      language={language}
      backLabel={resultBackLabel(language, source.kind)}
      steps={{
        rowId: position.rowId,
        index: position.number - 1,
        count: position.count,
        partial: position.partial,
        pending: position.pending,
        open,
      }}
      blocked={blocked}
      back={back}
      end={end}
    >
      {children}
    </CollectionResultSteps>
  );
}
