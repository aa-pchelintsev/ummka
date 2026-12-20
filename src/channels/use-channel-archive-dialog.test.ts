import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { projectTeamSidebar } from "../mattermost/team-sidebar.ts";
import { useChannelArchiveDialog } from "./use-channel-archive-dialog.ts";

function options(deleteAt = 0): Parameters<typeof useChannelArchiveDialog>[0] {
  const id = "c".repeat(26);
  const { channels } = projectTeamSidebar({
    teamId: "t".repeat(26),
    categories: [],
    channels: [
      {
        channel: {
          id,
          type: "P",
          deleteAt,
          name: "design",
          displayName: "Design",
        },
        membership: { channelId: id },
      },
    ],
  });
  return {
    scope: "account-team",
    selection: id,
    requestId: 1,
    visible: true,
    channel: channels[0],
    members: channels,
    permission: () => "allowed",
    archivePolicy: true,
  };
}

test.each([
  { scope: "other-team" },
  { selection: "other" },
  { requestId: 2 },
  { visible: false },
])("archive dialog cannot return after its owner changes to %j", (change) => {
  const initialProps = options();
  const { result, rerender } = renderHook(useChannelArchiveDialog, {
    initialProps,
  });
  act(() => result.current.open(document.createElement("button")));
  expect(result.current.dialog?.action).toBe("archive");
  rerender({ ...initialProps, ...change });
  expect(result.current.dialog).toBeNull();
  rerender(initialProps);
  expect(result.current.dialog).toBeNull();
});

test("archive dialog checks fresh access using the original archive state", () => {
  const initialProps = options();
  const { result, rerender } = renderHook(useChannelArchiveDialog, {
    initialProps,
  });
  act(() => result.current.open(document.createElement("button")));
  const archived = options(42);
  rerender(archived);
  expect(result.current.action).toBe("restore");
  expect(result.current.dialog?.action).toBe("archive");
  expect(result.current.allowed).toBe(true);
  rerender({ ...archived, permission: () => "denied" });
  expect(result.current.allowed).toBe(false);
  rerender({ ...archived, members: undefined });
  expect(result.current.allowed).toBe(false);
  rerender({ ...archived, archivePolicy: false });
  expect(result.current.action).toBeNull();
});

test("an archive confirmation keeps checking the original channel kind", () => {
  const initialProps = options();
  const { result, rerender } = renderHook(useChannelArchiveDialog, {
    initialProps,
  });
  act(() => result.current.open(document.createElement("button")));
  if (!initialProps.channel) throw Error("Missing test channel");
  const changed = { ...initialProps.channel, kind: "O" as const };
  const members = [changed];
  rerender({ ...initialProps, members });
  expect(result.current.action).toBeNull();
  expect(result.current.allowed).toBe(false);
  rerender({ ...initialProps, members, channel: changed });
  expect(result.current.action).toBe("archive");
  expect(result.current.allowed).toBe(false);
});
