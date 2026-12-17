import { useLayoutEffect, useState } from "react";
import { createNotificationSoundPlayer } from "../device/notification-sound-player.ts";
import type { NotificationSound } from "../device/notification-sounds.ts";

export function useNotificationSoundPreview(
  account: object,
  onError?: () => void,
) {
  const [player] = useState(createNotificationSoundPlayer);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Changing accounts ends playback even when the form stays mounted.
  useLayoutEffect(() => player.stop, [account, player]);

  return (sound: NotificationSound | "off") => {
    if (sound === "off") player.stop();
    else void player.play(sound).catch(() => onError?.());
  };
}
