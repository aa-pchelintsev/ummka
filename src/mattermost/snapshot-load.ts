import { invoke } from "@tauri-apps/api/core";

// Publication consumes the ticket but leaves its native resource open.
export async function withSnapshotLoad(
  active: AbortSignal,
  cancel: "cancel_schedule_load" | "cancel_server_draft_load",
  ticket: { rid: number; load: number },
  publish: () => Promise<boolean>,
) {
  let disposal: Promise<void> | undefined;
  const release = () =>
    (disposal ??= invoke<void>(cancel, ticket).catch((error: unknown) => {
      if (error !== "unknown_connection" && error !== "cancelled") throw error;
    }));
  const abort = () => void release().catch(() => {});
  active.addEventListener("abort", abort, { once: true });
  try {
    active.throwIfAborted();
    return await publish();
  } finally {
    active.removeEventListener("abort", abort);
    try {
      await release();
    } finally {
      active.throwIfAborted();
    }
  }
}
