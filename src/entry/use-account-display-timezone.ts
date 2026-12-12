import { useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceConnection } from "../channels/use-workspace-read.ts";
import { directoryProblem } from "../mattermost/account-directory-error.ts";
import {
  type AccountTimezone,
  automaticTimezone,
} from "../mattermost/account-display-timezone.ts";
import { deviceTimezone } from "../mattermost/profile-timezone.ts";

type Connection = Pick<WorkspaceConnection, "refreshAccountDisplayTimezone">;

export type AccountDisplayTimezone = {
  value: AccountTimezone | null;
  refresh: (signal: AbortSignal) => Promise<AccountTimezone>;
};

export function useAccountDisplayTimezone(
  connection: Connection | null,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
): AccountDisplayTimezone {
  const [observed, setObserved] = useState<{
    connection: Connection;
    value: AccountTimezone;
    order: number;
  } | null>(null);
  const order = useRef(0);
  const [deviceZone, setDeviceZone] = useState(deviceTimezone);
  const refresh = useCallback(
    async (signal: AbortSignal) => {
      if (!connection)
        throw new TypeError("Account timezone connection is closed.");
      const request = ++order.current;
      const value = await connection.refreshAccountDisplayTimezone(signal);
      signal.throwIfAborted();
      setObserved((previous) =>
        previous && previous.order > request
          ? previous
          : { connection, value, order: request },
      );
      return value;
    },
    [connection],
  );
  useEffect(() => {
    if (!connection) return;
    let active: AbortController | undefined;
    function read() {
      setDeviceZone(deviceTimezone());
      if (!online) return;
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      void refresh(signal).catch((error: unknown) => {
        if (signal.aborted) return;
        const issue = directoryProblem(error);
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
      });
    }
    read();
    window.addEventListener("focus", read);
    function becameVisible() {
      if (document.visibilityState === "visible") read();
    }
    document.addEventListener("visibilitychange", becameVisible);
    return () => {
      active?.abort();
      window.removeEventListener("focus", read);
      document.removeEventListener("visibilitychange", becameVisible);
    };
  }, [connection, online, refresh, sessionIssue]);
  const value = observed?.connection === connection ? observed.value : null;
  return {
    value:
      value?.selection === automaticTimezone
        ? { ...value, timeZone: deviceZone }
        : value,
    refresh,
  };
}
