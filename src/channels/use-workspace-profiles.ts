import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { SavedProfiles } from "../mattermost/native-rest.ts";
import {
  ForbiddenProfileBatch,
  type ObserveProfileAliases,
  type VisibleProfileQuery,
} from "../mattermost/visible-profiles.ts";
import { hasKnownMentionPrefix } from "./published-mentions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { workspaceFailure } from "./workspace-data.ts";

type ProfileConnection = Pick<
  WorkspaceConnection,
  "lifetime" | "readSavedProfiles" | "refreshSavedProfiles"
>;
type ProfileQuery = VisibleProfileQuery & { mentions?: readonly string[] };
type AliasObservation = {
  outcome: "matched" | "omitted" | "refused";
  order?: number;
  ownershipAtRequest?: bigint;
  mentionCycle?: object;
  matchedId?: string;
  id?: string;
};
// A missing longer spelling can disambiguate punctuation only while its
// owner and signed lookup have not changed. Groups need the same check.
function currentOmission(
  observation: AliasObservation | undefined,
  owner:
    | {
        blocksGroup: boolean;
        ownershipRevision: bigint;
        order: number;
        retiredId?: string;
      }
    | undefined,
) {
  return (
    observation?.outcome === "omitted" &&
    observation.order !== undefined &&
    owner !== undefined &&
    // A rename or loss of access can leave the retired owner in SQLite.
    (observation.id === undefined || observation.id === owner.retiredId) &&
    !owner.blocksGroup &&
    observation.ownershipAtRequest === owner.ownershipRevision &&
    observation.order >= owner.order
  );
}

export function useWorkspaceProfiles(
  connection: ProfileConnection,
  query: ProfileQuery,
  online: boolean,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  savedAuthorsPrepared = false,
) {
  const key = JSON.stringify([
    query.ids,
    query.usernames,
    query.mentions ?? [],
  ]);
  const { keys, labelNames, mentionNames, visibleNames } = useMemo(() => {
    const [ids, usernames, mentions]: [string[], string[], string[]] =
      JSON.parse(key);
    const visibleNames = new Set([...usernames, ...mentions]);
    return {
      visibleNames,
      keys: { ids, usernames: [...visibleNames] },
      labelNames: new Set(usernames),
      mentionNames: new Set(mentions),
    };
  }, [key]);
  const authors = authorsFor(connection);
  const selectOwners = useMemo(
    () => authors.selectMentionOwners(visibleNames),
    [authors, visibleNames],
  );
  const knownOwners = useSyncExternalStore(authors.subscribe, selectOwners);
  const [owner] = useState(() => ({}));
  useLayoutEffect(
    () => () => {
      authors.pin(owner, []);
      authors.pinMentionNames(owner, new Set());
    },
    [authors, owner],
  );
  useLayoutEffect(() => {
    authors.pinMentionNames(owner, visibleNames);
  }, [authors, owner, visibleNames]);
  const cycle = useMemo(() => ({ connection, online }), [connection, online]);
  const [result, setResult] = useState<{
    cycle: typeof cycle;
    aliases: ChannelProfile[];
    aliasRevision?: bigint;
    observed: ReadonlyMap<string, AliasObservation>;
    confirmed: ReadonlySet<string>;
  } | null>(null);
  const { aliases, mentionAliases } = useMemo(() => {
    const mentionAliases = new Set<string>();
    const aliases =
      result?.cycle.connection === connection
        ? result.aliases.filter(({ id, username }) => {
            const known = result.observed.get(username);
            const eligible =
              known?.outcome !== "refused" && (!known?.id || known.id === id);
            if (mentionNames.has(username)) {
              // An omitted result may retain the stored binding. The account
              // supplies previously confirmed names while a new read is pending.
              const verified =
                eligible &&
                (!online ||
                  (result.cycle === cycle && result.confirmed.has(username)));
              if (verified) mentionAliases.add(username);
            }
            return (
              mentionAliases.has(username) ||
              (labelNames.has(username) && eligible)
            );
          })
        : [];
    return { aliases, mentionAliases };
  }, [connection, labelNames, result, mentionNames, online, cycle]);
  const visibleIds = useMemo(
    () => [...keys.ids, ...aliases.map(({ id }) => id)],
    [keys, aliases],
  );
  useLayoutEffect(
    () => authors.pin(owner, visibleIds),
    [authors, owner, visibleIds],
  );
  const select = useMemo(
    () => authors.select(visibleIds),
    [authors, visibleIds],
  );
  const selected = useSyncExternalStore(authors.subscribe, select);
  const [refusal, setRefusal] = useState<{
    cycle: typeof cycle;
    keys: VisibleProfileQuery;
    ids: ReadonlySet<string>;
  } | null>(null);
  const refused =
    refusal?.cycle === cycle && refusal.keys === keys ? refusal.ids : undefined;
  const [lookupRevision, recheck] = useReducer((value: number) => value + 1, 0);
  const checked = useRef<{
    connection: ProfileConnection;
    online: boolean;
    ids: Set<string>;
    names: Set<string>;
    mentions: Set<string>;
    observed: Map<string, AliasObservation>;
  } | null>(null);
  useLayoutEffect(() => {
    const seen = checked.current;
    if (!online && seen?.connection === connection && seen.online)
      authors.clearWarmMentionProfiles();
    if (seen?.connection !== connection || seen.online !== online) return;
    const names = new Set(keys.usernames);
    for (const name of seen.names)
      if (!names.has(name)) seen.names.delete(name);
    const removed = [...seen.mentions].filter(
      (name) => !mentionNames.has(name),
    );
    if (!removed.length) return;
    // Remaining sidebar visibility does not extend an expired mention's authority.
    for (const name of removed) seen.mentions.delete(name);
    setResult((current) =>
      current?.cycle === cycle
        ? {
            ...current,
            confirmed: new Set(
              [...current.confirmed].filter((name) => mentionNames.has(name)),
            ),
          }
        : current,
    );
  }, [authors, connection, online, keys, cycle, mentionNames]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a profile event restarts the visible name lookup.
  useEffect(() => {
    const previous = checked.current;
    const seen =
      previous?.connection === connection && previous.online === online
        ? previous
        : {
            connection,
            online,
            ids: new Set<string>(),
            names: new Set<string>(),
            mentions: new Set<string>(),
            observed:
              previous?.connection === connection
                ? new Map(previous.observed)
                : new Map<string, AliasObservation>(),
          };
    checked.current = seen;
    const controller = new AbortController();
    const { signal } = controller;
    const { ids, usernames } = keys;
    const present = new Set(ids);
    for (const id of seen.ids) if (!present.has(id)) seen.ids.delete(id);
    const names = new Set(usernames);
    const read = authors.begin(ids);
    let stage: "storage" | "network" = "storage";

    function observation() {
      return {
        cycle,
        observed: new Map(seen.observed),
        confirmed: new Set(seen.mentions),
      };
    }

    let aliasRead = 0;
    async function readSavedProfiles(visibleIds: readonly string[]) {
      const order = ++aliasRead;
      const rows = await connection.readSavedProfiles({
        ids: visibleIds,
        usernames,
      });
      return { rows, order };
    }

    function publishNames(rows: SavedProfiles, order: number) {
      if (order !== aliasRead) return;
      const aliases = usernames.flatMap((name) => {
        const match = seen.observed.get(name);
        if (match?.outcome === "refused") return [];
        if (!Object.hasOwn(rows.usernames, name)) {
          if (
            match?.outcome === "omitted" &&
            match.id !== undefined &&
            match.ownershipAtRequest !== undefined &&
            rows.ownershipRevision !== undefined &&
            BigInt(rows.ownershipRevision) >= match.ownershipAtRequest
          )
            seen.observed.set(name, { ...match, id: undefined });
          return [];
        }
        // A body read by ID can remain visible after its username binding is
        // displaced. The same saved lookup owns the published name mapping.
        const id = rows.usernames[name];
        const profile = rows.profiles[id];
        if (profile?.username !== name || profile.deleteAt) return [];
        if (match?.id !== id)
          seen.observed.set(name, {
            ...match,
            outcome: match?.outcome ?? "matched",
            id,
          });
        const matched = seen.names.has(name) && match?.matchedId === id;
        if (
          online &&
          match?.order !== undefined &&
          (matched || seen.mentions.has(name))
        )
          authors.rememberMention(
            name,
            match.order,
            profile,
            matched,
            rows.ownershipRevision,
          );
        return [profile];
      });
      setResult({
        ...observation(),
        aliases,
        aliasRevision: BigInt(rows.ownershipRevision ?? "0"),
      });
    }

    async function load() {
      const savedIds = savedAuthorsPrepared ? [] : ids;
      if (!savedAuthorsPrepared || usernames.length) {
        const { rows: saved, order } = await readSavedProfiles(savedIds);
        if (signal.aborted) return;
        read.publish(savedIds, (id) => saved.profiles[id], "saved");
        publishNames(saved, order);
      }
      if (!online) return;

      const owners = selectOwners();
      const known = (name: string) => !!owners.get(name)?.verified;
      function needsLookup(name: string) {
        if (!mentionNames.has(name)) return !seen.names.has(name);
        if (seen.mentions.has(name)) return false;
        // Outside a live reader, a second pane cannot rely on events to
        // invalidate the first pane's owner.
        if (!authors.observesMentions()) return true;
        if (known(name)) return false;
        return !(
          owners.get(name)?.omitted && hasKnownMentionPrefix(name, known)
        );
      }
      const missing = {
        ids: ids.filter(
          (id) => !seen.ids.has(id) && !authors.verified(id, seen),
        ),
        usernames: usernames.filter(needsLookup),
      };
      if (!missing.ids.length && !missing.usernames.length) return;
      stage = "network";
      let observedAliases = false;
      const rememberAliases: ObserveProfileAliases = () => {
        const order = authors.nextMentionOrder();
        const ownersAtRequest = selectOwners();
        return {
          refused(names) {
            if (signal.aborted) return;
            for (const name of names) authors.rememberMention(name, order);
          },
          async beforeNextChunk(batch) {
            const names = [...batch.keys()].filter(
              (name) => mentionNames.has(name) || batch.get(name) !== null,
            );
            if (!names.length || signal.aborted) return;
            let rows: SavedProfiles;
            try {
              rows = await connection.readSavedProfiles({
                ids: [],
                usernames: names,
              });
            } catch (error) {
              signal.throwIfAborted();
              if (workspaceFailure(error, "network") === "storage") return;
              throw error;
            }
            if (signal.aborted) return;
            for (const name of names) {
              const id = rows.usernames[name];
              const profile = rows.profiles[id];
              if (profile?.username === name && !profile.deleteAt)
                authors.rememberMention(
                  name,
                  order,
                  profile,
                  batch.get(name) === id,
                  rows.ownershipRevision,
                );
            }
          },
          matched(batch) {
            if (
              signal.aborted ||
              !read.observeMentionLookup(batch, order, (name) => {
                if (!mentionNames.has(name)) return;
                const owner = ownersAtRequest.get(name);
                const id = seen.observed.get(name)?.id;
                if (id !== undefined && id !== owner?.retiredId) return;
                return owner?.ownershipRevision ?? 0n;
              })
            )
              return;
            observedAliases = true;
            for (const [name, id] of batch) {
              seen.names.add(name);
              if (mentionNames.has(name)) seen.mentions.add(name);
              const previous = seen.observed.get(name);
              seen.observed.delete(name);
              seen.observed.set(name, {
                order,
                outcome: id === null ? "omitted" : "matched",
                ownershipAtRequest:
                  ownersAtRequest.get(name)?.ownershipRevision ?? 0n,
                mentionCycle: mentionNames.has(name) ? cycle : undefined,
                matchedId: id ?? undefined,
                id: id ?? previous?.id,
              });
            }
            // Retain recent signed observations across reopening and reconnecting.
            for (const name of seen.observed.keys()) {
              if (seen.observed.size <= 384) break;
              if (!names.has(name)) seen.observed.delete(name);
            }
          },
        };
      };
      let returned: Map<string, ChannelProfile> | undefined;
      try {
        const refreshed = missing.usernames.length
          ? await connection.refreshSavedProfiles(
              missing,
              signal,
              rememberAliases,
            )
          : await connection.refreshSavedProfiles(missing, signal);
        if (signal.aborted) return;
        returned = new Map(refreshed.map((profile) => [profile.id, profile]));
        const received = returned;
        read.publish(
          missing.ids.filter((id) => received.has(id)),
          (id) => received.get(id),
          "server",
          seen,
        );
        for (const id of missing.ids) seen.ids.add(id);
        setRefusal(null);
      } catch (error) {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, "network");
        if (issue === "session" || issue === "unauthorized") throw error;
        if (error instanceof ForbiddenProfileBatch) {
          if (error.ids.length)
            setRefusal({ cycle, keys, ids: new Set(error.ids) });
          for (const name of error.usernames)
            seen.observed.set(name, {
              outcome: "refused",
              id: seen.observed.get(name)?.id,
            });
          if (error.usernames.length) {
            setResult((prior) => ({
              ...observation(),
              confirmed: prior?.cycle === cycle ? prior.confirmed : new Set(),
              aliases:
                prior?.cycle.connection === connection ? prior.aliases : [],
              aliasRevision:
                prior?.cycle.connection === connection
                  ? prior.aliasRevision
                  : undefined,
            }));
          }
        }
      }
      if (!returned && !observedAliases) return;
      stage = "storage";
      const { rows, order } = await readSavedProfiles(ids);
      if (signal.aborted) return;
      // The SQLite echo may contain older fields. It can still supply a
      // newer version written by another process and resolve current aliases.
      read.publish(
        ids.filter(
          (id) => !returned?.has(id) || rows.profiles[id] !== undefined,
        ),
        (id) => rows.profiles[id],
        "saved",
      );
      publishNames(rows, order);
    }
    const unsubscribe = authors.observeConfirmedProfiles({
      mentionsInvalidated(invalidated) {
        if (!online || !usernames.some((name) => invalidated.has(name))) return;
        for (const name of invalidated) {
          seen.names.delete(name);
          seen.mentions.delete(name);
          seen.observed.delete(name);
        }
        controller.abort();
        recheck();
      },
      changed(id, profile) {
        if (!profile?.nameObservation || !names.has(profile.username)) return;
        if (online && !seen.names.has(profile.username)) return;
        const previous = seen.observed.get(profile.username);
        if (!previous || previous.outcome === "refused" || previous.id === id)
          return;
        // Exact reads in another view may displace a still-visible name. Drop
        // the old target while checking the committed SQLite binding.
        setResult(
          (current) =>
            current && {
              ...current,
              aliases: current.aliases.filter(
                (row) => row.username !== profile.username,
              ),
            },
        );
        void readSavedProfiles([])
          .then(({ rows, order }) => {
            if (!signal.aborted) publishNames(rows, order);
          })
          .catch((error: unknown) => {
            if (signal.aborted) return;
            const issue = workspaceFailure(error, "storage");
            if (issue === "session" || issue === "unauthorized")
              sessionIssue(issue);
          });
      },
      close: () => controller.abort(),
    });
    void load()
      .catch((error) => {
        if (signal.aborted) return;
        const issue = workspaceFailure(error, stage);
        if (issue === "forbidden") {
          read.publish(ids, () => undefined, "server");
        } else if (issue === "unauthorized" || issue === "session") {
          authors.close();
          sessionIssue(issue);
        } else return;
        setResult({
          cycle,
          aliases: [],
          observed: new Map(seen.observed),
          confirmed: new Set(),
        });
      })
      .finally(read.stop);
    return () => {
      unsubscribe();
      controller.abort();
      read.stop();
    };
  }, [
    connection,
    authors,
    keys,
    online,
    sessionIssue,
    savedAuthorsPrepared,
    cycle,
    mentionNames,
    selectOwners,
    lookupRevision,
  ]);

  return useMemo<
    SavedProfiles & {
      mentionUsernames?: SavedProfiles["usernames"];
      unmatchedMentions?: ReadonlySet<string>;
    }
  >(() => {
    const profiles: SavedProfiles["profiles"] = {};
    const usernames: SavedProfiles["usernames"] = {};
    const mentionUsernames: SavedProfiles["usernames"] = {};
    const claimedMentions = new Set<string>();
    for (const id of keys.ids) {
      if (refused?.has(id)) continue;
      const profile = selected.get(id);
      if (profile) profiles[id] = profile;
    }
    for (const [name, { profile }] of knownOwners) {
      if (
        !profile ||
        !online ||
        refused?.has(profile.id) ||
        (result &&
          result.cycle.connection === connection &&
          result.cycle !== cycle)
      )
        continue;
      profiles[profile.id] = profile;
      usernames[name] = profile.id;
      if (mentionNames.has(name)) {
        mentionUsernames[name] = profile.id;
        claimedMentions.add(name);
      }
    }
    for (const alias of aliases) {
      const owner = knownOwners.get(alias.username);
      if (
        owner?.withholdsAlias ||
        (owner?.lookup &&
          owner.lookup.revision >= (result?.aliasRevision ?? 0n) &&
          owner.lookup.id !== alias.id) ||
        (owner && owner.ownershipRevision > (result?.aliasRevision ?? 0n)) ||
        (owner?.profile && owner.profile.id !== alias.id)
      )
        continue;
      const selectedProfile = selected.get(alias.id);
      const profile = selectedProfile === undefined ? alias : selectedProfile;
      if (profile?.username !== alias.username || profile.deleteAt) continue;
      const mentioned =
        mentionAliases.has(profile.username) &&
        (!online
          ? knownOwners.get(profile.username)?.profile !== null
          : knownOwners.get(profile.username)?.profile?.id === profile.id);
      if (mentioned) claimedMentions.add(profile.username);
      if (refused?.has(alias.id)) continue;
      profiles[profile.id] = profile;
      usernames[profile.username] = profile.id;
      if (mentioned) mentionUsernames[profile.username] = profile.id;
    }
    const unmatchedMentions =
      online && mentionNames.size
        ? new Set(
            [...mentionNames].filter((name) => {
              if (claimedMentions.has(name)) return false;
              const owner = knownOwners.get(name);
              const observation =
                result?.cycle === cycle ? result.observed.get(name) : undefined;
              const local = currentOmission(observation, owner);
              if (local && result?.confirmed.has(name)) return true;
              return (
                (owner?.omitted ||
                  (local && observation?.mentionCycle === cycle)) &&
                hasKnownMentionPrefix(
                  name,
                  (shorter) =>
                    knownOwners.get(shorter)?.verified === true &&
                    Object.hasOwn(mentionUsernames, shorter),
                )
              );
            }),
          )
        : undefined;
    return mentionNames.size
      ? {
          profiles,
          usernames,
          mentionUsernames,
          ...(unmatchedMentions && { unmatchedMentions }),
        }
      : { profiles, usernames };
  }, [
    keys,
    aliases,
    mentionAliases,
    selected,
    knownOwners,
    connection,
    online,
    mentionNames,
    result,
    cycle,
    refused,
  ]);
}
