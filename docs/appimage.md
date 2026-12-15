# RFC — Linux AppImage updates

[Interactive flow](appimage-prototype.html) for the agreed automatic update path.
Startup and daily checks use the same flow as Settings → Application → Check now.
Reuse the existing progress, retry and installed cards. A background check
leaves the workspace usable. Only Restart enters the draft guard.

In the [interactive flow](appimage-prototype.html), choose **Check now** and
**Close Settings during update**. When replacement finishes, show Restart
in the workspace. Reopening Application shows the same result inline.
Restart checks workspace drafts from either location.

## F-0004 — First launch and sign-in

In the [entry flow](appimage-prototype.html#entry), activate **Finish background
update in 2 seconds** with Enter at any step. Focus returns to the current
step. Type in the server field or tab to another control. When the notice
appears, check that focus and the text cursor stay where you left them.

Before a workspace opens, show the installed version and
Restart above the server or sign-in form. Keep focus in the form. Restart
can proceed immediately because there is no workspace draft to save.
Signing in carries the same prompt into the workspace update card. Dismissing
it keeps it hidden across the transition. In the workspace, Restart saves
drafts first and waits for pending attachments to be sent or removed.

Select **Fail the next restart** to simulate a rejected restart after
installation. Show **Couldn’t restart Ummka** and unlock the form.
**Retry restart** runs the draft guard again in a workspace and requests
the same installed version without downloading or installing it again.

Mattermost Desktop v6.2.6 builds AppImages in
[electron-builder.ts](https://github.com/mattermost/desktop/blob/v6.2.6/electron-builder.ts).
Its [notifier](https://github.com/mattermost/desktop/blob/v6.2.6/src/main/updateNotifier.ts)
offers external Linux release links. Its [tests](https://github.com/mattermost/desktop/blob/v6.2.6/src/main/updateNotifier.test.ts)
cover scheduling, update notification and no-update results.
Ummka instead replaces the signed image at the user's chosen path, preserving
the launcher entry and deferring restart until the user is ready.
