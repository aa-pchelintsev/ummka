import {
  type ComponentPropsWithoutRef,
  createContext,
  type MouseEvent,
  type ReactNode,
  useContext,
  useState,
} from "react";
import {
  publishedLinkHref,
  type publishedLinkTarget,
} from "./published-link-target.ts";
import type { PublishedReadingProposal } from "./published-reading-history.ts";

export type BookmarkLinkTarget =
  | { kind: "link"; href: string }
  | { kind: "board"; href: string };

export const PublishedLinkNavigation = createContext<{
  serverUrl: string;
  openBookmark?: (
    target: BookmarkLinkTarget,
    origin: HTMLButtonElement,
  ) => void;
  open: (
    href: string,
    origin: HTMLAnchorElement,
    reading?: PublishedReadingProposal,
  ) => void;
} | null>(null);

export function PublishedInlineLink({
  onOpen,
  href,
  ...props
}: ComponentPropsWithoutRef<"a"> & {
  href: string;
  onOpen: (origin: HTMLAnchorElement) => void;
}) {
  const activate = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    event.stopPropagation();
    onOpen(event.currentTarget);
  };
  return (
    <a
      {...props}
      href={href}
      onClick={activate}
      onAuxClick={(event) => {
        if (event.button === 1) activate(event);
      }}
    />
  );
}

// A linked picture follows its enclosing anchor. Keep retry outside that anchor.
export const LinkActions = createContext<HTMLSpanElement | null | undefined>(
  undefined,
);
function IllustratedLink({ children }: { children: ReactNode }) {
  const [actions, setActions] = useState<HTMLSpanElement | null>(null);
  return (
    <LinkActions value={actions}>
      {children}
      <span ref={setActions} />
    </LinkActions>
  );
}

export function PublishedPostLink({
  target,
  label,
  children,
  className,
  description,
  illustrated,
  showAddress,
  prepareOrigin,
}: {
  target: ReturnType<typeof publishedLinkTarget>;
  label: string;
  children: ReactNode;
  className?: string;
  description?: string;
  illustrated?: boolean;
  showAddress?: boolean;
  prepareOrigin?: () => HTMLAnchorElement | null;
}) {
  const navigation = useContext(PublishedLinkNavigation);
  const href = publishedLinkHref(target, navigation?.serverUrl);
  if (!href || !navigation) return children;
  const hint = showAddress
    ? description
      ? `${description} · ${href}`
      : href
    : description;
  const open = (anchor: HTMLAnchorElement) => {
    const origin = prepareOrigin ? prepareOrigin() : anchor;
    if (origin) navigation.open(href, origin);
  };
  const link = (
    <PublishedInlineLink
      href={href}
      className={className}
      aria-description={hint}
      data-tooltip={hint}
      data-published-link=""
      data-published-link-label={label}
      onOpen={open}
    >
      {children}
    </PublishedInlineLink>
  );
  return illustrated ? <IllustratedLink>{link}</IllustratedLink> : link;
}
