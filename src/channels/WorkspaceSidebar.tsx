import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { isAndroid, isMobile, usesCommandKey } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import type { EntryLanguage } from "../entry/language.ts";
import type { visibleSidebar } from "../mattermost/sidebar-rows.ts";
import {
  ChannelFavoriteItem,
  FavoriteMenuStatus,
  SidebarFavoriteTrigger,
} from "./ChannelFavorite.tsx";
import { CloseConversationItem } from "./CloseConversation.tsx";
import { SidebarActionIcon } from "./SidebarActionMenu.tsx";
import { SidebarCategoryEditor } from "./SidebarCategoryEditor.tsx";
import {
  type SidebarCommandContext,
  SidebarCommands,
} from "./SidebarCommands.tsx";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";
import { sidebarCategoryCopy } from "./sidebar-category-copy.ts";
import { startConversationCopy } from "./start-conversation-copy.ts";
import type { useChannelFavorites } from "./use-channel-favorites.ts";
import type { CloseConversationControl } from "./use-close-conversations.ts";
import type { CustomSidebarCategories } from "./use-custom-sidebar-categories.ts";
import { previewCategory } from "./use-sidebar-actions.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import { useSidebarDrag } from "./use-sidebar-drag.ts";
import { workspaceCopy } from "./workspace-copy.ts";
import "./sidebar-custom-categories.css";
import "./sidebar-drag.css";

type Sections = ReturnType<typeof visibleSidebar>;
type Menu = {
  id: string;
  section: string;
  focus?: "create" | "delete" | "move" | "destination" | "check";
  opener: HTMLButtonElement;
} & ({ kind: "category" | "row" } | { kind: "move"; rooms: readonly string[] });
type MoveMenu = Extract<Menu, { kind: "move" }>;

// Removing a focused trigger on resize does not dispatch React's blur event.
function clearMenuFocus(row: HTMLLIElement | null) {
  if (row?.dataset.sidebarFocus === "menu")
    row.removeAttribute("data-sidebar-focus");
}

export function WorkspaceSidebar({
  sections,
  choose,
  startConversation,
  onMenuOpenChange,
  currentRoomIn,
  favorite,
  closeConversation,
  categories,
  catalog,
  compact,
  language,
  ...context
}: SidebarCommandContext & {
  sections: Sections;
  favorite: ReturnType<typeof useChannelFavorites>;
  closeConversation?: (
    id: string,
    kind: string,
    archived: boolean,
  ) => CloseConversationControl | undefined;
  categories: CustomSidebarCategories;
  catalog: SidebarCategoryCatalog;
  compact: boolean;
  choose: (id: string) => void;
  onMenuOpenChange: (open: boolean) => void;
  startConversation: (opener: HTMLButtonElement) => void;
  currentRoomIn: (categoryId: string) => string | undefined;
  language: EntryLanguage;
}) {
  const text = sidebarCategoryCopy[language];
  const prefix = useId();
  const root = useRef<HTMLElement>(null);
  const finishFocus = useRef<{
    category?: string;
    menu?: Menu;
    room?: string;
    opener: HTMLButtonElement;
  }>(null);
  const reorderFocus = useRef<{ opener: HTMLButtonElement; order?: string }>(
    null,
  );
  const waitingMoveMenu = useRef<MoveMenu | null>(null);
  const headingTargets = useRef(new Map<string, HTMLHeadingElement>());
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuOpen = menu !== null;
  const nativeFocus = CSS.supports?.("selector(:has(:focus-visible))");
  const keyboardInput = useRef(false);

  function rememberInput(event: { type: string }) {
    keyboardInput.current = event.type === "keydown";
  }

  // On older WebViews, emulate :has(:focus-visible) for both buttons.
  function syncSidebarFocus({
    currentTarget,
    target,
  }: FocusEvent<HTMLLIElement> | KeyboardEvent<HTMLLIElement>) {
    if (!(target instanceof Element)) return;
    const visible = CSS.supports?.("selector(:focus-visible)")
      ? target.matches(":focus-visible")
      : keyboardInput.current ||
        document.documentElement.hasAttribute("data-keyboard-navigation");
    if (!visible || target !== document.activeElement) return;
    currentTarget.dataset.sidebarFocus = target.hasAttribute(
      "data-sidebar-favorite",
    )
      ? "menu"
      : "row";
  }

  useLayoutEffect(() => {
    if (!menuOpen) return;
    onMenuOpenChange(true);
    return () => onMenuOpenChange(false);
  }, [menuOpen, onMenuOpenChange]);
  const lastRowMenu = useRef<string>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [announcement, announce] = useState("");
  const lastPicked = useRef<string>(null);
  const shown = sections.filter(
    (section) =>
      section.rows.length ||
      (section.kind === "favorites" &&
        section.collapsed &&
        context.snapshot?.data.categories.find((item) => item.id === section.id)
          ?.channelIds.length) ||
      section.kind === "channels" ||
      section.kind === "direct_messages" ||
      section.kind === "custom" ||
      section.kind === "managed",
  );
  const rows = shown.flatMap((section) => section.rows);
  const current = rows.find((row) => row.current);
  const section = shown.find((item) => item.id === menu?.section);
  const row =
    menu && menu.kind !== "category"
      ? rows.find((item) => item.id === menu.id && !item.archived)
      : undefined;
  const rowAction = row && favorite.action(row.id, row.kind, row.archived);
  const closeAction =
    row && closeConversation?.(row.id, row.kind, row.archived);
  const targetIds =
    menu?.kind === "move"
      ? menu.rooms
      : row && picked.includes(row.id)
        ? rows.filter((item) => picked.includes(item.id)).map(({ id }) => id)
        : row
          ? [row.id]
          : [];
  const movement = targetIds.length ? catalog.movement(targetIds) : "allowed";
  const destinations =
    menu?.kind === "move" && row
      ? categories.destinations(row.id, targetIds)
      : [];
  const movePending = categories.movePhase !== undefined;
  const unavailableTargets = menu?.kind === "move" && !destinations.length;
  const movementIssue = unavailableTargets
    ? text.unavailable
    : movement === "managed"
      ? text.managed
      : movement === "loading"
        ? text.readRights
        : movement === "allowed"
          ? undefined
          : text.noRights;
  const selectedCount =
    targetIds.length > 1 ? text.selected(targetIds.length) : undefined;

  const movable = shown.filter(({ kind }) =>
    ["channels", "favorites", "direct_messages", "custom"].includes(kind),
  );
  const orderBlocked =
    !context.online || !!context.actions.blocked(["category-order"]);
  const menuIndex = section ? movable.indexOf(section) : -1;
  const drag = useSidebarDrag(root, {
    lift(id, node) {
      if (!canLift(id)) return null;
      return {
        kind: "rooms",
        id,
        node,
        rooms:
          !compact && picked.includes(id)
            ? rows
                .filter((item) => picked.includes(item.id))
                .map(({ id }) => id)
            : [id],
      };
    },
    didLift(source) {
      if (source.kind === "rooms" && !picked.includes(source.id)) {
        setPicked([]);
        lastPicked.current = null;
      }
    },
    valid(source) {
      if (!source.node.isConnected) return false;
      if (source.kind === "category")
        return (
          !orderBlocked &&
          !menu &&
          !categories.editor &&
          movable.some((item) => item.id === source.id)
        );
      return canLift(source.id);
    },
    resolve: categories.dragDestination,
    drop(source, destination, keyboard) {
      if (source.kind === "category") {
        moveCategory(
          source.id,
          movable.findIndex((item) => item.id === destination.category),
          source.node,
        );
        return;
      }
      const accepted = categories.dragDestination(
        destination.category,
        destination.rooms,
      );
      if (
        !accepted ||
        accepted.positioned !== Boolean(destination.edge) ||
        accepted.compatible.length !== destination.rooms.length
      ) {
        announce(text.moveCancelled);
        return;
      }
      categories.moveTo(
        source.id,
        destination.category,
        destination.rooms,
        (ids) => {
          if (
            keyboard &&
            ids.includes(source.id) &&
            (document.activeElement === source.node ||
              document.activeElement === document.body)
          ) {
            finishFocus.current = {
              category: destination.category,
              opener: source.node,
              room: source.id,
            };
          }
          setPicked((before) => before.filter((id) => !ids.includes(id)));
          announce("");
        },
        { after: destination.after },
      );
    },
    announce(source, candidate, cancelled) {
      if (source.kind === "category") {
        if (cancelled) announce(text.moveCancelled);
        return;
      }
      const room = rows.find(({ id }) => id === source.id);
      if (!room) return;
      const target = candidate?.destination;
      const area = shown.find(({ id }) => id === target?.category);
      if (cancelled) announce(text.moveCancelled);
      else if (target && area) {
        const remaining = area.rows.filter(
          ({ id }) => !target.rooms.includes(id),
        );
        const position =
          target.after === null
            ? 1
            : remaining.findIndex(({ id }) => id === target.after) + 2;
        announce(
          target.edge
            ? text.movePosition(
                area.title,
                position,
                remaining.length + target.rooms.length,
              )
            : area.title,
        );
      } else announce(text.moveLifted(room.title, source.rooms.length));
    },
  });
  const dragRoom =
    drag?.source.kind === "rooms" &&
    rows.find(({ id }) => id === drag.source.id);
  const dragCategory =
    drag?.source.kind === "category" &&
    movable.find(({ id }) => id === drag.source.id);
  const dragTarget = drag?.candidate?.destination;

  function toggleCategory(section: Sections[number]) {
    if (!context.online) return;
    const change = { field: "collapsed", value: !section.collapsed } as const;
    context.actions.run({
      target: "team",
      keys: [section.id + ":collapsed"],
      preview: previewCategory(section.id, { collapsed: change.value }),
      write: (signal) =>
        context.connection.updateSidebarCategory(
          context.team.id,
          section.id,
          change,
          signal,
        ),
    });
  }

  function moveCategory(id: string, to: number, focus: HTMLButtonElement) {
    const from = movable.findIndex((item) => item.id === id);
    const neighbour = movable[to];
    if (orderBlocked || from < 0 || !neighbour || from === to) return;
    const ids =
      context.snapshot?.data.categories
        .filter((item) => item.kind !== "managed" && item.id !== id)
        .map((item) => item.id) ?? [];
    const index = ids.indexOf(neighbour.id);
    if (index < 0) return;
    const below = to > from;
    const after = below ? neighbour.id : (ids[index - 1] ?? null);
    const started = context.actions.run({
      target: "team",
      keys: ["category-order"],
      preview: (data) => {
        const moving = data.categories.find((row) => row.id === id);
        const categories = data.categories.filter((row) => row.id !== id);
        const at = categories.findIndex((row) => row.id === neighbour.id);
        if (!moving || at < 0) return data;
        categories.splice(at + Number(below), 0, moving);
        return { ...data, categories };
      },
      write: (signal) =>
        context.connection.moveSidebarCategory(
          context.team.id,
          id,
          after,
          signal,
        ),
    });
    if (!started) return;
    announce(text.movePosition(movable[from].title, to + 1, movable.length));
    if (menu) setMenu(null);
    finishFocus.current = { opener: focus };
    reorderFocus.current = { opener: focus };
  }

  function canLift(id: string) {
    return (
      !menu &&
      !categories.editor &&
      categories.dragReady &&
      rows.some((item) => item.id === id && !item.archived) &&
      catalog.movement([id]) === "allowed"
    );
  }

  function anchor() {
    if (!menu) return null;
    if (menu.opener.isConnected) return menu.opener;
    return (
      root.current?.querySelector<HTMLButtonElement>(
        `[data-sidebar-favorite="${CSS.escape(menu.id)}"]`,
      ) ?? null
    );
  }
  const closeMenu = useCallback((menu: Menu) => {
    finishFocus.current = { menu, opener: menu.opener };
    setMenu(null);
  }, []);
  useLayoutEffect(() => {
    if (menu?.kind === "move" && !categories.editor) {
      if (!row || (!movePending && waitingMoveMenu.current === menu)) {
        waitingMoveMenu.current = null;
        closeMenu(menu);
        return;
      }
      waitingMoveMenu.current = movePending ? menu : null;
    } else {
      waitingMoveMenu.current = null;
      if (menu && (!section || (menu.kind === "row" && !row))) closeMenu(menu);
    }
  }, [menu, section, row, movePending, categories.editor, closeMenu]);
  useLayoutEffect(() => {
    const pending = finishFocus.current;
    if (!pending || menu || categories.editor) return;
    finishFocus.current = null;
    const room =
      pending.room &&
      root.current?.querySelector<HTMLButtonElement>(
        `[data-sidebar-room-id="${CSS.escape(pending.room)}"]`,
      );
    const heading =
      pending.category && headingTargets.current.get(pending.category);
    if (room) room.focus();
    else if (heading) heading.focus();
    else if (pending.opener.isConnected) {
      pending.opener.focus({ preventScroll: true });
    } else if (pending.menu) {
      const { id, section: source } = pending.menu;
      const opener = root.current?.querySelector<HTMLButtonElement>(
        `[data-sidebar-favorite="${CSS.escape(id)}"]`,
      );
      const rowSection = shown.find((item) =>
        item.rows.some((row) => row.id === id),
      );
      const category =
        rowSection ??
        context.snapshot?.data.categories.find((item) =>
          item.channelIds.includes(id),
        );
      const target = category && headingTargets.current.get(category.id);
      (
        opener ??
        target ??
        headingTargets.current.get(source) ??
        headingTargets.current.values().next().value
      )?.focus({ preventScroll: true });
    }
  });
  // A refused write or a failed readback can move the same focused button again.
  useLayoutEffect(() => {
    const moved = reorderFocus.current;
    if (!moved) return;
    if (moved.opener !== document.activeElement) {
      reorderFocus.current = null;
      return;
    }
    const order = movable.map((item) => item.id).join(",");
    if (moved.order !== order) {
      moved.order = order;
      moved.opener.scrollIntoView({ block: "nearest" });
    }
    if (!context.actions.blocked(["category-order"]))
      reorderFocus.current = null;
  });
  useLayoutEffect(() => {
    if (!compact || !picked.length) return;
    setPicked([]);
    lastPicked.current = null;
  }, [compact, picked]);
  useEffect(() => {
    if (!picked.length || compact) return;
    function clear() {
      setPicked([]);
      lastPicked.current = null;
      announce(text.selectionCleared);
    }
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        clear();
    }
    function clearOnEscape(event: globalThis.KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !menu &&
        !categories.editor &&
        !event.defaultPrevented
      ) {
        event.preventDefault();
        clear();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", clearOnEscape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", clearOnEscape);
    };
  }, [picked, compact, menu, categories.editor, text.selectionCleared]);

  function modified(event: MouseEvent | KeyboardEvent, id: string) {
    const toggle = usesCommandKey ? event.metaKey : event.ctrlKey;
    if (compact || (!toggle && !event.shiftKey)) return false;
    event.preventDefault();
    const initial = picked.length ? picked : current ? [current.id] : [];
    let next: string[];
    if (toggle) {
      next = initial.includes(id)
        ? initial.filter((item) => item !== id)
        : [...initial, id];
      lastPicked.current = id;
    } else {
      const first = rows.findIndex(
        (row) => row.id === (lastPicked.current ?? current?.id),
      );
      const last = rows.findIndex((row) => row.id === id);
      if (first < 0 || last < 0 || first === last) return true;
      next = rows
        .slice(Math.min(first, last), Math.max(first, last) + 1)
        .map((row) => row.id);
    }
    setPicked(next);
    announce(
      next.length
        ? `${text.selected(next.length)} — ${rows
            .filter((row) => next.includes(row.id))
            .map((row) => row.displayName)
            .join(", ")}.`
        : text.selectionCleared,
    );
    return true;
  }

  function openForm(kind: "create" | "delete") {
    if (!menu) return;
    const origin = menu.opener;
    setMenu({ ...menu, focus: kind });
    const finish = (category?: string) => {
      finishFocus.current = { category, opener: origin };
      setMenu(null);
    };
    if (kind === "create") {
      categories.open({
        kind,
        rooms:
          menu.kind === "move"
            ? rows
                .filter((room) => targetIds.includes(room.id))
                .map((room) => ({ id: room.id, name: room.displayName }))
            : [],
        finish,
        moved: (ids) =>
          setPicked((before) => before.filter((id) => !ids.includes(id))),
      });
    } else if (section?.kind === "custom") {
      const index = shown.indexOf(section);
      categories.open({
        kind,
        id: section.id,
        name: section.title,
        openRoom: currentRoomIn(section.id),
        neighbour: (shown[index + 1] ?? shown[index - 1])?.id,
        finish,
      });
    }
  }

  return (
    <section
      ref={root}
      onKeyDownCapture={nativeFocus ? undefined : rememberInput}
      onMouseDownCapture={nativeFocus ? undefined : rememberInput}
      onTouchStartCapture={nativeFocus ? undefined : rememberInput}
      className="workspace-categories"
      data-sidebar-dragging={drag?.kind === "pointer" || undefined}
      aria-label={workspaceCopy[language].sidebar}
    >
      {categories.dragNeedsCheck && (
        <div className="workspace-notice">
          <button type="button" onClick={categories.checkMove}>
            {text.check}
          </button>
        </div>
      )}
      {shown.map((section) => {
        const headingId = `${prefix}-${section.id}`;
        const categoryIndex = movable.indexOf(section);
        const categoryActions = categoryIndex >= 0;
        return (
          <section
            key={section.id}
            aria-labelledby={headingId}
            data-sidebar-drop-area={section.id}
            data-sidebar-drag-source={
              dragCategory && dragCategory.id === section.id
                ? "pointer"
                : undefined
            }
            data-sidebar-drop={
              drag?.candidate?.area === section.id
                ? drag.candidate.rejected
                  ? "rejected"
                  : dragTarget && !dragTarget.edge
                    ? "category"
                    : undefined
                : undefined
            }
          >
            <div
              data-sidebar-category-id={section.id}
              className="workspace-category__heading"
            >
              <h2
                id={headingId}
                aria-label={section.title}
                tabIndex={-1}
                data-tooltip={section.title}
                data-tooltip-overflow={categoryActions ? "span" : undefined}
                ref={(node) => {
                  if (node) headingTargets.current.set(section.id, node);
                  else headingTargets.current.delete(section.id);
                }}
              >
                {categoryActions ? (
                  <button
                    type="button"
                    className="workspace-category__toggle"
                    aria-label={`${section.collapsed ? text.expand : text.collapse} · ${section.title}`}
                    aria-expanded={!section.collapsed}
                    aria-disabled={
                      !context.online ||
                      !!context.actions.blocked([section.id + ":collapsed"])
                    }
                    aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                    data-sidebar-move-category={
                      !isMobile ? section.id : undefined
                    }
                    onClick={() => toggleCategory(section)}
                    onKeyDown={(event) => {
                      guardButtonActivation(event);
                      if (
                        event.altKey &&
                        ["ArrowUp", "ArrowDown"].includes(event.key)
                      ) {
                        event.preventDefault();
                        moveCategory(
                          section.id,
                          categoryIndex + (event.key === "ArrowUp" ? -1 : 1),
                          event.currentTarget,
                        );
                      }
                    }}
                  >
                    <CategoryLabel section={section} />
                  </button>
                ) : (
                  section.title
                )}
              </h2>
              {categoryActions && (
                <button
                  type="button"
                  className="workspace-category__menu channels-icon-action"
                  onKeyDown={guardButtonActivation}
                  aria-label={
                    section.kind === "direct_messages"
                      ? startConversationCopy[language].menu
                      : text.menu(section.title)
                  }
                  aria-haspopup="dialog"
                  aria-expanded={
                    menu?.kind === "category" &&
                    menu.section === section.id &&
                    !categories.editor
                  }
                  onClick={(event) =>
                    setMenu({
                      id: section.id,
                      section: section.id,
                      kind: "category",
                      opener: event.currentTarget,
                    })
                  }
                >
                  <svg
                    aria-hidden="true"
                    width="16"
                    height="16"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                  >
                    <circle cx="3" cy="8" r="1.25" />
                    <circle cx="8" cy="8" r="1.25" />
                    <circle cx="13" cy="8" r="1.25" />
                  </svg>
                </button>
              )}
            </div>
            <ul>
              {section.rows.map((item) => {
                const hasRowMenu = !compact || lastRowMenu.current === item.id;
                const action =
                  hasRowMenu &&
                  favorite.action(item.id, item.kind, item.archived);
                const hasActions =
                  action ||
                  (hasRowMenu &&
                    closeConversation?.(item.id, item.kind, item.archived));
                const expanded =
                  menu?.id === item.id &&
                  (menu.section === section.id || !menu.opener.isConnected);
                return (
                  <li
                    key={item.id}
                    ref={nativeFocus || hasActions ? undefined : clearMenuFocus}
                    data-sidebar-menu-open={expanded || undefined}
                    onFocus={nativeFocus ? undefined : syncSidebarFocus}
                    onKeyDown={nativeFocus ? undefined : syncSidebarFocus}
                    onBlur={(event) => {
                      event.currentTarget.removeAttribute("data-sidebar-focus");
                    }}
                    data-sidebar-drag-source={
                      drag?.source.rooms.includes(item.id)
                        ? drag.kind
                        : undefined
                    }
                    className={
                      hasActions ? "sidebar-conversation-actions" : undefined
                    }
                  >
                    <SidebarConversationRow
                      row={item}
                      language={language}
                      picked={!compact && picked.includes(item.id)}
                      moveHandle
                      choose={(id, event) => {
                        if (!modified(event, id)) {
                          setPicked([]);
                          lastPicked.current = null;
                          choose(id);
                        }
                      }}
                      pick={(event) => {
                        if (event.key === "Enter") modified(event, item.id);
                      }}
                    />
                    {hasActions && (
                      <SidebarFavoriteTrigger
                        channelId={item.id}
                        title={item.title}
                        kind={item.kind}
                        language={language}
                        expanded={expanded}
                        menuId={`${prefix}-menu`}
                        show={(opener) => {
                          lastRowMenu.current = item.id;
                          setMenu({
                            id: item.id,
                            section: section.id,
                            kind: "row",
                            opener,
                          });
                          if (action) favorite.openMenu();
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {drag?.lineTop !== undefined && (
        <div
          className="sidebar-drop-line"
          aria-hidden="true"
          style={{ top: drag.lineTop }}
        />
      )}
      {drag?.point &&
        (dragRoom || dragCategory) &&
        createPortal(
          <div
            className="sidebar-drag-ghost"
            data-android={isAndroid || undefined}
            data-surface="navigation"
            aria-hidden="true"
            inert
            style={{ left: drag.point.x + 14, top: drag.point.y + 10 }}
          >
            {dragCategory && (
              <span className="sidebar-drag-ghost__category">
                <CategoryLabel section={dragCategory} />
              </span>
            )}
            {dragRoom && (
              <SidebarConversationRow
                row={{ ...dragRoom, current: false }}
                language={language}
                choose={() => {}}
              />
            )}
            {drag.source.rooms.length > 1 && (
              <span className="sidebar-drag-count">
                {text.selected(drag.source.rooms.length)}
              </span>
            )}
          </div>,
          document.body,
        )}
      <span className="workspace-announcement" role="status">
        {announcement}
      </span>
      {categories.editor ? (
        <SidebarCategoryEditor
          editor={categories.editor}
          language={language}
          submit={categories.submit}
          dismiss={categories.dismiss}
        />
      ) : menu && (menu.kind === "category" ? section : row && rowAction) ? (
        <SidebarCommands
          key={menu.kind + menu.id}
          context={context}
          categoryMove={
            isMobile && menu.kind === "category" && menuIndex >= 0
              ? {
                  up: menuIndex > 0,
                  down: menuIndex < movable.length - 1,
                  disabled: orderBlocked,
                  run: (step) =>
                    moveCategory(menu.section, menuIndex + step, menu.opener),
                }
              : undefined
          }
          category={
            menu.kind === "category"
              ? context.snapshot?.data.categories.find(
                  (item) => item.id === menu.section,
                )
              : undefined
          }
          channel={
            menu.kind === "row"
              ? context.snapshot?.data.channels.find(
                  (item) => item.id === menu.id,
                )
              : undefined
          }
          unread={row?.unread ?? false}
          start={startConversation}
          id={`${prefix}-menu`}
          title={
            menu.kind === "move"
              ? text.move
              : (row?.displayName ?? section?.title ?? "")
          }
          subtitle={
            menu.kind === "move"
              ? (selectedCount ?? row?.displayName)
              : selectedCount
          }
          icon={
            menu.kind === "category"
              ? "folder"
              : menu.kind === "move"
                ? "move"
                : row?.kind === "G"
                  ? "group"
                  : row?.kind === "P"
                    ? "lock"
                    : row?.kind === "D"
                      ? "chat"
                      : "hash"
          }
          compact={compact}
          anchor={anchor}
          focus={menu.focus}
          dismiss={() => closeMenu(menu)}
          back={
            menu.kind === "move"
              ? () => setMenu({ ...menu, kind: "row", focus: "move" })
              : undefined
          }
          language={language}
        >
          {menu.kind === "row" && rowAction ? (
            <>
              <ChannelFavoriteItem
                action={rowAction}
                use={() => {
                  setMenu(null);
                  anchor()?.focus({ preventScroll: true });
                  rowAction.activate();
                }}
              />
              <button
                type="button"
                className="collection-channel-action"
                data-sidebar-menu-option="move"
                aria-disabled={Boolean(movementIssue) || undefined}
                onClick={() => {
                  if (!movementIssue)
                    setMenu({
                      ...menu,
                      kind: "move",
                      rooms: targetIds,
                      focus:
                        categories.movePhase === "unknown"
                          ? "check"
                          : "destination",
                    });
                }}
              >
                <SidebarActionIcon name="move" />
                <span>
                  {text.move}
                  {movementIssue && <small>{movementIssue}</small>}
                </span>
              </button>
              {closeAction && (
                <CloseConversationItem
                  action={closeAction}
                  use={() => {
                    setMenu(null);
                    anchor()?.focus({ preventScroll: true });
                    closeAction.activate();
                  }}
                />
              )}
              <FavoriteMenuStatus action={rowAction} open />
            </>
          ) : (
            <>
              {menu.kind === "category" && section?.kind === "custom" && (
                <button
                  type="button"
                  className="collection-channel-action"
                  data-sidebar-menu-option="delete"
                  data-destructive
                  onClick={() => openForm("delete")}
                >
                  <SidebarActionIcon name="trash" />
                  {text.remove}
                </button>
              )}
              {menu.kind === "move" && row && (
                <>
                  {destinations.map((destination) => (
                    <button
                      key={destination.id}
                      type="button"
                      className="collection-channel-action"
                      data-sidebar-menu-option="destination"
                      aria-current={destination.current || undefined}
                      aria-disabled={
                        Boolean(movementIssue) || movePending || undefined
                      }
                      onClick={() => {
                        if (movementIssue || movePending) return;
                        if (
                          categories.moveTo(
                            row.id,
                            destination.id,
                            targetIds,
                            (ids) => {
                              setPicked((before) =>
                                before.filter((id) => !ids.includes(id)),
                              );
                              announce("");
                            },
                          )
                        )
                          closeMenu(menu);
                      }}
                    >
                      <SidebarActionIcon
                        name={destination.favorite ? "star" : "folder"}
                      />
                      {destination.title}
                      {destination.current && (
                        <span className="sidebar-action-menu__current">
                          <SidebarActionIcon name="check" />
                        </span>
                      )}
                    </button>
                  ))}
                  {movePending && (
                    <button
                      type="button"
                      className="collection-channel-action"
                      data-sidebar-menu-option="check"
                      aria-disabled={
                        categories.movePhase !== "unknown" || undefined
                      }
                      onClick={categories.checkMove}
                    >
                      {categories.movePhase === "unknown"
                        ? text.check
                        : categories.movePhase === "checking"
                          ? text.checking
                          : text.moving}
                    </button>
                  )}
                </>
              )}
              {(menu.kind === "move" ||
                section?.kind !== "direct_messages") && (
                <button
                  type="button"
                  className="collection-channel-action"
                  data-sidebar-menu-option="create"
                  aria-disabled={
                    (menu.kind === "move" && Boolean(movementIssue)) ||
                    undefined
                  }
                  onClick={() => {
                    if (menu.kind !== "move" || !movementIssue)
                      openForm("create");
                  }}
                >
                  <SidebarActionIcon name="create" />
                  <span>
                    {text.create}
                    {unavailableTargets && <small>{text.unavailable}</small>}
                  </span>
                </button>
              )}
            </>
          )}
        </SidebarCommands>
      ) : null}
    </section>
  );
}

function CategoryLabel({ section }: { section: Sections[number] }) {
  return (
    <>
      <svg
        style={section.collapsed ? { transform: "rotate(-90deg)" } : undefined}
        width="12"
        height="12"
        viewBox="0 0 16 16"
        aria-hidden="true"
      >
        <path
          d="m3 6 5 5 5-5"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        />
      </svg>
      <span>{section.title}</span>
    </>
  );
}
