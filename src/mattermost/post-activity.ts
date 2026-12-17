export type ActivePostAttempt = {
  startedAt: number;
  finished: AbortSignal;
  postId?: string;
};

type Attempt = { pendingId: string; attempt: number };
type Conversation = { channelId: string; rootId?: string | null };

function attemptKey({ pendingId, attempt }: Attempt) {
  return `${pendingId}:${attempt}`;
}

function conversationKey({ channelId, rootId }: Conversation) {
  return `${channelId}/${rootId ?? ""}`;
}

/** Requests owned by one open account connection, including while its views are unmounted. */
export function createPostActivity() {
  const active = new Map<
    string,
    {
      topic: string;
      startedAt: number;
      controller: AbortController;
      postId?: string;
    }
  >();
  let events: EventTarget | undefined = new EventTarget();

  return {
    current(attempt: Attempt): ActivePostAttempt | undefined {
      const entry = active.get(attemptKey(attempt));
      return (
        entry && {
          startedAt: entry.startedAt,
          finished: entry.controller.signal,
          postId: entry.postId,
        }
      );
    },
    isSending(attempt: Attempt) {
      return active.has(attemptKey(attempt));
    },
    subscribe(
      location: Conversation,
      changed: (
        accepted?: Attempt & { active: ActivePostAttempt & { postId: string } },
      ) => void,
    ) {
      const target = events;
      const topic = conversationKey(location);
      const listener = (event: Event) =>
        changed(event instanceof CustomEvent ? event.detail : undefined);
      target?.addEventListener(topic, listener);
      return () => target?.removeEventListener(topic, listener);
    },
    start(post: Attempt & Conversation) {
      const key = attemptKey(post);
      const topic = conversationKey(post);
      const controller = new AbortController();
      if (events) {
        active.set(key, { topic, startedAt: performance.now(), controller });
        events.dispatchEvent(new Event(topic));
      }
      return {
        requestSettled: () => controller.abort(),
        accepted(postId: string) {
          const entry = active.get(key);
          if (entry?.controller !== controller) return;
          entry.postId = postId;
          events?.dispatchEvent(
            new CustomEvent(topic, {
              detail: {
                pendingId: post.pendingId,
                attempt: post.attempt,
                active: {
                  startedAt: entry.startedAt,
                  finished: controller.signal,
                  postId,
                },
              },
            }),
          );
        },
        release() {
          controller.abort();
          if (active.get(key)?.controller !== controller) return;
          active.delete(key);
          events?.dispatchEvent(new Event(topic));
        },
      };
    },
    close() {
      const target = events;
      events = undefined;
      const topics = new Set(Array.from(active.values(), ({ topic }) => topic));
      for (const entry of active.values()) entry.controller.abort();
      active.clear();
      for (const topic of topics) target?.dispatchEvent(new Event(topic));
    },
  };
}
