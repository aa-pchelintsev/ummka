import { invoke } from "@tauri-apps/api/core";
import {
  type AutocompleteCommand,
  ResponseError,
} from "../../vendor/mattermost/index.js";
import type { accountCommandSuggestions } from "./account-command-suggestions.ts";
import type { AccountRequest } from "./account-request.ts";
import { refreshNavigation } from "./navigation-refresh.ts";

export function storedCommandCatalog(
  rid: number,
  readCatalog: ReturnType<
    typeof accountCommandSuggestions
  >["readCommandCatalog"],
  whileOpen: AccountRequest,
) {
  return {
    readStoredCommandCatalog(teamId: string) {
      return whileOpen(() =>
        invoke<AutocompleteCommand[] | null>("read_stored_command_catalog", {
          rid,
          teamId,
        }),
      );
    },
    refreshCommandCatalog(teamId: string, signal?: AbortSignal) {
      return whileOpen(
        (active) =>
          refreshNavigation(
            active,
            () =>
              invoke<number | null>("begin_command_catalog_load", {
                rid,
                teamId,
              }),
            async () => {
              try {
                return await readCatalog(teamId, active);
              } catch (error) {
                if (
                  !(error instanceof ResponseError) ||
                  error.response.status !== 403
                )
                  throw error;
                void error.response.body?.cancel().catch(() => {});
                return null;
              }
            },
            (load, rows) =>
              invoke<boolean>("publish_command_catalog", { rid, load, rows }),
            (load) =>
              invoke<void>("cancel_command_catalog_load", { rid, load }),
          ),
        signal,
      );
    },
  };
}
