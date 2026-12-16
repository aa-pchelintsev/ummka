import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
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
const initial: Activity = {
  compactTab: "mentions",
  hasNew: false,
  seenThrough: null,
};

export function useReactionActivity(
  account: Account,
  teamId: string,
  shown: ReceivedPost[] | undefined,
) {
  const [saved, setSaved] = useState(initial);
  const [ready, setReady] = useState(false);
  const order = useRef(0);
  const observe = useCallback((response: Promise<Activity>) => {
    const revision = ++order.current;
    void response.then(
      (value) => {
        if (revision === order.current) {
          if (value) setSaved(value);
          setReady(true);
        }
      },
      () => {
        if (revision === order.current) setReady(true);
      },
    );
  }, []);
  useLayoutEffect(() => {
    setSaved(initial);
    setReady(!account.readReactionActivity);
    const read = () => observe(account.readReactionActivity(teamId));
    if (!account.readReactionActivity) return;
    read();
    const stop = account.subscribeToReactionActivity(read);
    return () => {
      ++order.current;
      stop();
    };
  }, [account, teamId, observe]);

  const presented = useRef(0);
  const visible = shown !== undefined;
  useEffect(() => {
    if (!shown?.length) return;
    function record() {
      if (document.visibilityState === "hidden" || !document.hasFocus()) return;
      for (const item of shown ?? [])
        presented.current = Math.max(presented.current, item.receivedAt);
    }
    record();
    window.addEventListener("focus", record);
    document.addEventListener("visibilitychange", record);
    return () => {
      window.removeEventListener("focus", record);
      document.removeEventListener("visibilitychange", record);
    };
  }, [shown]);
  useLayoutEffect(() => {
    if (!visible) return;
    return () => {
      const through = presented.current;
      presented.current = 0;
      if (
        through &&
        document.visibilityState !== "hidden" &&
        document.hasFocus()
      )
        observe(account.markReactionActivitySeen(teamId, through));
    };
  }, [visible, account, teamId, observe]);
  function select(tab: ActivityTab) {
    setSaved((previous) => ({ ...previous, compactTab: tab }));
    observe(account.setCompactActivityTab(teamId, tab));
  }
  return { ...saved, select, ready };
}
