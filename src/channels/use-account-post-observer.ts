import {
  createContext,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import { targetPlatform } from "../build-platform.ts";
import {
  releaseAbortSignal,
  withAbortSignals,
} from "../device/abort-signal.ts";
import type {
  ChannelEventNotice,
  ChannelHistoryNotice,
  ChannelPostChange,
  ChannelReactionNotice,
} from "../mattermost/account-channel-events.ts";
import { postActivity } from "../mattermost/channel-post-event.ts";
import { customUserStatus } from "../mattermost/custom-user-status.ts";
import type { ReadStateCheck } from "../mattermost/native-rest.ts";
import { reconcileReadScopes } from "../mattermost/read-reconciliation.ts";
import {
  type ReadCatalogView,
  reconcileTeamCatalog,
} from "../mattermost/reconcile-team-catalog.ts";
import type { ChannelMemberObservation } from "../mattermost/team-sidebar.ts";
import { channelVisitsFor } from "./channel-visit.ts";
import { liveChannelAudience } from "./live-channel-audience.ts";
import type { privateMessages } from "./PrivateSystemMessages.tsx";
import {
  publishAvatarRevision,
  reconcileMountedProfiles,
} from "./profile-avatar-store.ts";
import { createScheduledPostList } from "./scheduled-post-list.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";
import { createWorkingDraftList } from "./working-draft-list.ts";
import { workspaceFailure } from "./workspace-data.ts";

export type NotificationReadingAddress = Pick<
  ChannelPostChange,
  "channelId" | "rootId"
> & {
  account: WorkspaceConnection;
  teamId: string;
  force?: boolean;
};
type WorkspaceNotice =
  | ChannelHistoryNotice
  | ChannelReactionNotice
  | Extract<
      ChannelEventNotice,
      {
        kind:
          | "ownReadChange"
          | "followedThreadsChanged"
          | "postActivity"
          | "channelReadIntent";
      }
    >;

function changedChannels(notice: WorkspaceNotice) {
  if (notice.kind !== "ownReadChange") return;
  if (notice.scope === "channelViews") return Object.keys(notice.channelTimes);
  if (notice.scope === "channelUnread") return [notice.channelId];
}

type CatalogTarget = { teamId: string; view: ReadCatalogView };
export type OpenEventTarget = {
  channelId?: string | null;
  beginMemberRead?: () => ChannelMemberObservation | undefined;
  recheckRemoteUnread?: () => Promise<void>;
  signal: AbortSignal;
  suppressDesktopNotification: (address: NotificationReadingAddress) => boolean;
  apply: (
    notice: WorkspaceNotice,
    signal: AbortSignal,
    accountSignal?: AbortSignal,
  ) => Promise<void>;
};
export const ChannelEventTargetContext = createContext<{
  active: RefObject<OpenEventTarget | null>;
  catalog: RefObject<CatalogTarget | null>;
  retry: () => void;
  scheduledPosts: ReturnType<typeof createScheduledPostList>;
  workingDrafts: ReturnType<typeof createWorkingDraftList>;
} | null>(null);

export function useAccountPostObserver(
  account: WorkspaceConnection | null,
  sessionIssue: (issue: "session" | "unauthorized") => void,
  onPolicyChanged?: () => void,
  readState?: {
    preferredTeam?: string | null;
    check: ReadStateCheck;
    report: (error: unknown) => void;
  },
  personal?: ReturnType<typeof privateMessages> | null,
) {
  const active = useRef<OpenEventTarget | null>(null);
  const catalog = useRef<CatalogTarget | null>(null);
  const [scheduledPosts] = useState(() =>
    createScheduledPostList(sessionIssue),
  );
  const [workingDrafts] = useState(() => createWorkingDraftList(sessionIssue));
  const resume = useRef<(() => void) | null>(null);
  const retry = useCallback(() => resume.current?.(), []);
  const refreshPolicy = useEffectEvent(() => onPolicyChanged?.());
  const readSettings = useEffectEvent(() => readState);
  useEffect(() => {
    if (!account) return;
    const owner = new AbortController();
    const current = account;
    const audience = liveChannelAudience(current);
    const visits = channelVisitsFor(current);
    let policyQueued = false;
    let policyGeneration = 0;
    let transport = new AbortController();
    let readerActive = false;
    let unfinished:
      | { controller: AbortController; signal: AbortSignal }
      | undefined;

    function catalogView(id: string) {
      const target = catalog.current;
      return target?.teamId === id ? target.view : undefined;
    }

    function readCatalogs(
      ids: readonly string[] | null,
      signal: AbortSignal,
      completion: NonNullable<Parameters<ReadStateCheck>[4]>,
    ) {
      const state = readSettings();
      const team = state?.preferredTeam;
      if (!team) return;
      const refresh = () => {
        signal.throwIfAborted();
        return current.refreshReadSidebars(
          team,
          ids,
          signal,
          visits.publishMany,
          (key, read, delivery, denied) =>
            state.check(key, read, delivery, denied, completion),
          catalogView,
          active.current?.beginMemberRead?.(),
        );
      };
      return ids === null ? visits.afterPending(refresh) : refresh();
    }
    function startCatalogs(delivery: AbortSignal) {
      unfinished?.controller.abort();
      const controller = new AbortController();
      const signal = AbortSignal.any([
        owner.signal,
        delivery,
        transport.signal,
        controller.signal,
      ]);
      const run = { controller, signal };
      unfinished = run;
      if (signal.aborted) return;
      void Promise.resolve(readCatalogs(null, signal, "throughRetries"))
        .catch((error) => {
          if (!signal.aborted) readSettings()?.report(error);
        })
        .finally(() => {
          if (!signal.aborted && unfinished === run) unfinished = undefined;
          releaseAbortSignal(signal);
        });
    }
    function connectionChanged(available: boolean) {
      if (!available) {
        transport.abort();
        return;
      }
      if (transport.signal.aborted) {
        transport = new AbortController();
        authorsFor(current).invalidateMentions();
      }
      if (unfinished?.signal.aborted && !owner.signal.aborted)
        startCatalogs(owner.signal);
    }

    function refreshPostChannels(ids: string[]) {
      if (ids.length)
        void Promise.resolve(
          readCatalogs(ids, owner.signal, "postActivity"),
        ).catch((error) => {
          if (!owner.signal.aborted) readSettings()?.report(error);
        });
    }

    const stopDepartures = personal
      ? current.subscribeToDepartures(
          personal.discardPersonal,
          personal.hasPersonal,
        )
      : undefined;
    async function apply(notice: ChannelEventNotice, delivery: AbortSignal) {
      owner.signal.throwIfAborted();
      delivery.throwIfAborted();
      if (notice.kind === "personalPost") return personal?.receive(notice);
      if (notice.kind === "posts" || notice.kind === "postActivity") {
        // Desktop delivers the signed address before filtering history by channel.
        if (personal) {
          const changes =
            notice.kind === "posts"
              ? notice.changes
              : notice.post
                ? [notice.post]
                : [];
          for (const change of changes)
            if (change.kind === "deleted" && change.rootId === null)
              personal.discardPersonal(change.channelId, change.postId);
        }
        if (notice.kind === "postActivity" || !notice.activityDelivered) {
          const activity =
            notice.kind === "posts" ? postActivity(notice.changes) : notice;
          refreshPostChannels(activity.channelIds);
          if (
            notice.kind === "postActivity" &&
            notice.post &&
            active.current?.channelId === notice.post.channelId
          )
            await active.current.apply(notice, delivery);
          else if (activity.deletedReply)
            await applyWorkspace(activity, delivery);
        }
        if (notice.kind === "posts") await applyWorkspace(notice, delivery);
        return;
      }
      if (notice.kind === "channelReadIntent") {
        const target = active.current;
        if (target && !target.signal.aborted)
          await target.apply(notice, delivery);
        return;
      }
      if (notice.kind === "channelPrivacyChanged") {
        const state = readSettings();
        if (!state) return;
        await withAbortSignals([owner.signal, delivery], (signal) =>
          reconcileTeamCatalog(
            current,
            notice.teamId,
            signal,
            (scope, read, delivery, denied) =>
              state.check(scope, read, delivery, denied, "afterChannelWrites"),
            visits.publishMany,
            catalogView,
            notice.channelId,
          ),
        );
        return;
      }
      if (notice.kind === "directoryAccessChanged") {
        current.lifetime.throwIfAborted();
        authorsFor(current).invalidateMentions();
        return;
      }
      if (notice.kind === "directoryExpanded") {
        current.lifetime.throwIfAborted();
        authorsFor(current).invalidateMissingMentions();
        return;
      }
      if (notice.kind === "profileChanged") {
        current.lifetime.throwIfAborted();
        const authors = authorsFor(current);
        if (notice.customStatus !== undefined && notice.updateAt !== undefined)
          authors.observeStatus(
            notice.userId,
            notice.updateAt,
            customUserStatus(notice.customStatus),
          );
        if (notice.lastPictureUpdate !== undefined)
          publishAvatarRevision(current, {
            id: notice.userId,
            lastPictureUpdate: notice.lastPictureUpdate,
          });
        authors.invalidateMentions(notice.userId, notice.username);
        return;
      }
      // Scheduling reads never gate the receipts for the shared subscription.
      if (
        notice.kind === "ownScheduledPostChange" ||
        notice.kind === "reconcile"
      )
        scheduledPosts.invalidate(current);
      if (notice.kind === "ownDraftChange" || notice.kind === "reconcile")
        workingDrafts.invalidate(current, notice.kind === "reconcile");
      if (notice.kind === "ownChannelMembership") {
        if (notice.change === "left" && !notice.replayedMembership)
          personal?.discardPersonal(notice.channelId);
        workingDrafts.membership(
          current,
          notice.channelId,
          notice.change === "joined",
        );
      }
      if (
        notice.kind !== "ownReadChange" &&
        notice.kind !== "followedThreadsChanged" &&
        notice.kind !== "reconcile" &&
        notice.kind !== "reactions"
      )
        return;
      const ids = changedChannels(notice);
      if (notice.kind !== "reconcile" && !ids)
        return applyWorkspace(notice, delivery);
      if (notice.kind === "reconcile") startCatalogs(delivery);
      await withAbortSignals([owner.signal, delivery], async (signal) => {
        await reconcileReadScopes(signal, [
          applyWorkspace(notice, delivery),
          ids
            ? readCatalogs(ids, signal, "afterChannelWrites")
            : reconcileMountedProfiles(current, signal, sessionIssue),
        ]);
        signal.throwIfAborted();
      });
    }
    async function applyWorkspace(
      notice: WorkspaceNotice,
      delivery: AbortSignal,
    ) {
      while (active.current) {
        delivery.throwIfAborted();
        const target = active.current;
        try {
          // Reaction confirmation is queued after this callback and belongs to the mounted target.
          if (notice.kind === "reactions") {
            await target.apply(notice, target.signal);
            target.signal.throwIfAborted();
            delivery.throwIfAborted();
            return;
          }
          await withAbortSignals(
            [owner.signal, delivery, target.signal],
            async (signal) => {
              if (
                notice.kind === "reconcile" ||
                (notice.kind === "ownReadChange" && !changedChannels(notice))
              )
                await withAbortSignals(
                  [owner.signal, delivery],
                  (accountSignal) =>
                    target.apply(notice, signal, accountSignal),
                );
              else await target.apply(notice, signal);
              signal.throwIfAborted();
            },
          );
          return;
        } catch (error) {
          owner.signal.throwIfAborted();
          delivery.throwIfAborted();
          if (!target.signal.aborted || active.current === target) throw error;
          // Selecting a different channel ends only this view. Recheck the
          // delivery against the replacement before acknowledging it.
        }
      }
    }
    function start() {
      resume.current = null;
      // Replay invalidations can arrive before the signed writer is available.
      void current
        .observeChannelEvents(
          apply,
          owner.signal,
          (socket) => {
            audience.socketChanged(socket);
            connectionChanged(socket !== null);
          },
          (change) => {
            switch (change.kind) {
              case "membership":
                if (change.own === "left" && !change.replayedMembership)
                  personal?.discardPersonal(change.channelId);
                // Sharing a channel can expose a previously hidden login.
                // Leaving it can also revoke access to an existing owner.
                if (change.own === "left" || change.departedUserId)
                  authorsFor(current).invalidateMentions(change.departedUserId);
                else authorsFor(current).invalidateMissingMentions();
                audience.membership(change.channelId, change.own);
                break;
              case "teamDeparture":
                // Personal events have no team ID. Do not retain rows across
                // a loss of team access when ownership cannot be established.
                if (change.own && !change.replayedMembership)
                  personal?.discardPersonal();
                authorsFor(current).invalidateMentions(change.departedUserId);
                audience.teamDeparture(change.teamId, change.own);
                break;
              case "activeMembersChanged":
                audience.activeMembersChanged();
                break;
              case "readingPaused":
                audience.pauseReading();
                break;
              case "policyChanged":
                if (change.policyGeneration <= policyGeneration) break;
                if (change.freshQueue || policyGeneration > 0)
                  authorsFor(current).invalidateMentions();
                policyGeneration = change.policyGeneration;
                if (change.freshQueue) {
                  personal?.discardPersonal();
                  audience.freshQueue();
                  const target = active.current;
                  void target?.recheckRemoteUnread?.().catch((error) => {
                    if (!owner.signal.aborted) readSettings()?.report(error);
                  });
                }
                if (!policyQueued) {
                  policyQueued = true;
                  queueMicrotask(() => {
                    policyQueued = false;
                    if (!owner.signal.aborted && !current.lifetime.aborted)
                      refreshPolicy();
                  });
                }
                break;
            }
          },
          (available) => {
            if (owner.signal.aborted) return;
            readerActive = available;
            authorsFor(current).setMentionReader(available);
            connectionChanged(available);
          },
          () => active.current?.channelId ?? null,
          targetPlatform === "android" ? "workspace" : undefined,
        )
        .catch((error) => {
          if (owner.signal.aborted) return;
          const issue = workspaceFailure(error, "network");
          if (issue === "session" || issue === "unauthorized")
            sessionIssue(issue);
          else resume.current = start;
        });
    }
    window.addEventListener("online", retry);
    start();
    return () => {
      window.removeEventListener("online", retry);
      resume.current = null;
      owner.abort();
      if (readerActive) authorsFor(current).setMentionReader(false);
      stopDepartures?.();
    };
  }, [account, sessionIssue, retry, scheduledPosts, workingDrafts, personal]);
  return { active, catalog, retry, scheduledPosts, workingDrafts };
}
