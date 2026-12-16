import { useCallback, useContext, useId, useSyncExternalStore } from "react";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { WindowSelect } from "../controls/WindowSelect.tsx";
import type { IntegrationCard } from "../mattermost/integration-cards.ts";
import type { LocalPost } from "../mattermost/local-history.ts";
import { CardDirectorySelect } from "./CardDirectorySelect.tsx";
import { cardChanged } from "./card-commands.ts";
import {
  PublishedLinkNavigation,
  PublishedPostLink,
} from "./PublishedPostLink.tsx";
import { PostActionScope } from "./post-action-scope.ts";
import {
  publishedLinkHref,
  publishedLinkTarget,
} from "./published-link-target.ts";

const text = {
  en: {
    integrationError: "Integration error.",
    sending: "Sending…",
    checking: "Checking the card…",
    accepted: "The bot accepted the command.",
    unavailable: "This action was no longer available on the last attempt.",
    offline: "Offline. The command was not sent.",
    unconfirmed:
      "The bot may have run the command. Pressing again will send it again.",
    changed:
      "The card changed. The bot may have run the command. Pressing again will send it again.",
    unchanged:
      "The card is unchanged. The bot may have run the command. Pressing again will send it again.",
    failed: "Couldn’t check the card. Try again.",
    check: "Check card",
    unresolved: (names: string[]) =>
      `No confirmation for ${names.map((name) => `“${name}”`).join(", ")}. The bot may have run the command. Pressing again will send it again.`,
  },
  ru: {
    integrationError: "Ошибка интеграции.",
    sending: "Отправляем…",
    checking: "Проверяем карточку…",
    accepted: "Бот принял команду.",
    unavailable: "При последней попытке действие было недоступно.",
    offline: "Нет связи. Команда не отправлена.",
    unconfirmed:
      "Бот мог выполнить действие. Повторное нажатие отправит команду ещё раз.",
    changed:
      "Карточка обновилась. Выполнено ли действие, неизвестно. Повторное нажатие отправит команду ещё раз.",
    unchanged:
      "Карточка прежняя. Бот мог выполнить действие. Повторное нажатие отправит команду ещё раз.",
    failed: "Не удалось проверить карточку. Попробуйте ещё раз.",
    check: "Проверить карточку",
    unresolved: (names: string[]) =>
      `Без подтверждения — ${names.map((name) => `«${name}»`).join(", ")}. Бот мог выполнить действие. Повторное нажатие отправит команду ещё раз.`,
  },
};

function keepFocus(button: HTMLButtonElement | null) {
  if (button)
    return () => {
      if (button === button.ownerDocument.activeElement)
        button
          .closest<HTMLElement>(".timeline-post")
          ?.focus({ preventScroll: true });
    };
}

function border(style?: string) {
  if (!style || style === "default") return;
  if (/^#(?:[\da-f]{3}){1,2}$/iu.test(style)) return style;
  switch (style) {
    case "danger":
    case "errorTextColor":
    case "dndIndicator":
      return "var(--error)";
    case "good":
    case "success":
    case "onlineIndicator":
      return "var(--profile-presence)";
    case "warning":
    case "awayIndicator":
      return "var(--profile-away)";
    case "linkColor":
    case "mentionHighlightLink":
      return "var(--link)";
    case "sidebarBg":
      return "var(--navigation)";
    case "mentionBg":
    case "newMessageSeparator":
      return "var(--notification)";
    case "sidebarHeaderBg":
    case "sidebarTeamBarBg":
      return "var(--topbar)";
    case "centerChannelColor":
      return "var(--text)";
    case "sidebarText":
    case "sidebarUnreadText":
      return "var(--on-navigation)";
    case "buttonColor":
    case "mentionColor":
    case "sidebarHeaderTextColor":
      return "var(--on-accent)";
    case "centerChannelBg":
      return "var(--canvas)";
    case "sidebarTextHoverBg":
      return "var(--navigation-hover)";
    default:
      return "var(--accent)";
  }
}

export function usePublishedCardButtons(
  post:
    | Pick<
        LocalPost,
        "id" | "channelId" | "updateAt" | "cards" | "cardRevision"
      >
    | undefined,
  locale: keyof typeof text,
  personal?: ReturnType<
    typeof import("../mattermost/personal-card-actions.ts").takePersonalActions
  >,
) {
  const scope = useContext(PostActionScope);
  const commands = personal
    ? scope?.cardCommands?.personal(personal)
    : scope?.cardCommands;
  const id = post?.id;
  const prefix = useId();
  const subscribe = useCallback(
    (notify: () => void) =>
      commands && id ? commands.subscribe(id, notify) : () => {},
    [commands, id],
  );
  // Committed edits can invalidate an open menu before its first command
  // creates any status. Subscribe to that lock as well as command results.
  const snapshot = useSyncExternalStore(subscribe, () =>
    post && commands
      ? (commands.state(post.id) ??
        (commands.blocked(post) ? -1 : commands.generation(post.id)))
      : undefined,
  );
  const state = typeof snapshot === "number" ? undefined : snapshot;
  const copy = text[locale];
  const busy = state?.phase === "sending" || state?.phase === "checking";
  const displayed = busy ? state.previous : state;
  const checking = displayed?.phase === "failed";
  const edited =
    post && displayed?.before && cardChanged(post, displayed.before);
  let message =
    displayed &&
    (displayed.phase !== "accepted" ||
      (!edited && post?.updateAt === displayed.before?.updateAt))
      ? copy[
          displayed.phase === "unchanged" && edited
            ? "changed"
            : displayed.phase
        ]
      : "";
  const integrationError = displayed?.result?.integrationError && !checking;
  if (integrationError) message = copy.unconfirmed;
  const unresolved = displayed?.unresolved;
  if (unresolved?.size && post?.cards) {
    const visible = post.cards.flatMap(
      (card) =>
        card.actions?.filter((action) => unresolved.has(action.id)) ?? [],
    );
    const refused = displayed?.phase === "unavailable";
    if (visible.some((action) => refused || action.id !== displayed?.action)) {
      const warning = copy.unresolved(visible.map((action) => action.name));
      message =
        displayed && unresolved.has(displayed.action) && !checking && !refused
          ? warning
          : [message, warning].filter(Boolean).join(" ");
    }
  }
  if (integrationError) message = copy.integrationError + " " + message;
  const navigation = useContext(PublishedLinkNavigation);
  const location =
    displayed?.phase === "accepted"
      ? displayed.result?.gotoLocation
      : undefined;
  // This is a raw URL from JSON, not Markdown. Preserve literal entity text.
  const target =
    location && /^(?:https?:\/\/|\/)/iu.test(location)
      ? publishedLinkTarget(location.replace(/&/g, "&amp;"))
      : null;
  const href = publishedLinkHref(target, navigation?.serverUrl);
  if (href && !message) message = copy.accepted;
  const note = commands && id && (
    <>
      <div
        className={
          !message
            ? "published-command-note post-action-announcement"
            : "published-command-note"
        }
        data-integration-error={integrationError || undefined}
        role="status"
      >
        {state?.offlinePress && !scope?.online && `${copy.offline} `}
        {busy && message && <span aria-hidden="true">{message}</span>}
        {busy ? (
          <span className="post-action-announcement">{copy[state.phase]}</span>
        ) : (
          message
        )}
        {href && navigation && (
          <>
            {" "}
            <PublishedPostLink target={target} label={href}>
              {href}
            </PublishedPostLink>
          </>
        )}
      </div>
      {checking && (
        <button
          type="button"
          ref={keepFocus}
          className="published-command"
          aria-disabled={busy}
          aria-busy={busy || undefined}
          onClick={() => void commands.retryRead(id)}
          onKeyDown={(event) => guardButtonActivation(event, busy)}
        >
          {copy.check}
        </button>
      )}
    </>
  );
  function controls(card: IntegrationCard) {
    if (!scope || !commands || !post || !card.actions) return;
    const actions = card.actions.filter(
      (action) =>
        action.kind === "button" ||
        action.kind === "options" ||
        scope.cardDirectory,
    );
    if (!actions.length) return;
    return (
      <div className="published-commands">
        {actions.map((action) => {
          const disabled = action.disabled || commands.blocked(post);
          const focusId = personal ? action.id : undefined;
          const sending = !checking && state?.action === action.id && busy;
          const generation = commands.generation(post.id);
          const receipt = commands.selection(post, action.id);
          if (action.kind === "options") {
            const selected =
              typeof receipt === "number"
                ? receipt
                : action.options.findIndex(
                    (item) => item.value === action.defaultOption,
                  );
            return (
              <WindowSelect
                key={action.id}
                label={action.name}
                command={{
                  className: "published-command",
                  focusId,
                  busy: sending,
                  revision: JSON.stringify([generation, action]),
                  onMount: keepFocus,
                  onOpenChange: scope.setCardPickerOpen,
                }}
                disabled={disabled}
                commitUnchanged
                value={selected < 0 ? null : String(selected)}
                options={action.options.map((item, index) => ({
                  value: String(index),
                  label: item.text,
                }))}
                onChange={(index) => {
                  if (generation !== commands.generation(post.id)) return;
                  void commands.send(
                    post,
                    action.id,
                    scope.online,
                    Number(index),
                  );
                }}
              />
            );
          }
          if (action.kind !== "button") {
            const directory = scope.cardDirectory;
            if (!directory) return null;
            return (
              <CardDirectorySelect
                key={JSON.stringify([directory.teamId, action.id, action.kind])}
                context={directory}
                source={action.kind}
                label={action.name}
                locale={locale}
                online={scope.online}
                disabled={disabled}
                selected={
                  typeof receipt === "object" && receipt.kind === action.kind
                    ? receipt
                    : undefined
                }
                command={{
                  className: "published-command",
                  focusId,
                  busy: sending,
                  revision: JSON.stringify([generation, action]),
                  onMount: keepFocus,
                  onOpenChange: scope.setCardPickerOpen,
                }}
                onChange={(selection) => {
                  if (generation === commands.generation(post.id))
                    void commands.send(
                      post,
                      action.id,
                      scope.online,
                      selection,
                    );
                }}
              />
            );
          }
          const hint = action.tooltip ? `${prefix}-${action.id}` : undefined;
          const primary = action.style === "primary";
          return (
            <button
              type="button"
              key={action.id}
              ref={keepFocus}
              className="published-command"
              data-command-focus={focusId}
              data-primary={primary || undefined}
              data-danger={action.style === "danger" || undefined}
              aria-describedby={hint}
              data-tooltip={action.tooltip}
              data-tooltip-tap={action.disabled && hint ? "" : undefined}
              aria-disabled={disabled}
              aria-busy={sending || undefined}
              style={
                disabled || primary
                  ? undefined
                  : { borderColor: border(action.style) }
              }
              onKeyDown={(event) => guardButtonActivation(event, disabled)}
              onClick={(event) => {
                if (disabled) return;
                event.currentTarget.focus({ preventScroll: true });
                void commands.send(post, action.id, scope.online);
              }}
            >
              <span className="published-command-label">{action.name}</span>
              {hint && (
                <span hidden id={hint}>
                  {action.tooltip}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }
  return { controls, note };
}
