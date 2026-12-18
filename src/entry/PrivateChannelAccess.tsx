import { useContext, useId, useLayoutEffect, useRef, useState } from "react";
import { ChannelFieldText } from "../channels/ChannelFieldText.tsx";
import type { namedChannelNavigation } from "../channels/named-channel-navigation.ts";
import { PanelRetry, PanelState } from "../channels/PanelState.tsx";
import { PublishedLinkNavigation } from "../channels/PublishedPostLink.tsx";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { OwnPendingRequest } from "../mattermost/account-channel-join-request.ts";
import { openExternalPostLink } from "../mattermost/external-post-link.ts";
import {
  type AccountChannelsLink,
  routeChannelsLink,
} from "../mattermost/route-channels-link.ts";
import type { EntryLanguage } from "./language.ts";
import type { SystemPostRequest } from "./use-system-permalink.tsx";
import "./private-channel-access.css";

type Route = ReturnType<typeof namedChannelNavigation>;
export type RequestStep = Extract<
  Awaited<ReturnType<Route["inspectDestination"]>>,
  { kind: "requestAccess" }
>;
export type AccessAction =
  | Parameters<Route["changeRequest"]>[0]
  | { kind: "check" };
export type AccessStatus =
  | "reading"
  | "empty"
  | "pending"
  | "sending"
  | "withdrawing"
  | "checkedEmpty"
  | "withdrawn"
  | "submitRefused"
  | "withdrawRefused"
  | "submitUnconfirmed"
  | "withdrawUnconfirmed"
  | "readFailed"
  | "approving"
  | "approvalUnconfirmed";
export type AccessPrompt = {
  kind: "access";
  step: RequestStep;
  status: AccessStatus;
  pending: OwnPendingRequest | null;
  draft: string;
  previousMembership?: string;
  edit: (value: string) => void;
  answer?: (action: AccessAction) => void;
  reason?: string;
  dismissible: boolean;
  close: () => void;
  handoffPublishedLink?: SystemPostRequest["handoffPublishedLink"];
};
const copy = {
  en: {
    back: "Back",
    close: "Close",
    cancel: "Cancel",
    submit: "Request access",
    submitAgain: "Request again",
    withdraw: "Withdraw request",
    check: "Check request",
    checkAgain: "Check again",
    reason: "Message (optional)",
    meta: (name: string) => `Team “${name}” · private channel`,
    note: "Your request will be reviewed before you can join the channel.",
    count: (n: number) => `${n} / 500 characters`,
    pending: (date: string) =>
      `Request submitted on ${date}. It’s awaiting review.`,
    offline:
      "You’re offline. You can send the request when you’re back online.",
    reading: "Checking access…",
    sending: "Sending request…",
    withdrawing: "Withdrawing request…",
    checkedEmpty: "No pending request was found.",
    withdrawn: "You withdrew the request.",
    submitRefused: (reason?: string) =>
      reason
        ? `Couldn’t send the request: ${reason}`
        : "The server declined the request.",
    withdrawRefused: (reason?: string) =>
      reason
        ? `Couldn’t withdraw the request: ${reason}`
        : "The server declined the withdrawal.",
    submitUnconfirmed: "It’s unclear whether the request was submitted.",
    withdrawUnconfirmed: "It’s unclear whether the request was withdrawn.",
    readFailed: "Couldn’t read the request.",
    approving: "Request approved. Checking membership…",
    approvalUnconfirmed: "Access hasn’t been confirmed yet.",
    linkFailed: "Couldn’t open this link on your device.",
    retryLink: "Try again",
    confirmLink: "Open this link?",
    discardComment: "The comment in this form won’t be saved.",
    stay: "Stay",
    openLink: "Open link",
  },
  ru: {
    back: "Назад",
    close: "Закрыть",
    cancel: "Отмена",
    submit: "Запросить доступ",
    submitAgain: "Запросить снова",
    withdraw: "Отозвать заявку",
    check: "Проверить заявку",
    checkAgain: "Проверить снова",
    reason: "Сообщение (необязательно)",
    meta: (name: string) => `Команда «${name}» · закрытый канал`,
    note: "Заявку рассмотрят и решат, добавить ли вас.",
    count: (n: number) => `${n} / 500 символов`,
    pending: (date: string) => `Заявка отправлена ${date} и ждёт рассмотрения.`,
    offline: "Нет связи. Отправить можно, когда она вернётся.",
    reading: "Проверяем доступ…",
    sending: "Отправляем заявку…",
    withdrawing: "Отзываем заявку…",
    checkedEmpty: "Заявка на рассмотрении не найдена.",
    withdrawn: "Вы отозвали заявку.",
    submitRefused: (reason?: string) =>
      reason
        ? `Не отправили: ${reason}`
        : "Не отправили: сервер отклонил заявку.",
    withdrawRefused: (reason?: string) =>
      reason ? `Не отозвали: ${reason}` : "Сервер отклонил отзыв заявки.",
    submitUnconfirmed: "Неизвестно, отправлена ли заявка.",
    withdrawUnconfirmed: "Неизвестно, отозвана ли заявка.",
    readFailed: "Не удалось прочитать заявку.",
    approving: "Заявку одобрили. Проверяем участие…",
    approvalUnconfirmed: "Доступ ещё не подтвердился.",
    linkFailed: "Не удалось открыть ссылку на устройстве.",
    retryLink: "Повторить",
    confirmLink: "Открыть ссылку?",
    discardComment: "Комментарий в форме не сохранится.",
    stay: "Остаться",
    openLink: "Открыть ссылку",
  },
};

type DescriptionLink = { href: string; origin: HTMLAnchorElement };

export function PrivateChannelAccess({
  prompt,
  language,
  online,
}: {
  prompt: AccessPrompt;
  language: EntryLanguage;
  online: boolean;
}) {
  const node = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const primary = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const links = useContext(PublishedLinkNavigation);
  const openingLink = useRef<DescriptionLink | null>(null);
  const [failedLink, setFailedLink] = useState<DescriptionLink | null>(null);
  const [choice, setChoice] = useState<{
    link: DescriptionLink;
    route: AccountChannelsLink;
  } | null>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLAnchorElement | null>(null);
  const latestPrompt = useRef(prompt);
  useLayoutEffect(() => {
    latestPrompt.current = prompt;
  }, [prompt]);
  const titleId = useId(),
    statusId = useId(),
    warningId = useId(),
    countId = useId(),
    fieldLabelId = useId();
  const text = copy[language];
  const { status, pending, draft, answer, close, dismissible } = prompt;

  function followLink(link: DescriptionLink, route: AccountChannelsLink) {
    const owner = latestPrompt.current;
    if (!owner.dismissible || !link.origin.isConnected) return;
    if (owner.handoffPublishedLink) {
      owner.handoffPublishedLink(link.href, link.origin, route);
    } else {
      links?.open(link.href, link.origin);
    }
  }
  function dismiss() {
    if (!choice) {
      close();
      return;
    }
    returnFocus.current = choice.link.origin;
    setChoice(null);
  }
  async function openDescriptionLink(link: DescriptionLink) {
    if (openingLink.current?.origin === link.origin) return;
    openingLink.current = link;
    const owner = prompt.handoffPublishedLink;
    const stillOpen = () =>
      openingLink.current === link &&
      latestPrompt.current.handoffPublishedLink === owner &&
      node.current?.open &&
      node.current.contains(link.origin);
    try {
      const target = await routeChannelsLink(link.href);
      if (!stillOpen()) return;
      if (target) {
        const current = latestPrompt.current;
        if (!current.dismissible) return;
        setFailedLink(null);
        if (current.draft) setChoice({ link, route: target });
        else followLink(link, target);
        return;
      }
      // Handing an external link to the device does not consume the access prompt.
      await openExternalPostLink(link.href);
      if (stillOpen()) {
        if (failedLink === link) link.origin.focus({ preventScroll: true });
        setFailedLink(null);
      }
    } catch {
      if (stillOpen()) setFailedLink(link);
    } finally {
      if (openingLink.current === link) openingLink.current = null;
    }
  }
  const length = Array.from(draft).length;
  const reading = status === "reading" || status === "approving";
  const sending = status === "sending";
  const withdrawing = status === "withdrawing";
  const editing =
    status === "empty" ||
    status === "checkedEmpty" ||
    status === "submitRefused";
  const unknown =
    status === "submitUnconfirmed" || status === "withdrawUnconfirmed";
  const check =
    unknown || status === "readFailed" || status === "approvalUnconfirmed";
  const waiting = status === "pending" || status === "withdrawRefused";
  const readOnly = !editing;
  const submit = editing || status === "withdrawn";
  const disabled =
    sending || withdrawing || (!online && !waiting) || (submit && length > 500);
  const primaryText = waiting
    ? text.close
    : check
      ? status === "approvalUnconfirmed"
        ? text.checkAgain
        : text.check
      : withdrawing
        ? text.withdraw
        : status === "withdrawn"
          ? text.submitAgain
          : text.submit;
  function summary() {
    if (status === "pending" && pending)
      return text.pending(
        new Intl.DateTimeFormat(language, {
          month: "long",
          day: "numeric",
        }).format(pending.createAt),
      );
    if (!online && submit) return text.offline;
    if (status === "submitRefused" || status === "withdrawRefused")
      return text[status](prompt.reason);
    if (status === "empty" || status === "pending") return "";
    return text[status];
  }
  useLayoutEffect(() => {
    const dialog = node.current;
    if (!dialog) return;
    dialog.showModal();
    const conversation = document.querySelector(".channels-conversation");
    function position() {
      if (conversation && dialog)
        dialog.style.setProperty(
          "--private-access-left",
          conversation.getBoundingClientRect().left + "px",
        );
    }
    position();
    const resize =
      typeof ResizeObserver !== "undefined" && new ResizeObserver(position);
    if (conversation && resize) resize.observe(conversation);
    return () => {
      if (resize) resize.disconnect();
      dialog.close();
    };
  }, []);
  useLayoutEffect(() => {
    if (choice) {
      keep.current?.focus({ preventScroll: true });
      return;
    }
    if (returnFocus.current) {
      returnFocus.current.focus({ preventScroll: true });
      returnFocus.current = null;
      return;
    }
    const target =
      status === "empty"
        ? input.current
        : reading
          ? title.current
          : primary.current;
    target?.focus({ preventScroll: true });
  }, [status, reading, choice]);

  return (
    <WindowDialog
      presentation="screen"
      ref={node}
      className="private-channel-access"
      aria-labelledby={titleId}
      aria-describedby={choice ? warningId : statusId}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Enter" &&
          event.repeat &&
          event.target !== input.current
        )
          event.preventDefault();
      }}
      onBackdropDismiss={() => {
        if (dismissible) dismiss();
      }}
    >
      <header>
        <button
          className="private-access-back"
          type="button"
          aria-label={text.back}
          disabled={!dismissible}
          onClick={dismiss}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M19 12H5m7-7-7 7 7 7" />
          </svg>
        </button>
        <h2 id={titleId} ref={title} tabIndex={-1}>
          {choice ? text.confirmLink : prompt.step.displayName}
        </h2>
        <button
          className="private-access-close"
          type="button"
          aria-label={text.close}
          disabled={!dismissible}
          onClick={dismiss}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="m6 6 12 12m0-12L6 18" />
          </svg>
        </button>
      </header>
      <div className="private-access-content" hidden={Boolean(choice)}>
        {prompt.previousMembership && (
          <p className="private-access-note">{prompt.previousMembership}</p>
        )}
        <p className="private-access-meta">{text.meta(prompt.step.teamName)}</p>
        {prompt.step.purpose && (
          <PublishedLinkNavigation.Provider
            value={
              links && {
                ...links,
                open: (href, origin) => {
                  void openDescriptionLink({ href, origin });
                },
              }
            }
          >
            <ChannelFieldText
              source={prompt.step.purpose}
              locale={language}
              channel={prompt.step.displayName}
              inDialog
            />
          </PublishedLinkNavigation.Provider>
        )}
        {failedLink && (
          <PanelState
            variant="error"
            role="status"
            quiet
            message={text.linkFailed}
            action={
              <PanelRetry onClick={() => void openDescriptionLink(failedLink)}>
                {text.retryLink}
              </PanelRetry>
            }
          />
        )}
        {status === "empty" && (
          <p className="private-access-note">{text.note}</p>
        )}
        {pending?.message && (
          <p className="private-access-message">{pending.message}</p>
        )}
        {(editing || sending || (status === "submitUnconfirmed" && draft)) && (
          <label className="form-field">
            <span id={fieldLabelId}>{text.reason}</span>
            <textarea
              ref={input}
              rows={3}
              value={draft}
              readOnly={readOnly}
              aria-invalid={length > 500}
              aria-labelledby={fieldLabelId}
              aria-describedby={countId}
              onChange={(event) => prompt.edit(event.currentTarget.value)}
            />
            <span id={countId} className="private-access-count">
              {text.count(length)}
            </span>
          </label>
        )}
      </div>
      <footer hidden={Boolean(choice)}>
        <p
          id={statusId}
          role="status"
          className={
            unknown ||
            status.endsWith("Refused") ||
            status === "readFailed" ||
            status === "approvalUnconfirmed"
              ? "private-access-error"
              : undefined
          }
        >
          {summary()}
        </p>
        <div className="private-access-actions">
          {!withdrawing && (
            <button
              className="secondary-action"
              type="button"
              disabled={!dismissible}
              aria-disabled={waiting && !online}
              onClick={() => {
                if (waiting && pending) {
                  if (online)
                    answer?.({ kind: "withdraw", requestId: pending.id });
                } else close();
              }}
            >
              {waiting
                ? text.withdraw
                : [
                      "withdrawn",
                      "withdrawUnconfirmed",
                      "approvalUnconfirmed",
                    ].includes(status)
                  ? text.close
                  : text.cancel}
            </button>
          )}
          {!reading && (
            <button
              ref={primary}
              className="private-access-primary"
              type="button"
              aria-disabled={disabled}
              aria-busy={sending || withdrawing || undefined}
              onClick={() => {
                if (disabled) return;
                if (waiting) close();
                else if (check) answer?.({ kind: "check" });
                else if (submit) answer?.({ kind: "submit", message: draft });
              }}
            >
              {primaryText}
            </button>
          )}
        </div>
      </footer>
      {choice && (
        <>
          <div className="private-access-content">
            <p id={warningId} className="private-access-meta">
              {text.discardComment}
            </p>
          </div>
          <footer>
            <div className="private-access-actions">
              <button
                className="secondary-action"
                type="button"
                ref={keep}
                onClick={dismiss}
              >
                {text.stay}
              </button>
              <button
                className="private-access-primary"
                type="button"
                onClick={() => followLink(choice.link, choice.route)}
              >
                {text.openLink}
              </button>
            </div>
          </footer>
        </>
      )}
    </WindowDialog>
  );
}
