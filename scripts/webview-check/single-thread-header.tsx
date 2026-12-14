import { waitFor } from "@testing-library/dom";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../src/channels/ChannelsFrame.tsx";

export async function checkSingleThreadHeader() {
  const host = document.createElement("div");
  host.style.width = "820px";
  document.body.append(host);
  const root = createRoot(host);
  const noop = () => {};
  try {
    flushSync(() =>
      root.render(
        <ChannelsFrame
          labels={{
            navigation: "Channels",
            chooseTeam: "Switch team",
            account: "Account",
            closeThread: "Close thread",
          }}
          teamName="Team"
          accountName="Alex"
          channel={null}
          emptyTitle="Threads"
          page="conversation"
          onNavigation={noop}
          onTeam={noop}
          onAccount={noop}
          navigation={null}
          inboxPlaceholder={{ title: "Threads", message: "Choose a thread" }}
          thread={{
            id: "selected",
            title: "Thread",
            subtitle: "# Long channel name ".repeat(12),
            openChannel: noop,
            close: noop,
            content: null,
          }}
        >
          Threads
        </ChannelsFrame>,
      ),
    );
    const head = host.querySelector(".channels-thread-head");
    const back = head?.querySelector<HTMLButtonElement>(
      '[aria-label="Back to threads"]',
    );
    const icon = back?.querySelector(".thread-back-icon svg");
    const title = head?.querySelector("h2");
    const room = head?.querySelector(".message-metadata-link");
    if (!head || !back || !icon || !title || !room)
      throw Error("Missing single thread header");
    const button = back.getBoundingClientRect();
    const arrow = icon.getBoundingClientRect();
    const heading = title.getBoundingClientRect();
    const link = room.getBoundingClientRect();
    const center = (box: DOMRect) => box.top + box.height / 2;
    if (
      head.getBoundingClientRect().height !== 70 ||
      button.width !== 32 ||
      button.height !== 32 ||
      Math.abs(arrow.left + arrow.width / 2 - button.left - button.width / 2) >
        1 ||
      [arrow, heading, link].some(
        (box) => Math.abs(center(box) - center(button)) > 1,
      ) ||
      button.right >= heading.left ||
      heading.right >= link.left ||
      room.clientWidth === 0 ||
      room.scrollWidth <= room.clientWidth
    )
      throw Error(
        "Expected centered Back, title and truncated channel in one row",
      );

    back.focus();
    for (const [width, name] of [
      [976, "Close thread"],
      [975, "Back to threads"],
    ] as const) {
      host.style.width = `${width}px`;
      await waitFor(() => {
        if (
          back.getAttribute("aria-label") !== name ||
          document.activeElement !== back
        )
          throw Error(`Lost focus on ${name} at ${width}px`);
      });
    }
  } finally {
    root.unmount();
    host.remove();
  }
}
