import type {
  ApiResponse,
  AutocompleteCommand,
  AutocompleteSuggestion,
  CommandsApi,
} from "../../vendor/mattermost/index.js";
import type { AccountRequest } from "./account-request.ts";
import { isMattermostId } from "./model-fields.ts";

type CommandSuggestionQuery = {
  teamId: string;
  channelId: string;
  rootId?: string;
  userInput: string;
};

function optionalText(value: unknown) {
  return value === undefined || typeof value === "string";
}

function validCommand(row: AutocompleteCommand) {
  return (
    !!row &&
    typeof row.trigger === "string" &&
    row.trigger.length > 0 &&
    (row.autoComplete === undefined || typeof row.autoComplete === "boolean") &&
    [
      row.id,
      row.displayName,
      row.autoCompleteHint,
      row.autoCompleteDesc,
      row.iconUrl,
      row.autocompleteIconData,
    ].every(optionalText)
  );
}

function validSuggestion(row: AutocompleteSuggestion) {
  return (
    !!row &&
    typeof row.complete === "string" &&
    row.complete.length > 0 &&
    typeof row.suggestion === "string" &&
    [row.hint, row.description, row.iconData].every(optionalText)
  );
}

async function readRows<T>(
  response: ApiResponse<T[]>,
  valid: (row: T) => boolean,
  signal: AbortSignal,
) {
  if (response.raw.status !== 200) {
    void response.raw.body?.cancel().catch(() => {});
    throw TypeError("Invalid Mattermost command autocomplete response.");
  }
  const rows = await response.value();
  signal.throwIfAborted();
  if (!Array.isArray(rows) || !rows.every(valid))
    throw TypeError("Invalid Mattermost command autocomplete rows.");
  return rows;
}

export function accountCommandSuggestions(
  commands: CommandsApi,
  whileOpen: AccountRequest,
) {
  return {
    readCommandCatalog(teamId: string, signal?: AbortSignal) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        if (!isMattermostId(teamId))
          throw TypeError("Invalid Mattermost command team ID.");
        const response = await commands.listAutocompleteCommandsRaw(
          { teamId },
          { signal: active },
        );
        return readRows(response, validCommand, active);
      }, signal);
    },
    readCommandSuggestions(
      { teamId, channelId, rootId, userInput }: CommandSuggestionQuery,
      signal?: AbortSignal,
    ) {
      return whileOpen(async (active) => {
        active.throwIfAborted();
        if (
          !isMattermostId(teamId) ||
          !isMattermostId(channelId) ||
          (rootId !== undefined && !isMattermostId(rootId)) ||
          typeof userInput !== "string" ||
          !userInput.length
        )
          throw TypeError("Invalid Mattermost command suggestion query.");
        const response = await commands.listCommandAutocompleteSuggestionsRaw(
          { teamId, channelId, rootId, userInput },
          { signal: active },
        );
        return readRows(response, validSuggestion, active);
      }, signal);
    },
  };
}
