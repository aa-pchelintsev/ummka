import { createContext, useEffect, useMemo, useRef, useState } from "react";
import type { ImageAddress } from "../mattermost/account-image-sources.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";

type EmojiAccount = Pick<
  WorkspaceConnection,
  "lifetime" | "imageSources" | "readPublishedCustomEmojiId"
>;

export const PublishedEmojiAccount = createContext<EmojiAccount | null>(null);

export function PublishedCustomEmoji({
  account,
  name,
  literal,
}: {
  account: EmojiAccount;
  name: string;
  literal: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const request = useMemo(() => ({ account, name }), [account, name]);
  const [shown, setShown] = useState<{
    request: typeof request;
    address: ImageAddress;
    signal: AbortSignal;
    attempt: number;
  }>();
  const [decoded, setDecoded] = useState<typeof shown>();
  useEffect(() => {
    const { account, name } = request;
    const target = element.current;
    if (!target || account.lifetime.aborted) return;
    const owner = new AbortController();
    const signal = AbortSignal.any([owner.signal, account.lifetime]);

    async function load() {
      const id = await account.readPublishedCustomEmojiId(name, signal);
      if (!id || signal.aborted) return;
      const address = await account.imageSources.acquire(
        { kind: "emoji", id },
        signal,
      );
      signal.throwIfAborted();
      setShown({ request, address, signal, attempt: 0 });
    }
    const observer = new IntersectionObserver((entries) => {
      if (signal.aborted || !entries.some((entry) => entry.isIntersecting))
        return;
      observer.disconnect();
      void load().catch(() => {});
    });
    function retire() {
      observer.disconnect();
      owner.abort();
      setShown(undefined);
    }
    observer.observe(target);
    account.lifetime.addEventListener("abort", retire, { once: true });
    return () => {
      account.lifetime.removeEventListener("abort", retire);
      observer.disconnect();
      owner.abort();
    };
  }, [request]);

  return (
    <span ref={element} data-quote-source={literal}>
      {shown?.request === request && !account.lifetime.aborted ? (
        <>
          {decoded !== shown && literal}
          <img
            key={`${shown.address.url}:${shown.attempt}`}
            className="published-inline-emoji"
            alt={decoded === shown ? literal : ""}
            style={decoded === shown ? undefined : { display: "none" }}
            src={shown.address.url}
            ref={(image) => {
              if (image?.complete && image.naturalWidth) setDecoded(shown);
            }}
            onLoad={() => setDecoded(shown)}
            onError={async () => {
              setShown(undefined);
              setDecoded(undefined);
              const result = await shown.address
                .result(shown.signal)
                .catch(() => undefined);
              if (!shown.signal.aborted && result?.status === 503)
                setShown({ ...shown, attempt: shown.attempt + 1 });
            }}
          />
        </>
      ) : (
        literal
      )}
    </span>
  );
}
