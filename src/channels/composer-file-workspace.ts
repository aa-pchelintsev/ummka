import type {
  ComposerFileSource,
  PasteReceiver,
} from "../mattermost/account-draft-files.ts";
import type { DraftLocation } from "../mattermost/native-rest.ts";
import type { SubmitDraftFiles } from "./draft-editor.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type Open = WorkspaceConnection["openDraftFileWorkspace"];
type Native = Awaited<ReturnType<Open>>;
type Snapshot = Awaited<ReturnType<Native["read"]>>;
type EditNative = Awaited<ReturnType<Native["openEdit"]>>;
type Files = Pick<EditNative, "choose" | "startUpload" | "remove"> & {
  read(
    receiver?: PasteReceiver,
  ): Promise<Snapshot & { retainedFileIds?: string[] }>;
};
type Selection = Awaited<ReturnType<Native["choose"]>>[number];
type Refused = Exclude<Selection, { kind: "added" }>;
export type DraftFile = Snapshot["files"][number];
type Allowed = Extract<Parameters<Native["choose"]>[1], { kind: "allowed" }>;
export type DraftNotice =
  | { kind: "refused"; files: Refused[]; limit: string }
  | { kind: "unavailable" };
type ReadFailure = "syncFailed" | "syncFirstFailed";
export type DraftFileAnnouncement =
  | { kind: "failed" | "ready" | "removed" | "cancelled"; files: DraftFile[] }
  | { kind: "mixed"; ready: DraftFile[]; failed: DraftFile[] }
  | { kind: "refused" | "full" | "unavailable" | ReadFailure };
type Observer = {
  visible: () => boolean;
  notify: (notice: DraftFileAnnouncement) => void;
  beforeResyncPublish?: () => void;
};
type View = {
  files: DraftFile[];
  retainedFileIds?: readonly string[];
  denied: boolean;
  busy: boolean;
  refreshing: boolean;
  syncFailed: ReadFailure | null;
  notice: DraftNotice | null;
};

export function isFileTransferring({ upload }: DraftFile) {
  return upload.kind === "reading" || upload.kind === "processing";
}

const pollMs = 150;

/** The screen owns one native workspace. Each editor observes just its own draft. */
export function createComposerFileWorkspace(
  open: Open,
  backgroundFailure: (
    place: DraftLocation,
    name: string,
    files: DraftFile[],
  ) => void,
  teamId: string,
) {
  let native: Promise<Native> | undefined;
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const drafts = new Map<string, ReturnType<typeof createDraft>>();
  const edits = new Set<ReturnType<typeof createDraft>>();
  const transferring = new Set<ReturnType<typeof createDraft>>();
  const denied = new Set<string>();

  function resource() {
    if (closed) return Promise.reject<Native>("cancelled");
    native ??= open().catch((error: unknown) => {
      native = undefined;
      throw error;
    });
    return native;
  }

  function schedule() {
    if (closed || timer !== undefined || !transferring.size) return;
    timer = setTimeout(() => {
      void Promise.all([...transferring].map((draft) => draft.poll())).finally(
        () => {
          timer = undefined;
          schedule();
        },
      );
    }, pollMs);
  }

  function forbid({ channelId }: DraftLocation) {
    if (denied.has(channelId)) return;
    denied.add(channelId);
    for (const draft of [...drafts.values(), ...edits])
      if (draft.place.channelId === channelId) draft.forbid();
  }

  function createDraft(
    place: DraftLocation,
    edit?: { postId: string; retained: readonly string[] },
  ) {
    let retired = false;
    let editOwner: Promise<EditNative> | undefined;
    async function fileOwner(): Promise<Files> {
      if (closed || retired) throw "cancelled";
      const workspace = await resource();
      if (closed || retired) throw "cancelled";
      if (edit) {
        editOwner ??= workspace
          .openEdit(
            { channelId: place.channelId, postId: edit.postId },
            edit.retained,
          )
          .catch((error: unknown) => {
            editOwner = undefined;
            throw error;
          });
        return editOwner;
      }
      return {
        read: (receiver) =>
          receiver ? workspace.read(place, receiver) : workspace.read(place),
        choose: (policy, source) => workspace.choose(place, policy, source),
        startUpload: (...args) => workspace.startUpload(place, ...args),
        remove: (id) => workspace.remove(place, id),
      };
    }
    let name = "";
    let view: View = {
      files: [],
      ...(edit && { retainedFileIds: edit.retained }),
      busy: false,
      refreshing: false,
      syncFailed: null,
      denied: denied.has(place.channelId),
      notice: null,
    };
    const listeners = new Set<() => void>();
    const announcements = new Set<Observer>();
    const ready: DraftFile[] = [];
    let revision = 0;
    let hasSnapshot = false;
    // A paste may lose its receiver while native upload startup is still pending.
    let pendingFiles: { signal: AbortSignal | undefined } | "removing" | null =
      null;
    const hasSelection = () =>
      view.files.length > 0 ||
      (pendingFiles !== null &&
        pendingFiles !== "removing" &&
        !pendingFiles.signal?.aborted);
    let retried: string | undefined;

    function publish(change: Partial<View>) {
      if (closed || retired) return;
      view = { ...view, ...change };
      for (const listener of listeners) listener();
    }

    function announce(notice: DraftFileAnnouncement) {
      if (closed || retired) return;
      const visible = [...announcements].filter((listener) =>
        listener.visible(),
      );
      for (const listener of visible) listener.notify(notice);
      if (!visible.length) {
        if (notice.kind === "failed")
          backgroundFailure(place, name, notice.files);
        else if (notice.kind === "mixed")
          backgroundFailure(place, name, notice.failed);
      }
    }

    function apply(snapshot: Awaited<ReturnType<Files["read"]>>) {
      const previous = new Map(
        view.files.map((file) => [file.id, file.upload.kind]),
      );
      const receiver: DraftFile[] = [];
      const failed: DraftFile[] = [];
      for (const file of snapshot.files) {
        const kind = file.upload.kind;
        const failure = kind === "failed" || kind === "selected";
        if (previous.get(file.id) === kind && !(failure && file.id === retried))
          continue;
        if (failure) failed.push(file);
        if (file.upload.kind === "ready") receiver.push(file);
      }
      retried = undefined;
      if (snapshot.channelDenial) forbid(place);
      hasSnapshot = true;
      pendingFiles = null;
      publish({
        files: snapshot.files,
        ...(snapshot.retainedFileIds && {
          retainedFileIds: snapshot.retainedFileIds,
        }),
        syncFailed: null,
      });
      if ([...announcements].some((listener) => listener.visible()))
        ready.push(...receiver);
      const active = snapshot.files.some(isFileTransferring);
      if (active) transferring.add(draft);
      else transferring.delete(draft);
      const finished = !active || failed.length ? ready.splice(0) : [];
      if (finished.length && failed.length)
        announce({ kind: "mixed", ready: finished, failed });
      else if (failed.length) announce({ kind: "failed", files: failed });
      else if (finished.length) announce({ kind: "ready", files: finished });
      schedule();
    }

    async function read(
      beforePublish?: () => void,
      pending?: PendingSelection,
    ) {
      const ticket = ++revision;
      let snapshot: Awaited<ReturnType<Files["read"]>>;
      try {
        const owner = await fileOwner();
        snapshot = pending?.receiver
          ? await owner.read(pending.receiver)
          : await owner.read();
      } catch (error) {
        if (pending && (error === "cancelled" || pending.signal.aborted)) {
          await pending.discard();
          return false;
        }
        if (!closed && !retired && ticket === revision) {
          transferring.delete(draft);
          // The selected files now await resync beyond the lifetime of the paste.
          if (pendingFiles) pendingFiles = { signal: undefined };
          const failure =
            !hasSnapshot && hasSelection() ? "syncFirstFailed" : "syncFailed";
          publish({ syncFailed: failure });
          announce({ kind: failure });
        }
        return false;
      }
      if (closed || retired || ticket !== revision) return false;
      if (pending?.signal.aborted) {
        await pending.discard();
        return false;
      }
      beforePublish?.();
      apply(snapshot);
      return true;
    }

    function unavailable() {
      publish({ notice: { kind: "unavailable" } });
      announce({ kind: "unavailable" });
    }

    type PendingSelection = {
      signal: AbortSignal;
      receiver?: PasteReceiver;
      discard: () => Promise<unknown>;
    };
    async function change(
      run: (
        workspace: Files,
      ) => Promise<void> | Promise<PendingSelection | undefined>,
    ) {
      if (closed || retired || view.busy || view.syncFailed) return false;
      revision++;
      publish({ busy: true, notice: null });
      let workspace: Files | undefined;
      try {
        workspace = await fileOwner();
        if (closed || retired) return false;
        const pending = await run(workspace);
        if (closed || retired) return false;
        return await read(undefined, pending || undefined);
      } catch (error) {
        if (
          !closed &&
          !retired &&
          (error !== "cancelled" || pendingFiles === "removing")
        ) {
          if (error === "permission_denied") forbid(place);
          else unavailable();
          if (workspace) await read();
        }
        return false;
      } finally {
        publish({ busy: false });
      }
    }

    const draft = {
      place,
      snapshot: () => view,
      hasSelection,
      needsFileSession: () =>
        view.busy || view.files.length > 0 || pendingFiles !== null,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      observe(label: string, listener: Observer) {
        name = label;
        announcements.add(listener);
        void draft.resync();
        return () => {
          announcements.delete(listener);
        };
      },
      forbid: () => publish({ denied: true }),
      async poll() {
        if (!closed && !retired && !view.busy) await read();
      },
      async resync() {
        if (closed || retired || view.busy) return;
        const recovering = Boolean(view.syncFailed);
        if (!recovering && (edit || !view.files.length)) return;
        publish({ busy: true, refreshing: true });
        try {
          await read(
            recovering
              ? () => {
                  for (const listener of announcements)
                    listener.beforeResyncPublish?.();
                }
              : undefined,
          );
        } finally {
          publish({ busy: false, refreshing: false });
        }
      },
      choose(
        policy: Allowed,
        source?: ComposerFileSource,
        onSelected?: (added: boolean) => void,
      ) {
        return change(async (workspace) => {
          const choices = await workspace.choose(policy, source);
          if (closed || retired) return;
          const refused: Refused[] = [];
          const added: DraftFile[] = [];
          for (const choice of choices) {
            if (choice.kind === "added") added.push(choice.file);
            else refused.push(choice);
          }
          if (choices.length) onSelected?.(added.length > 0);
          let pending: PendingSelection | undefined;
          if (added.length) {
            const paste =
              typeof source === "object" && "images" in source
                ? source
                : undefined;
            pendingFiles = { signal: paste?.signal };
            const removeAdded = async () => {
              // Stop showing the selection immediately, but retain the native session
              // until removal or a fresh snapshot confirms which files remain.
              pendingFiles = "removing";
              await Promise.all(added.map(({ id }) => workspace.remove(id)));
              pendingFiles = null;
            };
            if (paste?.signal?.aborted) {
              await removeAdded();
              throw "cancelled";
            }
            const starts = await Promise.allSettled(
              added.map(({ id }) =>
                paste?.receiver
                  ? workspace.startUpload(id, policy, paste.receiver)
                  : workspace.startUpload(id, policy),
              ),
            );
            if (paste) {
              if (
                paste.signal?.aborted ||
                starts.some(
                  (result) =>
                    result.status === "rejected" &&
                    result.reason === "cancelled",
                )
              ) {
                await removeAdded();
                throw "cancelled";
              }
              const deniedAtStart = starts.some((result) =>
                result.status === "rejected"
                  ? result.reason === "permission_denied"
                  : result.value.upload.kind === "failed" &&
                    result.value.upload.failure.kind === "permissionDenied",
              );
              if (paste.signal)
                pending = {
                  signal: paste.signal,
                  receiver: paste.receiver,
                  discard: removeAdded,
                };
              if (deniedAtStart) {
                await removeAdded();
                throw "permission_denied";
              }
            }
          }
          if (refused.length) {
            publish({
              notice: {
                kind: "refused",
                files: refused,
                limit: policy.maxFileBytes,
              },
            });
            announce({
              kind: refused.some((item) => item.kind === "full")
                ? "full"
                : "refused",
            });
          }
          return pending;
        });
      },
      async retry(file: DraftFile, policy: Allowed) {
        const observed = await change(async (workspace) => {
          await workspace.startUpload(file.id, policy);
          retried = file.id;
        });
        const upload = view.files.find((entry) => entry.id === file.id)?.upload;
        return (
          observed &&
          !!upload &&
          upload.kind !== "failed" &&
          upload.kind !== "selected"
        );
      },
      async remove(file: DraftFile) {
        const removed = await change((workspace) => workspace.remove(file.id));
        if (removed)
          announce({
            kind: isFileTransferring(file) ? "cancelled" : "removed",
            files: [file],
          });
        return removed;
      },
      removeRetained(fileId: string) {
        return change((workspace) => workspace.remove(fileId));
      },
      async removeAdopted(
        fileId: string,
        selected: readonly string[],
        expectedRevision: string | null,
      ): ReturnType<Native["removeRetainedWorkingDraftFile"]> {
        if (edit || closed || retired || view.busy || view.syncFailed)
          return { kind: "conflict" };
        revision++;
        publish({ busy: true, notice: null });
        try {
          const workspace = await resource();
          if (closed || retired) throw "cancelled";
          const result = await workspace.removeRetainedWorkingDraftFile(
            teamId,
            place,
            expectedRevision,
            selected,
            fileId,
          );
          if (closed || retired) throw "cancelled";
          if (result.kind === "updated") {
            apply({ files: result.files, channelDenial: null });
          } else await read();
          return result;
        } catch (error) {
          if (!closed && !retired && error !== "cancelled") await read();
          throw error;
        } finally {
          publish({ busy: false });
        }
      },

      close() {
        if (retired) return;
        retired = true;
        transferring.delete(draft);
        edits.delete(draft);
        void editOwner?.then((owner) => owner.close()).catch(() => {});
      },
      prepareSubmission(): SubmitDraftFiles | undefined {
        if (
          edit ||
          !view.files.length ||
          view.busy ||
          view.syncFailed ||
          view.files.some((file) => file.upload.kind !== "ready")
        )
          return undefined;
        const ids = view.files.map((file) => file.id);
        return async (textRevision, isCurrent) => {
          const workspace = await resource();
          if (!isCurrent()) return { kind: "unchanged" };
          const result = await workspace.submit(place, textRevision, ids);
          if (result.kind === "sending") {
            revision++;
            publish({ files: [], notice: null });
          }
          return result;
        };
      },
    };
    return draft;
  }

  return {
    async readWorkingDrafts(teamId: string) {
      const workspace = await resource();
      if (closed) throw "cancelled";
      return workspace.readWorkingDrafts(teamId);
    },
    async readWorkingDraft(place: DraftLocation, signal: AbortSignal) {
      const workspace = await resource();
      signal.throwIfAborted();
      if (closed) throw "cancelled";
      const snapshot = await workspace.readWorkingDraft(teamId, place);
      signal.throwIfAborted();
      if (closed) throw "cancelled";
      return snapshot;
    },
    async adoptWorkingServerDraft(
      place: DraftLocation,
      shown: Awaited<ReturnType<Native["readWorkingDraft"]>>,
      signal: AbortSignal,
    ) {
      const draft = shown.draft;
      if (!draft?.serverVersion || draft.serverAdoption?.kind !== "ready")
        return { kind: "conflict" } as const;
      const workspace = await resource();
      signal.throwIfAborted();
      if (closed) throw "cancelled";
      const result = await workspace.adoptWorkingServerDraft(
        teamId,
        place,
        draft.local.revision,
        draft.serverVersion,
        shown.files.map(({ id }) => id),
      );
      signal.throwIfAborted();
      if (closed) throw "cancelled";
      return result;
    },
    hasUnsentAttachments() {
      return Array.from(drafts.values()).some((draft) =>
        draft.needsFileSession(),
      );
    },
    hasDraftFiles(place: DraftLocation) {
      const key = JSON.stringify([place.channelId, place.rootId ?? null]);
      return Boolean(drafts.get(key)?.snapshot().files.length);
    },
    draft(place: DraftLocation) {
      const key = JSON.stringify([place.channelId, place.rootId ?? null]);
      const existing = drafts.get(key);
      if (existing) return existing;
      const draft = createDraft(place);
      drafts.set(key, draft);
      return draft;
    },
    edit(place: DraftLocation, postId: string, retained: readonly string[]) {
      const draft = createDraft(place, { postId, retained });
      edits.add(draft);
      return draft;
    },
    close() {
      closed = true;
      for (const draft of edits) draft.close();
      clearTimeout(timer);
      void native?.then((workspace) => workspace.close()).catch(() => {});
    },
  };
}

export type ComposerFiles = ReturnType<typeof createComposerFileWorkspace>;
export type ComposerDraftFiles = ReturnType<ComposerFiles["draft"]>;
