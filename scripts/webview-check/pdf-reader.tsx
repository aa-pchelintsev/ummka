import { fireEvent, waitFor, within } from "@testing-library/dom";
import { useRef } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AttachmentWindow } from "../../src/channels/attachment-window.ts";
import { ChannelTimeline } from "../../src/channels/ChannelTimeline.tsx";
import { useAttachmentWindow } from "../../src/channels/PublishedAttachments.tsx";
import {
  type OpenThreadSession,
  ThreadPane,
} from "../../src/channels/ThreadPane.tsx";
import { openThreadReplyWindow } from "../../src/channels/thread-reply-window.ts";
import { useWorkspaceBack } from "../../src/channels/use-workspace-back.ts";
import type { LocalPost } from "../../src/mattermost/local-history.ts";
import type { openAccountRestConnection } from "../../src/mattermost/native-rest.ts";

type Connection = Awaited<ReturnType<typeof openAccountRestConnection>>;
const fileId = "f".repeat(26);
const post: LocalPost = {
  id: "p".repeat(26),
  channelId: "c".repeat(26),
  userId: "u".repeat(26),
  rootId: null,
  createAt: 2,
  updateAt: 2,
  editAt: 0,
  message: "Quarterly planning",
  messageSource: null,
  hashtags: "",
  isPinned: false,
  type: "",
  attachments: {
    fileIds: [fileId],
    files: [{ id: fileId, name: "Plan.pdf", extension: "PDF" }],
  },
};
const end = { kind: "end" } as const;
const scanId = "s".repeat(26);
const scan = {
  ...post,
  id: "r".repeat(26),
  rootId: post.id,
  createAt: 3,
  updateAt: 3,
  message: "The signed scan is in this reply",
  attachments: {
    fileIds: [scanId],
    files: [{ id: scanId, name: "Scan.pdf", extension: "pdf" }],
  },
} satisfies LocalPost;

type Reader = ReturnType<typeof openThreadReplyWindow>;
function OfflineTimeline({
  connection,
  thread,
}: {
  connection: Connection;
  thread: Reader;
}) {
  const eventReader = useRef<OpenThreadSession | null>(null);
  const attachments = useAttachmentWindow(
    {
      connection,
      online: false,
      sessionIssue() {
        throw Error("fixture account retired");
      },
    },
    "scoped offline timeline",
    "Town Square",
  );
  useWorkspaceBack(Boolean(attachments.selected), null);
  return (
    <AttachmentWindow value={attachments}>
      <ChannelTimeline
        channelId={post.channelId}
        locale="en"
        timeZone="UTC"
        author={() => ({ name: "Alicia" })}
        page={{
          posts: [post],
          older: end,
          newer: end,
          firstInaccessiblePostTime: 0,
        }}
        offline
      />
      <ThreadPane
        connection={connection}
        userId={post.userId}
        post={scan}
        prepared={thread}
        collapsedThreads={false}
        teamId={"t".repeat(26)}
        controlsHost={null}
        confirmFollowing={() => {}}
        locale="en"
        online={false}
        author={() => ({ name: "Alicia" })}
        nameFormat="full_name"
        sessionIssue={() => {
          throw Error("The scan fixture lost its session");
        }}
        eventReader={eventReader}
        renderComposer={() => null}
      />
    </AttachmentWindow>
  );
}

function markedPageTwo(
  inside: ReturnType<typeof within>,
  canvas: HTMLCanvasElement,
) {
  const paper = inside
    .getByRole("group", { name: "Page 2 of 5" })
    .getBoundingClientRect();
  const surface = canvas.getBoundingClientRect();
  const x = Math.floor(
    ((paper.x + paper.width * 0.2 - surface.x) / surface.width) * canvas.width,
  );
  const y = Math.floor(
    ((paper.y + paper.height * 0.1 - surface.y) / surface.height) *
      canvas.height,
  );
  if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height)
    throw Error("Selected sample outside the document viewport");
  const mark = canvas.getContext("2d")?.getImageData(x, y, 1, 1).data;
  if (mark?.[0] !== 255 || mark[1] !== 0 || mark[2] !== 0 || mark[3] !== 255)
    throw Error("Expected the actual red mark of rotated page 2");
}

export async function checkVisiblePdfReader(
  signed: Connection,
  checkScroll: boolean,
) {
  const mount = document.body.appendChild(document.createElement("div"));
  const root = createRoot(mount);
  const ui = within(mount);
  const samples: number[] = [];
  let heldTile: Promise<void> | undefined;
  let requests = 0;
  let drawing = 0;
  let parallel = 0;
  const connection: Connection = {
    ...signed,
    async openCachedPdf(id) {
      const opened = await signed.openCachedPdf(id);
      return {
        ...opened,
        async renderPageRegion(number, region) {
          const hold = heldTile;
          requests++;
          drawing++;
          parallel = Math.max(drawing, parallel);
          try {
            const rgba = await opened.renderPageRegion(number, region);
            await hold;
            return rgba;
          } finally {
            drawing--;
          }
        },
      };
    },
  };
  const thread = openThreadReplyWindow(
    signed,
    {
      rootId: post.id,
      channelId: post.channelId,
      collapsedThreads: false,
    },
    scan,
    post,
  );
  try {
    flushSync(() =>
      root.render(<OfflineTimeline connection={connection} thread={thread} />),
    );
    const conversation = mount.querySelector<HTMLElement>(".channel-timeline");
    if (!conversation) throw Error("Missing the published channel timeline");
    const card = within(conversation).getAllByRole("button", {
      name: "Open attachment Plan.pdf",
    })[0];
    for (let round = 0; round < 2; round++) {
      const start = performance.now();
      fireEvent.click(card);
      const dialog = await within(document.body).findByRole("dialog", {
        name: "Plan.pdf",
      });
      const inside = within(dialog);
      const region = await inside.findByRole("document", { name: /Pages of/ });
      if (document.activeElement !== region)
        throw Error("PDF did not receive focus");
      await inside.findByText(
        round === 0 ? "Polar page one" : "Polar page two",
        {},
        { timeout: 6000 },
      );
      if (round === 0) {
        fireEvent.click(inside.getByRole("button", { name: "Next page" }));
        await inside.findByText("Polar page two", {}, { timeout: 6000 });
      }
      const canvas = dialog.querySelector("canvas");
      if (!canvas) throw Error("Missing visible PDF surface");
      await waitFor(() => markedPageTwo(inside, canvas), { timeout: 9000 });
      samples.push(performance.now() - start);
      if (canvas.width * canvas.height > 4_194_304)
        throw Error("PDF surface exceeded the viewport limit");
      if (round === 0 && checkScroll) {
        if (document.visibilityState !== "visible")
          throw Error("The native PDF scroll check requires a visible WebView");
        await waitFor(() => {
          if (drawing !== 0) throw Error("Wait for the already visible page");
        });
        const start = region.scrollTop;
        const before = requests;
        let release = () => {};
        heldTile = new Promise<void>((resolve) => {
          release = resolve;
        });
        try {
          region.scrollTop = start + 8;
          await waitFor(() => {
            if (requests === before || drawing !== 1)
              throw Error("Scroll has not requested a tile yet");
          });
          for (const offset of [8, 18, 27, 12]) {
            region.scrollTop = start + offset;
            await new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            );
            markedPageTwo(inside, canvas);
          }
          if (parallel !== 1)
            throw Error("The PDF rendered more than one native region at once");
        } finally {
          region.scrollTop = start;
          heldTile = undefined;
          release();
        }
        console.log(
          "Verified overlapping PDF pixels on four native scroll frames",
        );
      } else if (round === 0) {
        console.log(
          "Skipped interactive PDF scroll in the local macOS fixture.",
        );
      }
      if (round === 0) {
        fireEvent.click(inside.getByRole("button", { name: "Zoom in" }));
      }
      await inside.findByRole("button", { name: "Zoom 125 %, Fit to width" });
      if (round === 1) {
        fireEvent.keyDown(region, { key: "End" });
        await inside.findByRole("group", { name: "Page 5 of 5" });
        await inside.findByText(
          "The text of this page is too long to read in full.",
        );
        await waitFor(() => {
          const page = inside
            .getByRole("group", { name: "Page 4 of 5" })
            .getBoundingClientRect();
          const pixels = canvas.getBoundingClientRect();
          const x = Math.floor(
            ((page.x + page.width / 2 - pixels.x) / pixels.width) *
              canvas.width,
          );
          const y = Math.floor(
            ((page.y + page.height / 2 - pixels.y) / pixels.height) *
              canvas.height,
          );
          if (canvas.getContext("2d")?.getImageData(x, y, 1, 1).data[3] !== 255)
            throw Error("The visible over-limit page has no raster");
        });
      }
      fireEvent.click(inside.getByRole("button", { name: "Close" }));
      await waitFor(() => {
        if (
          document.activeElement !== card ||
          canvas.width * canvas.height !== 0
        )
          throw Error("PDF focus or backing retained after close");
      });
    }
    const scanCard = ui.getByRole("button", {
      name: "Open attachment Scan.pdf",
    });
    if (!scanCard.closest(".thread-feed"))
      throw Error("The scan is not a thread reply");
    fireEvent.click(scanCard);
    const scanDialog = await within(document.body).findByRole("dialog", {
      name: "Scan.pdf",
    });
    await within(scanDialog).findByText("This page has no text layer.");
    const scanCanvas = scanDialog.querySelector("canvas");
    if (!scanCanvas) throw Error("The scan has no raster surface");
    await waitFor(() => {
      const mark = scanCanvas
        .getContext("2d")
        ?.getImageData(scanCanvas.width / 2, scanCanvas.height / 2, 1, 1).data;
      if (
        mark?.[0] !== 0 ||
        mark[1] !== 0 ||
        mark[2] !== 255 ||
        mark[3] !== 255
      )
        throw Error("A new thread PDF did not replace the old channel pixels");
    });
    fireEvent.click(within(scanDialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      if (
        document.activeElement !== scanCard ||
        scanCanvas.width * scanCanvas.height !== 0
      )
        throw Error(
          "Closing the scan lost the reply card or kept the backing surface",
        );
    });
    console.log(
      "Rendered offline PDF through the signed Channels row (milliseconds)",
      JSON.stringify(samples),
    );
  } finally {
    root.unmount();
    thread.close();
    mount.remove();
  }
}
