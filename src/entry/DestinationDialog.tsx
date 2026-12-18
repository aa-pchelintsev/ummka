import { useId, useLayoutEffect, useRef } from "react";
import { isMobile } from "../build-platform.ts";
import type { openPostNavigation } from "../channels/post-navigation.ts";
import { PromptDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "./language.ts";
import "./destination-dialog.css";

export type DestinationConsent = {
  kind: "consent";
  step: Parameters<Parameters<typeof openPostNavigation>[3]>[0];
  hasPost: boolean;
  previousMembership?: string;
};
export type DestinationChoice =
  | DestinationConsent
  | { kind: "localPending"; text: string };
export type DestinationModal =
  | (DestinationChoice & { answer: (yes: boolean) => void })
  | { kind: "waiting"; choice: DestinationChoice }
  | {
      kind: "error";
      text: string;
      close: () => void;
      heading?: string;
      closeLabel?: true;
      consent?: DestinationConsent;
    };

const copy = {
  en: {
    close: "Close",
    cancel: "Cancel",
    join: "Join and open",
    working: "Joining…",
    save: "Save on this device",
    saving: "Saving on this device…",
    ok: "OK",
    title: "Open message",
    private: "Join the private channel?",
    privateNote: (name: string, hasPost: boolean) =>
      `${hasPost ? "The message is in" : "The link leads to"} the private channel “${name}”. You haven’t been added, but the server allows you to join. Once you join, you’ll see its history and other members will see you in the member list.`,
    team: (name: string, channel?: string) =>
      `Join the team “${name}”${channel ? ` and the channel “${channel}”` : ""}?`,
    place: (team: string, channel?: string) =>
      channel ? `The message is in “${channel}” on the team “${team}”. ` : "",
    teamOpen:
      "You aren’t on this team. It’s open, so you can join it yourself.",
    teamInvitation:
      "You aren’t on this team. The server will check whether you can join.",
    roster: "Other members will see you in the member list if you join.",
  },
  ru: {
    close: "Закрыть",
    cancel: "Отмена",
    join: "Вступить и открыть",
    working: "Вступаем…",
    save: "Сохранить на устройстве",
    saving: "Сохраняем на устройстве…",
    ok: "Понятно",
    title: "Переход к сообщению",
    private: "Вступить в закрытый канал?",
    privateNote: (name: string, hasPost: boolean) =>
      `${hasPost ? "Сообщение — в закрытом канале" : "Ссылка ведёт в закрытый канал"} «${name}». Вас в него не добавляли, но сервер разрешает вступить. После вступления вы увидите его историю, а участники — вас в составе.`,
    team: (name: string, channel?: string) =>
      `Вступить в команду «${name}»${channel ? ` и канал «${channel}»` : ""}?`,
    place: (team: string, channel?: string) =>
      channel ? `Сообщение — в канале «${channel}» команды «${team}». ` : "",
    teamOpen:
      "Вас в этой команде нет. Команда открыта, вступить можно самостоятельно.",
    teamInvitation:
      "Вас в этой команде нет. Сервер проверит возможность вступления.",
    roster: "Если вы вступите, участники увидят вас в составе.",
  },
};

function explain(consent: DestinationConsent, language: EntryLanguage) {
  const { step, hasPost } = consent;
  const text = copy[language];
  if (step.kind === "confirmPrivateChannel")
    return {
      title: text.private,
      note: text.privateNote(step.channel.displayName, hasPost),
    };
  const name = step.team.displayName;
  const channel = step.channel?.displayName;
  const inviteOnly = "kind" in step.team && step.team.kind !== "O";
  return {
    title: text.team(name, step.channel?.joined ? undefined : channel),
    note:
      text.place(name, channel) +
      (inviteOnly ? text.teamInvitation : text.teamOpen) +
      " " +
      text.roster,
  };
}

export function DestinationDialog({
  modal,
  language,
}: {
  modal: DestinationModal;
  language: EntryLanguage;
}) {
  const node = useRef<HTMLDialogElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const titleNode = useRef<HTMLHeadingElement>(null);
  const content = useRef<HTMLElement>(null);
  const heading = useId(),
    description = useId();
  const text = copy[language];
  const waiting = modal.kind === "waiting";
  const choice = waiting ? modal.choice : modal;
  const consent =
    choice.kind === "consent"
      ? choice
      : choice.kind === "error"
        ? choice.consent
        : undefined;
  const detail = consent && explain(consent, language);
  const progress = choice.kind === "localPending" ? text.saving : text.working;
  const title =
    detail?.title ??
    (waiting
      ? progress
      : choice.kind === "error"
        ? (choice.heading ?? text.title)
        : text.title);
  const notice =
    choice.kind === "error" || choice.kind === "localPending"
      ? choice.text
      : [consent?.previousMembership, detail?.note ?? progress]
          .filter(Boolean)
          .join(" ");
  const shortNotice = !consent && modal.kind === "error";

  useLayoutEffect(() => {
    const dialog = node.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  useLayoutEffect(() => {
    if (modal.kind === "waiting")
      titleNode.current?.focus({ preventScroll: true });
    else
      (isMobile && !shortNotice ? content.current : primary.current)?.focus({
        preventScroll: true,
      });
  }, [modal.kind, shortNotice]);

  function dismiss() {
    if ("answer" in modal) modal.answer(false);
    if (modal.kind === "error") modal.close();
  }
  return (
    <PromptDialog
      ref={node}
      className="destination-dialog"
      presentation={shortNotice ? "alert" : "task"}
      data-layout={shortNotice ? "notice" : undefined}
      aria-labelledby={heading}
      aria-describedby={description}
      heading={
        <h2 id={heading} ref={titleNode} tabIndex={-1}>
          {title}
        </h2>
      }
      close={
        (consent || modal.kind === "error") && (
          <button
            type="button"
            className="destination-close"
            aria-label={text.close}
            disabled={waiting}
            onClick={dismiss}
          >
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
            >
              <path d="m6 6 12 12m0-12L6 18" />
            </svg>
          </button>
        )
      }
      cancel={
        modal.kind !== "error" &&
        (!waiting || consent) && (
          <button
            className="secondary-action"
            type="button"
            disabled={waiting}
            onClick={dismiss}
          >
            {text.cancel}
          </button>
        )
      }
      action={
        modal.kind === "error" ? (
          <button
            type="button"
            ref={primary}
            aria-describedby={description}
            onClick={dismiss}
          >
            {consent || modal.closeLabel ? text.close : text.ok}
          </button>
        ) : (
          (!waiting || consent) && (
            <button
              type="button"
              ref={primary}
              disabled={waiting}
              onClick={() => {
                if ("answer" in modal) modal.answer(true);
              }}
            >
              <span role={waiting ? "status" : undefined}>
                {waiting
                  ? progress
                  : choice.kind === "localPending"
                    ? text.save
                    : text.join}
              </span>
            </button>
          )
        )
      }
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <section
        ref={content}
        className="destination-form modal-scroll"
        aria-labelledby={heading}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: The description scrolls in a short window.
        tabIndex={0}
      >
        <p
          id={description}
          role={
            modal.kind === "error" ? "alert" : consent ? undefined : "status"
          }
        >
          {notice}
        </p>
      </section>
    </PromptDialog>
  );
}
