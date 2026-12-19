import type {
  Post,
  PostList,
  Reaction,
} from "../../vendor/mattermost/index.js";
import {
  type ChannelEventDetails,
  channelEventDetails,
  isChannelSystemEvent,
} from "./channel-event-details.ts";
import {
  type CardRevision,
  type CardSnapshot,
  compareCardRevisions,
  type EmbedCoverage,
  type IntegrationCard,
  receivedIntegrationCards,
} from "./integration-cards.ts";
import type { LocalPost } from "./local-history.ts";
import {
  isChannelsTeamName,
  isMattermostId,
  isMattermostTime,
} from "./model-fields.ts";
import { receivedPostAttachments } from "./post-attachments.ts";
import { historyPostReactions } from "./post-reaction-rows.ts";

type AiAttribution =
  | { kind: "none" }
  | { kind: "source"; userId: string; hasUsername: boolean };

type WebhookAuthor = { username?: string; userIcon?: "always" | "desktop" };

type DisplayPriority = "standard" | "important" | "urgent" | "other";

export type PostChannelMentions = Readonly<
  Record<string, { displayName: string; teamName: string }>
>;

export type StoredChannelMentions = {
  channelMentions: PostChannelMentions;
  channelMentionsObservation: string;
};

export type ChannelMentionSnapshots = Record<string, StoredChannelMentions>;

export type ThreadSummarySnapshots = Record<
  string,
  {
    threadSummary: NonNullable<ReturnType<typeof threadSummary>> | null;
    threadSummaryObservation: string;
  }
>;

export function committedCards(snapshot: CardSnapshot | null) {
  return {
    cards: snapshot?.cards,
    cardRevision: snapshot
      ? { updateAt: snapshot.updateAt, dispatch: snapshot.dispatch }
      : undefined,
  };
}

export function attachCommittedPostFields(
  change: ChannelPostChange,
  mentions?: ChannelMentionSnapshots,
  summaries?: ThreadSummarySnapshots,
  snapshot?: CardSnapshot | null,
): ChannelPostChange {
  if (change.kind !== "save") return change;
  const mention = mentions?.[change.id];
  const summary = summaries?.[change.id];
  if (!mention && summary === undefined && snapshot === undefined)
    return change;
  return {
    ...change,
    ...mention,
    ...(snapshot !== undefined && committedCards(snapshot)),
    ...(summary && {
      ...summary,
      threadSummary: summary.threadSummary ?? undefined,
    }),
  };
}

export type PostAcknowledgements =
  | { kind: "notRequested" }
  | {
      kind: "requested";
      participants: readonly { userId: string; acknowledgedAt: number }[];
    };

export type PostReminderTarget =
  | { kind: "target"; postId: string; teamName: string; username?: string }
  | { kind: "unavailable" };

export type StoredPostReminder = {
  reminderTarget: PostReminderTarget;
  reminderObservation: string;
  reminderUpdateAt?: number;
};

/** Project the complete REST dictionary into channel history observations. */
export function channelPostChanges(
  channelId: string,
  page: PostList,
  collapsedThreads = false,
  flatReplyCounts = false,
) {
  const posts = page.posts;
  if (
    !isMattermostId(channelId) ||
    !posts ||
    typeof posts !== "object" ||
    Array.isArray(posts)
  ) {
    throw new TypeError("Invalid Mattermost channel post dictionary.");
  }
  const ordered = new Set(page.order);
  return Object.entries(posts).map(([id, post]) =>
    channelPostChange(channelId, id, post, {
      collapsedThreads,
      flatReplyCounts,
      priority: ordered.has(id) ? "full" : "partial",
      reactionCoverage: "complete",
      acknowledgementCoverage: ordered.has(id) ? "complete" : "partial",
      // Since/latest history can include a parent outside the ordered slice.
      // The explicit target is usable even when its absence would be ambiguous.
      reminderCoverage:
        ordered.has(id) || hasReminderProps(post?.props)
          ? "complete"
          : "partial",
    }),
  );
}

export function channelPostChange(
  channelId: string,
  id: string,
  post: Post,
  {
    collapsedThreads = false,
    flatReplyCounts = false,
    priority = "full",
    embeds = "complete",
    reactionCoverage = "partial",
    acknowledgementCoverage = "partial",
    reminderCoverage = "partial",
    cardObservation,
  }: {
    collapsedThreads?: boolean;
    flatReplyCounts?: boolean;
    priority?: "full" | "partial";
    embeds?: EmbedCoverage;
    reactionCoverage?: "complete" | "partial";
    acknowledgementCoverage?: "complete" | "partial";
    reminderCoverage?: "complete" | "partial";
    cardObservation?: { cards?: readonly IntegrationCard[] };
  } = {},
) {
  if (
    !isMattermostId(id) ||
    post?.id !== id ||
    post.channelId !== channelId ||
    !isMattermostTime(post.deleteAt, 0)
  ) {
    throw new TypeError("Invalid Mattermost post identity or deletion time.");
  }
  if (post.deleteAt > 0) return { kind: "remove" as const, id, channelId };

  const {
    userId,
    rootId,
    createAt,
    updateAt,
    editAt,
    type,
    message,
    messageSource,
    hashtags,
    isPinned,
  } = post;
  if (
    !isMattermostId(userId) ||
    (rootId !== "" && !isMattermostId(rootId)) ||
    rootId === id ||
    !isMattermostTime(createAt, 1) ||
    !isMattermostTime(updateAt, 1) ||
    !isMattermostTime(editAt, 0) ||
    typeof type !== "string" ||
    typeof message !== "string" ||
    (messageSource !== undefined && typeof messageSource !== "string") ||
    typeof hashtags !== "string" ||
    typeof isPinned !== "boolean"
  ) {
    throw new TypeError("Invalid Mattermost channel post fields.");
  }
  // Counted channel pages and signed point GETs carry ReplyCount without thread metadata.
  const countedEvent = flatReplyCounts && isChannelSystemEvent(type);
  const summary =
    rootId === "" && (collapsedThreads || countedEvent)
      ? threadSummary(post, !collapsedThreads)
      : undefined;
  const attachments = receivedPostAttachments(post);
  const cards = cardObservation
    ? cardObservation.cards
    : receivedIntegrationCards(post, embeds);
  const channelEvent = channelEventDetails(type, userId, post.props);
  const channelMentions = message.includes("~")
    ? readChannelMentions(post.props, priority)
    : undefined;
  const fromWebhook = webhookOrigin(post.props);
  const displayPriority = readDisplayPriority(
    post.metadata?.priority?.priority,
    priority,
  );
  const aiAttribution = readAiAttribution(post.props);
  const reactions =
    reactionCoverage === "complete"
      ? historyPostReactions(post, id, channelId)
      : undefined;
  const acknowledgements =
    acknowledgementCoverage === "complete"
      ? readPostAcknowledgements(post, id, channelId)
      : undefined;
  const reminderTarget =
    type === "reminder" && reminderCoverage === "complete"
      ? readReminderTarget(post.props, id)
      : undefined;
  return {
    ...(typeof post.pendingPostId === "string" &&
      post.pendingPostId && { pendingPostId: post.pendingPostId }),
    ...(acknowledgements && { acknowledgements }),
    ...(reminderTarget && { reminderTarget }),
    ...(channelEvent && { channelEvent }),
    ...(channelMentions && { channelMentions }),
    ...(attachments && { attachments }),
    ...(reactions !== undefined && { reactions }),
    ...(cards !== undefined && { cards }),
    ...(fromWebhook !== undefined && { fromWebhook }),
    ...(fromWebhook && { webhookAuthor: readWebhookAuthor(post.props) }),
    ...(displayPriority !== undefined && { displayPriority }),
    ...(aiAttribution && { aiAttribution }),
    ...(summary && { threadSummary: summary }),
    kind: "save" as const,
    id,
    channelId,
    userId,
    rootId: rootId || null,
    createAt,
    updateAt,
    editAt,
    type,
    message,
    messageSource: messageSource ?? null,
    hashtags,
    isPinned,
  };
}

function readChannelMentions(
  props: Post["props"],
  coverage: "full" | "partial",
): PostChannelMentions | undefined {
  const raw: unknown =
    props && Object.getOwnPropertyDescriptor(props, "channel_mentions")?.value;
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    return coverage === "full" ? {} : undefined;
  const mentions: [string, { displayName: string; teamName: string }][] = [];
  for (const [name, value] of Object.entries(raw)) {
    if (!/^[a-z0-9_-][a-z0-9._-]{0,63}$/u.test(name)) continue;
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const { display_name: displayName, team_name: teamName } = value;
    if (typeof displayName === "string" && isChannelsTeamName(teamName))
      mentions.push([name, { displayName, teamName }]);
  }
  return Object.fromEntries(mentions);
}

function hasReminderProps(props: unknown) {
  return (
    props !== null &&
    typeof props === "object" &&
    !Array.isArray(props) &&
    Object.hasOwn(props, "post_id") &&
    Object.hasOwn(props, "team_name")
  );
}

function readReminderTarget(
  props: unknown,
  reminderId: string,
): PostReminderTarget {
  if (!props || typeof props !== "object" || Array.isArray(props))
    return { kind: "unavailable" };

  const own = (name: string): unknown =>
    Object.getOwnPropertyDescriptor(props, name)?.value;
  const postId = own("post_id");
  const teamName = own("team_name");
  if (
    !isMattermostId(postId) ||
    postId === reminderId ||
    (teamName !== "" && !isChannelsTeamName(teamName))
  )
    return { kind: "unavailable" };

  const username = own("username");
  return {
    kind: "target",
    postId,
    teamName,
    ...(typeof username === "string" &&
      username.length <= 64 &&
      /^[a-z0-9.\-_:]+$/u.test(username) && { username }),
  };
}

function readPostAcknowledgements(
  post: Post,
  postId: string,
  channelId: string,
): PostAcknowledgements {
  const { priority, acknowledgements } = post.metadata ?? {};
  const requested = priority?.requestedAck;
  if (requested === undefined || requested === false)
    return { kind: "notRequested" };
  if (
    requested !== true ||
    (acknowledgements !== undefined && !Array.isArray(acknowledgements))
  )
    throw new TypeError("Invalid Mattermost post acknowledgement metadata.");

  const participants = new Map<string, number>();
  for (const row of acknowledgements ?? []) {
    if (
      row?.postId !== postId ||
      row.channelId !== channelId ||
      !isMattermostId(row.userId) ||
      !isMattermostTime(row.acknowledgedAt, 1)
    )
      throw new TypeError(
        "Invalid Mattermost post acknowledgement participant.",
      );
    const previous = participants.get(row.userId);
    if (previous === undefined || previous < row.acknowledgedAt)
      participants.set(row.userId, row.acknowledgedAt);
  }
  return {
    kind: "requested",
    participants: Array.from(participants, ([userId, acknowledgedAt]) => ({
      userId,
      acknowledgedAt,
    })),
  };
}

function readWebhookAuthor(props: Post["props"]): WebhookAuthor {
  const prop = (key: string) =>
    props && Object.getOwnPropertyDescriptor(props, key)?.value;
  const name = prop("override_username");
  const icon = prop("use_user_icon");
  return {
    ...(typeof name === "string" && name.trim() && { username: name.trim() }),
    // Web accepts any nonempty string. Mobile requires the literal "true".
    ...(typeof icon === "string" &&
      icon && {
        userIcon: icon === "true" ? "always" : "desktop",
      }),
  };
}

// Incoming webhooks use the string "true". Use the observation for display.
// The servers can warn about malformed values without removing them.
export function webhookOrigin(props: unknown): boolean | undefined {
  if (props == null) return false;
  if (typeof props !== "object" || Array.isArray(props)) return undefined;
  const marker = Object.getOwnPropertyDescriptor(props, "from_webhook")?.value;
  if (marker === "true") return true;
  return marker == null ? false : undefined;
}

function readDisplayPriority(
  value: unknown,
  coverage: "full" | "partial",
): DisplayPriority | undefined {
  if (value === "" || (value == null && coverage === "full")) return "standard";
  if (value === "important" || value === "urgent") return value;
  if (typeof value === "string") return "other";
  return undefined;
}

function readAiAttribution(props: unknown): AiAttribution | undefined {
  if (props == null) return { kind: "none" };
  if (typeof props !== "object" || Array.isArray(props)) return undefined;
  const id = Object.getOwnPropertyDescriptor(props, "ai_generated_by");
  const name = Object.getOwnPropertyDescriptor(
    props,
    "ai_generated_by_username",
  );
  if (!id && !name) return { kind: "none" };
  if (!isMattermostId(id?.value) || (name && typeof name.value !== "string"))
    return undefined;
  return {
    kind: "source",
    userId: id.value,
    hasUsername: Boolean(name?.value),
  };
}

type ReceivedPostChange = ReturnType<typeof channelPostChange>;
export type ChannelPostChange =
  | Extract<ReceivedPostChange, { kind: "remove" }>
  | (Extract<ReceivedPostChange, { kind: "save" }> & {
      cachedProjection?: true;
      hasSavedEventReply?: true;
      reactionObservation?: string;
      cardRevision?: CardRevision;
      threadSummaryObservation?: string;
      channelMentionsObservation?: string;
      reminderObservation?: string;
      reminderUpdateAt?: number;
    });

type ReminderObservation = Partial<StoredPostReminder> & {
  updateAt: number;
  type?: string;
};

/** Compare the revision that actually supplied the target, independent of the body. */
export function newerStoredReminder(
  previous: StoredPostReminderOrder,
  received: StoredPostReminderOrder,
) {
  const priorVersion = previous.reminderUpdateAt ?? 0;
  const nextVersion = received.reminderUpdateAt ?? 0;
  return nextVersion !== priorVersion
    ? nextVersion > priorVersion
    : BigInt(received.reminderObservation) >
        BigInt(previous.reminderObservation);
}
type StoredPostReminderOrder = Pick<
  StoredPostReminder,
  "reminderUpdateAt" | "reminderObservation"
>;

export function mergePostReminder<T extends ReminderObservation>(
  row: T,
  previous: ReminderObservation,
  received: ReminderObservation,
): T {
  // The committed reminder snapshot can be fresher than the REST post that carried it.
  const receivedOrder = received.reminderObservation;
  const previousOrder = previous.reminderObservation;
  const acceptReminder =
    received.reminderTarget !== undefined &&
    (receivedOrder === undefined
      ? received.updateAt >= previous.updateAt && previousOrder === undefined
      : previousOrder === undefined ||
        newerStoredReminder(
          { ...previous, reminderObservation: previousOrder },
          { ...received, reminderObservation: receivedOrder },
        ));
  const reminder =
    row.type === "reminder"
      ? acceptReminder
        ? received
        : previous
      : undefined;
  const reminderTarget = reminder?.reminderTarget;
  const reminderObservation = reminder?.reminderObservation;
  const reminderUpdateAt = reminder?.reminderUpdateAt;
  const sameReminder =
    row.reminderTarget === reminderTarget &&
    row.reminderObservation === reminderObservation &&
    row.reminderUpdateAt === reminderUpdateAt;
  return sameReminder
    ? row
    : { ...row, reminderTarget, reminderObservation, reminderUpdateAt };
}

type ChannelMentionObservation = Partial<StoredChannelMentions> & {
  updateAt: number;
  message?: string;
};

export function newerStoredChannelMentions(
  previous: ChannelMentionObservation,
  received: ChannelMentionObservation,
) {
  return received.updateAt !== previous.updateAt
    ? received.updateAt > previous.updateAt
    : BigInt(received.channelMentionsObservation ?? 0) >
        BigInt(previous.channelMentionsObservation ?? 0);
}

export function mergePostChannelMentions<T extends ChannelMentionObservation>(
  row: T,
  previous: ChannelMentionObservation,
  received: ChannelMentionObservation,
  preferEqual: boolean,
): T {
  if (received.updateAt < previous.updateAt) return row;
  const newer = received.updateAt > previous.updateAt;
  const priorOrder = previous.channelMentionsObservation;
  const receivedOrder = received.channelMentionsObservation;
  // SQLite stamps are comparable across signed edits, point reads and thread pages.
  const acceptsEqual =
    receivedOrder !== undefined
      ? newerStoredChannelMentions(previous, received)
      : priorOrder === undefined &&
        (preferEqual || previous.channelMentions === undefined);
  const selected =
    received.channelMentions !== undefined &&
    received.message === row.message &&
    (newer || acceptsEqual)
      ? received
      : previous.message === row.message
        ? previous
        : undefined;
  const channelMentions = selected?.channelMentions;
  const channelMentionsObservation = selected?.channelMentionsObservation;
  return row.channelMentions === channelMentions &&
    row.channelMentionsObservation === channelMentionsObservation
    ? row
    : { ...row, channelMentions, channelMentionsObservation };
}

type StoredDiscussion = Pick<
  LocalPost,
  "threadSummary" | "threadSummaryObservation" | "hasSavedEventReply"
>;

// A committed discussion summary is ordered independently of the post body.
export function withStoredDiscussion<T extends StoredDiscussion>(
  body: T,
  row: StoredDiscussion,
): T {
  if (
    body.threadSummaryObservation !== undefined &&
    (row.threadSummaryObservation === undefined ||
      BigInt(body.threadSummaryObservation) >
        BigInt(row.threadSummaryObservation) ||
      (body.threadSummaryObservation === row.threadSummaryObservation &&
        !body.threadSummary &&
        row.threadSummary))
  )
    return body;
  if (
    body.threadSummaryObservation === row.threadSummaryObservation &&
    body.threadSummary === row.threadSummary &&
    body.hasSavedEventReply === row.hasSavedEventReply
  )
    return body;
  return {
    ...body,
    threadSummary: row.threadSummary,
    threadSummaryObservation: row.threadSummaryObservation,
    hasSavedEventReply: row.hasSavedEventReply,
  };
}

/** Merge typed observations under the same version rules as the native history writer. */
export function mergePostObservation<
  T extends ChannelMentionObservation &
    StoredDiscussion & {
      type?: string;
      channelEvent?: ChannelEventDetails;
      fromWebhook?: boolean;
      webhookAuthor?: WebhookAuthor;
      displayPriority?: DisplayPriority;
      aiAttribution?: AiAttribution;
      cards?: readonly IntegrationCard[];
      cardRevision?: CardRevision;
      reactions?: readonly Reaction[];
      acknowledgements?: PostAcknowledgements;
      reminderTarget?: PostReminderTarget;
      reminderObservation?: string;
    },
>(
  previous: T | null | undefined,
  received: T,
  equal: "keep" | "refresh",
  {
    allowEqualPriority = false,
    allowEqualReactions = true,
    retainEarlierReminder = true,
  } = {},
): T {
  if (!previous) return received;
  const older = received.updateAt < previous.updateAt;
  const newer = received.updateAt > previous.updateAt;
  const selected =
    newer || (!older && equal === "refresh") ? received : previous;
  const summary =
    previous.threadSummaryObservation !== undefined ||
    received.threadSummaryObservation !== undefined
      ? withStoredDiscussion(
          selected,
          selected === previous ? received : previous,
        )
      : selected;
  const withReminder =
    retainEarlierReminder || (!older && !newer)
      ? mergePostReminder(summary, previous, received)
      : summary;
  // Point reads can advance a card independently of its enclosing body.
  const order = compareCardRevisions(
    received.cardRevision,
    previous.cardRevision,
  );
  const observed = order > 0 ? received : previous;
  if (older)
    return order > 0
      ? {
          ...withReminder,
          cards: observed.cards,
          cardRevision: observed.cardRevision,
        }
      : withReminder;
  const row = mergePostChannelMentions(
    withReminder,
    previous,
    received,
    equal === "refresh",
  );
  const channelEvent =
    previous.type !== received.type
      ? row.channelEvent
      : newer
        ? (received.channelEvent ?? previous.channelEvent)
        : (previous.channelEvent ?? received.channelEvent);
  const fromWebhook = newer
    ? (received.fromWebhook ?? previous.fromWebhook)
    : (previous.fromWebhook ?? received.fromWebhook);
  const webhookAuthor = !fromWebhook
    ? undefined
    : newer
      ? (received.webhookAuthor ?? previous.webhookAuthor)
      : (previous.webhookAuthor ?? received.webhookAuthor);
  const aiAttribution = newer
    ? (received.aiAttribution ?? previous.aiAttribution)
    : (previous.aiAttribution ?? received.aiAttribution);
  const displayPriority =
    newer || allowEqualPriority
      ? (received.displayPriority ?? previous.displayPriority)
      : (previous.displayPriority ?? received.displayPriority);
  const cardRevision = observed.cardRevision;
  const cards = cardRevision
    ? observed.cards
    : newer
      ? (received.cards ?? previous.cards)
      : (previous.cards ?? received.cards);
  const reactions =
    newer || allowEqualReactions
      ? (received.reactions ?? previous.reactions)
      : (previous.reactions ?? received.reactions);
  const acknowledgements =
    received.acknowledgements ?? previous.acknowledgements;
  return row.channelEvent === channelEvent &&
    row.fromWebhook === fromWebhook &&
    row.webhookAuthor === webhookAuthor &&
    row.aiAttribution === aiAttribution &&
    row.displayPriority === displayPriority &&
    row.cards === cards &&
    row.cardRevision === cardRevision &&
    row.reactions === reactions &&
    row.acknowledgements === acknowledgements
    ? row
    : {
        ...row,
        ...(channelEvent && { channelEvent }),
        fromWebhook,
        webhookAuthor,
        aiAttribution,
        displayPriority,
        cards,
        ...(cardRevision && { cardRevision }),
        reactions,
        ...(acknowledgements !== undefined && { acknowledgements }),
      };
}

function threadSummary(
  { replyCount, lastReplyAt, participants }: Post,
  countOnly: boolean,
) {
  if (countOnly) {
    if (replyCount === undefined) return undefined;
    if (!isMattermostTime(replyCount, 0))
      throw new TypeError("Invalid Mattermost event reply count.");
    return { replyCount, lastReplyAt: 0, participantIds: null };
  }
  if (replyCount === undefined || lastReplyAt === undefined) return undefined;
  if (!isMattermostTime(replyCount, 0) || !isMattermostTime(lastReplyAt, 0))
    throw new TypeError("Invalid Mattermost thread summary.");

  const participantIds =
    participants?.map((participant) => {
      if (!isMattermostId(participant?.id))
        throw new TypeError("Invalid Mattermost thread participant ID.");
      return participant.id;
    }) ?? null;
  return { replyCount, lastReplyAt, participantIds };
}
