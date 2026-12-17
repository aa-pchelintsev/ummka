import { targetPlatform } from "../build-platform";
import {
  type NotificationSound,
  notificationSoundUrl,
} from "../device/notification-sounds.ts";
import { createLinuxNotificationSound } from "./linux-notification-sound.ts";

export function createNotificationSoundPreview(
  mayStart?: () => Promise<boolean>,
) {
  if (targetPlatform === "linux") {
    const player = createLinuxNotificationSound(mayStart);
    return {
      play: (name: NotificationSound) =>
        player.play(notificationSoundUrl(name)),
      stop: player.stop,
    };
  }

  let current: HTMLAudioElement | null = null;

  function stop() {
    const audio = current;
    if (!audio) return;
    current = null;
    audio.onended = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  }

  async function play(name: NotificationSound) {
    const url = notificationSoundUrl(name);
    stop();
    const audio = new Audio(url);
    current = audio;
    audio.onended = () => {
      if (current === audio) stop();
    };
    try {
      await audio.play();
    } catch (error) {
      // Replacing or stopping a pending play can reject its promise.
      if (current !== audio) return;
      stop();
      throw error;
    }
  }

  return { play, stop };
}
