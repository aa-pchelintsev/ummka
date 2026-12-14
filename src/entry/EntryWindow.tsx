import type { ReactNode } from "react";
import { isMobile, usesMacOSOverlay } from "../build-platform.ts";
import {
  EntryUpdateNotice,
  useUpdateInteractionLock,
} from "../updates/AppUpdates";
import lockup from "./brand/lockup.svg?no-inline";
import smallLockup from "./brand/lockup-small.svg?no-inline";
import "./window.css";

type BackAction = { label: string; activate: () => void };

export function EntryWindow({
  children,
  back,
  notice,
}: {
  children: ReactNode;
  back?: BackAction;
  notice?: ReactNode;
}) {
  const interactionLock = useUpdateInteractionLock();
  const overlay = usesMacOSOverlay;
  return (
    <div
      className="entry-window"
      data-macos-overlay={overlay || undefined}
      data-mobile={isMobile || undefined}
    >
      <header
        {...interactionLock}
        className="entry-bar"
        data-tauri-drag-region={overlay || undefined}
      >
        {back && (
          <button
            className="entry-back"
            type="button"
            aria-label={back.label}
            onClick={back.activate}
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m10 5-7 7 7 7M3 12h18" />
            </svg>
          </button>
        )}
        <img
          className="entry-brand-small"
          src={smallLockup}
          alt="Ummka"
          width="81"
          height="24"
        />
      </header>
      <main className="entry-body">
        <div className="entry-layout">
          <img
            className="entry-brand"
            src={lockup}
            alt="Ummka"
            width="408"
            height="121"
          />
          <div className="entry-pane">
            <EntryUpdateNotice />
            <div {...interactionLock}>
              {notice}
              <div className="entry-card">{children}</div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
}
