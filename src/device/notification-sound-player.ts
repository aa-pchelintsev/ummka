import { targetPlatform } from "../build-platform";
import { createLinuxNotificationSound } from "./linux-notification-sound.ts";
import {
  type NotificationSound,
  notificationSoundUrl,
} from "./notification-sounds.ts";

export function createNotificationSoundPlayer(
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
