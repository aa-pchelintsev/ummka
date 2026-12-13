# Release a new version

1. Start a `no-macos/release/vX.Y.Z` branch from `master`. Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and `package-lock.json`. Commit both files and open a PR into `master`.
2. Merge once all required PR checks pass. The `no-macos/` prefix skips the PR's macOS job. CI on the release tag builds and checks both macOS and Android.
3. Fetch `origin/master` and push an annotated `vX.Y.Z` tag on the PR's merge commit. The tag must match the version in `package.json` on that commit. Replace `X.Y.Z` and `MERGE_SHA` with the release version and the PR's merge SHA.

   ```sh
   git fetch origin master
   git tag -a vX.Y.Z MERGE_SHA -m 'Ummka vX.Y.Z'
   git push origin refs/tags/vX.Y.Z
   ```

4. Wait for the tag's **Native host** workflow to publish the GitHub release. Check that it includes `ummka-macos-arm64.zip`, `ummka-android-arm64.apk`, the signed macOS update archive and its `.sig`, and `latest.json`. Check that the manifest has the release version, the macOS update URL and signature, and the Android version code and APK SHA-256.
5. Edit the generated GitHub release notes in English. Describe the user-visible changes and keep the link to the full changelog.

For signing setup and platform checks, see [macOS](releasing-macos.md) and [Android](releasing-android.md).

## Frontend notices

When a release adds or updates third-party frontend code or data, check its source notice against the pinned version. Include required notices in `public/licenses/` and verify the production build copies them to `dist/licenses/` for the Tauri bundle. Check the packaged app or its distributed documentation for the notice. For the Russian time zone labels, compare `vendor/timezones/LICENSE` with `dist/licenses/unicode-cldr.txt`.

## Update restarts with unsent attachments

Keep the native draft workspace open while it may hold unsent files. Cancelling an image paste hides the selection immediately. Allow an update restart only after removal succeeds and no other attachments remain, or a fresh snapshot confirms the workspace is empty.

When testing this guard, cancel an upload, fail the removal and then fail the status read. Verify that restart stays blocked until a successful read confirms an empty workspace.

## Update check analytics

Tagged builds with `UMMKA_RELEASE_UPDATES=1` use the repository variable `POSTHOG_PROJECT_TOKEN` (the public project token for PostHog US). All updater platforms use the same event, `update_check_started`. It counts a random installation UUID and records the installed app version, Tauri platform and check mode. Development and CI test runs do not need a token.

Keep **Discard client IP data** enabled in the PostHog project's privacy settings. The app disables GeoIP enrichment and person profiles for this event. Turning off app usage analytics in update settings deletes the local UUID and leaves update checks enabled.


The UUID survives in-place upgrades and account switches. Android cloud backup and device transfer exclude its native identity directory. They can restore the opt-out preference with the other settings. A restored installation generates its own UUID on its first enabled check.
