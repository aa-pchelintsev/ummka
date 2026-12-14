import "../../../src/appearance/base.css";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelsFrame } from "../../../src/channels/ChannelsFrame.tsx";
import { PublishedPostBody } from "../../../src/channels/PublishedPostBody.tsx";
import { checkPostLists, listSample } from "../post-lists.ts";
import { checkScrollbarColors } from "../scrollbar-colors.ts";
import { checkSingleThreadHeader } from "../single-thread-header.tsx";

async function check() {
  const host = document.getElementById("root");
  if (!host) throw Error("Missing Channels mount");
  const root = createRoot(host);
  const noop = () => {};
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
        channel={{ id: "general", title: "General" }}
        emptyTitle="Choose a channel"
        page="conversation"
        onNavigation={noop}
        onTeam={noop}
        onAccount={noop}
        navigation={null}
      >
        <PublishedPostBody
          message={listSample + "\n\n~~~ts\nconst x = 1;\n~~~"}
          locale="en"
          authorName="Alex"
        />
      </ChannelsFrame>,
    ),
  );
  checkScrollbarColors(host);
  checkPostLists(host);
  if (host.querySelector("pre code .syntax-keyword")?.textContent !== "const")
    throw Error("Missing highlighted code in the Linux timeline");
  await checkSingleThreadHeader();
  const bear = host.querySelector<HTMLImageElement>(".channels-brand-mark");
  const lockup = host.querySelector<HTMLImageElement>(".channels-linux-lockup");
  if (!bear || !lockup) throw Error("Missing Linux brand images");
  await Promise.all([bear.decode(), lockup.decode()]);
  const visible = { opacityProperty: true, visibilityProperty: true };
  for (const width of [740, 741, 740]) {
    host.style.width = `${width}px`;
    const compact = width === 740;
    if (
      bear.checkVisibility(visible) !== compact ||
      lockup.checkVisibility(visible) === compact
    )
      throw Error(`Incorrect visible Linux brand at ${width}px`);
  }
}
check().then(
  () => {
    document.title = "PASS";
  },
  (error: unknown) => {
    document.title = `FAIL: ${error}`;
  },
);
