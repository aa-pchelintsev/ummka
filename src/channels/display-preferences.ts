import { createContext, useContext } from "react";
import type { SidebarPreferences } from "../mattermost/workspace-preferences.ts";

export const DisplayPreferences = createContext<
  | (Partial<NonNullable<SidebarPreferences["display"]>> & {
      timeZone?: string;
    })
  | undefined
>(undefined);

export const HideGuestTags = createContext(false);

export function useAccountHourCycle() {
  const military = useContext(DisplayPreferences)?.useMilitaryTime;
  if (military === undefined) return undefined;
  return military ? "h23" : "h12";
}

export function useAccountTimeZone() {
  return useContext(DisplayPreferences)?.timeZone;
}
