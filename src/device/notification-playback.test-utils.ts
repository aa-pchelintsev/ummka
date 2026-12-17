import { vi } from "vitest";
import { targetPlatform } from "../build-platform.ts";

export function stubPlayback() {
  const urls: string[] = [];
  const play = vi.fn(async () => {});
  const pause = vi.fn(async () => {});
  if (targetPlatform === "linux") {
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      return new Response(new Uint8Array([1]));
    });
    vi.stubGlobal(
      "AudioContext",
      class {
        close = pause;
        resume = async () => {};
        decodeAudioData = async () => ({});
        createBufferSource = () => ({ start: play, connect: vi.fn() });
      },
    );
  } else {
    vi.stubGlobal(
      "Audio",
      class {
        constructor(url: string) {
          urls.push(url);
        }
        play = play;
        pause = pause;
        removeAttribute() {}
        load() {}
      },
    );
  }
  return { urls, play, pause };
}
