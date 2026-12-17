import { createNotificationSoundPreview } from "../channels/notification-sound-preview.ts";
import { notificationSounds } from "../device/notification-sounds.ts";

/** All accounts in one desktop client share Mattermost Desktop's three-second sound interval. */
export function desktopNotificationAudio(mayStart?: () => Promise<boolean>) {
  const player = createNotificationSoundPreview(mayStart);
  let nextSoundAt = -Infinity;
  let pendingSystemSound: Promise<void> | undefined;

  const melodyFor = (sound: string | undefined) =>
    notificationSounds.find((name) => name.toLowerCase() === sound);

  function play(sound: string | undefined) {
    const melody = melodyFor(sound);
    if (!melody || performance.now() < nextSoundAt) return;
    if (pendingSystemSound) return pendingSystemSound;
    nextSoundAt = performance.now() + 3000;
    void player
      .play(melody)
      .catch(() => console.warn("Could not play the notification sound"));
  }

  async function submit(
    systemSound: string | undefined,
    post: (sound?: string) => Promise<boolean>,
  ) {
    if (!melodyFor(systemSound) || performance.now() < nextSoundAt)
      return post();
    if (pendingSystemSound) return { waitForSound: pendingSystemSound };

    const result = post(systemSound);
    pendingSystemSound = result.then(
      (accepted) => {
        if (accepted) nextSoundAt = performance.now() + 3000;
        pendingSystemSound = undefined;
      },
      () => {
        pendingSystemSound = undefined;
      },
    );
    return result;
  }

  return { play, submit };
}
