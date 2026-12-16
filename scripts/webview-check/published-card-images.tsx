import { fireEvent, waitFor } from "@testing-library/dom";
import { type ComponentProps, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { IntegrationCardDisclosure } from "../../src/channels/IntegrationCardDisclosure.tsx";
import { CardImageConnection } from "../../src/channels/PublishedCardImages.tsx";
import { ThreadPane } from "../../src/channels/ThreadPane.tsx";
import { useWorkspaceBack } from "../../src/channels/use-workspace-back.ts";
import { receivedIntegrationCards } from "../../src/mattermost/integration-cards.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";
import { PostFromJSON } from "../../vendor/mattermost/index.js";
import {
  cardFramePeer,
  cardFrameRetiringTarget,
} from "./card-image-fixture.ts";
import { checkRedCardPixel } from "./card-image-frames.ts";

const { channelId, postId } = cardFrameRetiringTarget;
const author = () => ({ name: "Release fixture" });
const rootId = "j".repeat(26);
const confirmFollowing = () => {};

function Fixture({
  account,
  post,
  raw,
}: {
  account: Awaited<ReturnType<typeof openAccountRestConnection>>;
  post: LocalPost;
  raw: ReturnType<typeof PostFromJSON>;
}) {
  const [thread, openThread] = useState(false);
  const [viewer, setViewer] = useState<HTMLDialogElement | null>(null);
  const eventReader =
    useRef<ComponentProps<typeof ThreadPane>["eventReader"]["current"]>(null);
  const close = thread ? () => openThread(false) : null;
  useWorkspaceBack(viewer !== null, close);
  const threadRoot = useMemo(
    () => ({
      ...post,
      id: rootId,
      cards: [],
      message: "Thread report",
    }),
    [post],
  );
  const replies = useMemo(
    () => ({
      ...account,
      async completeThreadHistory() {},
      async readThreadWindow() {
        return {
          kind: "ready" as const,
          root: threadRoot,
          replies: [{ ...post, rootId }],
          up: { kind: "end" as const },
          down: { kind: "end" as const },
        };
      },
      async readThreadPage() {
        return {
          kind: "page" as const,
          root: {
            ...raw,
            id: rootId,
            rootId: "",
            createAt: threadRoot.createAt,
            replyCount: 1,
            message: threadRoot.message,
          },
          replies: [
            {
              ...raw,
              id: post.id,
              createAt: post.createAt,
              cards: post.cards,
              rootId,
              cardRevision: { updateAt: post.updateAt, dispatch: 1 },
            },
          ],
          next: null,
        };
      },
    }),
    [account, post, raw, threadRoot],
  );
  return (
    <CardImageConnection value={{ connection: account, modal: setViewer }}>
      {thread ? (
        <div style={{ height: "100%" }}>
          <ThreadPane
            connection={replies}
            userId={cardFramePeer}
            post={threadRoot}
            collapsedThreads={false}
            teamId={"t".repeat(26)}
            controlsHost={null}
            confirmFollowing={confirmFollowing}
            locale="en"
            online
            author={author}
            nameFormat="full_name"
            sessionIssue={() => {
              throw Error("Fixture account unexpectedly retired");
            }}
            eventReader={eventReader}
            renderComposer={() => null}
          />
        </div>
      ) : (
        <ChannelTimeline
          channelId={channelId}
          locale="en"
          offline={false}
          collapsedThreads
          author={author}
          page={{
            posts: [
              {
                ...post,
                threadSummary: {
                  replyCount: 1,
                  lastReplyAt: post.createAt + 1,
                  participantIds: [cardFramePeer],
                },
              },
            ],
            older: { kind: "end" },
            newer: { kind: "end" },
            firstInaccessiblePostTime: 0,
          }}
          onOpenThread={() => openThread(true)}
        />
      )}
    </CardImageConnection>
  );
}

const firstImage =
  '[data-published-card="0"] [data-card-role="image"][data-state="ready"]';

async function expectPicture(image: HTMLImageElement | null, surface: string) {
  if (!image) throw Error("Missing " + surface);
  await image.decode();
  if (
    image.naturalWidth !== 4 ||
    image.naturalHeight !== 2 ||
    !image.src.includes("ummka-image")
  )
    throw Error("Unexpected " + surface + " representation");
  await checkRedCardPixel(image.src);
  return image.src;
}

// A CSS ellipsis can extend the first anchor box past its actual text.
async function checkFooterLinks(
  host: HTMLElement,
  view: ReturnType<typeof createRoot>,
) {
  for (const label of [
    "plain",
    "strong",
    "space",
    "mono",
    "code",
    "code-space",
    "code-emoji",
  ]) {
    let opened = false;
    flushSync(() =>
      view.render(
        <IntegrationCardDisclosure
          key={label}
          locale="en"
          label="Status"
          footer={
            <>
              <a
                href="/report"
                onClick={(event) => {
                  event.preventDefault();
                  opened = true;
                }}
              >
                {label === "strong" ? (
                  <strong>Report</strong>
                ) : label.startsWith("code") ? (
                  <>
                    <code style={{ padding: "0 3px", border: "1px solid" }}>
                      Report
                    </code>
                    {label === "code-space" ? " " : null}
                    {label === "code-emoji" ? (
                      <>
                        {" "}
                        <img
                          style={{
                            display: "inline-block",
                            verticalAlign: "middle",
                          }}
                          width={16}
                          height={16}
                          alt=":build:"
                          src="data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="
                        />
                      </>
                    ) : null}
                  </>
                ) : label === "space" ? (
                  "Report "
                ) : (
                  "Report"
                )}
              </a>{" "}
              <a href="/details">Deployment details</a>
            </>
          }
        />,
      ),
    );
    const footer = host.querySelector<HTMLElement>(".published-card-footer");
    if (!footer) throw Error("Missing footer");
    const [report, details] = footer.querySelectorAll("a");
    if (label === "mono") footer.style.fontFamily = "monospace";
    await document.fonts.ready;
    const text = document.createRange();
    const value = (report.querySelector("strong,code") ?? report).firstChild;
    if (!(value instanceof Text)) throw Error("Missing report label");
    text.setStart(value, 0);
    text.setEnd(value, "Report".length);
    const end =
      (report.querySelector("img") ?? text).getBoundingClientRect().right -
      footer.getBoundingClientRect().left;
    const ellipsis = document.createElement("span");
    ellipsis.style.position = "absolute";
    ellipsis.textContent = "…";
    footer.append(ellipsis);
    const widthOfMark = ellipsis.getBoundingClientRect().width;
    ellipsis.remove();
    for (const [width, clipped] of [
      [end + widthOfMark + 0.75, false],
      [end + widthOfMark / 2, true],
    ] as const) {
      footer.style.width = `${width}px`;
      await waitFor(() => {
        if (
          report.hasAttribute("inert") !== clipped ||
          !details.hasAttribute("inert")
        )
          throw Error("Unexpected footer link visibility");
      });
      if (!clipped && label.startsWith("code")) {
        report.focus();
        report.click();
        if (document.activeElement !== report || !opened || report.tabIndex < 0)
          throw Error("Visible code link is unavailable");
      }
    }
  }
}

export async function checkPublishedCardImages(port: string) {
  const base = `https://127.0.0.1:${port}/card-frames-peer`;
  const account = await openAccountRestConnection(base, cardFramePeer);
  const host = document.createElement("div");
  host.style.height = "min(820px, 100dvh)";
  document.body.append(host);
  const view = createRoot(host);
  async function visible<T extends HTMLElement>(selector: string) {
    return waitFor(
      () => {
        const node = document.querySelector<T>(selector);
        if (!node?.getClientRects().length) throw Error(`Missing ${selector}`);
        return node;
      },
      { timeout: 10_000 },
    );
  }
  async function nativeBack() {
    const response = await account.fetchApi(
      `${base}/api/v4/system/ping?action=viewer-back`,
    );
    if (response.status !== 204) throw Error("Physical Back was not driven");
  }
  try {
    await checkFooterLinks(host, view);
    const response = await account.fetchApi(`${base}/api/v4/posts/${postId}`);
    const raw = PostFromJSON(await response.json());
    const post: LocalPost = {
      channelId,
      id: postId,
      rootId: null,
      userId: cardFramePeer,
      createAt: 41,
      updateAt: 41,
      editAt: 0,
      type: "",
      message: "Release image report",
      messageSource: null,
      hashtags: "",
      isPinned: false,
      cards: receivedIntegrationCards(raw, "complete"),
    };
    flushSync(() =>
      view.render(<Fixture account={account} post={post} raw={raw} />),
    );
    const active = ".channel-timeline";
    const first = await visible<HTMLButtonElement>(
      `${active} ${firstImage} button`,
    );
    await expectPicture(first.querySelector("img"), "Channel card 0");
    for (const role of ["thumbnail", "authorIcon", "footerIcon"]) {
      const icon = await visible(
        `${active} [data-card-role="${role}"][data-ready]`,
      );
      if (
        icon.tabIndex >= 0 ||
        icon.clientWidth !== (role === "thumbnail" ? 56 : 16)
      )
        throw Error("Wrong decorative slot geometry");
    }
    const opener = await visible<HTMLButtonElement>(
      `${active} .timeline-thread-count`,
    );
    flushSync(() => fireEvent.click(opener));
    const feed = await visible<HTMLElement>(".thread-feed");
    if (!feed.clientWidth || !feed.clientHeight)
      throw Error(
        `The test thread has no viewport (${feed.clientWidth}×${feed.clientHeight})`,
      );
    const trigger = await visible<HTMLButtonElement>(
      `.thread-feed ${firstImage} button`,
    );
    trigger.scrollIntoView({ block: "center" });
    flushSync(() => fireEvent.click(trigger));
    const dialog = await visible<HTMLDialogElement>(
      ".published-card-viewer[open]",
    );
    const viewer = await expectPicture(
      dialog.querySelector("img"),
      "Thread card 0 viewer",
    );
    if (viewer !== trigger.querySelector("img")?.src)
      throw Error("Viewer lost the selected card source");
    const bounds = dialog.getBoundingClientRect();
    const picture = dialog.querySelector("img")?.getBoundingClientRect();
    const viewport = window.visualViewport;
    if (
      !picture ||
      !bounds.width ||
      Math.abs(bounds.width - (viewport?.width ?? innerWidth)) > 2 ||
      Math.abs(bounds.height - (viewport?.height ?? innerHeight)) > 2 ||
      picture.left < bounds.left + 15 ||
      picture.right > bounds.right - 15 ||
      picture.bottom > bounds.bottom - 15 ||
      !dialog.querySelector('button[aria-label^="Download "]')
    ) {
      throw Error(
        "The image must fit inside the viewport with padding and native download",
      );
    }
    const control = base + "/api/v4/system/ping?action=";
    const before = await (
      await account.fetchApi(control + "replace-card-file")
    ).json();
    try {
      const download = dialog.querySelector<HTMLButtonElement>(
        'button[aria-label^="Download "]',
      );
      if (!download) throw Error("The image has no save action");
      flushSync(() => fireEvent.click(download));
      await visible('dialog[open] [role="alert"]');
      const after = await (await account.fetchApi(control + "counts")).json();
      if (after.files.a !== before.files.a + 1)
        throw Error("Saving the original must read the signed source again");
      if (dialog.querySelector("img")?.src !== viewer)
        throw Error("A changed original replaced the picture already open");
    } finally {
      await account.fetchApi(control + "restore-card-file");
    }
    if (navigator.userAgent.includes("Android")) await nativeBack();
    else flushSync(() => fireEvent.keyDown(dialog, { key: "Escape" }));
    await waitFor(() => {
      if (dialog.open || document.activeElement !== trigger)
        throw Error("Closing the signed viewer did not return to its image");
    });
  } finally {
    view.unmount();
    host.remove();
    await account.close();
  }
}
