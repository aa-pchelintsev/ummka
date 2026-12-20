import {
  ChannelsApi,
  type Configuration,
} from "../../vendor/mattermost/index.js";
import { accountCategoryEdits } from "./account-category-edits.ts";
import type { AccountRequest } from "./account-request.ts";
import { isMattermostId } from "./model-fields.ts";

export function accountSidebarCategories(
  config: Configuration,
  userId: string,
  whileOpen: AccountRequest,
) {
  const channels = new ChannelsApi(config);
  const teams = new Map<string, Promise<void>>();
  function run<T>(
    teamId: string,
    operation: (active: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ) {
    const start = () =>
      whileOpen(async (active) => {
        active.throwIfAborted();
        if (!isMattermostId(teamId) || !isMattermostId(userId))
          throw new TypeError("Invalid Mattermost account or team.");
        return operation(active);
      }, signal);
    const previous = teams.get(teamId);
    const pending = previous ? previous.then(start) : start();
    const release = () => {
      if (teams.get(teamId) === tail) teams.delete(teamId);
    };
    const tail = pending.then(release, release);
    teams.set(teamId, tail);
    return pending;
  }
  return {
    ...accountCategoryEdits(channels, userId, run),
    createCustomCategory(
      teamId: string,
      displayName: string,
      channelIds: readonly string[],
      signal?: AbortSignal,
    ) {
      const input = Array.isArray(channelIds) ? [...channelIds] : channelIds;
      return run(
        teamId,
        async (active) => {
          if (
            typeof displayName !== "string" ||
            !displayName.length ||
            !Array.isArray(input) ||
            !input.every(isMattermostId)
          )
            throw new TypeError("Invalid Mattermost custom category.");
          const requested = new Set(input);
          const response =
            await channels.createSidebarCategoryForTeamForUserRaw(
              {
                teamId,
                userId: "me",
                sidebarCategoryWithChannels: {
                  teamId,
                  userId,
                  displayName,
                  channelIds: [...requested],
                },
              },
              { signal: active },
            );
          const category = await response.value();
          if (
            response.raw.status !== 200 ||
            !isMattermostId(category?.id) ||
            category.type !== "custom" ||
            category.userId !== userId ||
            category.teamId !== teamId ||
            category.displayName !== displayName ||
            !Array.isArray(category.channelIds) ||
            !category.channelIds.every((id) => requested.has(id)) ||
            new Set(category.channelIds).size !== category.channelIds.length
          )
            throw new TypeError(
              "Mattermost did not confirm the custom category.",
            );
          return { id: category.id, channelIds: category.channelIds };
        },
        signal,
      );
    },
    removeCustomCategory(
      teamId: string,
      categoryId: string,
      signal?: AbortSignal,
    ) {
      return run(
        teamId,
        async (active) => {
          if (!isMattermostId(categoryId))
            throw new TypeError("Invalid Mattermost custom category.");
          const response =
            await channels.removeSidebarCategoryForTeamForUserRaw(
              { teamId, userId: "me", categoryId },
              { signal: active },
            );
          if (
            response.raw.status !== 200 ||
            (await response.value())?.status !== "OK"
          )
            throw new TypeError(
              "Mattermost did not confirm category deletion.",
            );
        },
        signal,
      );
    },
  };
}
