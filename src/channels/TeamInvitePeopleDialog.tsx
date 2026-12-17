import {
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isAndroid, isMobile } from "../build-platform.ts";
import { observeAnchoredMenu } from "../controls/anchored-menu.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { useFocusOnRemoval } from "../controls/use-focus-on-removal.ts";
import {
  DialogCloseButton,
  useDialogViewport,
  useModalDialog,
  WindowDialog,
} from "../controls/WindowDialog.tsx";
import { releaseAbortSignal } from "../device/abort-signal.ts";
import type { EntryLanguage } from "../entry/language.ts";
import {
  type NameFormat,
  teammateName,
} from "../mattermost/channel-profiles.ts";
import { teamInviteEmail } from "../mattermost/team-email-invite.ts";
import {
  TeamCandidatePolicyUnavailable,
  teamMemberAdditionLimit,
} from "../mattermost/team-member-addition.ts";
import { ContextPanelHeader } from "./ContextPanelHeader.tsx";
import { InvitationLinkBlock } from "./InvitationLinkBlock.tsx";
import { ProfileAvatar } from "./ProfileAvatar.tsx";
import { initials } from "./profile-initials.ts";
import { SearchMark } from "./SearchMark.tsx";
import { teamInviteCopy } from "./TeamInviteLinkDialog.tsx";
import {
  accountTeamInvites,
  pendingTeamInvites,
} from "./team-invite-additions.ts";
import { teamInviteEmailCopy } from "./team-invite-email-copy.ts";
import { teamInviteGuestCopy } from "./team-invite-guest-copy.ts";
import { useChannelListControls } from "./use-channel-list-controls.tsx";
import { useChannelListPages } from "./use-channel-list-pages.ts";
import { useGuestInviteChannelCatalog } from "./use-guest-invite-channel-catalog.ts";
import { useTeamInviteLink } from "./use-team-invite-link.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { type WorkspaceRead, workspaceFailure } from "./workspace-data.ts";
import "./context-panel.css";
import "./team-invite-people-dialog.css";

const invitePeopleCopy = {
  en: {
    add: "Add",
    check: "Check",
    search: "Find people",
    placeholder: "Name or @username",
    prompt: "Find people who aren’t in the team yet.",
    empty: "No matching people outside the team.",
    denied: "You don’t have permission to add people to this team.",
    policyUnavailable: "Use Mattermost Web to find people for this team.",
    offline: "Connect to the internet to find people.",
    loading: "Searching…",
    more: "Show more",
    sending: "Adding…",
    checking: "Checking…",
    checkFailed: "Couldn’t check membership. Try again.",
    selected: (count: number) => `Selected: ${count}`,
    added: (count: number) => `Added to the team: ${count}`,
    mixed: (added: number, failed: number) =>
      `Added: ${added}. Couldn’t add: ${failed}.`,
    unknown: (count: number) => `Unconfirmed: ${count}`,
    confirmedRow: "In the team",
    failedRow: "Couldn’t add",
    unknownRow: "Result unconfirmed",
    limit: `You can select up to ${teamMemberAdditionLimit} people.`,
  },
  ru: {
    add: "Добавить",
    check: "Проверить",
    search: "Поиск людей",
    placeholder: "Имя или @имя пользователя",
    prompt: "Найдите людей, которых нет в команде.",
    empty: "Нет подходящих людей вне команды.",
    denied: "У вас нет права добавлять людей в эту команду.",
    policyUnavailable: "Ищите людей для этой команды в веб-версии Mattermost.",
    offline: "Подключитесь к сети, чтобы найти людей.",
    loading: "Ищем…",
    more: "Показать ещё",
    sending: "Добавляем…",
    checking: "Проверяем…",
    checkFailed: "Не удалось проверить членство. Повторите проверку.",
    selected: (count: number) => `Выбрано: ${count}`,
    added: (count: number) => `Участников добавлено: ${count}`,
    mixed: (added: number, failed: number) =>
      `Добавлено: ${added}. Не удалось добавить: ${failed}.`,
    unknown: (count: number) => `Результат не подтверждён: ${count}`,
    confirmedRow: "В команде",
    failedRow: "Не удалось добавить",
    unknownRow: "Результат не подтверждён",
    limit: `Можно выбрать до ${teamMemberAdditionLimit} человек.`,
  },
};

type Profile = Awaited<
  ReturnType<WorkspaceConnection["searchTeamMemberCandidates"]>
>[number];
const candidateId = (profile: Profile) => profile.id;

type Connection = Pick<
  WorkspaceConnection,
  | "lifetime"
  | "rid"
  | "readTeamInviteLink"
  | "searchTeamMemberCandidates"
  | "addTeamMembers"
  | "inviteTeamEmails"
  | "inviteTeamGuests"
  | "readGuestInviteChannelPolicies"
  | "readGuestInvitePublicChannelEligibility"
  | "readTeamInviteMemberships"
  | "searchGuestInviteChannels"
>;

type GuestChannel = { id: string; displayName: string };
type GuestChannelChoice = GuestChannel & {
  source: "joined" | "public";
  eligibleAt: number;
  fromSearch: boolean;
};
type GuestChannelCheck =
  | { status: "checking" | "failed" }
  | { status: "lost"; blockedThrough: number };
type GuestInvite = {
  allowed: boolean;
  channels: readonly (GuestChannel & { name: string })[];
  currentChannel: string | null;
  publicSearchAllowed?: boolean;
  status: WorkspaceRead<unknown>["status"];
  retry: () => void;
};

export function TeamInvitePeopleDialog({
  account,
  teamId,
  name,
  nameFormat,
  language,
  allowed,
  showLink,
  linkAllowed,
  accessClosure,
  invalidatedUrls,
  unverifiedUrl,
  emailAllowed,
  confirmedEmailPolicy,
  showMembers = true,
  guest,
  online,
  opener,
  close,
  report,
  sessionIssue,
}: {
  account: Connection;
  teamId: string;
  name: string;
  nameFormat: NameFormat;
  language: EntryLanguage;
  allowed: boolean;
  showLink: boolean;
  linkAllowed: boolean;
  accessClosure?: boolean;
  invalidatedUrls?: ReadonlySet<string>;
  unverifiedUrl?: string;
  emailAllowed?: boolean;
  confirmedEmailPolicy?: object;
  showMembers?: boolean;
  guest?: GuestInvite;
  online: boolean;
  opener: HTMLButtonElement;
  close: () => void;
  report: (message: string, confirmed: boolean) => void;
  sessionIssue: (issue: "session" | "unauthorized") => void;
}) {
  const text = invitePeopleCopy[language];
  const emailText = teamInviteEmailCopy[language];
  const guestText = teamInviteGuestCopy[language];
  const linkText = teamInviteCopy[language];
  const id = useId();
  const teamLabel = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const editChannels = useRef<HTMLButtonElement>(null);
  const channelsHeading = useRef<HTMLHeadingElement>(null);
  const focusChooserOnRemoval = useFocusOnRemoval(channelsHeading);
  const tabs = useRef<HTMLDivElement>(null);
  const [mode, setMode] = useState<"members" | "guests">(
    showMembers ? "members" : "guests",
  );
  const invitingGuests = mode === "guests";
  const [openedWithoutMemberAdd] = useState(showLink && !allowed);
  const memberLinkOnly = openedWithoutMemberAdd && !allowed && !invitingGuests;
  const [offeredGuests, setOfferedGuests] = useState(guest?.allowed === true);
  if (guest?.allowed && !offeredGuests) setOfferedGuests(true);
  const showTabs = showMembers && offeredGuests;
  const [choosingChannels, setChoosingChannels] = useState(false);
  const [guestDefaultPending, setGuestDefaultPending] = useState(true);
  const [pickedGuestChannels, setPickedGuestChannels] = useState<
    ReadonlyMap<string, GuestChannelChoice>
  >(() => new Map());
  const [guestChannelChecks, setGuestChannelChecks] = useState<
    ReadonlyMap<string, GuestChannelCheck>
  >(() => new Map());
  const publicChannelRequests = useRef(new Map<string, AbortController>());
  const [memberEmails, setMemberEmails] = useState(() => new Set<string>());
  const [guestEmails, setGuestEmails] = useState(() => new Set<string>());
  const [memberMail, setMemberMail] = useState(
    () => new Map<string, MailOutcome>(),
  );
  const [guestMail, setGuestMail] = useState(
    () => new Map<string, MailOutcome>(),
  );
  const [pickedEmails, setPickedEmails] = invitingGuests
    ? [guestEmails, setGuestEmails]
    : [memberEmails, setMemberEmails];
  const mailResults = invitingGuests ? guestMail : memberMail;
  const [guestUnavailable, setGuestUnavailable] = useState(false);
  const [guestRecipientChannels, setGuestRecipientChannels] = useState(
    () => new Map<string, number>(),
  );
  const accountInvites = accountTeamInvites(account.lifetime);
  const emailPolicy = confirmedEmailPolicy ?? accountInvites.emailPolicy;
  const { disabledEmailPolicy } = accountInvites;
  useLayoutEffect(() => {
    if (confirmedEmailPolicy) accountInvites.emailPolicy = confirmedEmailPolicy;
  }, [accountInvites, confirmedEmailPolicy]);
  const [confirmingResend, setConfirmingResend] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const checkButton = useRef<HTMLButtonElement>(null);
  const restoreCheckFocus = useRef(false);
  const scroll = useRef<HTMLDivElement>(null);
  const feedback = useRef<HTMLDivElement>(null);
  const operation = useRef<AbortController | null>(null);
  const [memberQuery, setMemberQuery] = useState("");
  const [guestQuery, setGuestQuery] = useState("");
  const [query, setQuery] = invitingGuests
    ? [guestQuery, setGuestQuery]
    : [memberQuery, setMemberQuery];
  const [selected, setSelected] = useState(() => new Map<string, Profile>());
  const [outcomes, setOutcomes] = useState(
    () => new Map<string, "added" | "failed">(),
  );
  const [latestResult, setLatestResult] = useState({
    added: 0,
    failed: 0,
    revealPending: false,
  });
  const [submitted, setSubmitted] = useState(() => new Map<string, Profile>());
  const [working, setWorking] = useState<"add" | "check" | null>(null);
  const [policyUnavailable, setPolicyUnavailable] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const teamInvites = pendingTeamInvites(account.lifetime, teamId);
  const { pending } = teamInvites;
  const term = memberQuery.trim().replace(/^@/u, "").trim();
  const canAdd = allowed && !policyUnavailable;
  const emailDisabled =
    disabledEmailPolicy !== null && disabledEmailPolicy === emailPolicy;
  const canSendAsMember = emailAllowed === true && allowed && !emailDisabled;
  const [offeredEmail, setOfferedEmail] = useState(emailAllowed === true);
  if (emailAllowed === true && !offeredEmail) setOfferedEmail(true);
  useLayoutEffect(() => {
    if (canSendAsMember || working === "add" || !memberEmails.size) return;
    setMemberEmails(new Set());
    if (!invitingGuests && confirmingResend) {
      setConfirmingResend(false);
      queueMicrotask(() => addButton.current?.focus({ preventScroll: true }));
    }
  }, [
    canSendAsMember,
    working,
    memberEmails.size,
    invitingGuests,
    confirmingResend,
  ]);
  const guestAllowed = guest?.allowed === true && !guestUnavailable;
  const publicSearchActive =
    guestAllowed && choosingChannels && guest?.publicSearchAllowed === true;
  const guestCatalog = useGuestInviteChannelCatalog({
    account,
    teamId,
    enabled:
      guestAllowed &&
      (invitingGuests || !guestDefaultPending || pickedGuestChannels.size > 0),
    online,
    searchActive: publicSearchActive,
    sessionIssue,
  });
  const guestPolicyState = guestCatalog.policies.state;
  const joinedPolicies = guestPolicyState.value?.byId;
  const joinedPolicyStartedAt = guestPolicyState.value?.startedAt ?? 0;
  const joinedPolicyObservedAt = guestPolicyState.value?.observedAt ?? 0;
  const channelQueryText = guestCatalog.query.trim();
  const channelQuery = channelQueryText.toLocaleLowerCase(language);
  const { search: publicSearch, channelRevision } = guestCatalog;
  const searchMatches =
    guest?.publicSearchAllowed && publicSearch?.query === channelQueryText
      ? publicSearch.items.filter(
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
    const searchAt = guest?.publicSearchAllowed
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
    guest?.channels.filter(({ id: channelId }) => {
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
  if (
    guestDefaultPending &&
    guestPolicyState.status === "ready" &&
    (guest?.status === "ready" || Boolean(guest?.channels.length))
  ) {
    setGuestDefaultPending(false);
    const current = joinedGuestChannels.find(
      ({ id: channelId }) => channelId === guest?.currentChannel,
    );
    if (
      current &&
      joinedPolicies?.get(current.id) === false &&
      !pickedGuestChannels.has(current.id) &&
      guestChannelChecks.get(current.id)?.status !== "lost"
    )
      setPickedGuestChannels(
        new Map<string, GuestChannelChoice>([
          [
            current.id,
            {
              id: current.id,
              displayName: current.displayName,
              source: "joined",
              eligibleAt: joinedPolicyStartedAt,
              fromSearch: false,
            },
          ],
          ...pickedGuestChannels,
        ]),
      );
  }
  const guestChannels = [...pickedGuestChannels.values()].filter(
    (channel) =>
      guestChannelChecks.get(channel.id)?.status !== "lost" &&
      (joinedPolicies?.has(channel.id) || channel.source === "joined"
        ? joinedGuestChannelIds.has(channel.id)
        : guest?.publicSearchAllowed === true),
  );
  const selectedGuestChannelIds = new Set(guestChannels.map(({ id }) => id));
  const publicGuestChannels = guestChannels.filter(
    ({ id: channelId, source }) =>
      source === "public" && !joinedPolicies?.has(channelId),
  );
  const checkingGuestSelection =
    (guestPolicyState.status === "refreshing" &&
      guestChannels.length > publicGuestChannels.length) ||
    publicGuestChannels.some(
      ({ id: channelId }) =>
        guestChannelChecks.get(channelId)?.status === "checking",
    );
  const guestSelectionFailed = publicGuestChannels.some(
    ({ id: channelId }) =>
      guestChannelChecks.get(channelId)?.status === "failed",
  );
  const guestChannelsFailed =
    guestSelectionFailed ||
    guest?.status === "network" ||
    guest?.status === "storage" ||
    guestPolicyState.status === "network" ||
    guestPolicyState.status === "storage";
  const joinedMatches = joinedGuestChannels.filter(
    ({ name, displayName }) =>
      displayName.toLocaleLowerCase(language).includes(channelQuery) ||
      name.toLocaleLowerCase(language).includes(channelQuery),
  );
  const publicMatches = searchMatches.filter(
    ({ id: channelId }) => !joinedPolicies?.has(channelId),
  );
  const publicChannelOptions = [
    ...publicGuestChannels,
    ...publicMatches.filter(({ id }) => !selectedGuestChannelIds.has(id)),
  ];
  useLayoutEffect(() => {
    const denials = new Map<string, number>();
    if (guestPolicyState.status === "ready") {
      for (const { id, eligibleAt } of pickedGuestChannels.values()) {
        if (
          joinedPolicies?.get(id) === true &&
          eligibleAt <= joinedPolicyObservedAt
        )
          denials.set(id, joinedPolicyObservedAt);
      }
    }
    if (
      publicSearchActive &&
      publicSearch?.status === "ready" &&
      publicSearch.query === channelQueryText
    ) {
      for (const { id, membershipGoverned, observedAt } of publicSearch.items) {
        const picked = pickedGuestChannels.get(id);
        if (
          membershipGoverned &&
          (picked ? picked.eligibleAt <= observedAt : joinedPolicies?.has(id))
        )
          denials.set(id, Math.max(observedAt, denials.get(id) ?? 0));
      }
    }
    if (!denials.size) return;
    setGuestChannelChecks((checks) => {
      let next: Map<string, GuestChannelCheck> | undefined;
      for (const [channelId, blockedThrough] of denials) {
        const previous = checks.get(channelId);
        if (
          previous?.status === "lost" &&
          previous.blockedThrough >= blockedThrough
        )
          continue;
        next ??= new Map(checks);
        next.set(channelId, { status: "lost", blockedThrough });
      }
      return next ?? checks;
    });
  }, [
    publicSearchActive,
    publicSearch,
    channelQueryText,
    pickedGuestChannels,
    guestPolicyState.status,
    joinedPolicies,
    joinedPolicyObservedAt,
  ]);
  const canSend = invitingGuests ? guestAllowed : canSendAsMember;
  const emailMode = invitingGuests || canSend;
  const missingChannels = pickedGuestChannels.size > guestChannels.length;
  const notice = invitingGuests
    ? !online
      ? text.offline
      : guestAllowed
        ? null
        : guestText.denied
    : !canAdd
      ? policyUnavailable
        ? text.policyUnavailable
        : text.denied
      : !online
        ? text.offline
        : null;
  const typedEmail = canSend ? teamInviteEmail(query) : null;
  const emails = new Set([
    ...(typedEmail ? [typedEmail] : []),
    ...mailResults.keys(),
    ...pickedEmails,
  ]);
  const acceptedMail = [...mailResults.values()].filter(
    (value) => value === "accepted",
  ).length;
  const failedMail = [...mailResults.values()].filter(
    (value) => value === "refused",
  ).length;
  const refusedResends = [...mailResults.values()].filter(
    (value) => value === "retryRefused",
  ).length;
  const unknownMail = mailResults.size - acceptedMail - failedMail;
  const mailMessage = mailResults.size
    ? emailText.outcome(acceptedMail, failedMail, unknownMail)
    : "";
  const resendMessage = refusedResends
    ? emailText.refusedResends(refusedResends)
    : "";
  const otherMail = invitingGuests ? memberMail : guestMail;
  const link = useTeamInviteLink({
    account,
    teamId,
    allowed: showLink && linkAllowed,
    online,
    accessClosure,
    invalidatedUrls,
    unverifiedUrl,
    sessionIssue,
  });
  const reading = useChannelListPages({
    channelId: teamId,
    query: term,
    online: online && canAdd && Boolean(term),
    keepRowsOffline: true,
    owner: account,
    id: candidateId,
    async load(page, signal) {
      try {
        const rows = await account.searchTeamMemberCandidates(
          teamId,
          term,
          signal,
        );
        return { page, rows, next: null };
      } catch (error) {
        signal.throwIfAborted();
        if (!(error instanceof TeamCandidatePolicyUnavailable)) throw error;
        setPolicyUnavailable(true);
        setSelected(new Map());
        return { page, rows: [], next: null };
      }
    },
    sessionIssue,
  });
  const controls = useChannelListControls({
    reading,
    scroll,
    heading,
    search,
    automatic: false,
    language,
    copy: text,
    online: online && canAdd && Boolean(term),
    empty: { title: text.empty },
  });
  useModalDialog(
    dialog,
    isMobile || openedWithoutMemberAdd ? heading : search,
    {
      preventScroll: true,
    },
  );
  useDialogViewport(dialog);
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!node || isMobile) return;
    return observeAnchoredMenu(node, () => ({
      element: opener,
      align: "left",
    }));
  }, [opener]);
  useLayoutEffect(() => () => operation.current?.abort(), []);
  useLayoutEffect(() => {
    const requests = publicChannelRequests.current;
    return () => {
      for (const request of requests.values()) request.abort();
      requests.clear();
    };
  }, []);
  useLayoutEffect(() => {
    const pane = scroll.current;
    const summary = feedback.current;
    if (!isMobile || !latestResult.revealPending || !pane || !summary) return;
    const viewport = pane.getBoundingClientRect();
    const bounds = summary.getBoundingClientRect();
    if (bounds.top < viewport.top || bounds.bottom > viewport.bottom)
      pane.scrollTop += bounds.top - viewport.top;
  }, [latestResult]);

  const closeEndedAccount = useEffectEvent(() => finish());
  useLayoutEffect(() => {
    const lifetime = account.lifetime;
    if (lifetime.aborted) {
      closeEndedAccount();
      return;
    }
    const close = () => closeEndedAccount();
    lifetime.addEventListener("abort", close);
    return () => lifetime.removeEventListener("abort", close);
  }, [account.lifetime]);

  useLayoutEffect(() => {
    if (choosingChannels)
      channelsHeading.current?.focus({ preventScroll: true });
  }, [choosingChannels]);

  function closeChannels() {
    discardUnavailableGuestChannels();
    setChoosingChannels(false);
    queueMicrotask(() =>
      (editChannels.current ?? heading.current)?.focus({ preventScroll: true }),
    );
  }

  function dismiss() {
    if (choosingChannels) {
      closeChannels();
      return;
    }
    if (working === "add" && pickedEmails.size) return;
    operation.current?.abort();
    const outstanding =
      unknownMail + [...otherMail.values()].filter(mayHaveSent).length;
    const refused =
      refusedResends +
      [...otherMail.values()].filter((value) => value === "retryRefused")
        .length;
    const mailFeedback = [
      working === "add" && (acceptedMail || failedMail)
        ? emailText.closeReceipt(acceptedMail, failedMail)
        : "",
      refused ? emailText.refusedResends(refused) : "",
      outstanding ? emailText.outstanding(outstanding) : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (mailFeedback || pending.size)
      report(
        [
          pending.size
            ? `${text.unknown(pending.size)}${mailFeedback ? "." : ""}`
            : "",
          mailFeedback,
        ]
          .filter(Boolean)
          .join(" "),
        false,
      );
    finish();
  }

  function finish() {
    link.cancel();
    dialog.current?.close();
    close();
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }

  const busy = working !== null || !online;
  const addBlocked =
    busy ||
    choosingChannels ||
    (invitingGuests
      ? !canSend ||
        !pickedEmails.size ||
        !guestChannels.length ||
        missingChannels ||
        checkingGuestSelection
      : (!selected.size && !pickedEmails.size) ||
        (selected.size > 0 && (!canAdd || Boolean(teamInvites.write))) ||
        (pickedEmails.size > 0 && !canSend));
  const checkBlocked = busy || invitingGuests || !pending.size;
  const showCheck =
    !invitingGuests &&
    !choosingChannels &&
    pending.size >
      (working === "add" ? (teamInvites.write?.recipients.size ?? 0) : 0);
  useLayoutEffect(() => {
    if (showCheck || !restoreCheckFocus.current) return;
    restoreCheckFocus.current = false;
    const target = addBlocked ? heading.current : addButton.current;
    target?.focus({ preventScroll: true });
  }, [showCheck, addBlocked]);

  function invite() {
    if (addBlocked || operation.current) return;
    if (
      [...pickedEmails].some(
        (email) =>
          mayHaveSent(mailResults.get(email)) ||
          mayHaveSent(otherMail.get(email)) ||
          otherMail.get(email) === "accepted",
      )
    ) {
      setConfirmingResend(true);
      return;
    }
    sendSelection();
  }

  function sendSelection() {
    if (invitingGuests) void submitGuests();
    else void submit(false);
  }

  function discardUnavailableGuestChannels() {
    if (guestAllowed && missingChannels)
      setPickedGuestChannels(
        new Map(guestChannels.map((channel) => [channel.id, channel])),
      );
  }

  function recheckSelectedPublicChannels() {
    if (!guestAllowed || !guest?.publicSearchAllowed || !online) return;
    for (const { id: channelId } of publicGuestChannels)
      void checkSelectedPublicChannel(channelId);
  }

  async function checkSelectedPublicChannel(channelId: string) {
    const requests = publicChannelRequests.current;
    if (requests.has(channelId)) return;
    const abort = new AbortController();
    const { signal } = abort;
    requests.set(channelId, abort);
    setGuestChannelChecks((checks) =>
      new Map(checks).set(channelId, { status: "checking" }),
    );
    const finishCheck = (result?: GuestChannelCheck) =>
      setGuestChannelChecks((checks) => {
        if (checks.get(channelId)?.status !== "checking") return checks;
        const next = new Map(checks);
        if (result) next.set(channelId, result);
        else next.delete(channelId);
        return next;
      });
    try {
      const eligible = await account.readGuestInvitePublicChannelEligibility(
        teamId,
        channelId,
        signal,
      );
      signal.throwIfAborted();
      finishCheck(
        eligible
          ? undefined
          : { status: "lost", blockedThrough: channelRevision.current },
      );
    } catch (reason) {
      if (signal.aborted) return;
      const issue = workspaceFailure(reason, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
      finishCheck({ status: "failed" });
    } finally {
      if (requests.get(channelId) === abort) requests.delete(channelId);
    }
  }

  function retryGuestChannels() {
    guest?.retry();
    guestCatalog.policies.retry();
    recheckSelectedPublicChannels();
  }

  function guestChannelChoice(
    { id: channelId, displayName }: GuestChannel,
    source: GuestChannelChoice["source"],
  ) {
    return (
      <label key={channelId} className="recipient-picker__row">
        <input
          ref={focusChooserOnRemoval}
          type="checkbox"
          checked={selectedGuestChannelIds.has(channelId)}
          onChange={(event) => {
            const checked = event.currentTarget.checked;
            if (
              checked &&
              guestChannelChecks.get(channelId)?.status === "lost"
            ) {
              const requests = publicChannelRequests.current;
              requests.get(channelId)?.abort();
              requests.delete(channelId);
              setGuestChannelChecks((checks) => {
                const next = new Map(checks);
                next.delete(channelId);
                return next;
              });
            }
            setPickedGuestChannels((picked) => {
              const next = new Map(picked);
              if (checked)
                next.set(channelId, {
                  id: channelId,
                  displayName,
                  source,
                  ...channelEligibility(channelId),
                });
              else next.delete(channelId);
              return next;
            });
          }}
        />
        <span className="recipient-picker__person">{displayName}</span>
      </label>
    );
  }

  function beginOperation(kind: "add" | "check") {
    const controller = new AbortController();
    operation.current = controller;
    setWorking(kind);
    return {
      controller,
      signal: AbortSignal.any([controller.signal, account.lifetime]),
    };
  }

  function endOperation(controller: AbortController, signal: AbortSignal) {
    releaseAbortSignal(signal);
    if (operation.current === controller) operation.current = null;
    if (!signal.aborted) setWorking(null);
  }

  function watchSession<Receipt extends { kind: string }>(
    request: Promise<Receipt>,
    requestSignal: AbortSignal,
  ) {
    return request.then(
      (receipt) => {
        if (receipt.kind === "unauthorized" && !account.lifetime.aborted)
          sessionIssue("unauthorized");
        return receipt;
      },
      (error: unknown) => {
        if (!requestSignal.aborted) {
          const issue = workspaceFailure(error, "network");
          if (issue === "session" || issue === "unauthorized")
            sessionIssue(issue);
        }
        throw error;
      },
    );
  }

  function applyMailReceipt(
    next: Map<string, MailOutcome>,
    previous: ReadonlyMap<string, MailOutcome>,
    addresses: readonly string[],
    receipt: Awaited<ReturnType<Connection["inviteTeamEmails"]>>,
  ) {
    function record(email: string, outcome: MailOutcome) {
      next.set(
        email,
        outcome === "refused" && mayHaveSent(previous.get(email))
          ? "retryRefused"
          : outcome,
      );
    }
    if (receipt.kind === "results") {
      for (const [email, outcome] of receipt.results) record(email, outcome);
    } else if (
      receipt.kind === "refused" ||
      receipt.kind === "disabled" ||
      receipt.kind === "unauthorized"
    ) {
      for (const email of addresses) record(email, "refused");
    }
  }

  async function submit(checking: boolean) {
    if (
      (checking ? checkBlocked : addBlocked) ||
      operation.current ||
      account.lifetime.aborted
    )
      return;
    const recipients = new Map(checking ? pending : selected);
    const addresses = checking ? [] : [...memberEmails];
    const deliver = addresses.length > 0;
    const { controller, signal } = beginOperation(checking ? "check" : "add");
    setCheckFailed(false);
    setLatestResult({ added: 0, failed: 0, revealPending: false });
    const next = new Map(outcomes);
    const verified = new Map<string, "added" | "failed">();
    const remaining = new Map(selected);
    const nextMail = new Map(memberMail);
    function publishMembership() {
      const result = { added: 0, failed: 0 };
      for (const [userId, outcome] of verified) {
        pending.delete(userId);
        next.set(userId, outcome);
        result[outcome]++;
      }
      if (
        checking &&
        !pending.size &&
        document.activeElement === checkButton.current
      )
        restoreCheckFocus.current = true;
      setOutcomes(next);
      setLatestResult({
        ...result,
        revealPending: !checking && verified.size < recipients.size,
      });
      if (!checking) setSelected(remaining);
    }
    for (const address of addresses) nextMail.set(address, "unconfirmed");
    setSubmitted(new Map([...submitted, ...recipients]));
    // Record the write before dispatch so leaving the team cannot replay it.
    if (!checking) {
      for (const [userId, profile] of recipients) pending.set(userId, profile);
      remaining.clear();
    }
    try {
      if (checking) {
        const earlierWrite = teamInvites.write;
        const receipt = earlierWrite && (await earlierWrite.receipt);
        signal.throwIfAborted();
        if (receipt?.kind === "unauthorized") {
          sessionIssue("unauthorized");
          return;
        }
        const unresolved: string[] = [];
        for (const userId of recipients.keys()) {
          const result =
            receipt?.kind === "results"
              ? receipt.results.get(userId)
              : undefined;
          if (result?.kind === "added") verified.set(userId, "added");
          else if (
            result?.kind === "refused" ||
            (receipt?.kind === "refused" &&
              earlierWrite?.recipients.has(userId))
          )
            verified.set(userId, "failed");
          else unresolved.push(userId);
        }
        if (unresolved.length) {
          try {
            const observed = await account.readTeamInviteMemberships(
              teamId,
              unresolved,
              signal,
            );
            for (const userId of observed) verified.set(userId, "added");
          } catch (error) {
            signal.throwIfAborted();
            const issue = workspaceFailure(error, "network");
            if (issue === "session" || issue === "unauthorized") throw error;
            setCheckFailed(true);
          }
        }
        signal.throwIfAborted();
        if (teamInvites.write === earlierWrite) teamInvites.write = undefined;
      } else {
        const write = recipients.size
          ? watchSession(
              account.addTeamMembers(
                teamId,
                [...recipients.keys()],
                account.lifetime,
              ),
              account.lifetime,
            )
          : undefined;
        if (write) teamInvites.write = { recipients, receipt: write };
        const membership = write
          ?.then((result) => {
            if (signal.aborted) return;
            if (result.kind === "results") {
              for (const [userId, outcome] of result.results) {
                if (outcome.kind === "unconfirmed") continue;
                verified.set(
                  userId,
                  outcome.kind === "added" ? "added" : "failed",
                );
              }
            } else if (result.kind === "refused") {
              for (const userId of recipients.keys())
                verified.set(userId, "failed");
            }
          })
          .finally(() => {
            if (signal.aborted) return;
            if (teamInvites.write?.receipt === write)
              teamInvites.write = undefined;
            publishMembership();
          });
        const sendEmail = deliver
          ? watchSession(
              account.inviteTeamEmails(teamId, addresses, signal),
              signal,
            )
              .then((result) => {
                if (
                  result.kind === "disabled" &&
                  !account.lifetime.aborted &&
                  accountInvites.emailPolicy === emailPolicy
                )
                  accountInvites.disabledEmailPolicy = emailPolicy;
                applyMailReceipt(nextMail, memberMail, addresses, result);
              })
              .finally(() => {
                if (signal.aborted) return;
                setMemberEmails(new Set());
                setMemberMail(new Map(nextMail));
              })
          : undefined;
        await Promise.allSettled([membership, sendEmail]);
      }
    } catch (error) {
      if (signal.aborted) return;
      teamInvites.write = undefined;
      verified.clear();
      const issue = workspaceFailure(error, "network");
      if (issue === "session" || issue === "unauthorized") sessionIssue(issue);
    } finally {
      endOperation(controller, signal);
    }
    if (signal.aborted) return;
    if (checking) publishMembership();
    const added = [...next.values()].filter(
      (value) => value === "added",
    ).length;
    const accepted = [...nextMail.values()].filter(
      (value) => value === "accepted",
    ).length;
    if (
      (added || accepted) &&
      !pending.size &&
      !remaining.size &&
      !guestEmails.size &&
      !guestMail.size &&
      !guestQuery &&
      (!memberEmails.size || deliver) &&
      accepted === nextMail.size &&
      [...next.values()].every((value) => value === "added")
    ) {
      report(
        accepted ? emailText.completed(added, accepted) : text.added(added),
        true,
      );
      finish();
    }
  }

  async function submitGuests() {
    if (addBlocked || operation.current || account.lifetime.aborted) return;
    const addresses = [...guestEmails];
    const channels = guestChannels.map((channel) => channel.id);
    const { controller, signal } = beginOperation("add");
    const nextMail = new Map(guestMail);
    for (const address of addresses) nextMail.set(address, "unconfirmed");
    try {
      const result = await watchSession(
        account.inviteTeamGuests(teamId, channels, addresses, signal),
        signal,
      );
      signal.throwIfAborted();
      if (result.kind === "disabled") setGuestUnavailable(true);
      if (result.kind === "refused") retryGuestChannels();
      applyMailReceipt(nextMail, guestMail, addresses, result);
    } catch {
      // A rejected request leaves its delivery unconfirmed.
      if (signal.aborted) return;
    } finally {
      endOperation(controller, signal);
    }
    if (signal.aborted) return;
    setGuestEmails(new Set());
    setGuestMail(nextMail);
    const counts = new Map(guestRecipientChannels);
    for (const address of addresses) counts.set(address, channels.length);
    setGuestRecipientChannels(counts);
    const accepted = [...nextMail.values()].filter(
      (value) => value === "accepted",
    ).length;
    if (
      accepted &&
      accepted === nextMail.size &&
      !selected.size &&
      !pending.size &&
      !memberEmails.size &&
      !outcomes.size &&
      !memberMail.size &&
      !memberQuery
    ) {
      report(guestText.completed(accepted), true);
      finish();
    }
  }

  const rows = new Map([
    ...(canAdd && term
      ? reading.rows.map((profile) => [profile.id, profile] as const)
      : []),
    ...selected,
    ...submitted,
    ...pending,
  ]);
  const pickedCount = (invitingGuests ? 0 : selected.size) + pickedEmails.size;
  const atLimit = pickedCount >= teamMemberAdditionLimit;
  const countMessage =
    !invitingGuests && pending.size
      ? text.unknown(pending.size)
      : atLimit
        ? text.limit
        : pickedCount
          ? text.selected(pickedCount)
          : "";
  const receiptMessage = invitingGuests
    ? ""
    : latestResult.failed
      ? text.mixed(latestResult.added, latestResult.failed)
      : latestResult.added
        ? `${text.added(latestResult.added)}.`
        : "";
  const disabledMessage =
    !invitingGuests &&
    ((emailAllowed === true && emailDisabled) ||
      (emailAllowed === false && offeredEmail))
      ? emailText.disabled
      : "";
  const progress =
    working === "check"
      ? text.checking
      : pickedEmails.size
        ? emailText.sending
        : text.sending;
  const sendingMail = working === "add" && pickedEmails.size > 0;
  const messages = [
    working ? progress : "",
    receiptMessage,
    disabledMessage,
    sendingMail ? "" : mailMessage,
    sendingMail ? "" : resendMessage,
    !working && invitingGuests && missingChannels
      ? guestText.missingChannels
      : "",
    !working && invitingGuests && checkingGuestSelection
      ? guestText.rechecking
      : "",
    !working && invitingGuests && guestSelectionFailed
      ? guestText.recheckFailed
      : "",
    !working && !invitingGuests && checkFailed ? text.checkFailed : "",
    !working || (!invitingGuests && latestResult.revealPending)
      ? countMessage
      : "",
  ].filter(Boolean);
  function pickEmail(email: string, selected: boolean) {
    const next = new Set(pickedEmails);
    if (selected) next.add(email);
    else next.delete(email);
    setPickedEmails(next);
  }
  function closeResend() {
    setConfirmingResend(false);
    queueMicrotask(() => addButton.current?.focus({ preventScroll: true }));
  }
  const inviteLabel = invitingGuests || canSend;
  const primary = (
    <button
      ref={addButton}
      type="button"
      className="form-action invite-people-dialog__primary"
      data-tone="primary"
      hidden={memberLinkOnly}
      aria-disabled={addBlocked}
      aria-busy={working === "add" || undefined}
      onKeyDown={(event) => guardButtonActivation(event, addBlocked)}
      onClick={invite}
    >
      <span className="invite-people-dialog__primary-label">
        <span aria-hidden={inviteLabel || undefined}>{text.add}</span>
        <span aria-hidden={!inviteLabel || undefined}>{emailText.invite}</span>
      </span>
    </button>
  );
  const status = (
    <div ref={feedback} className="invite-people-dialog__feedback">
      <p
        className="invite-people-dialog__status"
        role="status"
        aria-atomic="true"
      >
        {messages.map((message, index) => (
          <span key={message}>
            {index > 0 && " "}
            {message}
          </span>
        ))}
      </p>
      {showCheck && (
        <button
          ref={checkButton}
          type="button"
          className="form-action"
          aria-disabled={checkBlocked}
          aria-busy={working === "check" || undefined}
          onKeyDown={(event) => guardButtonActivation(event, checkBlocked)}
          onClick={() => void submit(true)}
        >
          {text.check}
        </button>
      )}
    </div>
  );
  const form = (
    <div ref={scroll} className="modal-scroll invite-people-dialog__body">
      {invitingGuests && guest && (
        <div className="invite-people-dialog__link">
          <div>
            <strong>{guestText.channels}</strong>
            <p role="status">
              {guestChannels.map((channel) => channel.displayName).join(", ") ||
                guestText.noChannels}
            </p>
          </div>
          <button
            ref={editChannels}
            type="button"
            className="form-action"
            aria-disabled={!guestAllowed || !online || Boolean(working)}
            onKeyDown={guardButtonActivation}
            onClick={() => {
              if (!guestAllowed || !online || operation.current) return;
              discardUnavailableGuestChannels();
              guestCatalog.setQuery("");
              guestCatalog.policies.retry();
              recheckSelectedPublicChannels();
              setChoosingChannels(true);
            }}
          >
            {guestChannels.length ? guestText.change : guestText.choose}
          </button>
        </div>
      )}
      {!invitingGuests && showLink && (
        <div className="invite-people-dialog__link">
          <strong>{linkText.link}</strong>
          {link.shown.kind === "ready" ? (
            <InvitationLinkBlock
              url={link.shown.url}
              language={language}
              focusOnRemoval={heading}
            />
          ) : (
            <p role="status">{linkText[link.shown.kind]}</p>
          )}
          {link.shown.kind === "failed" && (
            <button
              type="button"
              className="form-action"
              onKeyDown={guardButtonActivation}
              onClick={() => {
                heading.current?.focus({ preventScroll: true });
                link.retry();
              }}
            >
              {linkText.retry}
            </button>
          )}
        </div>
      )}
      <label className="recipient-picker__search" hidden={memberLinkOnly}>
        <SearchMark />
        <input
          ref={search}
          type="search"
          aria-label={invitingGuests ? guestText.placeholder : text.search}
          placeholder={
            invitingGuests
              ? guestText.placeholder
              : canSend
                ? emailText.placeholder
                : text.placeholder
          }
          autoCapitalize={emailMode ? "none" : undefined}
          autoComplete={emailMode ? "off" : undefined}
          spellCheck={emailMode ? false : undefined}
          value={query}
          inputMode={invitingGuests ? "email" : undefined}
          readOnly={
            Boolean(working) || (!canSend && (invitingGuests || !canAdd))
          }
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key !== "Enter" ||
              event.nativeEvent.isComposing ||
              event.repeat ||
              !typedEmail ||
              !online ||
              working
            )
              return;
            if (
              (atLimit && !pickedEmails.has(typedEmail)) ||
              mailResults.get(typedEmail) === "accepted"
            )
              return;
            event.preventDefault();
            pickEmail(typedEmail, true);
            setQuery("");
          }}
        />
      </label>
      {isMobile && !memberLinkOnly && status}
      <div
        className="recipient-picker__results"
        hidden={memberLinkOnly}
        aria-busy={controls.loading || undefined}
      >
        {!invitingGuests && canAdd && online && controls.headerStatus && (
          <div className="context-panel-header__status">
            {controls.headerStatus}
          </div>
        )}
        {[...emails].map((email) => {
          const outcome = mailResults.get(email);
          const picked = pickedEmails.has(email);
          return (
            <label key={email} className="recipient-picker__row">
              <input
                type="checkbox"
                checked={picked}
                disabled={
                  Boolean(working) ||
                  !online ||
                  outcome === "accepted" ||
                  (!picked && (!canSend || atLimit))
                }
                onChange={(event) => pickEmail(email, event.target.checked)}
              />
              <span className="recipient-picker__avatar" aria-hidden="true">
                ✉
              </span>
              <span className="recipient-picker__person">
                <bdi>{email}</bdi>
                <small>
                  {invitingGuests
                    ? guestText.recipient(
                        picked
                          ? guestChannels.length
                          : (guestRecipientChannels.get(email) ??
                              guestChannels.length),
                      )
                    : emailText.email}
                </small>
                {outcome && <small>{emailText[outcome]}</small>}
              </span>
            </label>
          );
        })}
        {!invitingGuests && canAdd && online && controls.top}
        {!invitingGuests &&
          [...rows].map(([userId, profile]) => {
            const person = teammateName(profile, nameFormat);
            const outcome = outcomes.get(userId);
            return (
              <label
                key={userId}
                className="recipient-picker__row"
                data-channel-list-row={userId}
              >
                <input
                  type="checkbox"
                  checked={selected.has(userId) || pending.has(userId)}
                  disabled={
                    !canAdd ||
                    !online ||
                    Boolean(working) ||
                    pending.has(userId) ||
                    (atLimit && !selected.has(userId)) ||
                    outcome === "added"
                  }
                  onChange={(event) => {
                    const next = new Map(selected);
                    if (event.target.checked) next.set(userId, profile);
                    else next.delete(userId);
                    setSelected(next);
                  }}
                />
                <span className="recipient-picker__avatar" aria-hidden="true">
                  <ProfileAvatar profile={profile}>
                    {initials(person)}
                  </ProfileAvatar>
                </span>
                <span className="recipient-picker__person">
                  {person}
                  <small>@{profile.username}</small>
                  <small>
                    {pending.has(userId)
                      ? text.unknownRow
                      : outcome === "added"
                        ? text.confirmedRow
                        : outcome === "failed"
                          ? text.failedRow
                          : null}
                  </small>
                </span>
              </label>
            );
          })}
        <div role="status">
          {notice && <p className="invite-people-dialog__status">{notice}</p>}
        </div>
        {!notice &&
          !invitingGuests &&
          (term
            ? controls.bottom
            : !rows.size &&
              !emails.size && (
                <p className="invite-people-dialog__status" role="status">
                  {canSend ? emailText.prompt : text.prompt}
                </p>
              ))}
      </div>
    </div>
  );
  const picker = (
    <WindowDialog
      ref={dialog}
      className="modal-layout invite-people-dialog recipient-picker window-dialog--navigation-insets"
      presentation={isMobile ? "screen" : "popover"}
      aria-labelledby={id}
      aria-describedby={teamLabel}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onBackdropDismiss={dismiss}
    >
      <header className="invite-people-dialog__header">
        {isMobile &&
          (isAndroid ? (
            <DialogCloseButton
              className="channels-icon-action"
              label={linkText.close}
              onClick={dismiss}
            />
          ) : (
            <button type="button" className="form-action" onClick={dismiss}>
              {linkText.cancel}
            </button>
          ))}
        <h2 ref={heading} tabIndex={-1}>
          <span id={id}>{linkText.title}</span>
          <small id={teamLabel}>
            {showMembers ? name : `${guestText.guests} · ${name}`}
          </small>
        </h2>
        {isMobile ? (
          primary
        ) : (
          <DialogCloseButton
            className="channels-icon-action"
            label={linkText.close}
            onClick={dismiss}
          />
        )}
      </header>
      {choosingChannels && guest ? (
        <section className="modal-scroll recipient-picker__results">
          <button
            type="button"
            className="form-action"
            onKeyDown={guardButtonActivation}
            onClick={closeChannels}
          >
            {guestText.back}
          </button>
          <h3
            ref={channelsHeading}
            className="invite-people-dialog__channels-heading"
            tabIndex={-1}
          >
            {guestText.channels}
          </h3>
          <label className="recipient-picker__search">
            <SearchMark />
            <input
              type="search"
              aria-label={guestText.search}
              placeholder={guestText.channelName}
              value={guestCatalog.query}
              disabled={!guestAllowed || !online}
              onChange={(event) => guestCatalog.setQuery(event.target.value)}
            />
          </label>
          {guestAllowed && online && checkingGuestSelection && (
            <p className="invite-people-dialog__status" role="status">
              {guestText.rechecking}
            </p>
          )}
          {guestAllowed && online && guestChannelsFailed && (
            <div className="invite-people-dialog__status" role="status">
              <p>
                {guestSelectionFailed
                  ? guestText.recheckFailed
                  : guestText.failed}
              </p>
              <button
                type="button"
                className="form-action"
                onClick={() => {
                  retryGuestChannels();
                  channelsHeading.current?.focus({ preventScroll: true });
                }}
              >
                {linkText.retry}
              </button>
            </div>
          )}
          {!guestAllowed ||
          !online ||
          guestPolicyState.status === "forbidden" ? (
            <p className="invite-people-dialog__status" role="status">
              {online ? guestText.denied : text.offline}
            </p>
          ) : !joinedGuestChannels.length &&
            !publicChannelOptions.length &&
            (guest.status === "loading" ||
              guest.status === "refreshing" ||
              guestPolicyState.status === "loading" ||
              guestPolicyState.status === "refreshing") ? (
            <p className="invite-people-dialog__status" role="status">
              {guestText.loading}
            </p>
          ) : !joinedMatches.length &&
            !publicChannelOptions.length &&
            !channelQuery &&
            !guestChannelsFailed ? (
            <p className="invite-people-dialog__status" role="status">
              {guestText.empty}
            </p>
          ) : (
            <>
              {joinedMatches.map((channel) =>
                guestChannelChoice(channel, "joined"),
              )}
              {publicChannelOptions.length > 0 && (
                <section aria-label={guestText.publicChannels}>
                  <h4 className="invite-people-dialog__channels-heading">
                    {guestText.publicChannels}
                  </h4>
                  {publicChannelOptions.map((channel) =>
                    guestChannelChoice(channel, "public"),
                  )}
                </section>
              )}
              {guest.publicSearchAllowed &&
                channelQuery &&
                (publicSearch?.status === "loading" ||
                  publicSearch?.status === "refreshing") && (
                  <p className="invite-people-dialog__status" role="status">
                    {guestText.loading}
                  </p>
                )}
              {guest.publicSearchAllowed &&
                channelQuery &&
                (publicSearch?.status === "network" ||
                  publicSearch?.status === "storage") && (
                  <div className="invite-people-dialog__status" role="status">
                    <p>{guestText.searchFailed}</p>
                    <button
                      className="form-action"
                      type="button"
                      onClick={() => {
                        guestCatalog.retrySearch();
                        channelsHeading.current?.focus({ preventScroll: true });
                      }}
                    >
                      {linkText.retry}
                    </button>
                  </div>
                )}
              {channelQuery &&
                !joinedMatches.length &&
                !publicMatches.length &&
                (!guest.publicSearchAllowed ||
                  publicSearch?.status === "ready") && (
                  <p className="invite-people-dialog__status" role="status">
                    {guestText.noMatches}
                  </p>
                )}
            </>
          )}
        </section>
      ) : (
        <>
          {showTabs && (
            <div
              ref={tabs}
              role="tablist"
              className="panel-tabs invite-people-dialog__tabs"
              aria-label={linkText.title}
              onKeyDown={(event) => {
                if (
                  working ||
                  !["ArrowLeft", "ArrowRight", "Home", "End"].includes(
                    event.key,
                  )
                )
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? "members"
                    : event.key === "End"
                      ? "guests"
                      : invitingGuests
                        ? "members"
                        : "guests";
                setMode(next);
                tabs.current
                  ?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)
                  ?.focus();
              }}
            >
              {(["members", "guests"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  id={`${id}-${value}`}
                  role="tab"
                  className="panel-tabs__tab"
                  data-mode={value}
                  tabIndex={mode === value ? 0 : -1}
                  aria-selected={mode === value}
                  aria-controls={`${id}-panel`}
                  aria-disabled={Boolean(working)}
                  onClick={() => {
                    if (!operation.current) setMode(value);
                  }}
                >
                  {guestText[value]}
                </button>
              ))}
            </div>
          )}
          <div
            className="invite-people-dialog__tabpanel"
            id={`${id}-panel`}
            {...(showTabs && {
              role: "tabpanel",
              "aria-labelledby": `${id}-${mode}`,
            })}
          >
            {form}
          </div>
        </>
      )}
      {!isMobile && !memberLinkOnly && (
        <footer className="recipient-picker__footer">
          {status}
          {primary}
        </footer>
      )}
    </WindowDialog>
  );
  if (!confirmingResend) return picker;
  return (
    <>
      {picker}
      <TeamInviteEmailConfirmation
        text={emailText}
        close={closeResend}
        confirm={() => {
          closeResend();
          sendSelection();
        }}
      />
    </>
  );
}

type MailOutcome = "accepted" | "refused" | "unconfirmed" | "retryRefused";

function mayHaveSent(outcome: MailOutcome | undefined) {
  return outcome === "unconfirmed" || outcome === "retryRefused";
}

function TeamInviteEmailConfirmation({
  text,
  close,
  confirm,
}: {
  text: (typeof teamInviteEmailCopy)[EntryLanguage];
  close: () => void;
  confirm: () => void;
}) {
  const title = useId();
  const warning = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, cancel);
  return createPortal(
    <WindowDialog
      ref={dialog}
      presentation="alert"
      className="own-post-dialog"
      aria-labelledby={title}
      aria-describedby={warning}
      onKeyDown={(event) => {
        if (event.target instanceof HTMLButtonElement)
          guardButtonActivation(event);
      }}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onBackdropDismiss={close}
    >
      <ContextPanelHeader id={title} title={text.resendTitle} dialog />
      <div className="own-post-dialog__body">
        <p id={warning} className="own-post-dialog__note">
          {text.resendNote}
        </p>
      </div>
      <div className="own-post-dialog__footer">
        <button ref={cancel} type="button" onClick={close}>
          {text.decline}
        </button>
        <button type="button" onClick={confirm}>
          {text.resend}
        </button>
      </div>
    </WindowDialog>,
    document.body,
  );
}
