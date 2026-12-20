import { useCallback, useLayoutEffect, useRef } from "react";

// For UI events only. An interrupted render must not change what a click does.
export function useCommittedCallback<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
) {
  const current = useRef(handler);
  useLayoutEffect(() => {
    current.current = handler;
  }, [handler]);
  return useCallback((...args: Args) => current.current(...args), []);
}
