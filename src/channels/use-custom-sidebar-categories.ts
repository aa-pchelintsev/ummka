import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
} from "react";
import { ResponseError } from "../../vendor/mattermost/index.js";
import type { EntryLanguage } from "../entry/language.ts";
import { normalizedCategoryName } from "../mattermost/model-fields.ts";
import { sidebarCategoryName } from "../mattermost/sidebar-rows.ts";
import type { TeamSidebar } from "../mattermost/team-sidebar.ts";
import {
  categoryNameLimit,
  sidebarCategoryCopy,
} from "./sidebar-category-copy.ts";
import type { SidebarCategoryCatalog } from "./use-sidebar-category-catalog.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import type { ReportWorkspaceFeedback } from "./WorkspaceFeedback.tsx";

type Connection = Pick<
  WorkspaceConnection,
  "createCustomCategory" | "removeCustomCategory" | "moveSidebarChannels"
>;
type Placement = Parameters<Connection["moveSidebarChannels"]>[3];
type Category = TeamSidebar["data"]["categories"][number];
type PickedRoom = { id: string; name: string };
type Move = {
  id: string;
  name: string;
  rooms: readonly string[];
  placement: Placement;
  positioned: boolean;
  phase: "writing" | "checking" | "unknown";
  acknowledged: boolean;
  readAfter: number;
  moved: (rooms: readonly string[]) => void;
};

function acceptsChannel(category: Category, kind: string) {
  if (category.kind === "managed") return false;
  if (kind === "O" || kind === "P") return category.kind !== "direct_messages";
  if (kind === "D" || kind === "G") return category.kind !== "channels";
  return false;
}

function positionsChannels(category: Category) {
  return (
    category.kind !== "direct_messages" &&
    (category.sorting === "" || category.sorting === "manual")
  );
}

// null is the first slot. A missing or non-contiguous group has no slot.
function placementAfter({ channelIds }: Category, rooms: readonly string[]) {
  const at = channelIds.indexOf(rooms[0]);
  if (at < 0 || !rooms.every((id, i) => channelIds[at + i] === id))
    return undefined;
  return at === 0 ? null : channelIds[at - 1];
}

type CategoryEdit =
  | {
      kind: "create";
      rooms: readonly PickedRoom[];
      moved: (ids: readonly string[]) => void;
    }
  | {
      kind: "delete";
      id: string;
      name: string;
      openRoom?: string;
      neighbour?: string;
    };
type Edit = CategoryEdit & {
  finish: (categoryId?: string) => void;
};
type Editor = {
  form: Edit;
  phase: "edit" | "sending" | "unknown" | "receipt" | "checking" | "found";
  error?: string;
  note?: string;
  operation?: Operation;
  found?: string;
};
type Operation = {
  form: Edit;
  name: string;
  readAfter: number;
  phase: "sending" | "confirming" | "unknown" | "checking";
  receipt?: Awaited<ReturnType<Connection["createCustomCategory"]>> | "removed";
};
export function categoryNameKey(name: string) {
  return "name:" + normalizedCategoryName(name);
}

function categoryNameTaken(
  categories: readonly Category[],
  name: string,
  language: EntryLanguage,
  exceptId?: string,
) {
  const wanted = normalizedCategoryName(name);
  return categories.some(
    (row) =>
      row.id !== exceptId &&
      normalizedCategoryName(sidebarCategoryName(row, language)) === wanted,
  );
}

function operationKey(form: CategoryEdit, name: string) {
  return form.kind === "create" ? categoryNameKey(name) : `id:${form.id}`;
}

function categoryWithId(sidebar: TeamSidebar | null, id: string) {
  return sidebar?.data.categories.find(
    (row) => row.kind === "custom" && row.id === id,
  );
}

export function useCustomSidebarCategories({
  connection,
  teamId,
  online,
  denied,
  renamePending,
  sidebar,
  confirmed,
  readRevision,
  readAttempt,
  catalog,
  language,
  reportFeedback,
}: {
  connection: Connection;
  teamId: string;
  online: boolean;
  denied: boolean;
  renamePending: (name: string) => boolean;
  sidebar: TeamSidebar | null;
  confirmed: TeamSidebar | null;
  readRevision: number;
  readAttempt: { readonly current: number };
  catalog: SidebarCategoryCatalog;
  language: EntryLanguage;
  reportFeedback: ReportWorkspaceFeedback;
}) {
  const text = sidebarCategoryCopy[language];
  const owner = useMemo(
    () => ({
      connection,
      teamId,
      denied,
      controller: null as AbortController | null,
      editor: null as Editor | null,
      operations: new Map<string, Operation>(),
      move: null as Move | null,
    }),
    [connection, teamId, denied],
  );
  const [, repaint] = useReducer((n: number) => n + 1, 0);
  const context = useRef({
    catalog,
    online,
    sidebar,
    text,
    language,
  });
  useLayoutEffect(() => {
    context.current = {
      catalog,
      online,
      sidebar,
      text,
      language,
    };
  });

  useLayoutEffect(() => {
    if (owner.denied) return;
    const controller = new AbortController();
    owner.controller = controller;
    return () => {
      controller.abort();
      owner.controller = null;
    };
  }, [owner]);

  function notify(
    message: string,
    shown: boolean,
    tone: "error" | "success" = "error",
  ) {
    if (!owner.controller || owner.controller.signal.aborted) return;
    reportFeedback(message, { announcementOnly: !shown, tone });
    repaint();
  }

  function change(next: Editor | null) {
    owner.editor = next;
    repaint();
  }

  function finish(editor: Editor, focus?: string) {
    change(null);
    editor.form.finish(focus);
  }

  function reportResult(
    operation: Operation,
    message: string,
    focus?: string,
    moved?: readonly string[],
    complete = true,
  ) {
    const open = owner.editor;
    if (moved?.length && operation.form.kind === "create")
      operation.form.moved(moved);
    if (open?.form === operation.form) finish(open, focus);
    notify(
      message,
      open?.form !== operation.form,
      complete ? "success" : "error",
    );
  }

  function settle(operation: Operation, saved: TeamSidebar) {
    const { form, name, receipt } = operation;
    const open = owner.editor?.form === form ? owner.editor : null;
    const t = context.current.text;
    if (receipt) {
      if (form.kind === "delete" && receipt === "removed") {
        if (categoryWithId(saved, form.id)) return false;
        owner.operations.delete(operationKey(form, name));
        reportResult(operation, t.removed(name), form.neighbour);
        return true;
      }
      if (
        form.kind !== "create" ||
        receipt === "removed" ||
        !categoryWithId(saved, receipt.id)
      )
        return false;
      const left = form.rooms
        .filter((room) => !receipt.channelIds.includes(room.id))
        .map((room) => room.name);
      owner.operations.delete(operationKey(form, name));
      reportResult(
        operation,
        t.created(name) + (left.length ? t.left(left) : ""),
        receipt.id,
        receipt.channelIds,
        left.length === 0,
      );
      return true;
    }

    owner.operations.delete(operationKey(form, name));
    if (form.kind === "delete") {
      if (categoryWithId(saved, form.id)) {
        if (open) change({ form, phase: "edit", note: t.listStill(name) });
        else notify(t.listStill(name), true);
      } else {
        reportResult(operation, t.listRemoved(name), form.neighbour);
      }
      return true;
    }
    const found = saved.data.categories.find(
      (row) =>
        row.kind === "custom" &&
        normalizedCategoryName(row.displayName) ===
          normalizedCategoryName(name),
    );
    const note = found ? t.listFound(name) : t.listMissing(name);
    if (open) {
      change(
        found
          ? { form, phase: "found", found: found.id, note }
          : { form, phase: "edit", note },
      );
    } else notify(note, true, found ? "success" : "error");
    return true;
  }

  function keepForRead(operation: Operation, failedRead = false) {
    if (operation.phase !== "unknown")
      operation.readAfter = readAttempt.current;
    operation.phase = "unknown";
    const open = owner.editor;
    const t = context.current.text;
    const creating = operation.form.kind === "create";
    const error = operation.receipt
      ? t.updateFailed
      : creating
        ? t.lostCreate(operation.name)
        : t.lostDelete;
    if (open?.form === operation.form) {
      change({
        form: operation.form,
        operation,
        phase: operation.receipt ? "receipt" : "unknown",
        error,
        note: failedRead && !operation.receipt ? t.checkFailed : undefined,
      });
    } else {
      const title = creating
        ? t.createdTitle(operation.name)
        : t.removedTitle(operation.name);
      notify(
        operation.receipt
          ? `${title}. ${error}`
          : failedRead
            ? t.checkFailed
            : error,
        true,
      );
    }
  }

  function confirmsReceipt(operation: Operation, saved: TeamSidebar) {
    const { receipt, form } = operation;
    if (!receipt) return true;
    if (receipt === "removed")
      return form.kind === "delete" && !categoryWithId(saved, form.id);
    return Boolean(categoryWithId(saved, receipt.id));
  }

  async function verify(operation: Operation, signal: AbortSignal) {
    try {
      const { catalog, online } = context.current;
      if (!online) throw new TypeError("No connection.", { cause: "network" });
      const saved = await catalog.refresh(signal, (snapshot) =>
        confirmsReceipt(operation, snapshot),
      );
      signal.throwIfAborted();
      if (saved && settle(operation, saved)) return;
    } catch (error) {
      if (context.current.catalog.failure(error, signal, true) === "closed")
        return;
    }
    keepForRead(operation, true);
  }

  async function send(operation: Operation, signal: AbortSignal) {
    const { form, name } = operation;
    try {
      if (form.kind === "create") {
        operation.receipt = await owner.connection.createCustomCategory(
          owner.teamId,
          name,
          form.rooms.map((room) => room.id),
          signal,
        );
      } else {
        await owner.connection.removeCustomCategory(
          owner.teamId,
          form.id,
          signal,
        );
        operation.receipt = "removed";
      }
    } catch (error) {
      const http =
        error instanceof ResponseError ? error.response.status : null;
      if (context.current.catalog.failure(error, signal) === "closed") return;
      if (http !== null && http >= 400 && http < 500 && http !== 408) {
        // A missing DELETE target is checked against the signed directory.
        if (http === 404 && form.kind === "delete") {
          operation.phase = "checking";
          await verify(operation, signal);
          return;
        }
        const currentCatalog = context.current.catalog;
        if (
          http === 403 &&
          form.kind === "create" &&
          form.rooms.length &&
          !(await currentCatalog.recheckAssignments(signal))
        )
          return;
        if (signal.aborted) return;
        owner.operations.delete(operationKey(form, name));
        const t = context.current.text;
        const error =
          form.kind === "delete"
            ? t.refusedDelete
            : form.rooms.some(({ id }) => currentCatalog.isManaged(id))
              ? t.managed
              : t.refusedCreate;
        if (owner.editor?.form === form) change({ form, phase: "edit", error });
        else
          notify(
            form.kind === "create"
              ? t.createFailed(name)
              : t.deleteFailed(name),
            true,
          );
      } else keepForRead(operation);
      return;
    }
    if (signal.aborted) return;
    operation.phase = "confirming";
    await verify(operation, signal);
  }

  function destinations(
    origin: string,
    ids: readonly string[],
    sidebar: TeamSidebar | null,
    language: EntryLanguage,
  ) {
    if (!sidebar || !ids.length) return [];
    const rooms = ids.map((id) =>
      sidebar.data.channels.find(
        (room) => room.id === id && room.deleteAt === 0,
      ),
    );
    if (
      rooms.some((room) => !room || !["O", "P", "D", "G"].includes(room.kind))
    )
      return [];
    return sidebar.data.categories.flatMap((row) => {
      if (!rooms.every((room) => room && acceptsChannel(row, room.kind)))
        return [];
      return [
        {
          id: row.id,
          title: sidebarCategoryName(row, language),
          favorite: row.kind === "favorites",
          current: row.channelIds.includes(origin),
        },
      ];
    });
  }

  function dragDestination(
    target: string,
    ids: readonly string[],
    sidebar: TeamSidebar | null,
    catalog: SidebarCategoryCatalog,
  ) {
    const category = sidebar?.data.categories.find(({ id }) => id === target);
    if (!sidebar || !category || category.kind === "managed") return null;
    const compatible = ids.filter((id) => {
      const room = sidebar.data.channels.find((room) => room.id === id);
      return (
        room &&
        room.deleteAt === 0 &&
        !catalog.isManaged(id) &&
        acceptsChannel(category, room.kind)
      );
    });
    if (!compatible.length) return null;
    const positioned = positionsChannels(category);
    const previous = positioned
      ? placementAfter(category, compatible)
      : undefined;
    const alreadyHere =
      !positioned && compatible.every((id) => category.channelIds.includes(id));
    return {
      category,
      compatible,
      positioned,
      unchanged: (after: string | null) => alreadyHere || previous === after,
    };
  }

  function settleMove(move: Move, saved: TeamSidebar) {
    const category = saved.data.categories.find(
      (row) => row.id === move.id && row.kind !== "managed",
    );
    const placed = move.rooms.filter((id) => category?.channelIds.includes(id));
    const t = context.current.text;
    owner.move = null;
    const samePosition =
      !move.positioned ||
      (category &&
        move.placement !== "menu" &&
        category.sorting === "manual" &&
        placementAfter(category, move.rooms) === move.placement.after);
    const complete = placed.length === move.rooms.length && samePosition;
    const partial = placed.length > 0 && placed.length < move.rooms.length;
    if (complete || partial) move.moved(placed);
    notify(
      complete
        ? t.movedTo(placed.length, move.name)
        : partial
          ? t.partlyMovedTo(placed.length, move.rooms.length, move.name)
          : move.acknowledged
            ? t.movePlacementChanged
            : t.notMoved,
      true,
      complete ? "success" : "error",
    );
  }

  async function verifyMove(move: Move, signal: AbortSignal) {
    const { catalog, online } = context.current;
    if (online) {
      try {
        // This refresh starts after the write and only publishes a snapshot
        // accepted by SQLite. A later writer can have changed the placement.
        const saved = await catalog.refresh(signal);
        signal.throwIfAborted();
        if (saved) {
          settleMove(move, saved);
          return;
        }
      } catch (error) {
        if (catalog.failure(error, signal, true) === "closed") return;
      }
    }
    move.readAfter = readAttempt.current;
    move.phase = "unknown";
    notify(context.current.text.moveUnconfirmed, true);
  }

  async function sendMove(move: Move, signal: AbortSignal) {
    try {
      await owner.connection.moveSidebarChannels(
        owner.teamId,
        move.id,
        move.rooms,
        move.placement,
        signal,
      );
      move.acknowledged = true;
    } catch (error) {
      const { catalog, text } = context.current;
      if (catalog.failure(error, signal) === "closed") return;
      const status = error instanceof ResponseError ? error.response.status : 0;
      if (status >= 400 && status < 500 && status !== 408) {
        if (status === 403 && !(await catalog.recheckAssignments(signal)))
          return;
        if (signal.aborted) return;
        owner.move = null;
        notify(
          move.rooms.some(catalog.isManaged) ? text.managed : text.notMoved,
          true,
        );
        return;
      }
    }
    if (signal.aborted) return;
    move.phase = "checking";
    repaint();
    await verifyMove(move, signal);
  }

  function moveTo(
    origin: string,
    target: string,
    ids: readonly string[],
    moved: Move["moved"],
    placement: Placement = "menu",
  ) {
    const signal = owner.controller?.signal;
    if (!signal || signal.aborted || owner.move) return false;
    const { catalog, online, text, sidebar, language } = context.current;
    let name: string;
    let rooms = ids;
    let positioned = false;
    if (placement === "menu") {
      const destination = destinations(origin, ids, sidebar, language).find(
        ({ id }) => id === target,
      );
      if (!destination) {
        notify(text.unavailable, true);
        return false;
      }
      if (destination.current) return true;
      name = destination.title;
    } else {
      const destination = dragDestination(target, ids, sidebar, catalog);
      if (!destination) return false;
      const { category, compatible, unchanged } = destination;
      positioned = destination.positioned;
      if (positioned && placement.after !== null) {
        if (
          !category.channelIds.includes(placement.after) ||
          compatible.includes(placement.after)
        )
          return false;
      } else if (!positioned && placement.after !== null) return false;
      if (unchanged(placement.after)) return false;
      if (catalog.movement([origin]) !== "allowed") return false;
      rooms = compatible;
      name = sidebarCategoryName(category, language);
    }
    const access = catalog.movement(rooms);
    if (!online || access !== "allowed") {
      notify(
        !online
          ? text.offlineMove
          : access === "managed"
            ? text.managed
            : text.noRights,
        true,
      );
      return false;
    }
    const move: Move = {
      id: target,
      name,
      rooms,
      placement,
      positioned,
      moved,
      phase: "writing",
      acknowledged: false,
      readAfter: readAttempt.current,
    };
    owner.move = move;
    repaint();
    void sendMove(move, signal);
    return true;
  }

  function checkMove() {
    const move = owner.move;
    const signal = owner.controller?.signal;
    if (move?.phase !== "unknown" || !signal || signal.aborted) return;
    move.phase = "checking";
    repaint();
    void verifyMove(move, signal);
  }

  const recover = useEffectEvent((saved: TeamSidebar, revision: number) => {
    const move = owner.move;
    if (move?.phase === "unknown" && revision > move.readAfter)
      settleMove(move, saved);
    for (const operation of owner.operations.values()) {
      if (operation.phase === "unknown" && revision > operation.readAfter)
        settle(operation, saved);
    }
  });
  useLayoutEffect(() => {
    if (online && confirmed && owner.controller)
      recover(confirmed, readRevision);
  }, [owner, online, readRevision, confirmed]);

  function check(editor: Editor, signal: AbortSignal) {
    const operation = editor.operation;
    if (operation?.phase !== "unknown") return;
    if (!context.current.online) {
      change({ ...editor, note: context.current.text.checkingOffline });
      return;
    }
    operation.phase = "checking";
    change({ ...editor, phase: "checking", error: undefined, note: undefined });
    void verify(operation, signal);
  }

  function nameTaken(name: string, exceptId?: string) {
    return (
      renamePending(name) ||
      owner.operations.has(categoryNameKey(name)) ||
      categoryNameTaken(
        sidebar?.data.categories ?? [],
        name,
        language,
        exceptId,
      )
    );
  }

  function submit(value: string) {
    const editor = owner.editor;
    const signal = owner.controller?.signal;
    if (!editor || !signal || signal.aborted) return;
    const { form, phase } = editor;
    const { sidebar, catalog, online, text } = context.current;
    if (phase === "sending" || phase === "checking") return;
    if (phase === "found") {
      finish(editor, editor.found);
      return;
    }
    if (
      phase === "receipt" ||
      (phase === "unknown" && form.kind === "create")
    ) {
      check(editor, signal);
      return;
    }
    const fail = (error: string) =>
      change({ ...editor, error, note: undefined });
    const name = form.kind === "create" ? value.trim() : form.name;
    const key = operationKey(form, name);
    const pending = owner.operations.get(key);
    if (
      pending?.phase === "unknown" &&
      (pending.receipt || form.kind === "create")
    ) {
      // The old operation owns the payload and any returned ID. A reopened
      // form can verify it using the new opener for focus.
      pending.form = { ...pending.form, finish: form.finish };
      change({ ...editor, form: pending.form });
      keepForRead(pending);
      return;
    }
    if (pending && pending.phase !== "unknown")
      return fail(
        form.kind === "create"
          ? text.pendingCreate(name)
          : text.pendingDelete(name),
      );
    if (form.kind === "create") {
      if (!name || nameTaken(name)) return fail(text.unique);
      if (name.length > categoryNameLimit)
        return fail(text.tooLong(name.length - categoryNameLimit));
    } else if (!categoryWithId(sidebar, form.id)) {
      finish(editor, form.neighbour);
      return;
    }
    if (!online)
      return fail(
        form.kind === "create" ? text.offlineCreate : text.offlineDelete,
      );
    if (!sidebar) return fail(text.unavailable);
    if (form.kind === "create" && form.rooms.length) {
      const access = catalog.movement(form.rooms.map((room) => room.id));
      if (access !== "allowed")
        return fail(access === "managed" ? text.managed : text.noRights);
      if (
        form.rooms.some(
          (room) =>
            !sidebar.data.channels.some(
              ({ id, deleteAt }) => id === room.id && deleteAt === 0,
            ),
        )
      )
        return fail(text.unavailable);
    }

    const operation: Operation = {
      form,
      name,
      phase: "sending",
      readAfter: readAttempt.current,
    };
    owner.operations.set(key, operation);
    change({ form, operation, phase: "sending" });
    void send(operation, signal);
  }

  return {
    nameTaken,
    editor: owner.editor,
    destinations: (origin: string, ids: readonly string[]) =>
      destinations(origin, ids, sidebar, language),
    moveTo,
    dragReady: online && !denied && owner.move === null,
    dragDestination: (target: string, ids: readonly string[]) =>
      dragDestination(target, ids, sidebar, catalog),
    dragNeedsCheck:
      owner.move?.phase === "unknown" && owner.move.placement !== "menu",
    checkMove,
    movePhase: owner.move?.phase,
    open(form: Edit) {
      if (owner.controller) change({ form, phase: "edit" });
    },
    submit,
    dismiss(back: boolean) {
      const editor = owner.editor;
      if (!editor) return;
      change(null);
      if (!back) editor.form.finish();
    },
  };
}

export type CustomSidebarCategories = ReturnType<
  typeof useCustomSidebarCategories
>;
