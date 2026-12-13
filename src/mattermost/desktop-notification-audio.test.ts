import { afterEach, expect, test, vi } from "vitest";
import { stubPlayback } from "../channels/notification-playback.test-utils.ts";
import { desktopNotificationAudio } from "./desktop-notification-audio.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("plays one selected MP3 across accounts every three seconds", async () => {
  const { play, urls } = stubPlayback();
  const now = vi.spyOn(performance, "now").mockReturnValue(0);
  const audio = desktopNotificationAudio();
  audio.play("bing");
  await vi.waitFor(() => expect(play).toHaveBeenCalledOnce());
  now.mockReturnValue(2999);
  audio.play("hello");
  now.mockReturnValue(3000);
  audio.play("crackle");
  expect(urls).toEqual([
    "/sounds/notifications/bing.mp3",
    "/sounds/notifications/crackle.mp3",
  ]);
  await vi.waitFor(() => expect(play).toHaveBeenCalledTimes(2));
});

test("system sound shares the interval and a rejected submission releases it", async () => {
  const audio = desktopNotificationAudio();
  const post = vi.fn(async (_sound?: string) => true);
  await audio.submit(undefined, post);
  await audio.submit("starling", post);
  post.mockResolvedValueOnce(false);
  expect(await audio.submit("bing", post)).toBe(false);
  expect(await audio.submit("ripple", post)).toBe(true);
  await audio.submit("hello", post);
  const { urls } = stubPlayback();
  audio.play("hello");
  expect(urls).toEqual([]);
  expect(post.mock.calls.map(([sound]) => sound)).toEqual([
    undefined,
    undefined,
    "bing",
    "ripple",
    undefined,
  ]);
});
