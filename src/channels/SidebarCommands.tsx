import {
  type ComponentProps,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { isAndroid } from "../build-platform.ts";
import { LinkIcon } from "../controls/LinkIcon.tsx";
import { PromptDialog } from "../controls/WindowDialog.tsx";
import { threadBulkWaitMs } from "../mattermost/account-followed-threads.ts";
import type { JoinedTeam } from "../mattermost/joined-teams.ts";
import { conversationLimits } from "../mattermost/sidebar-display-settings.ts";
import {
  channelUnreadCounts,
  managedSidebarChannelIds,
} from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import { bulkReadCopy } from "./BulkReadConfirmation.tsx";
import { channelMenuCommands } from "./channel-menu-commands.ts";
import { channelVisitsFor } from "./channel-visit.ts";
import { LeaveChannelPrompt } from "./LeaveChannelPrompt.tsx";
import { copyToClipboard } from "./post-action-scope.ts";
import {
  SidebarActionIcon,
  SidebarActionMenu,
  SidebarMenuItem,
} from "./SidebarActionMenu.tsx";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import { categoryNameKey } from "./use-custom-sidebar-categories.ts";
import {
  previewCategory,
  previewChannel,
  previewRead,
  type SidebarActions,
  verifyPreference,
} from "./use-sidebar-actions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

export type SidebarCommandContext = {
  connection: WorkspaceConnection;
  team: JoinedTeam;
  serverUrl: string;
  online: boolean;
  catalogReady: boolean;
  collapsedThreads: boolean;
  separateUnreads: boolean;
  actions: SidebarActions;
  categoryNameTaken: (name: string, exceptId?: string) => boolean;
  snapshot: TeamSidebar | null;
  limit: number;
  report: ReportWorkspaceFeedback;
  sessionIssue: (issue: "unauthorized") => void;
};

export function changeConversationLimit(
  context: SidebarCommandContext,
  value: (typeof conversationLimits)[number],
  feedback?: Pick<Action, "onWriteFailure" | "onVerified">,
) {
  const { connection, actions, online } = context;
  return (
    online &&
    actions.run({
      target: "preferences",
      keys: ["limit"],
      ...feedback,
      previewPreferences: (current) => ({ ...current, limit: value }),
      write: (signal) =>
        connection.updateSidebarDisplaySetting(
          { kind: "conversationLimit", value },
          signal,
        ),
      verify: verifyPreference(
        connection,
        (current) => current.limit === value,
      ),
    })
  );
}

type Category = TeamSidebar["data"]["categories"][number];
type Channel = TeamSidebar["data"]["channels"][number];
type Change = Parameters<WorkspaceConnection["updateSidebarCategory"]>[2];
type Action = Parameters<SidebarActions["run"]>[0];
type Page = "sort" | "show" | "rename" | "readAll" | "leave";

export function SidebarCommands({
  context,
  category,
  categoryMove,
  channel,
  unread,
  start,
  children,
  quickActions,
  ...menu
}: Omit<ComponentProps<typeof SidebarActionMenu>, "children"> & {
  children?: ReactNode;
  context: SidebarCommandContext;
  category?: Category;
  categoryMove?: {
    up: boolean;
    down: boolean;
    disabled: boolean;
    run: (step: -1 | 1) => void;
  };
  channel?: Channel;
  unread: boolean;
  quickActions?: (tiles: ReactNode, rows: ReactNode) => ReactNode;
  start?: (opener: HTMLButtonElement) => void;
}) {
  const { connection, team, online, limit, report } = context;
  const text = sidebarCategoryCopy[menu.language];
  const [selection, setPage] = useState<
    Exclude<Page, "readAll"> | { kind: "readAll"; channelIds: string[] }
  >();
  const page = typeof selection === "object" ? selection.kind : selection;
  const [focus, setFocus] = useState<string>();
  const [name, setName] = useState(category?.displayName ?? "");
  if (!online && page === "readAll") setPage(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const confirming = page === "readAll";
  const safeAction = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!confirming) return;
    const modal = dialog.current;
    modal?.showModal();
    safeAction.current?.focus({ preventScroll: true });
    return () => modal?.close();
  }, [confirming]);
  function close() {
    dialog.current?.close();
    menu.dismiss();
    menu.anchor()?.focus({ preventScroll: true });
  }
  function save(action: Action) {
    if (online && context.actions.run(action)) close();
  }
  function categoryKeys(change: Change["field"]) {
    if (!category) return [];
    return [
      category.id + ":" + change,
      ...(change === "muted"
        ? category.channelIds.map((id) => "mute:" + id)
        : []),
    ];
  }
  function edit(change: Change) {
    if (!category) return;
    const project = previewCategory(category.id, {
      [change.field]: change.value,
    });
    const members = new Set(category.channelIds);
    save({
      target: "team",
      keys:
        change.field === "displayName"
          ? [
              ...categoryKeys(change.field),
              categoryNameKey(category.displayName),
              categoryNameKey(change.value),
            ]
          : categoryKeys(change.field),
      preview: (data) => {
        const next = project(data);
        return change.field !== "muted"
          ? next
          : {
              ...next,
              channels: next.channels.map((room) =>
                members.has(room.id) ? { ...room, muted: change.value } : room,
              ),
            };
      },
      write: (signal) =>
        connection.updateSidebarCategory(team.id, category.id, change, signal),
    });
  }
  const direct = category?.kind === "direct_messages";
  const sort =
    category?.sorting === "manual" || category?.sorting === "recent"
      ? category.sorting
      : "alpha";
  const managedIds = managedSidebarChannelIds(
    context.snapshot?.data.categories ?? [],
  );
  const categoryIds = new Set(category?.channelIds);
  const categoryUnreads =
    category && !direct
      ? (context.snapshot?.data.channels ?? [])
          .filter(
            (room) =>
              categoryIds.has(room.id) &&
              !managedIds.has(room.id) &&
              !room.deleteAt &&
              channelUnreadCounts(room, context.collapsedThreads).unread,
          )
          .map((room) => room.id)
      : [];
  const rooms = context.snapshot?.data.channels ?? [];
  const readIds = channel
    ? [channel.id]
    : typeof selection === "object"
      ? selection.channelIds
      : categoryUnreads;
  const readKeys = [
    ...readIds.map((id) => "read:" + id),
    ...(category ? ["read-category:" + category.id] : []),
  ];
  const pendingRead = context.actions.blocked(readKeys);
  const channelCommands = channel && channelMenuCommands(context, channel);
  const leaveCommand = channelCommands?.leave;
  const check = (op: NonNullable<typeof pendingRead>) => {
    context.actions.retry(op);
    close();
  };
  const sharedRead = rooms.some(
    (room) =>
      readIds.includes(room.id) && (room.kind === "D" || room.kind === "G"),
  );
  const readTarget = sharedRead ? "conversation" : "team";
  const readBlocked = !context.catalogReady || !online;
  function markRead() {
    const visits = channelVisitsFor(connection);
    const selected = rooms.filter((row) => readIds.includes(row.id));
    const observed = context.snapshot?.memberOrders ?? {};
    let preview = previewRead(selected, observed);
    let confirmed: number | undefined;
    let partialReported = false;
    save({
      target: readTarget,
      keys: readKeys,
      preview: (data, snapshot) => preview(data, snapshot),
      retainPreview: () => confirmed !== undefined && confirmed > 0,
      receiptTimeout: threadBulkWaitMs,
      write: (signal, dispatch) =>
        visits.markChannels(
          readIds,
          async (keepReservation) => {
            signal.throwIfAborted();
            // Preceding post marks have settled. Keep the selected channels and
            // their message totals, but include member receipts before this write.
            const marks = visits.snapshot();
            const atSend = selected.map((room) => {
              const member = marks.get(room.id);
              if (
                !member ||
                BigInt(member.order) <= BigInt(observed[room.id] ?? 0)
              )
                return room;
              return { ...room, ...member.counts };
            });
            const receipt = await connection.recordChannelsRead(
              readIds,
              signal,
              () => {
                dispatch();
                keepReservation();
              },
            );
            confirmed = Object.keys(receipt.times).length;
            preview = previewRead(atSend, observed, receipt);
          },
          signal,
        ),
      async verify(signal, { catalog, report, language }) {
        if (
          category &&
          !partialReported &&
          confirmed !== undefined &&
          confirmed < readIds.length
        ) {
          report(bulkReadCopy[language].partial(confirmed, readIds.length), {
            tone: "error",
          });
          partialReported = true;
        }
        return visits.afterPending(() => {
          signal.throwIfAborted();
          return catalog.refresh(signal);
        }, readIds);
      },
    });
  }
  const blocked = !online;
  const returnToMenu = () => {
    setFocus(page);
    setPage(undefined);
  };
  const titles = {
    sort: text.sort,
    show: text.show,
    rename: text.rename,
    readAll: text.readAll,
    leave: text.leave,
  };
  function next(
    target: Page,
    icon: ComponentProps<typeof SidebarMenuItem>["icon"],
    detail?: string,
    disabled = false,
  ) {
    return (
      <SidebarMenuItem
        icon={icon}
        option={target}
        destructive={target === "leave"}
        label={titles[target]}
        detail={detail}
        disabled={disabled || blocked}
        onClick={() =>
          setPage(
            target === "readAll"
              ? { kind: target, channelIds: categoryUnreads }
              : target,
          )
        }
      />
    );
  }
  if (page === "leave" && leaveCommand) {
    return (
      <LeaveChannelPrompt
        language={menu.language}
        privateChannel={leaveCommand.privateChannel}
        pending={leaveCommand.pending}
        offline={blocked}
        cancel={returnToMenu}
        confirm={(closePrompt) => {
          if (leaveCommand.activate()) {
            closePrompt();
            close();
          }
        }}
      />
    );
  }
  if (confirming) {
    const pending = pendingRead;
    return (
      <PromptDialog
        ref={dialog}
        presentation={"task"}
        className="window-form archive-channel-dialog"
        aria-labelledby={menu.id + "-title"}
        aria-describedby={menu.id + "-detail"}
        heading={
          <>
            {isAndroid && (
              <button
                type="button"
                className="window-form-close"
                aria-label={text.back}
                onClick={returnToMenu}
              >
                <SidebarActionIcon name="back" />
              </button>
            )}
            <h2 id={menu.id + "-title"}>{text.readAllTitle}</h2>
          </>
        }
        close={
          isAndroid && (
            <button
              type="button"
              className="window-form-close"
              aria-label={text.close}
              onClick={close}
            >
              <SidebarActionIcon name="close" />
            </button>
          )
        }
        onCancel={(event) => {
          event.preventDefault();
          returnToMenu();
        }}
        cancel={
          <button type="button" ref={safeAction} onClick={returnToMenu}>
            {text.cancel}
          </button>
        }
        action={
          <button
            type="button"
            data-tone="primary"
            disabled={
              blocked ||
              (!pending && readBlocked) ||
              Boolean(pending && pending.phase !== "retry")
            }
            onClick={() => (pending ? check(pending) : markRead())}
          >
            {pending ? text.check : text.confirmRead}
          </button>
        }
      >
        <p id={menu.id + "-detail"} className="archive-channel-note">
          {menu.title}
        </p>
      </PromptDialog>
    );
  }
  let actions: ReactNode;
  if (page === "sort") {
    actions = (["alpha", "recent", "manual"] as const)
      .filter((mode) => mode !== "manual" || !direct)
      .map((mode) => (
        <SidebarMenuItem
          key={mode}
          icon={mode}
          label={text[mode]}
          current={sort === mode}
          disabled={
            blocked || !!context.actions.blocked([category?.id + ":sorting"])
          }
          onClick={() =>
            sort === mode ? close() : edit({ field: "sorting", value: mode })
          }
        />
      ));
  } else if (page === "show") {
    actions = conversationLimits.map((value) => (
      <SidebarMenuItem
        key={value}
        icon="group"
        label={String(value)}
        current={limit === value}
        disabled={blocked || !!context.actions.blocked(["limit"])}
        onClick={() => {
          if (changeConversationLimit(context, value)) close();
        }}
      />
    ));
  } else if (page === "rename" && category) {
    const value = name.trim();
    const taken = context.categoryNameTaken(value, category.id);
    actions = (
      <form
        className="sidebar-rename"
        onSubmit={(event) => {
          event.preventDefault();
          if (value && !taken && value.length <= categoryNameLimit)
            edit({ field: "displayName", value });
        }}
      >
        <label className="form-field">
          {text.name}
          <input
            data-sidebar-menu-option="name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            required
            maxLength={categoryNameLimit}
          />
        </label>
        {taken && <small role="alert">{text.unique}</small>}
        <button
          type="submit"
          className="form-action"
          data-tone="primary"
          disabled={
            blocked ||
            !!context.actions.blocked([category.id + ":displayName"]) ||
            !value ||
            taken ||
            value.length > categoryNameLimit
          }
        >
          {text.done}
        </button>
      </form>
    );
  } else if (category) {
    actions = (
      <>
        {!direct &&
          (!context.separateUnreads || pendingRead?.phase === "retry") &&
          (pendingRead?.phase === "retry" ? (
            <SidebarMenuItem
              icon="check"
              label={text.check}
              disabled={blocked}
              onClick={() => check(pendingRead)}
            />
          ) : (
            next(
              "readAll",
              "check",
              undefined,
              readBlocked || !!pendingRead || !categoryUnreads.length,
            )
          ))}
        {!direct && (
          <SidebarMenuItem
            icon="bell"
            label={category.muted ? text.unmuteCategory : text.muteCategory}
            disabled={
              blocked || !!context.actions.blocked(categoryKeys("muted"))
            }
            onClick={() => edit({ field: "muted", value: !category.muted })}
          />
        )}
        {category.kind === "custom" && next("rename", "edit")}
        {categoryMove?.up && (
          <SidebarMenuItem
            icon="up"
            label={text.moveUp}
            disabled={categoryMove.disabled}
            onClick={() => categoryMove.run(-1)}
          />
        )}
        {categoryMove?.down && (
          <SidebarMenuItem
            icon="down"
            label={text.moveDown}
            disabled={categoryMove.disabled}
            onClick={() => categoryMove.run(1)}
          />
        )}
        {next("sort", sort, text[sort])}
        {direct && next("show", "group", String(limit))}
        {direct && (
          <SidebarMenuItem
            icon="chat"
            label={startConversationCopy[menu.language].action}
            onClick={() => {
              const opener = menu.anchor();
              close();
              if (opener) start?.(opener);
            }}
          />
        )}
        {children}
      </>
    );
  } else if (channel && channelCommands) {
    const teamChannel = channel.kind === "O" || channel.kind === "P";
    const read = (
      <SidebarMenuItem
        icon="check"
        label={
          pendingRead?.phase === "retry"
            ? text.check
            : unread
              ? text.read
              : text.unread
        }
        disabled={
          blocked ||
          (!pendingRead && readBlocked) ||
          Boolean(pendingRead && pendingRead.phase !== "retry")
        }
        onClick={() => {
          if (pendingRead) return check(pendingRead);
          if (unread) return markRead();
          save({
            target: readTarget,
            keys: readKeys,
            preview: previewChannel(channel.id, {
              msgCount: Math.max(0, (channel.totalMsgCount ?? 0) - 1),
              msgCountRoot: Math.max(0, (channel.totalMsgCountRoot ?? 0) - 1),
            }),
            async write(signal) {
              const postId = await connection.readLatestChannelPostId(
                channel.id,
                context.collapsedThreads,
                signal,
              );
              if (!postId) return false;
              return connection.markPostUnread(
                channel.id,
                postId,
                signal,
                context.collapsedThreads,
              );
            },
          });
        }}
      />
    );
    const mute = (
      <SidebarMenuItem
        icon={channelCommands.mute.needsCheck ? "check" : "bell"}
        tile={Boolean(quickActions)}
        label={
          channelCommands.mute.needsCheck
            ? text.checkMute
            : channelCommands.mute.muted
              ? text.unmute
              : text.mute
        }
        disabled={channelCommands.mute.disabled}
        onClick={() => {
          if (channelCommands.mute.activate()) close();
        }}
      />
    );
    const link = teamChannel && (
      <SidebarMenuItem
        icon={<LinkIcon size={16} />}
        tile={Boolean(quickActions)}
        label={text.copyLink}
        onClick={() => {
          const url = new URL(
            encodeURIComponent(team.name) +
              "/channels/" +
              encodeURIComponent(channel.name),
            context.serverUrl.replace(/\/?$/, "/"),
          );
          void copyToClipboard(
            url.href,
            () => !connection.lifetime.aborted,
          ).then(
            (copied) => {
              if (copied) report(text.copied, { tone: "success" });
            },
            () => report(text.copyFailed, { tone: "error" }),
          );
          close();
        }}
      />
    );
    const leave =
      leaveCommand &&
      (leaveCommand.needsCheck ? (
        <SidebarMenuItem
          icon="check"
          label={text.check}
          disabled={leaveCommand.disabled}
          onClick={() => {
            if (leaveCommand.activate()) close();
          }}
        />
      ) : (
        next("leave", "logout", undefined, leaveCommand.disabled)
      ));
    actions = quickActions ? (
      quickActions(
        <>
          {mute}
          {link}
        </>,
        <>
          {read}
          {leave}
        </>,
      )
    ) : (
      <>
        {read}
        {mute}
        {children}
        {link}
        {leave}
      </>
    );
  } else actions = children;
  return (
    <SidebarActionMenu
      {...menu}
      dialogRef={dialog}
      title={page ? titles[page] : menu.title}
      subtitle={page ? menu.title : menu.subtitle}
      dismiss={menu.dismiss}
      focus={
        page
          ? page === "rename"
            ? "name"
            : undefined
          : (focus ?? menu.focus ?? (channel ? "favorite" : undefined))
      }
      back={page ? returnToMenu : menu.back}
      key={page ?? "menu"}
    >
      {actions}
    </SidebarActionMenu>
  );
}
