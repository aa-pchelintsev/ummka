import {
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type RefObject,
} from "react";
import type { EntryLanguage } from "../entry/language.ts";
import type { conversationRow } from "../mattermost/sidebar-rows.ts";
import { SidebarFavoriteTrigger } from "./ChannelFavorite.tsx";
import { SidebarConversationRow } from "./SidebarConversationRow.tsx";

export type RoomEvents = {
  syncFocus: (
    event: FocusEvent<HTMLLIElement> | KeyboardEvent<HTMLLIElement>,
  ) => void;
  choose: (id: string, event: MouseEvent<HTMLButtonElement>) => void;
  pick: (id: string, event: KeyboardEvent<HTMLButtonElement>) => void;
  menu: (
    id: string,
    section: string,
    opener: HTMLButtonElement,
    favorite: boolean,
  ) => void;
};

// Removing a focused trigger on resize does not dispatch React's blur event.
function clearMenuFocus(row: HTMLLIElement | null) {
  if (row?.dataset.sidebarFocus === "menu")
    row.removeAttribute("data-sidebar-focus");
}

// Sidebar projections create new row objects. Compare their individual fields
// so a change to the active channel does not redraw its neighbors.
export const SidebarRoomItem = memo(function SidebarRoomItem({
  section,
  language,
  nativeFocus,
  hasActions,
  favorite,
  expanded,
  menuId,
  drag,
  picked,
  events,
  ...row
}: ReturnType<typeof conversationRow> & {
  section: string;
  language: EntryLanguage;
  nativeFocus: boolean;
  hasActions: boolean;
  favorite: boolean;
  expanded: boolean;
  menuId: string;
  drag?: "pointer" | "keyboard";
  picked: boolean;
  events: RefObject<RoomEvents>;
}) {
  return (
    <li
      ref={nativeFocus || hasActions ? undefined : clearMenuFocus}
      data-sidebar-menu-open={expanded || undefined}
      onFocus={
        nativeFocus ? undefined : (event) => events.current.syncFocus(event)
      }
      onKeyDown={
        nativeFocus ? undefined : (event) => events.current.syncFocus(event)
      }
      onBlur={(event) =>
        event.currentTarget.removeAttribute("data-sidebar-focus")
      }
      data-sidebar-drag-source={drag}
      className={hasActions ? "sidebar-conversation-actions" : undefined}
    >
      <SidebarConversationRow
        row={row}
        language={language}
        picked={picked}
        moveHandle
        choose={(id, event) => events.current.choose(id, event)}
        pick={(event) => {
          if (event.key === "Enter") events.current.pick(row.id, event);
        }}
      />
      {hasActions && (
        <SidebarFavoriteTrigger
          channelId={row.id}
          title={row.title}
          kind={row.kind}
          language={language}
          expanded={expanded}
          menuId={menuId}
          show={(opener) =>
            events.current.menu(row.id, section, opener, favorite)
          }
        />
      )}
    </li>
  );
});
