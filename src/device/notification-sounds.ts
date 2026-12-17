export const notificationSounds = [
  "Bing",
  "Crackle",
  "Down",
  "Hello",
  "Ripple",
  "Upstairs",
] as const;
export type NotificationSound = (typeof notificationSounds)[number];

export function notificationSoundUrl(name: NotificationSound) {
  if (!notificationSounds.includes(name))
    throw new TypeError("Unknown notification sound.");
  return `/sounds/notifications/${name.toLowerCase()}.mp3`;
}
