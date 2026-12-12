import {
  useCallback,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { ChannelEventTargetContext } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { loadingWorkingDrafts } from "./working-draft-list.ts";
import {
  hasDraftContent,
  type WorkingDraftFiles,
  type WorkingDraftRow,
  type WorkingDraftSelection,
} from "./working-draft-selection.ts";

export function useObserveWorkingDrafts(
  account: WorkspaceConnection,
  teamId: string,
  files: WorkingDraftFiles | null,
  {
    online,
    catalog,
    confirmedCatalog,
    departed,
    installation,
    recheckCatalog,
  }: {
    online: boolean;
    catalog: TeamSidebar | null;
    confirmedCatalog?: number;
    departed?: ReadonlySet<string>;
    installation?: boolean | null;
    recheckCatalog: () => void;
  },
) {
  const list = useContext(ChannelEventTargetContext)?.workingDrafts;
  const scope = useMemo(
    () => (files ? { account, teamId, files, recheckCatalog } : null),
    [account, teamId, files, recheckCatalog],
  );
  const current = useMemo(
    () => ({ online, catalog, confirmedCatalog, departed, installation }),
    [online, catalog, confirmedCatalog, departed, installation],
  );
  const availability = useEffectEvent(() => current);
  useLayoutEffect(() => {
    if (scope) return list?.open(scope, availability());
  }, [list, scope]);
  useLayoutEffect(() => {
    if (scope) list?.setAvailability(scope, current);
  }, [list, scope, current]);
}

const ignoreSubscription = () => () => {};

export function useWorkingDraftList(
  account: WorkspaceConnection,
  teamId: string,
) {
  const list = useContext(ChannelEventTargetContext)?.workingDrafts;
  const read = () => list?.getSnapshot(account, teamId) ?? loadingWorkingDrafts;
  const state = useSyncExternalStore(
    list?.subscribe ?? ignoreSubscription,
    read,
  );
  const reopen = useCallback(
    () => list?.reopen(account, teamId),
    [account, list, teamId],
  );
  const prepareSelection = useCallback(
    async (
      row: WorkingDraftRow,
      signal: AbortSignal,
    ): Promise<WorkingDraftSelection> =>
      list?.prepareSelection(account, teamId, row, signal) ?? {
        kind: "cancelled",
      },
    [account, list, teamId],
  );
  return { state, reopen, prepareSelection };
}

function useDraftComposer(id: string | null | undefined) {
  const [composer, setComposer] = useState({ id, started: false });
  if (composer.id !== id) setComposer({ id, started: false });

  function start(target: string) {
    if (composer.id !== target || composer.started) return;
    // A file picker may finish after we left this composer, even after a return.
    setComposer((current) =>
      current === composer ? { id, started: true } : current,
    );
  }
  return { hidden: composer.started ? id : undefined, start };
}

// Saving is independent of navigation. Only a new draft started in this
// window waits for its composer to close before joining the sidebar count.
export function useSidebarDrafts(
  rows: readonly WorkingDraftRow[] | undefined,
  channelId: string | null,
  rootId: string | undefined,
) {
  const { hidden: channel, start: startChannel } = useDraftComposer(channelId);
  const { hidden: thread, start: startThread } = useDraftComposer(rootId);

  function start(place: DraftLocation) {
    if (
      rows?.some(
        (row) =>
          row.channelId === place.channelId &&
          row.rootId === (place.rootId ?? null),
      )
    )
      return;
    if (place.rootId) startThread(place.rootId);
    else startChannel(place.channelId);
  }

  const count = useMemo(() => {
    if (!rows) return 0;
    if (!channel && !thread) return rows.length;
    let visible = rows.length;
    for (const row of rows) {
      if (row.origin !== "local") continue;
      if (row.rootId ? row.rootId !== thread : row.channelId !== channel)
        continue;
      const other = row.serverAlternative;
      if (!other || !hasDraftContent(other.message, other.fileCount)) visible--;
    }
    return visible;
  }, [rows, channel, thread]);
  return { count, start };
}
