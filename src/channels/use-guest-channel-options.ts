import { useMemo } from "react";
import type { useGuestInviteChannelCatalog } from "./use-guest-invite-channel-catalog.ts";
import type { WorkspaceRead } from "./workspace-data.ts";

export type GuestChannel = { id: string; displayName: string };
export type GuestChannelChoice = GuestChannel & {
  source: "joined" | "public";
  eligibleAt: number;
  fromSearch: boolean;
};
export type GuestChannelCheck =
  | { status: "checking" | "failed" }
  | { status: "lost"; blockedThrough: number };

export type GuestInvite = {
  allowed: boolean;
  channels: readonly (GuestChannel & { name: string })[];
  currentChannel: string | null;
  publicSearchAllowed?: boolean;
  status: WorkspaceRead<unknown>["status"];
  retry: () => void;
};

export function useGuestChannelOptions(
  guest: GuestInvite | undefined,
  catalog: ReturnType<typeof useGuestInviteChannelCatalog>,
  pickedGuestChannels: ReadonlyMap<string, GuestChannelChoice>,
  guestChannelChecks: ReadonlyMap<string, GuestChannelCheck>,
) {
  const channels = guest?.channels;
  const publicSearchAllowed = guest?.publicSearchAllowed;
  const policies = catalog.policies.state.value;
  const searchItems =
    publicSearchAllowed && catalog.search?.query === catalog.query.trim()
      ? catalog.search.items
      : undefined;
  return useMemo(() => {
    const joinedPolicies = policies?.byId;
    const joinedPolicyStartedAt = policies?.startedAt ?? 0;
    const joinedPolicyObservedAt = policies?.observedAt ?? 0;
    const searchMatches = searchItems
      ? searchItems.filter(
          ({ id: channelId, membershipGoverned, searchRevision }) => {
            const check = guestChannelChecks.get(channelId);
            return (
              !membershipGoverned &&
              (check?.status !== "lost" ||
                searchRevision > check.blockedThrough)
            );
          },
        )
      : [];
    const searchMatchRevisions = new Map(
      searchMatches.map(({ id, searchRevision }) => [id, searchRevision]),
    );
    function channelEligibility(channelId: string) {
      const joinedAt =
        joinedPolicies?.get(channelId) === false ? joinedPolicyStartedAt : 0;
      const picked = pickedGuestChannels.get(channelId);
      const searchAt = publicSearchAllowed
        ? Math.max(
            searchMatchRevisions.get(channelId) ?? 0,
            picked?.fromSearch &&
              guestChannelChecks.get(channelId)?.status !== "lost"
              ? picked.eligibleAt
              : 0,
          )
        : 0;
      return {
        eligibleAt: Math.max(joinedAt, searchAt),
        fromSearch: searchAt > joinedAt,
      };
    }
    const joinedGuestChannels =
      channels?.filter(({ id: channelId }) => {
        if (!joinedPolicies?.has(channelId)) return false;
        const check = guestChannelChecks.get(channelId);
        const blockedThrough = Math.max(
          check?.status === "lost" ? check.blockedThrough : 0,
          joinedPolicies.get(channelId) === true ? joinedPolicyObservedAt : 0,
        );
        return channelEligibility(channelId).eligibleAt > blockedThrough;
      }) ?? [];
    const joinedGuestChannelIds = new Set(
      joinedGuestChannels.map(({ id }) => id),
    );
    const guestChannels = [...pickedGuestChannels.values()].filter(
      (channel) =>
        guestChannelChecks.get(channel.id)?.status !== "lost" &&
        (joinedPolicies?.has(channel.id) || channel.source === "joined"
          ? joinedGuestChannelIds.has(channel.id)
          : publicSearchAllowed === true),
    );
    const selectedGuestChannelIds = new Set(guestChannels.map(({ id }) => id));
    const publicGuestChannels = guestChannels.filter(
      ({ id: channelId, source }) =>
        source === "public" && !joinedPolicies?.has(channelId),
    );
    const publicMatches = searchMatches.filter(
      ({ id: channelId }) => !joinedPolicies?.has(channelId),
    );
    const publicChannelOptions = [
      ...publicGuestChannels,
      ...publicMatches.filter(({ id }) => !selectedGuestChannelIds.has(id)),
    ];
    return {
      channelEligibility,
      joinedGuestChannels,
      guestChannels,
      selectedGuestChannelIds,
      publicGuestChannels,
      publicMatches,
      publicChannelOptions,
    };
  }, [
    channels,
    publicSearchAllowed,
    policies,
    searchItems,
    pickedGuestChannels,
    guestChannelChecks,
  ]);
}
