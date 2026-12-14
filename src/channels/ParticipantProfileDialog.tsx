import {
  type RefObject,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import { isMobile } from "../build-platform.ts";
import { guardButtonActivation } from "../controls/button-activation.ts";
import { WindowDialog } from "../controls/WindowDialog.tsx";
import type { EntryLanguage } from "../entry/language.ts";
import { capturePostBodyFocus } from "./PostBodyDisclosure.tsx";
import { placeProfileCard } from "./place-profile-card.ts";
import { ReactionParticipantProfile } from "./ReactionParticipantProfile.tsx";
import type { ReactionProfileDestination } from "./use-published-reactions.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

export type ProfileTriggerScope = {
  account: WorkspaceConnection;
  route: string;
  userId: string;
  online: boolean;
  destination: ReactionProfileDestination;
  dialog: (element: HTMLDialogElement | null) => void;
};

const noSubscribe = () => () => {};

type ProfileTriggerSource = {
  key: string;
  element: RefObject<HTMLElement | null>;
  fallback?: RefObject<HTMLElement | null>;
  requiresOnline?: boolean;
};

export function useProfileTrigger(
  id: string | undefined,
  scope: ProfileTriggerScope | null,
  locale: EntryLanguage,
  source?: ProfileTriggerSource,
) {
  const [opening, setOpening] = useState<{
    account: WorkspaceConnection;
    id: string;
    route: string;
    origin: HTMLButtonElement | null;
    key: string;
  }>();
  const key = source?.key ?? id;
  const inScope =
    scope !== null &&
    !scope.account.lifetime.aborted &&
    opening?.account === scope.account &&
    opening.route === scope.route &&
    opening.key === key;
  const authors = scope ? authorsFor(scope.account) : undefined;
  const observedId = id ?? (inScope ? opening.id : undefined);
  const denied = useCallback(
    () => !!observedId && authors?.isDenied(observedId) === true,
    [authors, observedId],
  );
  const sourceDenied = useSyncExternalStore(
    authors?.subscribe ?? noSubscribe,
    denied,
  );
  const canOpen =
    scope && id && !sourceDenied && (!source?.requiresOnline || scope.online);
  const retainSource = inScope && !canOpen;
  // The confirmed profile can vanish from its trigger before the dialog closes.
  const active = inScope && opening.origin ? opening : undefined;
  useLayoutEffect(() => {
    if (opening && !active && !retainSource) setOpening(undefined);
  }, [opening, active, retainSource]);
  return {
    sourceDenied,
    retainSource,
    open:
      canOpen && key
        ? (element: HTMLButtonElement, present?: () => void) => {
            if (scope.account.lifetime.aborted || denied()) return;
            if (present) return present();
            setOpening({
              account: scope.account,
              id,
              origin: element,
              route: scope.route,
              key,
            });
          }
        : undefined,
    card:
      active?.origin && scope ? (
        <ParticipantProfileDialog
          origin={active.origin}
          id={active.id}
          scope={scope}
          locale={locale}
          source={source}
          onClose={() =>
            setOpening(retainSource ? { ...active, origin: null } : undefined)
          }
        />
      ) : null,
  };
}

const labels = {
  en: { profile: "Profile", close: "Close" },
  ru: { profile: "Профиль", close: "Закрыть" },
};

export function ParticipantProfileDialog({
  origin,
  returnControl,
  id,
  scope,
  locale,
  source,
  onClose,
}: {
  origin: HTMLButtonElement;
  returnControl?: () => HTMLElement | null;
  id: string;
  scope: ProfileTriggerScope;
  locale: EntryLanguage;
  source?: ProfileTriggerSource;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const restore = useRef(false);
  const register = scope.dialog;
  const sourceRef = source?.element;
  const fallback = source?.fallback;
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    register(element);
    closeButton.current?.focus({ preventScroll: true });
    return () => {
      const target = origin.isConnected
        ? origin
        : (returnControl?.() ?? sourceRef?.current ?? fallback?.current);
      const returnFocus =
        restore.current && target ? capturePostBodyFocus(target) : undefined;
      element.close();
      register(null);
      returnFocus?.();
    };
  }, [origin, register, sourceRef, fallback, returnControl]);
  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element || isMobile) return;
    const viewport = window.visualViewport;
    const measure = () => {
      const target = origin.isConnected
        ? origin
        : (returnControl?.() ?? sourceRef?.current ?? fallback?.current);
      if (target?.isConnected)
        placeProfileCard(element, target.getBoundingClientRect());
    };
    const size =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measure)
        : undefined;
    measure();
    size?.observe(element);
    window.addEventListener("resize", measure);
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      size?.disconnect();
      window.removeEventListener("resize", measure);
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
      for (const property of ["width", "left", "top", "max-height"])
        element.style.removeProperty(property);
    };
  }, [origin, returnControl, sourceRef, fallback]);

  function dismiss() {
    restore.current = true;
    onClose();
  }
  const text = labels[locale];
  return createPortal(
    <WindowDialog
      presentation="task"
      ref={dialog}
      className="directory-join-dialog profile-card-dialog reaction-profile-dialog"
      data-profile-anchor={!isMobile || undefined}
      aria-label={text.profile}
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
    >
      <div className="profile-card-controls">
        <button
          type="button"
          ref={closeButton}
          className="directory-join-close"
          aria-label={text.close}
          onKeyDown={(event) => guardButtonActivation(event)}
          onClick={dismiss}
        >
          <span aria-hidden="true">×</span>
        </button>
      </div>
      <ReactionParticipantProfile
        account={scope.account}
        userId={scope.userId}
        language={locale}
        id={id}
        online={scope.online}
        destination={{
          ...scope.destination,
          choose: (room) => scope.destination.choose(room, origin),
        }}
        dismiss={onClose}
        revoke={onClose}
      />
    </WindowDialog>,
    document.body,
  );
}
