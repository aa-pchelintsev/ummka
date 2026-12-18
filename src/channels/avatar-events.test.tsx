import { invoke } from "@tauri-apps/api/core";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ResponseError, UsersApi } from "../../vendor/mattermost/index.js";
import type { ChannelEventNotice } from "../mattermost/account-channel-events.ts";
import {
  type ChannelProfile,
  channelProfile,
} from "../mattermost/channel-profiles.ts";
import { openAccountRestConnection } from "../mattermost/native-rest.ts";
import { CustomStatusName } from "./CustomUserStatus.tsx";
import { ProfileAvatar, ProfileAvatars } from "./ProfileAvatar.tsx";
import { ProfileCardSettings } from "./profile-card-settings.ts";
import { useAccountPostObserver } from "./use-account-post-observer.ts";
import type { WorkspaceConnection } from "./use-workspace-read.ts";
import { authorsFor } from "./warm-author-profiles.ts";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.mocked(invoke).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fixture(user: string) {
  const account = await openAccountRestConnection("https://chat.test", user);
  const observeChannelEvents = vi
    .spyOn(account, "observeChannelEvents")
    .mockResolvedValue();
  const prepareProfileImage = vi
    .spyOn(account, "prepareProfileImage")
    .mockImplementation(() => new Promise(() => {}));
  return {
    account,
    observeChannelEvents,
    prepareProfileImage,
    refreshSavedProfiles: vi.spyOn(account, "refreshSavedProfiles"),
  };
}

const sessionIssue = vi.fn();
const own = channelProfile({ id: "o".repeat(26), username: "own" });
const peer = channelProfile({ id: "p".repeat(26), username: "peer" });
const offscreen = channelProfile({ id: "f".repeat(26), username: "offscreen" });
const picture = (
  userId: string,
  lastPictureUpdate: number,
): ChannelEventNotice => ({
  kind: "profileChanged",
  userId,
  lastPictureUpdate,
});

function Scene({ account }: { account: WorkspaceConnection }) {
  useAccountPostObserver(account, sessionIssue);
  return (
    <ProfileAvatars account={account} online>
      <ProfileAvatar profile={own}>Own</ProfileAvatar>
      <ProfileAvatar profile={peer}>Channel</ProfileAvatar>
      <ProfileAvatar profile={peer}>Thread</ProfileAvatar>
      <ProfileAvatar profile={offscreen}>Offscreen</ProfileAvatar>
      <ProfileCardSettings value={{ statusProfiles: authorsFor(account) }}>
        <CustomStatusName language="en" person={offscreen}>
          Offscreen author
        </CustomStatusName>
        <CustomStatusName language="en" person={peer}>
          Peer author
        </CustomStatusName>
      </ProfileCardSettings>
    </ProfileAvatars>
  );
}

test("signed profile reconciliation reads an offscreen status with the visible avatars", async () => {
  let resource = 0;
  let peerGrant = "0";
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    switch (command) {
      case "open_rest_connection":
      case "begin_channel_profile_load":
        return ++resource;
      case "read_saved_profiles":
        expect(args).toMatchObject({
          query: {
            ids: expect.arrayContaining([own.id, peer.id]),
            usernames: [],
          },
        });
        return { profiles: {}, usernames: {}, visibility: {} };
      case "store_channel_profiles": {
        const { load, profiles } = args as {
          load: number;
          profiles: ChannelProfile[];
        };
        const publication = String(load);
        if (profiles.some(({ id }) => id === peer.id)) peerGrant = publication;
        if (!profiles.length)
          return {
            observation: publication,
            profiles: [],
            visibility: {
              [peer.id]: {
                grantedThrough: peerGrant,
                deniedThrough: publication,
              },
            },
          };
        return {
          observation: publication,
          profiles: profiles.map((profile) => ({
            ...profile,
            nameObservation: publication,
          })),
          visibility: Object.fromEntries(
            profiles.map(({ id }) => [
              id,
              { grantedThrough: publication, deniedThrough: "0" },
            ]),
          ),
        };
      }
      case "close_rest_connection":
        return;
      default:
        throw Error(`Unexpected command ${command}`);
    }
  });
  let notify!: (
    entries: { target: Element; isIntersecting: boolean }[],
  ) => void;
  const watched = new Set<Element>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: typeof notify) {
        notify = callback;
      }
      observe(target: Element) {
        watched.add(target);
      }
      unobserve(target: Element) {
        watched.delete(target);
      }
    },
  );
  const expose = () =>
    act(() =>
      notify(
        [...watched].map((target) => ({
          target,
          isIntersecting: target.textContent !== "Offscreen",
        })),
      ),
    );
  const [first, second] = await Promise.all([
    fixture(own.id),
    fixture("s".repeat(26)),
  ]);
  const { rerender, container } = render(<Scene account={first.account} />);
  expose();

  const signal = new AbortController().signal;
  const [deliver] = first.observeChannelEvents.mock.calls[0];
  const send = (notice: ChannelEventNotice) =>
    act(async () => {
      await deliver(notice, signal);
    });
  await send(picture(peer.id, 11));
  await send(picture(peer.id, 11));
  await send(picture(own.id, 12));
  await send(picture(offscreen.id, 13));
  await send(picture("x".repeat(26), 14));
  await send({
    kind: "profileChanged",
    userId: offscreen.id,
    updateAt: 10,
    customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
  });
  expect(
    container
      .querySelector(".custom-user-status-mark")
      ?.getAttribute("data-tooltip"),
  ).toBe("On duty");
  expect(first.refreshSavedProfiles).not.toHaveBeenCalled();
  expect(authorsFor(first.account).knows(peer.id)).toBe(false);
  expect(first.prepareProfileImage.mock.calls.map(([key]) => key)).toEqual([
    { id: peer.id, lastPictureUpdate: 11 },
    { id: own.id, lastPictureUpdate: 12 },
  ]);

  const visibleProfiles = [
    { id: own.id, username: own.username, lastPictureUpdate: 12, updateAt: 12 },
    {
      id: peer.id,
      username: peer.username,
      lastPictureUpdate: -15,
      updateAt: 15,
    },
  ];
  const signedProfiles = vi
    .spyOn(UsersApi.prototype, "getUsersByIdsRaw")
    .mockResolvedValueOnce({
      raw: new Response(),
      value: async () => [
        ...visibleProfiles,
        {
          id: offscreen.id,
          username: offscreen.username,
          updateAt: 16,
          props: { customStatus: "" },
        },
      ],
    });
  await send({ kind: "reconcile" });
  expect(first.refreshSavedProfiles).toHaveBeenCalledExactlyOnceWith(
    {
      ids: expect.arrayContaining([own.id, peer.id, offscreen.id]),
      usernames: [],
    },
    expect.any(AbortSignal),
  );
  expect(first.refreshSavedProfiles.mock.calls[0][0].ids).toHaveLength(3);
  expect(signedProfiles).toHaveBeenCalledOnce();
  expect(first.prepareProfileImage).toHaveBeenCalledTimes(2);
  expect(first.prepareProfileImage.mock.calls[0][1]?.aborted).toBe(true);
  expect(container.querySelector(".custom-user-status-mark")).toBeNull();

  await send({
    kind: "profileChanged",
    userId: offscreen.id,
    updateAt: 17,
    customStatus: JSON.stringify({ emoji: "eye", text: "On duty" }),
  });
  await send({
    kind: "profileChanged",
    userId: peer.id,
    updateAt: 17,
    customStatus: JSON.stringify({ emoji: "house", text: "Away" }),
  });
  signedProfiles.mockResolvedValue({
    raw: new Response(),
    value: async () => visibleProfiles.filter(({ id }) => id !== peer.id),
  });
  const exactProfile = vi
    .spyOn(UsersApi.prototype, "getUserRaw")
    .mockImplementation(async ({ userId }) => {
      const status = userId === offscreen.id ? 503 : 403;
      throw new ResponseError(new Response(null, { status }));
    });
  await send({ kind: "reconcile" });
  expect(
    new Set(exactProfile.mock.calls.map(([request]) => request.userId)),
  ).toEqual(new Set([offscreen.id, peer.id]));
  expect(authorsFor(first.account).refused(peer.id)).toBe(true);
  expect(
    [...container.querySelectorAll(".custom-user-status-mark")].map((mark) =>
      mark.getAttribute("data-tooltip"),
    ),
  ).toEqual(["On duty"]);

  rerender(<Scene account={second.account} />);
  expose();
  await expect(deliver(picture(peer.id, 16), signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(second.prepareProfileImage).not.toHaveBeenCalled();
  expect(first.prepareProfileImage).toHaveBeenCalledTimes(2);
  await act(async () => {
    await Promise.all([first.account.close(), second.account.close()]);
  });
});
