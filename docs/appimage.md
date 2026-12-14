# RFC — Linux AppImage updates

[Interactive flow](appimage-prototype.html) for the agreed automatic update path.
Startup and daily checks use the same flow as Settings → Application → Check now.
Reuse the existing progress, retry and installed cards. A background check
leaves the workspace usable. Only Restart enters the draft guard.

Mattermost Desktop v6.2.6 builds AppImages in
[electron-builder.ts](https://github.com/mattermost/desktop/blob/v6.2.6/electron-builder.ts).
Its [notifier](https://github.com/mattermost/desktop/blob/v6.2.6/src/main/updateNotifier.ts)
offers external Linux release links. Its [tests](https://github.com/mattermost/desktop/blob/v6.2.6/src/main/updateNotifier.test.ts)
cover scheduling, update notification and no-update results.
Ummka instead replaces the signed image at the user's chosen path, preserving
the launcher entry and deferring restart until the user is ready.
