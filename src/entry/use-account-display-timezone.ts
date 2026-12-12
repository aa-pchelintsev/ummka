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
  deviceZone: string;
  refresh: (signal: AbortSignal) => Promise<AccountTimezone>;
  readFailed: boolean;
  retryRead: () => void;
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
  const [failedOwner, setFailedOwner] = useState<Connection | null>(null);
  const load = useRef<(() => void) | null>(null);
  const retryRead = useCallback(() => load.current?.(), []);
  const refresh = useCallback(
    async (signal: AbortSignal, synchronize = false) => {
      if (!connection)
        throw new TypeError("Account timezone connection is closed.");
      const request = ++order.current;
      const value = await connection.refreshAccountDisplayTimezone(
        signal,
        synchronize,
      );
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
    const owner = connection;
    function read() {
      setDeviceZone(deviceTimezone());
      if (!online) return;
      active?.abort();
      active = new AbortController();
      setFailedOwner(null);
      const { signal } = active;
      void refresh(signal, true).catch((error: unknown) => {
        if (signal.aborted) return;
        setFailedOwner(owner);
        const issue = directoryProblem(error);
        if (issue === "session" || issue === "unauthorized")
          sessionIssue(issue);
      });
    }
    load.current = read;
    read();
    window.addEventListener("focus", read);
    function becameVisible() {
      if (document.visibilityState === "visible") read();
    }
    document.addEventListener("visibilitychange", becameVisible);
    return () => {
      load.current = null;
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
    deviceZone,
    readFailed: !value && failedOwner !== null && failedOwner === connection,
    retryRead,
  };
}
