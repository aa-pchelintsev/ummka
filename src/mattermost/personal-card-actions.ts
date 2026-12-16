import type { executeCardAction } from "./execute-card-action.ts";

export type PersonalSender = Connection["executeCardAction"];
type Connection = {
  executeCardAction(
    postId: string,
    actionId: string,
    selection?: string,
    cookie?: string,
  ): ReturnType<typeof executeCardAction>;
};

// Called once on the decoded IPC packet, before any observer receives it.
// Keep opaque command data out of the card model and serializable events.
export function takePersonalActions(
  postId: string,
  attachments: Record<string, unknown>[],
  sender: PersonalSender | undefined,
  release?: () => void,
  delivery?: { signal: AbortSignal; accept: () => void },
) {
  const tokens = new Map<string, string>();
  const seen = new Set<string>();
  for (const card of attachments) {
    if (!Array.isArray(card.actions)) continue;
    for (const action of card.actions) {
      const { id, cookie } = action;
      delete action.cookie;
      if (typeof id !== "string" || !id) continue;
      if (seen.has(id)) tokens.delete(id);
      else if (
        sender &&
        !action.disabled &&
        typeof cookie === "string" &&
        cookie
      )
        tokens.set(id, cookie);
      seen.add(id);
    }
  }
  for (const card of attachments) {
    if (Array.isArray(card.actions))
      card.actions = card.actions.filter((action) => tokens.has(action.id));
  }
  if (!tokens.size || !sender) return;
  let view: AbortSignal | undefined;
  // An abandoned delivery can replay. Once the view accepted the post or
  // used its commands, native receipt cancellation must leave it alone.
  function accept() {
    if (!delivery || !tokens.size) return;
    delivery.signal.removeEventListener("abort", retire);
    if (!delivery.signal.aborted) delivery.accept();
    delivery = undefined;
  }
  function retire() {
    if (!tokens.size) return;
    accept();
    view?.removeEventListener("abort", retire);
    tokens.clear();
    release?.();
  }
  delivery?.signal.addEventListener("abort", retire, { once: true });
  return {
    accept,
    retire,
    attach(signal: AbortSignal) {
      if (signal.aborted) return retire();
      if (view || !tokens.size) return;
      view = signal;
      signal.addEventListener("abort", retire, { once: true });
    },
    async send(connection: Connection, actionId: string, selection?: string) {
      const cookie = tokens.get(actionId);
      if (!cookie || sender !== connection.executeCardAction)
        return { kind: "unavailable" } as const;
      accept();
      try {
        const receipt = await sender(postId, actionId, selection, cookie);
        if (tokens.has(actionId)) return receipt;
      } catch (error) {
        if (tokens.has(actionId)) throw error;
      }
      return { kind: "unavailable" } as const;
    },
  };
}
