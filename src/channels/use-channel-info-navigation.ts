import { type RefObject, useRef, useState } from "react";

type Section = "pins" | "members" | "files" | "bookmarks";
export type ChannelInfoEntry = "overview" | Exclude<Section, "pins">;
export type ChannelInfoSource = "menu" | "memberCount";
type Panel = {
  id: string;
  opener: HTMLButtonElement;
  direct?: ChannelInfoSource;
  requestId?: number;
  stage: "overview" | Section;
  fileOrigin?: { postId: string; button: HTMLButtonElement };
  returnedFrom?: Section;
};

export function useChannelInfoNavigation(
  focusAfterClose: RefObject<HTMLButtonElement | null>,
) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const manageMembersBack = useRef<(() => void) | null>(null);

  // Only an explicit close restores focus. A new route owns its own focus.
  function close() {
    focusAfterClose.current = panel?.opener ?? null;
    setPanel(null);
  }

  function back() {
    if (!panel || panel.direct || panel.stage === "overview") return close();
    setPanel({
      ...panel,
      stage: "overview",
      fileOrigin: undefined,
      returnedFrom: panel.stage,
    });
  }

  return {
    panel,
    manageMembersBack,
    membersFromHeader:
      panel?.stage === "members" && panel.direct === "memberCount",
    returning:
      (panel?.stage === "overview" && Boolean(panel.returnedFrom)) ||
      (panel?.stage === "files" && Boolean(panel.fileOrigin)),
    open(
      id: string,
      opener: HTMLButtonElement,
      stage: ChannelInfoEntry,
      direct: ChannelInfoSource,
      requestId?: number,
    ) {
      setPanel({
        id,
        opener,
        stage,
        direct: stage === "overview" ? undefined : direct,
        requestId,
      });
    },
    show(stage: Section) {
      if (panel) setPanel({ ...panel, stage });
    },
    setFileOrigin(fileOrigin?: Panel["fileOrigin"]) {
      if (panel?.stage === "files") setPanel({ ...panel, fileOrigin });
    },
    onChannelChoice(id: string, returning: boolean) {
      setPanel(
        returning &&
          panel?.id === id &&
          (panel.stage === "pins" || panel.stage === "files")
          ? { ...panel, requestId: undefined }
          : null,
      );
    },
    discard() {
      setPanel(null);
    },
    close,
    back,
    leave() {
      if (panel?.stage === "members" && manageMembersBack.current)
        manageMembersBack.current();
      else back();
    },
  };
}
