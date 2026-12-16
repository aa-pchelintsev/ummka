import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { hasOpenScreenDialog, watchDialogs } from "../controls/open-dialog.ts";
import type { openAccountRestConnection } from "../mattermost/native-rest.ts";
import type { ReceivedPost } from "./reaction-list.ts";

type Account = Pick<
  Awaited<ReturnType<typeof openAccountRestConnection>>,
  | "readReactionActivity"
  | "subscribeToReactionActivity"
  | "markReactionActivitySeen"
  | "setCompactActivityTab"
>;
type Activity = Awaited<ReturnType<Account["readReactionActivity"]>>;
export type ActivityTab = Activity["compactTab"];
const ignoreDialogs = () => () => {};
const initial: Activity = {
  membership: "",
  compactTab: "mentions",
  hasNew: false,
  seenThrough: null,
};

// Native commands can reach SQLite out of order. Keep the queue across
// workspace remounts, scoped to this connection and team.
const tabWrites = new WeakMap<Account, Map<string, Promise<void>>>();
function afterTabWrites(
  account: Account,
  teamId: string,
  operation: () => Promise<Activity>,
) {
  const prior = tabWrites.get(account)?.get(teamId);
  return prior ? prior.then(operation) : operation();
}

function writeTab(
  account: Account,
  teamId: string,
  tab: ActivityTab,
  membership: string,
) {
  const writes = tabWrites.get(account) ?? new Map<string, Promise<void>>();
  tabWrites.set(account, writes);
  const result = afterTabWrites(account, teamId, () =>
    account.setCompactActivityTab(teamId, tab, membership),
  );
  const settled = result.then(release, release);
  function release() {
    if (writes.get(teamId) === settled) writes.delete(teamId);
  }
  writes.set(teamId, settled);
  return result;
}

export function useReactionActivity(
  account: Account,
  teamId: string,
  shown: ReceivedPost[] | undefined,
  covered = false,
) {
  const [saved, setSaved] = useState(initial);
  const [ready, setReady] = useState(false);
  const order = useRef(0);
  const pendingTab = useRef<ActivityTab | undefined>(undefined);
  const observe = useCallback((response: Promise<Activity>) => {
    const revision = ++order.current;
    return response.then(
      (value) => {
        if (revision === order.current) {
          if (value)
            setSaved((previous) =>
              previous.membership === value.membership &&
              previous.compactTab === value.compactTab &&
              previous.seenThrough === value.seenThrough &&
              previous.hasNew === value.hasNew
                ? previous
                : value,
            );
          setReady(true);
        }
      },
      () => {
        if (revision === order.current) setReady(true);
      },
    );
  }, []);
  useLayoutEffect(() => {
    pendingTab.current = undefined;
    setSaved(initial);
    setReady(!account.readReactionActivity);
    if (!account.readReactionActivity) return;
    let reading = false,
      changed = false,
      closed = false;
    async function read() {
      if (reading) {
        changed = true;
        return;
      }
      reading = true;
      do {
        changed = false;
        await observe(
          afterTabWrites(account, teamId, () =>
            account.readReactionActivity(teamId),
          ),
        );
      } while (!closed && changed);
      reading = false;
    }
    void read();
    const stop = account.subscribeToReactionActivity(() => void read());
    return () => {
      closed = true;
      ++order.current;
      stop();
    };
  }, [account, teamId, observe]);

  const presented = useRef<{ membership: string; through: number } | undefined>(
    undefined,
  );
  const visible = shown !== undefined;
  const dialogCoversList = useSyncExternalStore(
    visible ? watchDialogs : ignoreDialogs,
    hasOpenScreenDialog,
  );
  useEffect(() => {
    if (covered || dialogCoversList || !shown?.length) return;
    function record() {
      if (document.visibilityState === "hidden" || !document.hasFocus()) return;
      for (const item of shown ?? []) {
        const previous = presented.current;
        if (
          previous?.membership !== item.membership ||
          previous.through < item.receivedAt
        )
          presented.current = {
            membership: item.membership,
            through: item.receivedAt,
          };
      }
    }
    record();
    window.addEventListener("focus", record);
    document.addEventListener("visibilitychange", record);
    return () => {
      window.removeEventListener("focus", record);
      document.removeEventListener("visibilitychange", record);
    };
  }, [shown, covered, dialogCoversList]);
  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      const snapshot = presented.current;
      presented.current = undefined;
      if (
        snapshot &&
        document.visibilityState !== "hidden" &&
        document.hasFocus()
      )
        observe(
          afterTabWrites(account, teamId, () =>
            account.markReactionActivitySeen(
              teamId,
              snapshot.through,
              snapshot.membership,
            ),
          ),
        );
    };
  }, [visible, account, teamId, observe]);
  useLayoutEffect(() => {
    const tab = pendingTab.current;
    if (!tab || !saved.membership) return;
    pendingTab.current = undefined;
    setSaved((previous) => ({ ...previous, compactTab: tab }));
    observe(writeTab(account, teamId, tab, saved.membership));
  }, [account, teamId, saved.membership, observe]);
  function select(tab: ActivityTab) {
    if (!saved.membership) {
      pendingTab.current = tab;
      return;
    }
    setSaved((previous) => ({ ...previous, compactTab: tab }));
    observe(writeTab(account, teamId, tab, saved.membership));
  }
  return { ...saved, select, ready };
}
