import type { FormattingVerifications } from "../channels/composer-formatting-preferences.ts";
import { canonicalServerUrl } from "../mattermost/server-url.ts";
import {
  emptyTeamSettingsVerifications,
  type TeamSettingsVerifications,
} from "./team-settings-verifications.ts";

export type AccountVerifications = {
  teams: TeamSettingsVerifications;
  formatting: FormattingVerifications;
};

export function createAccountVerifications() {
  const accounts = new Map<
    string,
    { userId: string; verifications: AccountVerifications }
  >();
  return {
    bind(serverUrl: string, userId: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current?.userId === userId) return current.verifications;
      const verifications: AccountVerifications = {
        teams: emptyTeamSettingsVerifications(),
        formatting: new Map(),
      };
      accounts.set(key, { userId, verifications });
      return verifications;
    },
    retire(serverUrl: string, userId?: string) {
      const key = canonicalServerUrl(serverUrl);
      const current = accounts.get(key);
      if (current && (userId === undefined || current.userId === userId))
        accounts.delete(key);
    },
  };
}
