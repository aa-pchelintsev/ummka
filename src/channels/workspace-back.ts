type Action = () => void;
type Button = { label: string; run: Action };

interface WorkspaceBack {
  settings?: Action | null;
  menu?: Action | null;
  search?: { dialog: boolean; back: Action | null } | null;
  drawer?: Action | null;
  edit?: Action | null;
  drafts?: Action | null;
  directory?: Action | null;
  info?: Action | null;
  files?: Button;
  pinsFromInfo?: Action | null;
  inboxThread?: Action | null;
  inboxList?: Action | null;
  reading?: Action | null;
  pending?: Button | null;
  draft?: Action | null;
  manualThread?: boolean;
  saved?: Button | null;
  results?: Button | null;
  collection?: Button | null;
  collectionList?: Action | null;
  thread?: Action | null;
  openDrawer?: Action | null;
}

function escapeTarget(view: WorkspaceBack) {
  if (view.settings) return view.settings;
  if (view.menu) return view.menu;
  // A visible search owns this step even if it has no action.
  if (view.search) return view.search.back;
  const panel =
    view.drawer ??
    view.edit ??
    view.drafts ??
    view.directory ??
    view.info ??
    view.files;
  if (panel) return panel;
  if (view.pinsFromInfo && !view.collection) return view.pinsFromInfo;
  if (view.inboxThread) return view.inboxThread;
  if (view.inboxList) return view.inboxList;
  // Escape can close a thread but never follows reading history.
  if (view.reading) return view.thread ?? null;
  if (view.pending) return view.pending;
  if (view.draft) return view.draft;
  if (view.manualThread) return view.thread ?? null;
  return (
    view.saved ??
    view.results ??
    view.collection ??
    view.collectionList ??
    view.thread ??
    null
  );
}

export function workspaceBack(view: WorkspaceBack) {
  const target = escapeTarget(view);
  const onEscape =
    typeof target === "function" ? target : (target?.run ?? null);
  const button = target && typeof target !== "function" ? target : undefined;
  // Android may return to reading over a results list, but not a search dialog.
  const reading =
    !view.settings &&
    !view.menu &&
    !view.search?.dialog &&
    !view.drawer &&
    !view.edit &&
    !view.files &&
    !view.info &&
    !view.pinsFromInfo
      ? view.reading
      : null;
  return {
    escape: onEscape,
    button,
    native: reading ?? onEscape ?? view.openDrawer ?? null,
  };
}
