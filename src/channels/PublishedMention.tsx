import {
  type ComponentProps,
  createContext,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { ChannelPermission } from "../mattermost/channel-permissions.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import { DisclosureMention } from "./disclosure-mentions.tsx";
import {
  type ProfileTriggerScope,
  useProfileTrigger,
} from "./ParticipantProfileDialog.tsx";
import {
  type PublishedMention as Mention,
  mentionDisplayName,
  publishedMentionTarget,
} from "./published-mentions.ts";

export type InvitationChannel = {
  name: string;
  private: boolean;
  permission: ChannelPermission;
  changed: () => void;
};

export type MentionProfiles = ProfileTriggerScope & {
  invitationChannel?: (id: string) => InvitationChannel | undefined;
  register: (
    handle: string,
    channel: string | undefined,
  ) => undefined | (() => void);
  unmatched: (name: string) => boolean;
  groupChannel: string | undefined;
  person: (name: string) => ChannelProfile | undefined;
  group: (
    name: string,
    channel: string | undefined,
  ) => { id: string; handle: string } | undefined;
};
export const PublishedMentionProfiles = createContext<MentionProfiles | null>(
  null,
);
export const PublishedMentionActions = createContext(true);

export function PublishedMentionChannel({
  channelId,
  enabled = true,
  children,
}: {
  channelId?: string;
  enabled?: boolean;
  children: ReactNode;
}) {
  const parent = useContext(PublishedMentionProfiles);
  const scope =
    !enabled || !parent
      ? null
      : parent.groupChannel === channelId
        ? parent
        : { ...parent, groupChannel: channelId };
  return (
    <PublishedMentionProfiles value={scope}>
      {children}
    </PublishedMentionProfiles>
  );
}

function resolveMention(node: Mention, scope: MentionProfiles | null) {
  if (!scope || scope.account.lifetime.aborted) return;
  const target = publishedMentionTarget(
    node,
    scope.person,
    (name) => scope.group(name, scope.groupChannel),
    scope.unmatched,
  );
  if (!target) return;
  const end = target.handle.length + 1;
  return {
    scope,
    target,
    literal: node.text.slice(0, end),
    punctuation: node.text.slice(end),
  };
}

export function publishedPersonMentionLabel(
  node: Mention,
  scope: MentionProfiles | null,
) {
  const mention = resolveMention(node, scope);
  if (mention?.target.kind !== "person") return undefined;
  return {
    name: mentionDisplayName(
      mention.target.profile,
      mention.scope.destination.format,
    ),
    literal: mention.literal,
    punctuation: mention.punctuation,
  };
}

function MentionLabel({
  display,
  literal,
}: {
  display: string;
  literal: string;
}) {
  return (
    <bdi
      data-mention-literal={literal}
      data-copy-mention-display={display !== literal ? display : undefined}
    >
      {display}
    </bdi>
  );
}

export function PublishedMentionText({ node }: { node: Mention }) {
  const scope = useContext(PublishedMentionProfiles);
  const label = publishedPersonMentionLabel(node, scope);
  return (
    <DisclosureMention
      handle={node.handle}
      literal={node.text}
      register={scope?.register}
    >
      {label ? (
        <>
          <MentionLabel display={label.name} literal={label.literal} />
          {label.punctuation}
        </>
      ) : (
        node.text
      )}
    </DisclosureMention>
  );
}

export function PublishedMention({
  node,
  locale,
  verified,
}: {
  node: Mention;
  locale: EntryLanguage;
  verified?: { id?: string; label: string };
}) {
  const profiles = useContext(PublishedMentionProfiles);
  const interactive = useContext(PublishedMentionActions);
  const resolved = resolveMention(node, profiles);
  const mention =
    !verified ||
    (verified.id &&
      resolved?.target.kind === "person" &&
      resolved.target.profile.id === verified.id &&
      resolved.target.handle === node.handle)
      ? resolved
      : undefined;
  const person =
    mention?.target.kind === "person" ? mention.target.profile : undefined;
  const source = useRef<HTMLElement>(null);
  const marker = useRef<HTMLSpanElement>(null);
  const rememberSource = useCallback((element: HTMLElement | null) => {
    source.current = element;
  }, []);
  const { open, card, sourceDenied, retainSource } = useProfileTrigger(
    person?.id,
    interactive ? profiles : null,
    locale,
    { key: node.text, element: source, fallback: marker, requiresOnline: true },
  );
  const fallback = verified ? (
    <span className="published-mention" data-kind="person">
      <MentionLabel display={verified.label} literal={node.text} />
    </span>
  ) : (
    node.text
  );
  let content = retainSource ? (
    <span ref={rememberSource} tabIndex={-1}>
      {fallback}
    </span>
  ) : (
    fallback
  );
  if (mention && !sourceDenied) {
    const { target, literal, scope } = mention;
    content =
      person && open ? (
        <MentionButton
          key={JSON.stringify([scope.route, person.id])}
          profile={person}
          literal={literal}
          scope={scope}
          onOpen={open}
          rememberSource={rememberSource}
        />
      ) : (
        <span
          className="published-mention"
          data-kind={target.kind}
          data-self={person?.id === scope.userId || undefined}
          ref={retainSource ? rememberSource : undefined}
          tabIndex={retainSource ? -1 : undefined}
        >
          {person ? (
            <MentionLabel
              display={mentionDisplayName(person, scope.destination.format)}
              literal={literal}
            />
          ) : (
            literal
          )}
        </span>
      );
  }
  return (
    <>
      <DisclosureMention
        handle={node.handle}
        literal={node.text}
        marker={marker}
        register={profiles?.register}
        channel={profiles?.groupChannel}
      >
        <span
          data-quote-source={
            sourceDenied ? node.text : (mention?.literal ?? node.text)
          }
        >
          {content}
        </span>
        {!sourceDenied && mention?.punctuation}
      </DisclosureMention>
      {card}
    </>
  );
}

function MentionButton({
  profile,
  literal,
  scope,
  onOpen,
  rememberSource,
}: {
  profile: ChannelProfile;
  literal: string;
  scope: MentionProfiles;
  onOpen: (element: HTMLButtonElement) => void;
  rememberSource: (element: HTMLButtonElement | null) => void;
}) {
  const display = mentionDisplayName(profile, scope.destination.format);
  return (
    <PersonReference
      ref={rememberSource}
      data-self={profile.id === scope.userId || undefined}
      aria-description={literal !== display ? literal : undefined}
      data-tooltip={literal !== display ? literal : undefined}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      <MentionLabel display={display} literal={literal} />
    </PersonReference>
  );
}

export function PersonReference(props: ComponentProps<"button">) {
  return (
    <button
      type="button"
      className="published-mention"
      data-kind="person"
      aria-haspopup="dialog"
      onPointerDown={updateMentionPress}
      onPointerUp={updateMentionPress}
      onPointerCancel={updateMentionPress}
      onLostPointerCapture={updateMentionPress}
      {...props}
    />
  );
}

function updateMentionPress(event: PointerEvent<HTMLButtonElement>) {
  if (event.pointerType === "touch" && event.isPrimary) {
    event.currentTarget.toggleAttribute(
      "data-touch-pressed",
      event.type === "pointerdown",
    );
  }
}
