import {
  Fragment,
  useCallback,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { guardButtonActivation } from "../controls/button-activation.ts";
import {
  DialogCloseButton,
  PromptDialog,
  useModalDialog,
} from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import type { OutsideMentions } from "../mattermost/account-channel-events.ts";
import type { ChannelProfile } from "../mattermost/channel-profiles.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import { addChannelMembers } from "./add-channel-members.ts";
import { ChannelMemberOption } from "./ChannelMemberPicker.tsx";
import { channelMemberManagementCopy } from "./channel-member-management-copy.ts";
import {
  type InvitationChannel,
  type MentionProfiles,
  PublishedMention,
  PublishedMentionProfiles,
} from "./PublishedMention.tsx";
import { PublishedPostBody } from "./PublishedPostBody.tsx";
import { mentionDisplayName } from "./published-mentions.ts";
import { useInfoRead } from "./use-info-read.ts";

type Recipient = { id: string; username: string; label: string };

export type Invitation = OutsideMentions &
  DraftLocation & {
    added: Recipient[];
    checking: ReadonlySet<string>;
    retry?: ReadonlyMap<string, Recipient>;
    busy: boolean;
    status: string;
  };

function names(
  handles: string[],
  locale: EntryLanguage,
  people: readonly { id: string; username: string; label?: string }[],
) {
  return handles.map((handle, index) => {
    const person = people.find((p) => p.username === handle);
    return (
      <Fragment key={handle}>
        {index ? ", " : ""}
        <PublishedMention
          locale={locale}
          verified={{ id: person?.id, label: person?.label ?? `@${handle}` }}
          node={{ kind: "mention", handle, text: `@${handle}` }}
        />
      </Fragment>
    );
  });
}

export function OutsideMention({
  invitation,
  locale,
  original,
  update,
}: {
  invitation: Invitation;
  locale: EntryLanguage;
  original: string;
  update: (before: Invitation, after: Invitation) => boolean;
}) {
  const scope = useContext(PublishedMentionProfiles);
  const {
    channelId,
    rootId,
    added,
    usernames,
    userIds,
    restrictedUsernames,
    checking,
    retry,
    busy,
    status,
  } = invitation;
  const room = scope?.invitationChannel?.(channelId);
  const [dialog, setDialog] = useState<string>();
  const t = channelMemberManagementCopy[locale];
  const ru = locale === "ru";
  const remaining = usernames.filter(
    (name) => !added.some((p) => p.username === name),
  );
  const candidates = remaining.flatMap((name) => {
    const person = scope?.person(name);
    return person &&
      person.username === name &&
      !person.deleteAt &&
      !person.isBot &&
      person.id !== scope?.userId &&
      !added.some((p) => p.id === person.id) &&
      userIds.includes(person.id)
      ? [person]
      : [];
  });
  const dialogId = useId();
  const fallback = useRef<HTMLElement | null>(null);
  // A native dialog cannot return focus to an opener removed in the same commit.
  const actionButton = useCallback(
    (button: HTMLButtonElement | null) => {
      if (!button) return;
      return () => {
        const current = document.activeElement;
        if (current === button || current?.closest("dialog")?.id === dialogId)
          fallback.current =
            button
              .closest("article")
              ?.querySelector(".private-notice-dismiss") ?? null;
      };
    },
    [dialogId],
  );
  const held = checking.size > 0;
  const manageable = room?.permission === "allowed" && remaining.length > 0;
  async function eligibility(signal: AbortSignal) {
    if (!scope || !room) return;
    const identity = await scope.account.readChannelIdentity(channelId, signal);
    if (identity.deleteAt || identity.kind !== (room.private ? "P" : "O"))
      return;
    return "membershipGoverned" in identity ? "governed" : "allowed";
  }
  const policy = useInfoRead(
    manageable ? channelId : null,
    Boolean(scope?.online),
    eligibility,
    (issue) => scope?.destination.sessionIssue(issue),
    undefined,
    room?.private ? 1 : 0,
  );
  const decision =
    policy.value.status === "ready" ? policy.value.value : undefined;
  const allowed = manageable && decision === "allowed";
  const selection = JSON.stringify([
    room?.name,
    room?.private,
    candidates.map((p) => [p.id, p.username]),
  ]);
  const available = useRef<
    (id: string, version: string[], privacy: boolean) => boolean
  >(() => false);
  useLayoutEffect(() => {
    if (document.activeElement === document.body)
      fallback.current?.focus({ preventScroll: true });
    fallback.current = null;
    available.current = (id, version, privacy) =>
      Boolean(
        scope?.online &&
          version === userIds &&
          room?.private === privacy &&
          (held
            ? checking.has(id)
            : allowed && candidates.some((p) => p.id === id)),
      );
    if (dialog && (dialog !== selection || !allowed || !scope?.online || busy))
      setDialog(undefined);
    return () => {
      available.current = () => false;
    };
  });
  if (!scope || !room)
    return (
      <PublishedPostBody
        message={original}
        locale={locale}
        authorName={ru ? "Система" : "System"}
        inlineBlocks
      />
    );

  const canAct =
    held ||
    ((allowed || (manageable && !scope.online)) && candidates.length > 0);
  const disabled = busy || !scope.online;
  const complete = !remaining.length && !restrictedUsernames.length;
  const choose =
    candidates.length > 1 ||
    (retry !== undefined &&
      !candidates.some((p) => retry.get(p.id)?.username === p.username));
  const action = busy
    ? t.working
    : held
      ? t.check
      : choose
        ? ru
          ? "Выбрать участников"
          : "Choose people"
        : status && retry
          ? t.retry
          : ru
            ? "Добавить в канал"
            : "Add to channel";

  async function submit(selected: ChannelProfile[]) {
    setDialog(undefined);
    if (!scope || !room || !canAct || disabled || (!held && !selected.length))
      return;
    const pending = { ...invitation, busy: true, status: "" };
    if (!update(invitation, pending)) return;
    const result = await addChannelMembers({
      account: scope.account,
      channelId,
      postRootId: rootId,
      // A conversion keeps the ID. Never reuse consent for the previous channel kind.
      checkInvitation: async (signal) => {
        if ((await eligibility(signal)) === "allowed") return true;
        policy.retry();
        return false;
      },
      onMember: room.changed,
      language: locale,
      targets: selected.map((p) => p.id),
      checking,
      signal: scope.account.lifetime,
      available: (id) => available.current(id, userIds, room.private),
      sessionIssue: scope.destination.sessionIssue,
    });
    if (!result) return;
    const { confirmed, unresolved, stopped } = result;
    // Keep the verified names for readback even if a profile is evicted.
    const chosen = held
      ? new Map(retry)
      : new Map(
          selected.map((p) => [
            p.id,
            {
              id: p.id,
              username: p.username,
              label: mentionDisplayName(p, scope.destination.format),
            },
          ]),
        );
    const success: Recipient[] = [];
    for (const id of confirmed) {
      const person = chosen.get(id);
      if (person) success.push(person);
      chosen.delete(id);
    }
    update(pending, {
      ...invitation,
      added: [...added, ...success],
      checking: unresolved,
      retry: chosen.size ? chosen : undefined,
      status: stopped,
    });
  }

  return (
    <div className="outside-mention published-post">
      <span role="status">
        {added.length > 0 && (
          <>
            {names(
              added.map((p) => p.username),
              locale,
              added,
            )}
            {ru ? " теперь в канале." : " now in the channel."}
            {!complete && " "}
          </>
        )}
        {!complete && (
          <>
            {names([...remaining, ...restrictedUsernames], locale, candidates)}
            {ru
              ? " вне канала. Уведомление не отправлено."
              : " outside the channel. No notification was sent."}
            {restrictedUsernames.length > 0 &&
              (ru
                ? " Состав канала ограничен группой."
                : " Channel membership is restricted by group.")}
            {manageable &&
              decision === "governed" &&
              (ru
                ? " Состав канала определяет политика сервера."
                : " Channel membership is managed by server policy.")}
            {room.permission === "denied" &&
              remaining.length > 0 &&
              (ru
                ? " У вас нет прав добавлять участников."
                : " You don’t have permission to add people.")}
            {allowed &&
              candidates.length > 0 &&
              candidates.length <
                remaining.length + restrictedUsernames.length && (
                <>
                  {ru ? " Можно добавить только " : " You can only add "}
                  {names(
                    candidates.map((p) => p.username),
                    locale,
                    candidates,
                  )}
                  .
                </>
              )}
            {!scope.online &&
              canAct &&
              (ru ? " Для добавления нужна связь." : " Connect to add people.")}
            {status && ` ${status}`}
          </>
        )}
      </span>
      {manageable && !held && policy.value.status === "failed" && (
        <button
          type="button"
          className="outside-mention-action"
          ref={actionButton}
          onClick={policy.retry}
        >
          {t.retry}
        </button>
      )}
      {canAct && (
        <button
          type="button"
          ref={actionButton}
          className="outside-mention-action"
          aria-disabled={disabled || undefined}
          aria-busy={busy || undefined}
          onKeyDown={(event) => guardButtonActivation(event, disabled)}
          onClick={() => {
            if (disabled) return;
            if (!held && (choose || room.private)) setDialog(selection);
            else void submit(candidates);
          }}
        >
          {action}
        </button>
      )}
      {dialog === selection && allowed && scope.online && !busy && (
        <ConfirmInvitation
          dialogId={dialogId}
          people={candidates}
          choose={choose}
          retry={retry}
          room={room}
          locale={locale}
          scope={scope}
          cancel={() => setDialog(undefined)}
          submit={submit}
        />
      )}
    </div>
  );
}

function ConfirmInvitation({
  dialogId,
  people,
  choose,
  retry,
  room,
  locale,
  scope,
  cancel,
  submit,
}: {
  dialogId: string;
  people: ChannelProfile[];
  choose: boolean;
  retry?: Invitation["retry"];
  room: InvitationChannel;
  locale: EntryLanguage;
  scope: MentionProfiles;
  cancel: () => void;
  submit: (people: ChannelProfile[]) => void;
}) {
  const t = channelMemberManagementCopy[locale];
  const ru = locale === "ru";
  const title = useId();
  const note = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  useModalDialog(dialog, back);
  const [selected, setSelected] = useState(
    () =>
      new Set(
        people
          .filter((p) => !retry || retry.get(p.id)?.username === p.username)
          .map((p) => p.id),
      ),
  );
  const who = !choose ? `@${people[0].username} ` : "";
  const heading = ru
    ? `Добавить ${who}в ${room.private ? "закрытый " : ""}канал «${room.name}»?`
    : `Add ${who}to ${room.private ? "private " : ""}channel ${room.name}?`;
  return createPortal(
    <PromptDialog
      id={dialogId}
      ref={dialog}
      presentation="alert"
      className="directory-join-dialog outside-mention-dialog"
      close={
        <DialogCloseButton
          className="directory-join-close"
          label={ru ? "Закрыть" : "Close"}
          onClick={cancel}
        />
      }
      aria-labelledby={title}
      aria-describedby={note}
      onBackdropDismiss={cancel}
      onCancel={(event) => {
        event.preventDefault();
        event.stopPropagation();
        cancel();
      }}
      heading={<h2 id={title}>{heading}</h2>}
      cancel={
        <button
          type="button"
          className="form-action"
          ref={back}
          onClick={cancel}
        >
          {t.cancel}
        </button>
      }
      action={
        <button
          type="button"
          className="form-action"
          data-tone="primary"
          disabled={!selected.size}
          onClick={() => submit(people.filter((p) => selected.has(p.id)))}
        >
          {t.addSelected}
        </button>
      }
    >
      <div className="directory-join-body modal-scroll">
        <p id={note}>
          {room.private
            ? ru
              ? "Новым участникам будет доступна история канала."
              : "New members will be able to read the channel history."
            : ru
              ? "Выберите, кого добавить."
              : "Choose who to add."}
        </p>
        {choose &&
          people.map((person) => (
            <ChannelMemberOption
              key={person.id}
              profile={person}
              nameFormat={scope.destination.format}
              checked={selected.has(person.id)}
              onChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(person.id);
                else next.delete(person.id);
                setSelected(next);
              }}
            />
          ))}
      </div>
    </PromptDialog>,
    document.body,
  );
}
