import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, type Mock, vi } from "vitest";
import { CommandResponseFromJSON } from "../../vendor/mattermost/models/CommandResponse.js";
import type { TeamWorkspace } from "../entry/AccountTeamWindow.tsx";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import type { privateMessages } from "./PrivateSystemMessages.tsx";
import { general, root } from "./workspace-thread.test-utils.ts";

type Connection = TeamWorkspace["connection"];
type Answer = Awaited<ReturnType<Connection["submitDraftCommand"]>>;
export async function checkClosedThreadReply(
  account: {
    accountConnection: Connection;
    reconcileSources(change: { kind: "roster"; teams: Set<string> }): void;
    notifySourceChanged(channel: string, change: { kind: "left" }): void;
    readDraft: Mock<Connection["readDraft"]>;
    deliverAccountNotice(notice: ChannelEventNotice): Promise<void>;
  },
  personal: ReturnType<typeof privateMessages>,
  settlement: "saved" | "storageUnavailable",
  response: { promise: Promise<Answer>; resolve(value: Answer): void },
) {
  const execute = vi
    .fn<Connection["submitDraftCommand"]>()
    .mockReturnValue(response.promise);
  account.accountConnection.submitDraftCommand = execute;
  const roster = (...teams: string[]) =>
    act(() =>
      account.reconcileSources({ kind: "roster", teams: new Set(teams) }),
    );
  roster("original");
  const open = () =>
    fireEvent.click(
      screen.getByRole("button", { name: /Open thread, 1 reply/ }),
    );
  await screen.findByRole("button", { name: /Open thread, 1 reply/ });
  open();
  const thread = within(
    await screen.findByRole("complementary", { name: "Thread" }),
  );
  const field = await thread.findByRole("textbox", {
    name: "Reply in thread…",
  });
  fireEvent.change(field, { target: { value: "/deploy" } });
  fireEvent.click(thread.getByRole("button", { name: "Run command" }));
  await waitFor(() => expect(execute).toHaveBeenCalledOnce());
  fireEvent.click(thread.getByRole("button", { name: "Close thread" }));
  expect(field.isConnected).toBe(false);
  if (settlement === "storageUnavailable")
    account.readDraft.mockResolvedValue({
      message: "/deploy",
      revision: "sent",
      commandPending: true,
    });
  await act(async () =>
    response.resolve({
      kind: "answered",
      attemptRevision: "sent",
      ...(settlement === "saved"
        ? { settlement, draft: { message: "", revision: "cleared" } }
        : { settlement }),
      result: {
        kind: "executed",
        response: CommandResponseFromJSON({
          response_type: "ephemeral",
          text: "Deployment receipt",
        }),
      },
    }),
  );
  expect(personal.read({ channelId: general, rootId: root.id })).toHaveLength(
    0,
  );
  await act(async () =>
    account.deliverAccountNotice({
      kind: "personalPost",
      change: "created",
      postId: "personal",
      channelId: general,
      rootId: root.id,
      userId: null,
      username: "Builder",
      at: Date.now(),
      message: "Deployment receipt",
      attachments: [
        {
          title: "Build details",
          fields: [{ title: "Build number", value: 42 }],
        },
      ],
    }),
  );
  expect(personal.read({ channelId: general })).toHaveLength(0);
  open();
  expect(
    await within(
      await screen.findByRole("complementary", { name: "Thread" }),
    ).findByText("Deployment receipt"),
  ).toBeTruthy();
  expect(screen.getAllByText("Deployment receipt")).toHaveLength(1);
  expect(screen.getByText("Build details")).toBeTruthy();
  expect(screen.getByText("42")).toBeTruthy();
  if (settlement === "storageUnavailable") {
    await screen.findByText(
      "The server responded. Your saved draft could not be updated.",
    );
    expect(
      screen.queryByText(/No response was saved before the app closed/),
    ).toBeNull();
  }
  expect(execute).toHaveBeenCalledTimes(1);
  if (settlement === "saved")
    act(() => account.notifySourceChanged(general, { kind: "left" }));
  else {
    roster("original", "another");
    expect(screen.getByText("Deployment receipt")).toBeTruthy();
    roster("another");
    roster("original", "another");
  }
  expect(
    personal
      .read({ channelId: general, rootId: root.id })
      .some((row) => row.personal),
  ).toBe(false);
}
