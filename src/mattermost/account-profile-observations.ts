import type {
  ChannelEventNotice,
  MembershipAudienceChange,
} from "./account-channel-events.ts";
import type { ChannelProfile } from "./channel-profiles.ts";
import type {
  CustomUserStatus,
  CustomUserStatusObservation,
  StatusPerson,
} from "./custom-user-status.ts";
import { isMattermostTime } from "./model-fields.ts";
import type { OwnProfilePatch } from "./own-profile-fields.ts";

const accounts = new WeakMap<
  AbortSignal,
  ReturnType<typeof createWarmAuthorProfiles>
>();

export function directoryNotice(notice: ChannelEventNotice) {
  return (
    notice.kind === "profileChanged" ||
    notice.kind === "directoryAccessChanged" ||
    notice.kind === "directoryExpanded"
  );
}

export function mountedStatusIdsFor(lifetime: AbortSignal) {
  return accounts.get(lifetime)?.mountedStatusIds() ?? [];
}

export function accountProfilesFor(lifetime: AbortSignal) {
  let authors = accounts.get(lifetime);
  if (!authors) {
    authors = createWarmAuthorProfiles();
    accounts.set(lifetime, authors);
    if (lifetime.aborted) authors.close();
    else lifetime.addEventListener("abort", authors.close, { once: true });
  }
  return authors;
}

type OwnProfileEdit = {
  updateAt?: number;
  values: Record<keyof OwnProfilePatch, string | null>;
};
type OwnProfileEdits = Map<
  keyof OwnProfilePatch,
  { value: string; updateAt: number; order: number }
>;

export function beginOwnProfileEdit(lifetime: AbortSignal, id: string) {
  const account = accountProfilesFor(lifetime);
  const denial = account.deniedThrough(id);
  const read = account.begin([id]);
  return {
    confirm(edit: OwnProfileEdit) {
      try {
        return read.confirmEdit(id, denial, edit);
      } finally {
        read.stop();
      }
    },
    stop: read.stop,
  };
}
export type OwnProfileEditReceipt = ReturnType<typeof beginOwnProfileEdit>;

// Two 60-post channel pages and two retained 120-reply thread windows.
const retainedProfiles = 384;
type Source = "saved" | "server" | "exact";
export type ProfileVisibility = {
  grantedThrough: string;
  deniedThrough: string;
};

type ProfileObserver = {
  mentionsInvalidated?: (names: ReadonlySet<string>) => void;
  changed: (
    id: string,
    profile: ChannelProfile | null,
    restoredAfter?: bigint,
  ) => void;
  close: () => void;
};

type Entry = {
  profile: ChannelProfile;
  source: Source;
  cardOrder?: bigint;
  verifiedBy: WeakSet<object>;
  ownEdits?: OwnProfileEdits;
  grantedThrough: bigint;
  deniedThrough: bigint;
};
type Refusal = { profile: null; deniedThrough: bigint };

function withOwnEdits(profile: ChannelProfile, edits: OwnProfileEdits) {
  const edited = { ...profile };
  let latest = 0;
  for (const [field, { value, updateAt, order }] of edits) {
    edited[field] = value;
    if (order > latest) {
      latest = order;
      edited.updateAt = updateAt;
    }
  }
  return edited;
}

function mergeOwnEdits(
  previous: OwnProfileEdits | undefined,
  additions: OwnProfileEdits,
) {
  const merged = new Map(previous);
  for (const [field, edit] of additions) {
    if ((merged.get(field)?.order ?? 0) <= edit.order) merged.set(field, edit);
  }
  return merged;
}

function ownEditsAfter(edits: OwnProfileEdits | undefined, order: number) {
  if (!edits) return;
  const remaining = new Map(
    [...edits].filter(([, edit]) => edit.order > order),
  );
  return remaining.size ? remaining : undefined;
}

function wholeProfileOrder(profile: ChannelProfile | undefined) {
  return BigInt(profile?.nameObservation ?? "0");
}

function canReplaceWithSaved(
  prior: Entry | undefined,
  candidate: ChannelProfile | undefined,
  crossed: boolean | undefined,
) {
  if (!candidate || !prior) return !crossed;
  if (wholeProfileOrder(candidate) > prior.grantedThrough) return true;
  return (
    !crossed &&
    prior.source === "saved" &&
    prior.grantedThrough === 0n &&
    !(candidate.updateAt === null && prior.profile.updateAt !== null)
  );
}

function eligibleProfiles(ids: readonly string[] | null) {
  const entries = new Set(ids);
  if (ids !== null) return entries;
  // A username request learns its positive IDs on return. Earlier requests
  // must still lose to overlapping confirmed observations for those IDs.
  return {
    has: (id: string) => !entries.has(id),
    delete: (id: string) => entries.add(id),
  };
}

function statusRevision(person: StatusPerson | null | undefined) {
  return person?.customStatus?.updateAt ?? -1;
}

export function createWarmAuthorProfiles() {
  const rows = new Map<string, Entry | Refusal>();
  const statusChanges = new Map<string, CustomUserStatusObservation>();
  const statusViews = new Map<string, number>();
  // An ID without a profile retains an exact claim across an ID refusal.
  // A refused username has neither, and only a newer signed match may restore it.
  type Binding = {
    order: number;
    id?: string;
    profile?: ChannelProfile;
    claimFloor?: bigint;
    // Reads can advance without changing ownership or signed group eligibility.
    lookup?: { revision: bigint; id: string | null; ambiguous: boolean };
    ambiguous?: boolean;
    refused?: boolean;
    invalidated?: boolean;
    omission?: { order: number; ownership: bigint };
    retiredId?: string;
    // A matched chunk can still be waiting for its saved profile echo.
    matchedId?: string;
    verified?: boolean;
  };
  const mentionOwners = new Map<string, Binding>();
  let observingMentions = false;
  let interrupted = false;
  const visibleNames = new Map<object, ReadonlySet<string>>();
  function isMentionVisible(name: string) {
    return [...visibleNames.values()].some((names) => names.has(name));
  }
  function trimMentions() {
    if (mentionOwners.size <= retainedProfiles) return false;
    const views = [...visibleNames.values()];
    const dormant: string[] = [];
    // A denied username has no cached profile. Its signed decision lives
    // until a newer match or the end of this account session.
    for (const [name, binding] of mentionOwners) {
      if (!binding.refused && !views.some((names) => names.has(name)))
        dormant.push(name);
    }
    const excess = dormant.length - retainedProfiles;
    if (excess <= 0) return false;
    for (const name of dormant.slice(0, excess)) mentionOwners.delete(name);
    return true;
  }
  const active = new Map<object, ReadonlySet<string>>();
  const listeners = new Set<() => void>();
  const reads = new Set<{
    saved: Map<string, boolean>;
    server: ReturnType<typeof eligibleProfiles>;
    partial: ReturnType<typeof eligibleProfiles>;
    visible: ReturnType<typeof eligibleProfiles>;
    staleClaims: Map<string, number> | null;
    confirmedDuringRead: Map<string, bigint>;
    cardDuringRead: Map<string, bigint>;
    deniedThrough: Map<string, bigint>;
    ownEdits?: Map<string, OwnProfileEdits>;
    signedStatuses: Map<string, CustomUserStatusObservation | undefined>;
  }>();
  const peopleReads = new Set<Set<string>>();
  // A signed list result can resolve before its first row subscribes.
  const listedPeople = new Set<string>();
  const profileObservers = new Set<ProfileObserver>();
  let revision = 0;
  let observationOrder = 0;
  let closed = false;

  function awaitsStatus(id: string) {
    if (peopleReads.size) return true;
    for (const read of reads) if (read.server.has(id)) return true;
    return false;
  }

  function forgetUnusedStatus(id: string) {
    if (
      !rows.get(id)?.profile &&
      !statusViews.has(id) &&
      !listedPeople.has(id) &&
      !awaitsStatus(id)
    )
      statusChanges.delete(id);
  }

  function recordStatus(
    id: string,
    value: CustomUserStatusObservation,
    fromEvent: boolean,
  ) {
    const previous = statusChanges.get(id);
    const { updateAt, status } = value;
    if (
      updateAt <
      Math.max(previous?.updateAt ?? -1, statusRevision(rows.get(id)?.profile))
    )
      return false;
    if (
      previous?.updateAt === updateAt &&
      (!fromEvent ||
        (previous.status?.emoji === status?.emoji &&
          previous.status?.text === status?.text &&
          previous.status?.expiresAt === status?.expiresAt))
    )
      return false;
    statusChanges.set(id, value);
    return true;
  }

  function changed() {
    revision++;
    for (const listener of listeners) listener();
  }

  function trim() {
    if (rows.size <= retainedProfiles) return false;
    const views = [...active.values()];
    const dormant = [...rows.keys()].filter(
      (id) => !views.some((ids) => ids.has(id)),
    );
    const excess = dormant.length - retainedProfiles;
    if (excess <= 0) return false;
    for (const id of dormant.slice(0, excess)) {
      rows.delete(id);
      forgetUnusedStatus(id);
    }
    return true;
  }

  function applyOwnershipSnapshot(
    name: string,
    revision: bigint,
    id: string | null,
    ambiguous: boolean,
    committed = false,
  ) {
    const prior = mentionOwners.get(name);
    // A profile write can confirm an owner before a mention ever mounts.
    // Saved projections alone cannot establish that authority.
    if (
      (!prior && !committed && !isMentionVisible(name)) ||
      revision < (prior?.claimFloor ?? 0n) ||
      revision < (prior?.lookup?.revision ?? 0n)
    )
      return;
    const binding = prior ?? { order: 0 };
    const previous = binding.lookup;
    binding.lookup = { revision, id, ambiguous };
    if (!prior) mentionOwners.set(name, binding);
    return {
      binding,
      ownershipChanged: previous
        ? previous.id !== id || previous.ambiguous !== ambiguous
        : id === null,
    };
  }

  function conflictsWithSnapshot(
    binding: Binding | undefined,
    id: string,
    revision: bigint,
  ) {
    const lookup = binding?.lookup;
    return lookup && revision <= lookup.revision && lookup.id !== id;
  }

  function withholdName(
    binding: Binding,
    revision: bigint,
    ambiguous: boolean,
    deniedId?: string,
  ) {
    if (
      binding.claimFloor === revision &&
      !binding.profile &&
      binding.id === deniedId &&
      Boolean(binding.ambiguous) === ambiguous
    )
      return false;
    binding.claimFloor = revision;
    binding.id = deniedId;
    binding.profile = undefined;
    binding.ambiguous = ambiguous;
    return true;
  }
  function recordClaim(
    name: string,
    id: string,
    grant: bigint,
    source: "projection" | "saved" | "signed" = "projection",
  ) {
    const committed = source !== "projection";
    const binding = mentionOwners.get(name);
    if (binding?.invalidated && !committed) return false;
    const floor = binding?.claimFloor ?? 0n;
    if (!grant || grant < floor || conflictsWithSnapshot(binding, id, grant))
      return false;
    if (grant === floor) {
      // A projected profile can arrive before the native ownership receipt.
      if (!committed || !binding || binding.id || binding.refused) return false;
      binding.id = id;
      binding.verified = source === "signed";
      binding.ambiguous = false;
      return true;
    }
    if (binding?.id === id) {
      binding.claimFloor = grant;
      return false;
    }
    if (
      grant <= wholeProfileOrder(binding?.profile) ||
      (!binding && !isMentionVisible(name))
    )
      return false;
    mentionOwners.set(name, {
      lookup: binding?.lookup,
      order: binding?.order ?? 0,
      id: committed && !binding?.refused ? id : undefined,
      verified: source === "signed" && !binding?.refused,
      ambiguous: !committed && binding?.ambiguous,
      claimFloor: grant,
      refused: binding?.refused,
    });
    return true;
  }

  function reconcileOwner(
    name: string,
    id: string,
    revision: bigint,
    source: "saved" | "signed",
  ) {
    let changed = recordClaim(name, id, revision, source);
    const binding = mentionOwners.get(name);
    if (
      source === "signed" &&
      binding?.id === id &&
      binding.claimFloor === revision &&
      !binding.verified &&
      !binding.refused
    ) {
      binding.verified = true;
      changed = true;
    }
    const accepted = rows.get(id);
    // The profile body and its username receipt may arrive in either order.
    if (
      binding?.id !== id ||
      binding.claimFloor !== revision ||
      binding.refused ||
      !accepted?.profile ||
      accepted.profile.username !== name ||
      accepted.profile.deleteAt ||
      accepted.grantedThrough === 0n ||
      binding.profile === accepted.profile
    )
      return changed;
    binding.profile = accepted.profile;
    return true;
  }

  function observed(id: string) {
    const entry = rows.get(id);
    return entry?.profile &&
      (entry.grantedThrough > 0n || entry.source !== "saved")
      ? entry.profile
      : null;
  }

  function updateCard(
    id: string,
    entry: Entry,
    details: ChannelProfile["cardDetails"],
    order: bigint,
    deniedThrough = entry.deniedThrough,
  ) {
    const profile = { ...entry.profile };
    if (details) profile.cardDetails = details;
    else delete profile.cardDetails;
    rows.set(id, { ...entry, profile, cardOrder: order, deniedThrough });
    for (const binding of mentionOwners.values()) {
      if (binding.id === id && binding.profile) binding.profile = profile;
    }
    for (const observer of profileObservers) observer.changed(id, profile);
    changed();
  }

  function applyOwnEdit(
    id: string,
    { updateAt, values }: OwnProfileEdit,
    order: number,
  ) {
    const prior = rows.get(id);
    if (
      closed ||
      prior?.profile === null ||
      prior?.profile.deleteAt ||
      !isMattermostTime(updateAt, 1) ||
      Object.values(values).every((value) => value === null)
    )
      return;
    // A receipt confirms the edited fields, leaving pending visibility checks live.
    const newEdits: OwnProfileEdits = new Map();
    for (const field of Object.keys(values) as (keyof OwnProfilePatch)[]) {
      const value = values[field];
      if (value !== null) newEdits.set(field, { value, updateAt, order });
    }
    if (!prior?.profile || observed(id)?.updateAt == null) {
      // A PATCH cannot confirm a profile. Its fields can join an eligible signed read in flight.
      for (const pending of reads) {
        if (!pending.server.has(id) || pending.deniedThrough.get(id)) continue;
        pending.ownEdits ??= new Map();
        const buffered = pending.ownEdits;
        buffered.set(id, mergeOwnEdits(buffered.get(id), newEdits));
      }
      return;
    }
    const ownEdits = mergeOwnEdits(prior.ownEdits, newEdits);
    rows.set(id, {
      ...prior,
      ownEdits,
      profile: withOwnEdits(prior.profile, ownEdits),
    });
    changed();
  }
  function invalidateNames(names: Set<string>) {
    if (!names.size) return;
    // The socket only invalidates a name. Keep ownership fences until a
    // newer signed lookup identifies the owner, even across a late IPC reply.
    const order = ++observationOrder;
    for (const name of names) {
      const previous = mentionOwners.get(name);
      mentionOwners.set(name, {
        ...previous,
        order,
        retiredId:
          previous?.id ??
          previous?.matchedId ??
          previous?.lookup?.id ??
          previous?.retiredId,
        profile: undefined,
        id: undefined,
        invalidated: true,
        omission: undefined,
        matchedId: undefined,
      });
    }
    trimMentions();
    for (const observer of profileObservers)
      observer.mentionsInvalidated?.(names);
    changed();
  }

  return {
    isClosed: () => closed,
    knows: (id: string) => rows.has(id),
    isDenied: (id: string) => closed || rows.get(id)?.profile === null,
    deniedThrough: (id: string) => rows.get(id)?.deniedThrough ?? 0n,
    refused: (id: string) => rows.get(id)?.profile === null,
    pin(owner: object, ids: readonly string[]) {
      if (closed) return;
      if (ids.length) active.set(owner, new Set(ids));
      else active.delete(owner);
      if (trim()) changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeStatus(id: string, listener: () => void) {
      statusViews.set(id, (statusViews.get(id) ?? 0) + 1);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        const views = statusViews.get(id);
        if (views && views > 1) statusViews.set(id, views - 1);
        else {
          statusViews.delete(id);
          forgetUnusedStatus(id);
        }
      };
    },
    mountedStatusIds: () => statusViews.keys(),
    beginPeopleRead({
      recheckDenied = false,
    }: {
      recheckDenied?: boolean;
    } = {}) {
      const reader = new Set<string>();
      if (!closed) peopleReads.add(reader);
      return {
        confirm(people: Iterable<StatusPerson>) {
          if (!peopleReads.has(reader)) return [];
          const requiresGrant: string[] = [];
          let updated = false;
          for (const { id, customStatus } of people) {
            if (reader.has(id)) continue;
            if (rows.get(id)?.profile === null) {
              if (customStatus || recheckDenied) requiresGrant.push(id);
              continue;
            }
            if (customStatus)
              updated = recordStatus(id, customStatus, false) || updated;
            listedPeople.delete(id);
            listedPeople.add(id);
            if (listedPeople.size <= retainedProfiles) continue;
            const first = listedPeople.values().next().value;
            if (first === undefined) continue;
            listedPeople.delete(first);
          }
          if (updated) changed();
          return requiresGrant;
        },
        stop() {
          if (peopleReads.delete(reader))
            for (const id of statusChanges.keys()) forgetUnusedStatus(id);
        },
      };
    },
    statusFor(person: StatusPerson) {
      const entry = rows.get(person.id);
      const confirmed = entry?.profile;
      if (
        closed ||
        confirmed === null ||
        person.isBot ||
        person.deleteAt ||
        confirmed?.isBot ||
        confirmed?.deleteAt
      )
        return null;
      const latest =
        statusRevision(confirmed) >= statusRevision(person)
          ? confirmed
          : person;
      const change = statusChanges.get(person.id);
      return change && change.updateAt >= statusRevision(latest)
        ? change.status
        : (latest?.customStatus?.status ?? null);
    },
    observeStatus(
      id: string,
      updateAt: number,
      status: CustomUserStatus | null,
    ) {
      if (closed) return;
      const entry = rows.get(id);
      const event = { updateAt, status };
      for (const { signedStatuses } of reads) {
        if (
          signedStatuses.has(id) &&
          updateAt >= (signedStatuses.get(id)?.updateAt ?? -1)
        )
          signedStatuses.set(id, event);
      }
      if (
        entry?.profile === null ||
        (!entry?.profile &&
          !statusViews.has(id) &&
          !listedPeople.has(id) &&
          !awaitsStatus(id))
      )
        return;
      if (recordStatus(id, event, true)) changed();
    },
    observeConfirmedProfiles(observer: ProfileObserver) {
      if (closed) observer.close();
      else profileObservers.add(observer);
      return () => {
        profileObservers.delete(observer);
      };
    },
    select(ids: readonly string[]) {
      let seen = -1;
      let selected = new Map<string, ChannelProfile | null>();
      return () => {
        if (seen !== revision) {
          seen = revision;
          const next = new Map<string, ChannelProfile | null>();
          for (const id of ids) {
            const entry = rows.get(id);
            if (closed || entry !== undefined)
              next.set(id, entry?.profile ?? null);
          }
          if (
            next.size !== selected.size ||
            [...next].some(([id, row]) => selected.get(id) !== row)
          )
            selected = next;
        }
        return selected;
      };
    },
    pinMentionNames(owner: object, names: ReadonlySet<string>) {
      if (closed) return;
      if (names.size) visibleNames.set(owner, names);
      else visibleNames.delete(owner);
      if (trimMentions()) changed();
    },
    selectMentionOwners(names: ReadonlySet<string>) {
      type Snapshot = {
        profile: ChannelProfile | null | undefined;
        lookup?: Binding["lookup"];
        order: number;
        verified: boolean;
        omitted: boolean;
        retiredId?: string;
        blocksGroup: boolean;
        withholdsAlias: boolean;
        ownershipRevision: bigint;
      };
      let selected = new Map<string, Snapshot>();
      let seen = -1;
      return () => {
        if (seen === revision) return selected;
        seen = revision;
        const next = new Map<string, Snapshot>();
        for (const name of names) {
          const binding = mentionOwners.get(name);
          if (!binding) continue;
          const previous = selected.get(name);
          const lookupOnly =
            binding.lookup &&
            !binding.order &&
            binding.claimFloor === undefined;
          const profile = lookupOnly ? undefined : (binding.profile ?? null);
          const verified = !!profile && !!binding.verified;
          const blocksGroup = Boolean(binding.ambiguous || binding.id);
          const withholdsAlias =
            !profile &&
            Boolean(binding.refused || binding.invalidated || blocksGroup);
          const ownershipRevision = binding.claimFloor ?? 0n;
          const omitted = Boolean(
            binding.omission &&
              binding.omission.order >= binding.order &&
              binding.omission.ownership === ownershipRevision &&
              !blocksGroup &&
              !binding.refused &&
              (!binding.lookup?.id || binding.lookup.id === binding.retiredId),
          );
          next.set(
            name,
            previous?.order === binding.order &&
              previous.profile === profile &&
              previous.lookup === binding.lookup &&
              previous.verified === verified &&
              previous.omitted === omitted &&
              previous.retiredId === binding.retiredId &&
              previous.blocksGroup === blocksGroup &&
              previous.withholdsAlias === withholdsAlias &&
              previous.ownershipRevision === ownershipRevision
              ? previous
              : {
                  profile,
                  lookup: binding.lookup,
                  order: binding.order,
                  verified,
                  omitted,
                  retiredId: binding.retiredId,
                  blocksGroup,
                  withholdsAlias,
                  ownershipRevision,
                },
          );
        }
        if (
          next.size !== selected.size ||
          [...next].some(([name, row]) => selected.get(name) !== row)
        )
          selected = next;
        return selected;
      };
    },
    observesMentions: () => observingMentions && !closed,
    // A view can detach between connection loss and recovery. Each reader
    // and socket pair shares a single interruption across view lifetimes.
    mentionConnectionChanged(available: boolean) {
      const reconnect = interrupted && available;
      interrupted = !available;
      if (reconnect) this.invalidateMentions();
    },
    setMentionReader(active: boolean) {
      observingMentions = active;
    },
    invalidateDirectory(
      change: Extract<
        ChannelEventNotice | MembershipAudienceChange,
        {
          kind:
            | "membership"
            | "teamDeparture"
            | "profileChanged"
            | "directoryExpanded"
            | "directoryAccessChanged";
        }
      >,
    ) {
      if (change.kind === "profileChanged") {
        this.invalidateMentions(change.userId, change.username);
      } else if (
        change.kind === "directoryExpanded" ||
        (change.kind === "membership" &&
          change.own !== "left" &&
          !change.departedUserId)
      ) {
        this.invalidateMissingMentions();
      } else {
        this.invalidateMentions(
          change.kind === "directoryAccessChanged"
            ? undefined
            : change.departedUserId,
        );
      }
    },
    invalidateMissingMentions() {
      if (closed) return;
      // New accounts and channel joins expose no login. Keep known owners.
      const names = new Set<string>();
      for (const [name, binding] of mentionOwners)
        if (!binding.profile && !binding.refused) names.add(name);
      for (const visible of visibleNames.values())
        for (const name of visible)
          if (!mentionOwners.has(name)) names.add(name);
      invalidateNames(names);
    },
    invalidateMentions(userId?: string, username?: string) {
      if (closed) return;
      // A profile read can still be learning this ID's first username.
      for (const read of reads) {
        if (!userId) read.staleClaims = null;
        else read.staleClaims?.set(userId, observationOrder);
      }
      const names = new Set<string>();
      for (const [name, binding] of mentionOwners) {
        if (
          !userId ||
          binding.id === userId ||
          binding.lookup?.id === userId ||
          binding.matchedId === userId ||
          name === username
        )
          names.add(name);
      }
      for (const visible of visibleNames.values())
        for (const name of visible)
          if (!userId || name === username) names.add(name);
      invalidateNames(names);
    },
    clearWarmMentionProfiles() {
      let removed = false;
      for (const [name, binding] of mentionOwners) {
        if (binding.omission) {
          binding.omission = undefined;
          removed = true;
        }
        if (binding.profile) {
          // A disconnect ends the signed lookup cycle. SQLite's ordered
          // username binding still applies to aliases held by open windows.
          if (binding.lookup)
            mentionOwners.set(name, { order: 0, lookup: binding.lookup });
          else mentionOwners.delete(name);
          removed = true;
        }
      }
      if (removed) changed();
    },
    observeSavedNames(
      names: readonly string[],
      owners: Readonly<Record<string, string>>,
      ambiguous: readonly string[],
      revision: bigint,
    ) {
      if (closed) return;
      let updated = false;
      for (const name of names) {
        const id = Object.hasOwn(owners, name) ? owners[name] : null;
        const contested = ambiguous.includes(name);
        const snapshot = applyOwnershipSnapshot(name, revision, id, contested);
        if (!snapshot) continue;
        const { binding, ownershipChanged } = snapshot;
        // A read advances the ordering fence even when a signed target stays
        // valid. Only an ownership change invalidates a pane's earlier lookup.
        const changedOwner = binding.profile
          ? binding.profile.id !== id
          : ownershipChanged;
        if (id !== null) {
          if (
            !binding.invalidated &&
            changedOwner &&
            reconcileOwner(name, id, revision, "saved")
          )
            updated = true;
        } else if (
          (contested || (changedOwner && (!binding.id || binding.profile))) &&
          withholdName(binding, revision, contested)
        )
          updated = true;
      }
      if (updated) changed();
    },
    nextMentionOrder: () => ++observationOrder,
    rememberMention(
      name: string,
      order: number,
      profile?: ChannelProfile,
      matched = false,
      snapshotOrder = profile?.nameObservation,
    ) {
      const revision = BigInt(snapshotOrder ?? "0");
      if (closed) return;
      const previous = mentionOwners.get(name);
      if (previous && previous.order > order) return;
      // Reusing a saved alias keeps its label but adds no signed evidence.
      const signedOrder = !profile || matched ? order : (previous?.order ?? 0);
      if (profile) {
        const current = rows.get(profile.id);
        if (
          current &&
          (!current.profile ||
            current.profile.username !== name ||
            current.profile.deleteAt)
        )
          return;
        if ((previous?.refused || previous?.invalidated) && !matched) return;
        if (
          revision < (previous?.claimFloor ?? 0n) ||
          conflictsWithSnapshot(previous, profile.id, revision)
        )
          return;
        if (wholeProfileOrder(previous?.profile) > wholeProfileOrder(profile))
          return;
        if (previous?.profile === profile && previous.order === signedOrder) {
          previous.claimFloor = revision;
          if (matched && !previous.verified) {
            previous.verified = true;
            changed();
          }
          return;
        }
      }
      mentionOwners.delete(name);
      mentionOwners.set(name, {
        lookup: previous?.lookup,
        order: signedOrder,
        id: profile?.id,
        profile,
        verified:
          matched || (previous?.id === profile?.id && previous?.verified),
        claimFloor: profile ? revision : previous?.claimFloor,
        refused: !profile,
        ambiguous: !profile && previous?.ambiguous,
      });
      trimMentions();
      changed();
    },
    observed,
    confirmed(id: string) {
      const profile = observed(id);
      return profile?.updateAt == null ? null : profile;
    },
    verified(id: string, receipt: object) {
      const entry = rows.get(id);
      return !!entry?.profile && entry.verifiedBy.has(receipt);
    },
    begin(ids: readonly string[] | null, signedIds: readonly string[] = []) {
      const readOrder = ++observationOrder;
      const signedStatuses = new Map<
        string,
        CustomUserStatusObservation | undefined
      >(signedIds.map((id) => [id, undefined]));
      const pending = {
        saved: new Map(ids?.map((id) => [id, false])),
        server: eligibleProfiles(ids),
        partial: eligibleProfiles(ids),
        visible: eligibleProfiles(ids),
        staleClaims: new Map<string, number>() as Map<string, number> | null,
        confirmedDuringRead: new Map<string, bigint>(),
        cardDuringRead: new Map<string, bigint>(),
        deniedThrough: new Map<string, bigint>(),
        ownEdits: undefined as Map<string, OwnProfileEdits> | undefined,
        signedStatuses,
      };
      const receipts = new Map<string, ProfileVisibility>();
      let aliasReceipt: Readonly<Record<string, string | null>> | undefined;
      if (!closed) reads.add(pending);
      return {
        order: readOrder,
        observeMentionLookup(
          batch: ReadonlyMap<string, string | null>,
          order: number,
          omissionRevision: (name: string) => bigint | undefined,
        ) {
          if (!reads.has(pending)) return false;
          // A first lookup only learns its IDs on return. A rename can have
          // crossed the request without matching any previously known name.
          const stale = new Set<string>();
          for (const [name, id] of batch)
            if (
              id !== null &&
              (!pending.staleClaims ||
                (pending.staleClaims.get(id) ?? 0) >= order)
            )
              stale.add(name);
          if (stale.size) {
            invalidateNames(stale);
            return false;
          }
          let added = false;
          for (const [name, id] of batch) {
            // Remember omissions so a directory change can invalidate hidden
            // punctuation. Only a signed match orders an earlier refusal.
            let binding = mentionOwners.get(name);
            if (!binding) {
              binding = { order: 0 };
              mentionOwners.set(name, binding);
              added = true;
            }
            if (order < binding.order || order < (binding.omission?.order ?? 0))
              continue;
            if (id !== null) {
              binding.order = order;
              binding.matchedId = id;
              if (binding.omission) {
                binding.omission = undefined;
                added = true;
              }
            } else {
              const ownership = omissionRevision(name);
              if (observingMentions && ownership !== undefined) {
                binding.omission = { order, ownership };
                added = true;
              }
            }
          }
          if (added) {
            trimMentions();
            changed();
          }
          return true;
        },
        observeMentionClaims(
          claims: Readonly<Record<string, string | null>>,
          revision: bigint,
          ambiguousNames: readonly string[] = [],
          withdrawnId?: string,
          signed: readonly ChannelProfile[] = [],
        ) {
          if (!reads.has(pending)) return;
          aliasReceipt = claims;
          const stale = new Set<string>();
          let replaced = false;
          for (const [name, id] of Object.entries(claims)) {
            const prior = mentionOwners.get(name);
            if (
              id !== null &&
              (pending.staleClaims === null || pending.staleClaims.has(id))
            ) {
              // This write may already be visible through SQLite. Fence the
              // spelling learned after the event as well as its late receipt.
              if (
                !prior?.invalidated &&
                (prior?.order ?? 0) <= readOrder &&
                (prior?.claimFloor ?? 0n) <= revision &&
                (prior?.lookup?.revision ?? 0n) <= revision
              )
                stale.add(name);
              continue;
            }
            if (prior?.invalidated && prior.order > readOrder) continue;
            const ambiguous = ambiguousNames.includes(name);
            const snapshot = applyOwnershipSnapshot(
              name,
              revision,
              id,
              ambiguous,
              true,
            );
            if (id !== null) {
              // SQLite can report a surviving owner outside the signed read.
              // A refusal of a rival grants no access to the survivor.
              const confirmed = signed.some(
                (profile) =>
                  profile.id === id &&
                  profile.username === name &&
                  !profile.deleteAt,
              );
              if (!confirmed && (prior?.invalidated || withdrawnId)) {
                if (snapshot && !(prior?.id === id && prior.verified)) {
                  snapshot.binding.invalidated = true;
                  snapshot.binding.retiredId = id;
                  withholdName(snapshot.binding, revision, ambiguous);
                  replaced = true;
                }
                continue;
              }
              if (prior?.invalidated) {
                if (!snapshot) continue;
                prior.invalidated = false;
                prior.retiredId = undefined;
              }
              // A later read can already have confirmed this commit's owner.
              const current = mentionOwners.get(name)?.lookup;
              if (
                current?.id === id &&
                reconcileOwner(
                  name,
                  id,
                  current.revision,
                  confirmed ? "signed" : "saved",
                )
              )
                replaced = true;
            } else if (
              snapshot &&
              withholdName(snapshot.binding, revision, ambiguous, withdrawnId)
            ) {
              replaced = true;
            }
          }
          if (stale.size) invalidateNames(stale);
          else if (trimMentions() || replaced) changed();
        },
        publishCard(
          id: string,
          details: NonNullable<ChannelProfile["cardDetails"]>,
          order: bigint,
        ) {
          const entry = rows.get(id);
          if (
            !reads.has(pending) ||
            !entry?.profile ||
            entry.profile.isBot ||
            entry.profile.deleteAt ||
            order <= entry.deniedThrough ||
            order <= (pending.deniedThrough.get(id) ?? 0n) ||
            order <= (entry.cardOrder ?? 0n) ||
            order <= (pending.cardDuringRead.get(id) ?? 0n)
          )
            return;
          for (const active of reads) {
            if (
              active.visible.has(id) &&
              order > (active.cardDuringRead.get(id) ?? 0n)
            )
              active.cardDuringRead.set(id, order);
          }
          updateCard(id, entry, details, order);
        },
        publishStatuses(people: Iterable<StatusPerson>, order: bigint) {
          if (!reads.has(pending)) return;
          let updated = false;
          for (const { id, customStatus } of people) {
            const entry = rows.get(id);
            if (
              !entry?.profile ||
              entry.grantedThrough === 0n ||
              !receipts.has(id) ||
              order <= entry.deniedThrough ||
              order <= (pending.deniedThrough.get(id) ?? 0n)
            )
              continue;
            // The grant governs access. Mattermost's revision orders the
            // status independently of which request owns the saved name.
            if (customStatus)
              updated = recordStatus(id, customStatus, false) || updated;
            const event = signedStatuses.get(id);
            if (event) updated = recordStatus(id, event, true) || updated;
          }
          if (updated) changed();
        },
        confirmEdit(id: string, priorDenial: bigint, edit: OwnProfileEdit) {
          if (
            !reads.has(pending) ||
            !pending.server.has(id) ||
            rows.get(id)?.profile === null ||
            (pending.deniedThrough.get(id) ?? 0n) > priorDenial
          )
            return false;
          applyOwnEdit(id, edit, readOrder);
          return true;
        },
        canReadSaved(profile: ChannelProfile) {
          const denied = pending.deniedThrough.get(profile.id) ?? 0n;
          const granted = pending.confirmedDuringRead.get(profile.id) ?? 0n;
          const order = wholeProfileOrder(profile);
          return (!denied || order > denied) && order >= granted;
        },
        observeVisibility(
          visibility: Readonly<Record<string, ProfileVisibility>>,
        ) {
          if (!reads.has(pending)) return;
          for (const [id, observation] of Object.entries(visibility)) {
            receipts.set(id, observation);
            const order = BigInt(observation.deniedThrough);
            if (!order) continue;
            const entry = rows.get(id);
            if (order > (entry?.deniedThrough ?? 0n)) {
              for (const reader of peopleReads) reader.add(id);
              listedPeople.delete(id);
              if (statusChanges.delete(id)) changed();
            }
            if (
              entry?.profile &&
              entry.grantedThrough > order &&
              entry.deniedThrough < order
            ) {
              // This refusal predates the winning body but can supersede its live card.
              if ((entry.cardOrder ?? 0n) <= order)
                updateCard(id, entry, undefined, order, order);
              else {
                entry.deniedThrough = order;
                changed();
              }
            }
            for (const active of reads) {
              if (
                active.visible.has(id) &&
                order > (active.deniedThrough.get(id) ?? 0n)
              ) {
                active.deniedThrough.set(id, order);
                active.ownEdits?.delete(id);
              }
            }
          }
        },
        publish(
          observed: Iterable<string>,
          profile: (id: string) => ChannelProfile | undefined,
          source: Source,
          receipt?: object,
        ) {
          if (!reads.has(pending)) return;
          const applied = new Map<
            string,
            {
              found: boolean;
              lane: "saved" | "server" | "partial";
            }
          >();
          let replaced = false;
          for (const id of observed) {
            const previousState = rows.get(id);
            const previous = previousState?.profile ? previousState : undefined;
            const candidate = profile(id);
            const rememberedDenial = previousState?.deniedThrough ?? 0n;
            const deliveredDenial = pending.deniedThrough.get(id) ?? 0n;
            const denial =
              rememberedDenial > deliveredDenial
                ? rememberedDenial
                : deliveredDenial;
            const committed = receipts.get(id);
            const grant = wholeProfileOrder(candidate);
            const previousGrant = previous?.grantedThrough ?? 0n;
            const crossedGrant = pending.confirmedDuringRead.get(id) ?? 0n;
            const observedSource =
              candidate &&
              candidate.updateAt !== null &&
              committed !== undefined &&
              grant === 0n
                ? "saved"
                : source;
            if (
              source === "saved" &&
              previousState?.profile === null &&
              !denial
            )
              continue;
            if (candidate && (grant < previousGrant || grant < crossedGrant))
              continue;
            // A saved miss has no revision. The read could have observed
            // SQLite before a newer grant committed, even if it started later.
            if (source === "saved" && !candidate && crossedGrant > 0n) continue;
            if (denial > 0n && candidate && grant <= denial) continue;
            if (
              denial > 0n &&
              !candidate &&
              (source === "exact" || committed !== undefined) &&
              (previousGrant > denial || crossedGrant > denial)
            )
              continue;
            if (
              candidate &&
              previous &&
              grant > 0n &&
              previousGrant === grant &&
              (previous.source !== "saved" || observedSource === "saved")
            ) {
              if (receipt) previous.verifiedBy.add(receipt);
              continue;
            }
            // A restored grant can arrive before the refusal's reply.
            const restored =
              denial > 0n && grant > denial && previousGrant <= denial;
            const prior = restored ? undefined : previous;
            // A calling pane can attach its receipt to the result that the
            // account has already published, without publishing it again.
            if (receipt && candidate && prior?.profile === candidate)
              prior.verifiedBy.add(receipt);
            const lane =
              observedSource === "saved"
                ? "saved"
                : candidate?.updateAt === null
                  ? "partial"
                  : "server";
            // SQLite may have returned this partial result just before a
            // complete signed observation cleared the description or access.
            if (
              lane === "partial" &&
              (previousState?.profile === null ||
                (prior && prior.profile.updateAt !== null))
            ) {
              if (receipt && pending.partial.has(id))
                prior?.verifiedBy.add(receipt);
              continue;
            }
            // SQLite orders confirmed refusals across requests. A batch that
            // merely returned the old saved row cannot supersede that refusal.
            const refusalOrder = BigInt(committed?.deniedThrough ?? "0");
            const confirmedRefusal =
              !candidate &&
              refusalOrder > previousGrant &&
              refusalOrder > crossedGrant &&
              refusalOrder > BigInt(committed?.grantedThrough ?? "0");
            if (
              (!pending[lane].has(id) &&
                grant <= previousGrant &&
                !restored &&
                !confirmedRefusal) ||
              (observedSource === "saved" &&
                !canReplaceWithSaved(prior, candidate, pending.saved.get(id)))
            )
              continue;
            let next: Entry | Refusal | undefined;
            if (candidate) {
              const verifiedBy = prior?.verifiedBy ?? new WeakSet<object>();
              let ownEdits = candidate.deleteAt ? undefined : prior?.ownEdits;
              if (lane === "server") {
                // A complete signed read can replace fields edited before it began.
                const buffered = candidate.deleteAt
                  ? undefined
                  : pending.ownEdits?.get(id);
                if (buffered)
                  ownEdits = new Map([...buffered, ...(ownEdits ?? [])]);
                ownEdits = ownEditsAfter(ownEdits, readOrder);
                pending.ownEdits?.delete(id);
              }
              // Profile body observations carry no live contact metadata.
              let profile =
                !candidate.cardDetails &&
                !candidate.isBot &&
                !candidate.deleteAt &&
                prior?.profile.cardDetails
                  ? { ...candidate, cardDetails: prior.profile.cardDetails }
                  : candidate;
              if (
                observedSource === "saved" &&
                candidate.customStatus === undefined &&
                prior?.profile.customStatus !== undefined
              )
                profile = {
                  ...profile,
                  customStatus: prior.profile.customStatus,
                };
              next = {
                profile: ownEdits ? withOwnEdits(profile, ownEdits) : profile,
                ownEdits,
                source: observedSource,
                cardOrder:
                  candidate.isBot || candidate.deleteAt
                    ? grant
                    : prior?.cardOrder,
                verifiedBy,
                grantedThrough: grant,
                deniedThrough: denial,
              };
              if (receipt) verifiedBy.add(receipt);
            } else if (lane === "server" || previousState?.profile === null) {
              next = { profile: null, deniedThrough: denial };
              statusChanges.delete(id);
              for (const active of reads) active.ownEdits?.delete(id);
            }
            // Keep a known ID through a refusal so a later accepted exact grant can restore it.
            if (lane !== "saved" || grant > 0n) {
              for (const [name, binding] of mentionOwners) {
                if (binding.id === id) {
                  const value = next?.profile;
                  if (
                    value?.username === name &&
                    ((binding.lookup && binding.lookup.id !== id) ||
                      (aliasReceipt && aliasReceipt[name] !== id))
                  )
                    continue;
                  if (grant > (binding.claimFloor ?? 0n))
                    binding.claimFloor = grant;
                  if (value && (value.username !== name || value.deleteAt)) {
                    mentionOwners.set(name, {
                      lookup: binding.lookup,
                      order: binding.order,
                      claimFloor: binding.claimFloor,
                    });
                    replaced = true;
                  } else if (binding.profile !== value) {
                    binding.profile = value ?? undefined;
                    replaced = true;
                  }
                }
              }
              if (
                !aliasReceipt &&
                next?.profile &&
                recordClaim(next.profile.username, id, grant)
              )
                replaced = true;
            }
            rows.delete(id);
            if (next !== undefined) rows.set(id, next);
            if (candidate && grant > 0n) {
              // Keep the accepted order for outstanding reads even if the
              // dormant profile is evicted before one of them can publish.
              for (const active of reads) {
                if (
                  active.visible.has(id) &&
                  grant > (active.confirmedDuringRead.get(id) ?? 0n)
                )
                  active.confirmedDuringRead.set(id, grant);
              }
            }
            if (
              next !== undefined &&
              next.profile !== previousState?.profile &&
              (lane !== "saved" || grant > 0n)
            ) {
              for (const observer of profileObservers) {
                if (restored)
                  observer.changed(id, next?.profile ?? null, denial);
                else observer.changed(id, next?.profile ?? null);
              }
            }
            replaced ||= next?.profile !== previousState?.profile;
            applied.set(id, { found: candidate !== undefined, lane });
          }
          // A complete response supersedes earlier unstamped projections.
          for (const earlier of reads) {
            if (earlier === pending) break;
            for (const [id, { found, lane }] of applied) {
              if (!found) {
                earlier.saved.delete(id);
              } else if (earlier.saved.has(id)) earlier.saved.set(id, true);
              // A versionless observation orders other partial projections,
              // but cannot consume an earlier full profile or refusal.
              if (lane === "server" || !found) earlier.server.delete(id);
              if (found && lane === "server" && earlier.ownEdits) {
                const remaining = ownEditsAfter(
                  earlier.ownEdits.get(id),
                  readOrder,
                );
                if (remaining) earlier.ownEdits.set(id, remaining);
                else earlier.ownEdits.delete(id);
              }
              if (lane !== "saved" || !found) earlier.partial.delete(id);
            }
          }
          const evicted = trim();
          if (replaced || evicted) changed();
        },
        stop() {
          pending.ownEdits?.clear();
          if (reads.delete(pending))
            for (const id of statusChanges.keys()) forgetUnusedStatus(id);
        },
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const pending of reads) pending.ownEdits?.clear();
      reads.clear();
      rows.clear();
      statusChanges.clear();
      statusViews.clear();
      peopleReads.clear();
      listedPeople.clear();
      mentionOwners.clear();
      visibleNames.clear();
      active.clear();
      for (const observer of profileObservers) observer.close();
      profileObservers.clear();
      changed();
    },
  };
}
