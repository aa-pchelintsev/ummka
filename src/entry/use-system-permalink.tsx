import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ConversationLinkScope } from "../channels/named-channel-navigation.ts";
import type { BookmarkLinkTarget } from "../channels/PublishedPostLink.tsx";
import type { MembershipReceipt } from "../channels/post-navigation.ts";
import type { PublishedReadingProposal } from "../channels/published-reading-history.ts";
import { FeedbackNotice } from "../controls/FeedbackNotice.tsx";
import { PromptDialog } from "../controls/WindowDialog.tsx";
import type { ChannelsTarget } from "../mattermost/channels-link.ts";
import { openExternalPostLink } from "../mattermost/external-post-link.ts";
import {
  connectInstallation,
  readInstallationSelection,
  selectInstallation,
} from "../mattermost/installation-registry.ts";
import type { MembershipTarget } from "../mattermost/own-membership.ts";
import { matchSavedChannelsLink } from "../mattermost/resolve-channels-link.ts";
import {
  type AccountChannelsLink,
  routeChannelsLink,
} from "../mattermost/route-channels-link.ts";
import { parseHttpPathUrl } from "../mattermost/server-url.ts";
import {
  type SystemChannelsLink,
  watchSystemChannelsLinks,
} from "../mattermost/system-channels-links.ts";
import type { EntryLanguage } from "./language.ts";
import { membershipConfirmationText } from "./use-message-navigation";
import "./destination-dialog.css";

type Target =
  | Extract<ChannelsTarget, { kind: "permalink" }>
  | (Extract<ChannelsTarget, { kind: "conversation" }> & {
      postId: string;
    });

type ChannelTarget = Extract<ChannelsTarget, { kind: "conversation" }> & {
  postId: null;
};
type RejectedTarget = Exclude<ChannelsTarget, { kind: "permalink" }>;

function isChannelTarget(target?: ChannelsTarget): target is ChannelTarget {
  return target?.kind === "conversation" && target.postId === null;
}

function isPostTarget(target: ChannelsTarget | undefined): target is Target {
  return (
    target?.kind === "permalink" ||
    (target?.kind === "conversation" && target.postId !== null)
  );
}
type RejectedLink =
  | { kind: "unknown" }
  | {
      kind: "unsupported";
      serverUrl: string;
      place: "threads" | "channels" | "messages";
    };
export type EntryLinkResult = RejectedLink & {
  waiting?: number;
  close: () => void;
};
type Stop = "paused" | "unavailable" | "archived" | "failed" | "unsupported";
export type SystemPostRequest = {
  deliveryId: string;
  target: Target | ChannelTarget;
  readonly expectedUserId?: string;
  readonly pushSnapshot?: string;
  published?: true;
  publishedFromTeam?: string;
  signal: AbortSignal;
  matchesUser: (userId: string) => boolean;
  readonly conversationScope: ConversationLinkScope;
  readonly confirmedMembership: readonly MembershipReceipt[];
  rememberMembership: (membership: MembershipReceipt) => void;
  positioned: (channelId?: string) => void;
  shown: (postId: string) => void;
  showPendingActions: () => void;
  dismiss: () => void;
  handoffPublishedLink?: (
    href: string,
    origin: HTMLAnchorElement,
    route: AccountChannelsLink,
  ) => void;
  stop: (reason: Stop, connection?: "offline") => void;
};
export type SignedLinkOpening = {
  serverUrl: string;
  status: "waiting" | "offline" | "failed";
  membership?: string;
  retry: () => void;
  dismiss: () => void;
};
type Decision = "retry" | "dismiss";
type Routing = {
  route?: AccountChannelsLink | null;
  kind: "routing";
  link: SystemChannelsLink;
  waitToken: symbol;
  decide: (action: Decision) => void;
};
type PostWait = { token: symbol; expectedUserId?: string };
type State =
  | {
      kind: "switching";
      serverUrl: string;
      checking?: "manual" | "registry";
      wait?: PostWait;
    }
  | {
      kind: "external" | Exclude<Stop, "unsupported">;
      serverUrl?: string;
      memberships?: readonly MembershipReceipt[];
      offline?: boolean;
    }
  | (RejectedLink & { id: string; close: () => void })
  | {
      kind: "target";
      request: SystemPostRequest;
      installations: string[];
      wait?: PostWait;
      actions?: "decline" | "retry";
    }
  | { kind: "inbox"; id?: string };
type PublishedSource =
  | {
      kind: "link";
      href: string;
      origin: HTMLElement;
      reading?: PublishedReadingProposal;
    }
  | { kind: "board"; href: string; origin: HTMLButtonElement; reading?: never };
type Gate = {
  deliveryId: string;
  route: AccountChannelsLink | null;
  memberships: Map<MembershipTarget["kind"], MembershipReceipt>;
  conversationScope: ConversationLinkScope;
  membershipUserId?: string;
  source?: PublishedSource;
  recipient?: SystemChannelsLink["recipient"];
  waitToken?: symbol;
  handoff?: true;
  stopWatchingSource?: () => void;
  positioned?: boolean;
  settled: Promise<void>;
  finish: () => void;
  finishing?: boolean;
  controller?: AbortController;
  selecting?: Promise<void>;
};

function makeGate(
  deliveryId: string,
  route: Gate["route"],
  source?: Gate["source"],
): Gate {
  let finish!: () => void;
  const settled = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return {
    deliveryId,
    route,
    source,
    settled,
    finish,
    memberships: new Map(),
    conversationScope: {},
  };
}

function TableLinkNotice({
  label,
  dismiss,
  actions,
  children,
}: {
  label: string;
  dismiss: () => void;
  actions: (description?: string) => ReactNode;
  children: ReactNode;
}) {
  const description = useId();
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <PromptDialog
      presentation="alert"
      ref={ref}
      className="destination-dialog"
      data-layout="notice"
      heading={<h2>{label}</h2>}
      action={actions(description)}
      aria-label={label}
      aria-describedby={description}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="destination-form modal-scroll">
        <p id={description} role="alert">
          {children}
        </p>
      </div>
    </PromptDialog>
  );
}

function restoreLinkFocus(origin: HTMLElement) {
  if (!origin.isConnected || origin.closest("[inert], [hidden]")) return;
  const viewport = origin
    .closest(
      ".timeline-scroll, .post-table-screen-content, .channel-bookmark-body",
    )
    ?.getBoundingClientRect();
  const link = origin.getBoundingClientRect();
  if (
    viewport &&
    (link.bottom <= viewport.top ||
      link.top >= viewport.bottom ||
      link.right <= viewport.left ||
      link.left >= viewport.right)
  )
    return;
  origin.focus({ preventScroll: true });
}

const copy = {
  en: {
    external: "Couldn’t open this link on your device.",
    publishedUnsupported: "This type of link is not supported yet.",
    unknown: "This link does not match a supported address on a saved server.",
    unsupported: "This type of system link is not supported yet.",
    switching: "Opening the linked server…",
    wait: "Sign in to open the linked message on",
    paused: "The linked message is waiting.",
    failed: "Couldn’t open the linked message.",
    unavailable: "This message is unavailable.",
    archived: "This message is outside the available history.",
    inbox: "Couldn’t process the incoming link.",
    retry: "Try again",
    close: "Don’t open this link",
  },
  ru: {
    external: "Не удалось открыть ссылку на устройстве.",
    publishedUnsupported: "Этот тип ссылки пока не поддерживается.",
    unknown: "Не удалось распознать адрес среди сохранённых серверов.",
    unsupported: "Этот тип системной ссылки пока не поддерживается.",
    switching: "Открываем сервер из ссылки…",
    wait: "Войдите, чтобы открыть сообщение на",
    paused: "Ссылка на сообщение ожидает продолжения.",
    failed: "Не удалось открыть сообщение по ссылке.",
    unavailable: "Сообщение недоступно.",
    archived: "Сообщение за границей доступной истории.",
    inbox: "Не удалось обработать входящую ссылку.",
    retry: "Повторить",
    close: "Не открывать ссылку",
  },
};

const channelCopy = {
  en: {
    wait: "Sign in to open the channel on",
    paused: "The channel link is waiting.",
    failed: "Couldn’t open the linked channel.",
    unavailable: "This channel is unavailable.",
    archived: "The linked channel’s history is unavailable.",
    label: "Channel link",
  },
  ru: {
    wait: "Войдите, чтобы открыть канал на",
    paused: "Переход в канал приостановлен.",
    failed: "Не удалось открыть канал по ссылке.",
    unavailable: "Канал недоступен.",
    archived: "История канала по ссылке недоступна.",
    label: "Ссылка на канал",
  },
};
const conversationCopy = {
  en: {
    wait: "Sign in to open the conversation on",
    paused: "The conversation link is waiting.",
    failed: "Couldn’t confirm the linked conversation. Retry to check.",
    unavailable: "This conversation is unavailable.",
    archived: "The linked conversation’s history is unavailable.",
    label: "Conversation link",
  },
  ru: {
    wait: "Войдите, чтобы открыть беседу на",
    paused: "Переход в беседу приостановлен.",
    failed: "Открытие беседы не подтверждено. Повторите, чтобы проверить.",
    unavailable: "Беседа недоступна.",
    archived: "История беседы по ссылке недоступна.",
    label: "Ссылка на беседу",
  },
};
export function useSystemPermalink(
  language: EntryLanguage,
  reopen: () => void,
) {
  const [ready, setReady] = useState(false);
  const [routeState, setState] = useState<Exclude<
    State,
    { kind: "inbox" }
  > | null>(null);
  const [inboxError, setInboxError] = useState<Extract<
    State,
    { kind: "inbox" }
  > | null>(null);
  const [routing, setRouting] = useState<Routing>();
  const active = routeState ?? inboxError;
  const returnFocus = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (routeState || !returnFocus.current) return;
    restoreLinkFocus(returnFocus.current);
    returnFocus.current = null;
  }, [routeState]);
  const [waiting, setWaiting] = useState<{ id: string; count?: number }>();
  const subscribeAgain = useRef<(() => void) | null>(null);
  const current = useRef<Gate | null>(null);
  const publishedSequence = useRef(0);
  const pendingPost = useRef<Gate | null>(null);
  const observer = useRef<Awaited<
    ReturnType<typeof watchSystemChannelsLinks>
  > | null>(null);
  // The sign-in form and the link inbox both write the device's selected server.
  const lastSelection = useRef<Promise<unknown>>(Promise.resolve());
  const enqueueSelection = useCallback(<T,>(operation: () => Promise<T>) => {
    const next = lastSelection.current.then(operation, operation);
    lastSelection.current = next;
    return next;
  }, []);
  const pauseForServer = useCallback((serverUrl: string) => {
    const gate = current.current;
    const target = gate?.route?.target;
    if (
      gate &&
      (isPostTarget(target) || isChannelTarget(target)) &&
      target.serverUrl !== serverUrl
    ) {
      gate.controller?.abort();
      setState({
        kind: "paused",
        serverUrl: target.serverUrl,
      });
    }
  }, []);
  const connect = useCallback(
    (serverUrl: string, signal: AbortSignal) => {
      pauseForServer(serverUrl);
      return enqueueSelection(() => {
        signal.throwIfAborted();
        return connectInstallation(serverUrl);
      });
    },
    [enqueueSelection, pauseForServer],
  );
  const selectSaved = useCallback(
    (serverUrl: string) =>
      enqueueSelection(async () => {
        await selectInstallation(serverUrl);
        pauseForServer(serverUrl);
        reopen();
      }),
    [enqueueSelection, pauseForServer, reopen],
  );
  const restoreSaved = useCallback(
    (serverUrl: string, signal: AbortSignal) =>
      enqueueSelection(async () => {
        signal.throwIfAborted();
        const selection = await readInstallationSelection();
        signal.throwIfAborted();
        if (selection.selected !== serverUrl) {
          await selectInstallation(serverUrl);
          pauseForServer(serverUrl);
        }
        return selection.installations;
      }),
    [enqueueSelection, pauseForServer],
  );
  const finish = useCallback(
    (
      gate: Gate,
      outcome: "shown" | "dismissed" | "superseded",
      successor: Gate | null = null,
    ) => {
      if (current.current !== gate || gate.finishing) return;
      gate.finishing = true;
      gate.stopWatchingSource?.();
      const abort = outcome !== "shown";
      if (abort) {
        gate.controller?.abort();
        if (outcome === "dismissed" && gate.source?.origin.isConnected)
          returnFocus.current = gate.source.origin;
      }
      setState(null);
      setReady(true);
      // The host owns this write. A dismissed link must not race the next installation selection.
      const complete = () => {
        if (current.current === gate) current.current = successor;
        gate.finish();
      };
      const selection = gate.selecting;
      if (abort && selection) {
        void selection
          .then(
            () => {
              if (lastSelection.current === selection) reopen();
            },
            () => {},
          )
          .then(complete);
      } else complete();
    },
    [reopen],
  );
  const start = useCallback(
    async function startGate(gate: Gate, reload = false): Promise<void> {
      const first = !gate.controller;
      gate.stopWatchingSource?.();
      gate.controller?.abort();
      const controller = new AbortController();
      gate.controller = controller;
      const { signal } = controller;
      let launchingExternal = false;
      try {
        if (gate.source) await lastSelection.current.catch(() => {});
        signal.throwIfAborted();
        if (gate.source && !gate.route) {
          const { href, origin, reading } = gate.source;
          if (reading?.signal.aborted) {
            finish(gate, "superseded");
            return;
          }
          gate.route =
            gate.source.kind === "link" ? await routeChannelsLink(href) : null;
          signal.throwIfAborted();
          if (!origin.isConnected || reading?.signal.aborted) {
            finish(gate, "superseded");
            return;
          }
          if (!gate.route) {
            launchingExternal = true;
            await openExternalPostLink(href);
            if (!signal.aborted) finish(gate, "shown");
            return;
          }
        }
        let userId = gate.conversationScope.personalKind
          ? gate.membershipUserId
          : (first || gate.source) && gate.route?.status === "ready"
            ? gate.route.userId
            : undefined;
        const target = gate.route?.target;
        if (
          (!isPostTarget(target) && !isChannelTarget(target)) ||
          (gate.source &&
            target?.kind === "conversation" &&
            target.route === "messages")
        ) {
          setState({
            ...describeRejectedLink(target),
            id: gate.deliveryId,
            close: () => finish(gate, "dismissed"),
          });
          return;
        }
        const recipient = gate.recipient;
        if (recipient) {
          if (
            gate.route?.status !== "ready" ||
            gate.route.target.serverUrl !== recipient.serverUrl ||
            gate.route.userId !== recipient.userId
          ) {
            setState({ kind: "unavailable" });
            return;
          }
          userId = recipient.userId;
        }
        const proposed = gate.source?.reading;
        const reading =
          proposed?.serverUrl === target.serverUrl && proposed.userId === userId
            ? proposed
            : undefined;
        const sourceCancelled = () => {
          if (!reading?.signal.aborted) return false;
          finish(gate, "superseded");
          return true;
        };
        if (sourceCancelled()) return;
        const waitToken =
          !gate.source && isPostTarget(target) && gate.route?.status === "ready"
            ? first
              ? gate.waitToken
              : Symbol()
            : undefined;
        // An external link can be retried under the current login. A
        // notification always keeps its recorded recipient.
        const wait = waitToken
          ? { token: waitToken, expectedUserId: userId }
          : undefined;
        // A pending manual selection still owns the server picker. Only a
        // timed post for the open account can offer actions during this wait.
        if (!gate.source) {
          if (wait)
            setState({
              kind: "switching",
              serverUrl: target.serverUrl,
              checking: "manual",
              wait,
            });
          await lastSelection.current.catch(() => {});
          signal.throwIfAborted();
        }
        setState({
          kind: "switching",
          serverUrl: target.serverUrl,
          checking: first || wait ? "registry" : undefined,
          wait,
        });
        const { installations, selected } = await readInstallationSelection();
        signal.throwIfAborted();
        if (sourceCancelled()) return;
        if (!installations.includes(target.serverUrl)) {
          setState({ kind: "unavailable" });
          setReady(true);
          return;
        }
        if (
          gate.source &&
          first &&
          !gate.handoff &&
          !gate.source.origin.isConnected
        ) {
          finish(gate, "superseded");
          return;
        }
        if (selected !== target.serverUrl) {
          setState({ kind: "switching", serverUrl: target.serverUrl });
          const selection = enqueueSelection(() => {
            signal.throwIfAborted();
            return recipient?.pushSnapshot !== undefined
              ? selectInstallation(target.serverUrl, [
                  recipient.userId,
                  recipient.pushSnapshot,
                ])
              : selectInstallation(target.serverUrl);
          });
          gate.selecting = selection;
          try {
            await selection;
          } catch (error) {
            signal.throwIfAborted();
            if (
              recipient?.pushSnapshot === undefined ||
              error !== "unknown_installation"
            )
              throw error;
            setState({ kind: "unavailable" });
            return;
          } finally {
            if (gate.selecting === selection) gate.selecting = undefined;
          }
          signal.throwIfAborted();
        }
        if (selected !== target.serverUrl || reload) reopen();
        const sameAccount =
          selected === target.serverUrl && !reload ? reading : undefined;
        if (sameAccount) {
          const cancel = () => finish(gate, "superseded");
          sameAccount.signal.addEventListener("abort", cancel, { once: true });
          gate.stopWatchingSource = () =>
            sameAccount.signal.removeEventListener("abort", cancel);
        }
        let expected = target.postId;
        let matchedAccount = false;
        const request: SystemPostRequest = {
          deliveryId: gate.deliveryId,
          target,
          expectedUserId: userId,
          pushSnapshot: recipient?.pushSnapshot,
          ...(gate.source && { published: true }),
          publishedFromTeam: sameAccount?.sourceTeam,
          signal,
          matchesUser: (id) => {
            userId ??= id;
            if (userId !== id) return false;
            matchedAccount = true;
            if (gate.membershipUserId !== id) {
              gate.membershipUserId = id;
              gate.memberships.clear();
              gate.conversationScope = {};
            }
            return true;
          },
          get conversationScope() {
            return gate.conversationScope;
          },
          get confirmedMembership() {
            return [...gate.memberships.values()];
          },
          rememberMembership: (membership) => {
            if (matchedAccount && !signal.aborted && current.current === gate)
              gate.memberships.set(membership.kind, membership);
          },
          positioned: (channelId) => {
            if (signal.aborted || current.current !== gate) return;
            if (isChannelTarget(target) && expected === null && channelId)
              expected = channelId;
            gate.positioned = true;
          },
          shown: (id) => {
            if (signal.aborted || current.current !== gate || id !== expected)
              return;
            sameAccount?.shown();
            finish(gate, "shown");
          },
          showPendingActions: () => {
            if (signal.aborted || current.current !== gate) return;
            setState((current) =>
              current?.kind === "target" &&
              current.request === request &&
              !current.wait &&
              current.actions !== "retry"
                ? { ...current, actions: "retry" }
                : current,
            );
          },
          dismiss: () => {
            if (!signal.aborted) finish(gate, "dismissed");
          },
          handoffPublishedLink(href, origin, route) {
            if (
              signal.aborted ||
              current.current !== gate ||
              gate.finishing ||
              !matchedAccount ||
              !origin.isConnected ||
              !origin.closest(".private-channel-access[open]")
            )
              return;
            const next = makeGate(
              `published-${++publishedSequence.current}`,
              route,
              {
                kind: "link",
                href,
                origin,
              },
            );
            // The system inbox may deliver its next link as soon as this
            // request closes. Reserve the explicit successor before that.
            next.handoff = true;
            pendingPost.current = next;
            finish(gate, "dismissed", next);
            void gate.settled
              .then(async () => {
                if (current.current !== next) return;
                await startGate(next);
                await next.settled;
              })
              .finally(() => {
                if (pendingPost.current === next) pendingPost.current = null;
              });
          },
          stop: (kind, connection) => {
            if (signal.aborted || current.current !== gate) return;
            if (kind === "paused" && gate.source) {
              finish(gate, "dismissed");
              return;
            }
            controller.abort();
            if (kind === "unsupported")
              setState({
                kind,
                serverUrl: target.serverUrl,
                place:
                  target.kind === "conversation" ? target.route : "channels",
                id: gate.deliveryId,
                close: () => finish(gate, "dismissed"),
              });
            else
              setState({
                kind,
                serverUrl: target.serverUrl,
                ...(matchedAccount && {
                  memberships: [...gate.memberships.values()],
                }),
                offline: connection === "offline",
              });
          },
        };
        const switched = selected !== target.serverUrl;
        setState({
          kind: "target",
          request,
          installations,
          wait: switched ? undefined : wait,
          actions: switched || (!first && !wait) ? "decline" : undefined,
        });
      } catch {
        if (!signal.aborted) {
          if (
            gate.source &&
            ((!gate.handoff && !gate.source.origin.isConnected) ||
              gate.source.reading?.signal.aborted)
          ) {
            finish(gate, "superseded");
          } else {
            setState({
              kind: launchingExternal ? "external" : "failed",
              serverUrl: gate.route?.target.serverUrl,
            });
          }
        }
      } finally {
        if (!signal.aborted) setReady(true);
      }
    },
    [enqueueSelection, finish, reopen],
  );
  const run = useCallback(
    async (
      gate: Gate,
      inbox?: { signal: AbortSignal; decision: Promise<Decision> },
    ) => {
      while (current.current) {
        const busy = current.current.settled;
        const action = inbox
          ? await Promise.race([busy, inbox.decision])
          : await busy;
        if (action) return action;
        if (
          inbox?.signal.aborted ||
          (gate.source && pendingPost.current !== gate)
        )
          return;
      }
      if (gate.source && !gate.source.origin.isConnected) return;
      if (inbox) setRouting(undefined);
      current.current = gate;
      void start(gate);
      await gate.settled;
    },
    [start],
  );
  const openPublished = useCallback(
    (source: PublishedSource) => {
      const previous = pendingPost.current;
      if (
        previous?.source?.origin === source.origin &&
        previous.source.href === source.href &&
        previous.source.kind === source.kind
      )
        return;
      if (previous && current.current === previous)
        finish(previous, previous.positioned ? "shown" : "superseded");
      const gate = makeGate(
        `published-${++publishedSequence.current}`,
        null,
        source,
      );
      pendingPost.current = gate;
      void run(gate).finally(() => {
        if (pendingPost.current === gate) pendingPost.current = null;
      });
    },
    [finish, run],
  );
  const openPost = useCallback(
    (
      href: string,
      origin: HTMLAnchorElement,
      reading?: PublishedReadingProposal,
    ) => openPublished({ kind: "link", href, origin, reading }),
    [openPublished],
  );
  const openBookmark = useCallback(
    (target: BookmarkLinkTarget, origin: HTMLButtonElement) =>
      openPublished({ ...target, origin }),
    [openPublished],
  );
  useEffect(() => {
    const life = new AbortController();
    const { signal } = life;
    // Registry reads belong to the inbox. Reserve workspace navigation only
    // after the route is known, so a published link can still open meanwhile.
    const begin = async (link: SystemChannelsLink) => {
      try {
        while (!signal.aborted) {
          const waitToken = Symbol();
          const decision = new Promise<Decision>((decide) =>
            setRouting({ kind: "routing", link, waitToken, decide }),
          );
          const route = await Promise.race([link.resolveRoute(), decision]);
          if (signal.aborted || route === "dismiss") return;
          if (route === "retry") continue;
          // A published link can still own the workspace. Keep this inbox
          // entry cancellable until it actually acquires navigation.
          if (current.current)
            setRouting((pending) => pending && { ...pending, route });
          const action = await run(
            {
              ...makeGate(link.id, route),
              recipient: link.recipient,
              waitToken,
            },
            { signal, decision },
          );
          if (action !== "retry") return;
        }
      } finally {
        if (!signal.aborted) setRouting(undefined);
      }
    };
    function subscribe() {
      subscribeAgain.current = null;
      void watchSystemChannelsLinks(
        begin,
        (_error, id) => {
          if (!signal.aborted) {
            setInboxError({ kind: "inbox", id });
            setReady(true);
          }
        },
        signal,
        {
          onEmpty: () => setReady(true),
          onWaiting: (id, count) => setWaiting({ id, count }),
        },
      )
        .then((active) => {
          if (!signal.aborted) observer.current = active;
        })
        .catch(() => {
          if (!signal.aborted) {
            subscribeAgain.current = subscribe;
            setInboxError({ kind: "inbox" });
            setReady(true);
          }
        });
    }
    subscribe();
    return () => {
      life.abort();
      pendingPost.current = null;
      const gate = current.current;
      current.current = null;
      gate?.stopWatchingSource?.();
      gate?.controller?.abort();
      gate?.finish();
      subscribeAgain.current = null;
      observer.current = null;
    };
  }, [run]);
  const request = active?.kind === "target" ? active.request : undefined;
  const wait =
    active?.kind === "target" || active?.kind === "switching"
      ? active.wait
      : undefined;
  const [elapsed, setElapsed] = useState<symbol>();
  const deadline = routing?.waitToken ?? wait?.token;
  useEffect(() => {
    if (!deadline) return;
    const timer = window.setTimeout(() => setElapsed(deadline), 3000);
    return () => window.clearTimeout(timer);
  }, [deadline]);
  const installations =
    active?.kind === "target" ? active.installations : undefined;
  const entryResult: EntryLinkResult | undefined =
    active?.kind === "unknown" || active?.kind === "unsupported"
      ? {
          ...active,
          waiting: waiting?.id === active.id ? waiting.count : undefined,
        }
      : undefined;
  function dismiss() {
    if (active?.kind === "inbox") {
      if (active.id) observer.current?.dismiss(active.id);
      setInboxError(null);
    } else if (current.current) finish(current.current, "dismissed");
  }
  function retry(reload: boolean) {
    if (active?.kind === "inbox") {
      setInboxError(null);
      if (observer.current) observer.current.retry();
      else subscribeAgain.current?.();
    } else if (current.current) void start(current.current, reload);
  }
  const gate = current.current;
  const route = gate?.route;
  const signedOpening =
    !gate?.source &&
    route?.status === "sign_in_required" &&
    route.target.kind === "permalink";
  const openingStatus =
    active?.kind === "target" || active?.kind === "switching"
      ? "waiting"
      : active?.kind === "paused" && active.offline
        ? "offline"
        : active?.kind === "failed"
          ? "failed"
          : undefined;
  const membership =
    active && "memberships" in active && active.memberships
      ? membershipConfirmationText(active.memberships, language)
      : "";
  const opening: SignedLinkOpening | undefined =
    signedOpening && openingStatus
      ? {
          serverUrl: route.target.serverUrl,
          status: openingStatus,
          membership,
          retry: () => retry(false),
          dismiss,
        }
      : undefined;
  function notice(
    needsSignIn: boolean,
    {
      visibleServer,
      visibleUser,
      savedServers,
      blockingStartup,
    }: {
      visibleServer?: string | null;
      visibleUser?: string;
      savedServers?: readonly string[];
      blockingStartup?: boolean;
    } = {},
  ) {
    function isOpenAccountPost(resolved: Gate["route"] | undefined) {
      return (
        resolved?.status === "ready" &&
        resolved.userId === visibleUser &&
        resolved.target.serverUrl === visibleServer &&
        isPostTarget(resolved.target)
      );
    }
    const slowPost =
      wait !== undefined &&
      elapsed === wait.token &&
      !!visibleUser &&
      (wait.expectedUserId === undefined ||
        wait.expectedUserId === visibleUser) &&
      route?.target.serverUrl === visibleServer;
    const otherServer = Boolean(
      active?.kind === "target" &&
        visibleServer &&
        active.request.target.serverUrl !== visibleServer,
    );
    const quiet =
      !active ||
      (active.kind === "target" &&
        !active.actions &&
        !slowPost &&
        !needsSignIn &&
        !blockingStartup &&
        !otherServer) ||
      (active.kind === "switching" &&
        !slowPost &&
        (active.checking === "manual" ||
          (active.checking === "registry" &&
            !blockingStartup &&
            (!visibleServer || active.serverUrl === visibleServer))));
    const state = quiet ? routing : active;
    if (!state) return null;
    if (state.kind === "routing") {
      const { recipient, href } = state.link;
      if (
        elapsed !== state.waitToken ||
        !visibleServer ||
        !visibleUser ||
        (recipient &&
          (recipient.serverUrl !== visibleServer ||
            recipient.userId !== visibleUser))
      )
        return null;
      if (state.route === undefined) {
        const url = parseHttpPathUrl(href);
        if (!url || !savedServers) return null;
        const target = matchSavedChannelsLink(
          url,
          savedServers,
          recipient?.serverUrl,
        );
        if (target?.serverUrl !== visibleServer || !isPostTarget(target))
          return null;
      } else if (!isOpenAccountPost(state.route)) return null;
    }
    const pending = state.kind === "routing" ? state : undefined;
    const target = pending ? undefined : route?.target;
    const place =
      state.kind !== "inbox" &&
      isChannelTarget(target) &&
      (!gate?.source || target.route === "channels")
        ? (target.route === "messages" || gate?.conversationScope.personalKind
            ? conversationCopy
            : channelCopy)[language]
        : undefined;
    const text = { ...copy[language], ...place };
    const canRetry =
      pending !== undefined ||
      slowPost ||
      state.kind === "failed" ||
      state.kind === "external" ||
      state.kind === "paused" ||
      state.kind === "inbox" ||
      (state.kind === "target" && state.actions === "retry") ||
      otherServer;
    const address =
      state.kind === "target"
        ? state.request.target.serverUrl
        : "serverUrl" in state && state.kind !== "unsupported"
          ? state.serverUrl
          : undefined;
    const source =
      state.kind === "inbox" || pending ? undefined : current.current?.source;
    const message =
      state.kind === "target" || state.kind === "routing" || slowPost
        ? needsSignIn
          ? text.wait
          : text.paused
        : state.kind === "unsupported" && source
          ? text.publishedUnsupported
          : text[state.kind];
    const label =
      place?.label ??
      (language === "ru" ? "Ссылка на сообщение" : "Message link");
    const content = (
      <>
        {membership && `${membership} `}
        {message}
        {address && (
          <>
            {" "}
            <bdi>{address}</bdi>
          </>
        )}
      </>
    );
    const actions = (description?: string) => (
      <>
        {canRetry && (
          <button
            type="button"
            aria-describedby={description}
            onClick={() =>
              pending ? pending.decide("retry") : retry(otherServer)
            }
          >
            {text.retry}
          </button>
        )}
        {(state.kind !== "inbox" || state.id) && (
          <button
            type="button"
            aria-describedby={description}
            onClick={() => (pending ? pending.decide("dismiss") : dismiss())}
          >
            {text.close}
          </button>
        )}
      </>
    );
    const table = source?.origin.closest("dialog[open]");
    if (table && state.kind !== "switching" && state.kind !== "target")
      return (
        <TableLinkNotice label={label} dismiss={dismiss} actions={actions}>
          {content}
        </TableLinkNotice>
      );
    const role =
      state.kind === "target" ||
      state.kind === "routing" ||
      state.kind === "switching" ||
      (state.kind === "paused" && !state.offline)
        ? "status"
        : "alert";
    return (
      <FeedbackNotice label={label} actions={actions()} role={role}>
        {content}
      </FeedbackNotice>
    );
  }
  return {
    ready,
    request,
    installations,
    openPost,
    openBookmark,
    entryResult,
    notice,
    connect,
    selectSaved,
    restoreSaved,
    opening,
  };
}

function describeRejectedLink(
  target: RejectedTarget | undefined,
): RejectedLink {
  return target
    ? {
        kind: "unsupported",
        serverUrl: target.serverUrl,
        place: target.kind === "threads" ? "threads" : target.route,
      }
    : { kind: "unknown" };
}
