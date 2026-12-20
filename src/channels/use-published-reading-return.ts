import { type RefObject, useEffectEvent, useLayoutEffect, useRef } from "react";
import type { MessageNavigation } from "../entry/use-message-navigation.tsx";
import type {
  PublishedLinkLanding,
  PublishedReadingOrigin,
} from "./published-reading-history.ts";
import { restoreReadingLink } from "./restore-reading-link.ts";

type Position = NonNullable<MessageNavigation["position"]>;

export function usePublishedReadingReturn({
  host,
  focusRequest,
  linkPlacement,
  readingReady,
  readingReturn,
  onRestore,
}: {
  host: RefObject<HTMLElement | null>;
  focusRequest?: Extract<Position["request"], { kind: "focus" }>;
  linkPlacement: Position["readingReturn"];
  readingReady: boolean;
  readingReturn: MessageNavigation["readingReturn"];
  onRestore: (collection: PublishedReadingOrigin["collection"]) => void;
}) {
  const landedReading = useRef<number | undefined>(undefined);
  const reportReadingLanding = useEffectEvent(
    (id: number, notice?: PublishedLinkLanding) =>
      readingReturn?.landed(id, notice),
  );
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      !focusRequest ||
      !readingReady ||
      landedReading.current === focusRequest.requestId
    )
      return;
    const id = focusRequest.requestId;
    return restoreReadingLink(host, linkPlacement.origin, (notice) => {
      landedReading.current = id;
      reportReadingLanding(id, notice);
    });
  }, [host, focusRequest, linkPlacement, readingReady]);
  const restoredReadingCollection = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (
      !linkPlacement ||
      !focusRequest ||
      restoredReadingCollection.current === focusRequest.requestId
    )
      return;
    restoredReadingCollection.current = focusRequest.requestId;
    onRestore(linkPlacement.origin.collection);
  });
  const lastReadingNotice = useRef(readingReturn?.notice);
  useLayoutEffect(() => {
    const notice = readingReturn?.notice;
    if (lastReadingNotice.current === notice) return;
    lastReadingNotice.current = notice;
    if (notice !== "offline" && notice !== "failed" && notice !== "unavailable")
      return;
    const root = host.current;
    (
      root?.querySelector<HTMLElement>(".published-reading-back") ??
      root?.querySelector<HTMLElement>(".published-reading-status")
    )?.focus({ preventScroll: true });
  }, [host, readingReturn?.notice]);
}
