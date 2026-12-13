# Release a new version

1. Start a `no-desktop/release/vX.Y.Z` branch from `master`. Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and `package-lock.json`. Commit both files and open a PR into `master`.
2. Merge once all required PR checks pass. The `no-desktop/` prefix skips the native macOS and Linux jobs only for pull requests from this repository. Shared UI tests still run, including the Linux configuration. CI on the release tag builds and checks macOS, Android and Linux.
3. Fetch `origin/master` and push an annotated `vX.Y.Z` tag on the PR's merge commit. The tag must match the version in `package.json` on that commit. Replace `X.Y.Z` and `MERGE_SHA` with the release version and the PR's merge SHA.

   ```sh
   git fetch origin master
   git tag -a vX.Y.Z MERGE_SHA -m 'Ummka vX.Y.Z'
   git push origin refs/tags/vX.Y.Z
   ```

4. Wait for the tag's **Native host** workflow to publish the GitHub release. Check that it includes `ummka-macos-arm64.zip`, `ummka-android-arm64.apk`, `ummka-linux-amd64.deb`, the signed macOS update archive and its `.sig`, and `latest.json`. Check that the manifest has the release version, the macOS update URL and signature, and the Android version code and APK SHA-256.
5. Download the released deb and the Linux artifact from the same tag run. Confirm the package matches the tested artifact and verify its GitHub attestation. Replace `RUN_ID` and `MERGE_SHA` with that run and the tagged commit. Run in an empty directory inside the checkout.

   ```sh
   gh run download RUN_ID -n ummka-linux-candidate-amd64
   gh release download vX.Y.Z -p ummka-linux-amd64.deb
   cmp ummka-linux-candidate-amd64.deb ummka-linux-amd64.deb
   gh attestation verify ummka-linux-amd64.deb --repo muxx/ummka \
     --signer-workflow muxx/ummka/.github/workflows/ci.yml --source-ref refs/tags/vX.Y.Z \
     --source-digest MERGE_SHA --deny-self-hosted-runners
   ```

   Check both a clean install and a populated in-place upgrade in disposable Linux sessions. For the first Linux release, start from the [0.1.39 stable-profile candidate](https://github.com/muxx/ummka/actions/runs/49080832206/job/150975242942) with identifier `muxx.ummka`. For later releases, use the previous published deb. Follow the [Linux installation and upgrade steps](linux.md).

   - Sign in to a test server on the older version. Open a channel with a known message, type a distinct unsent draft and quit. Disconnect from the server and reopen to confirm that the account, message and draft are present offline.
   - Quit and install the new deb over the old one without removing the package or profile. Confirm `dpkg-query -W ummka` reports the tagged version and `dpkg --verify ummka` reports no differences. Reopen offline as the same user. Check the same account, cached message and unsent draft, then reconnect.

   The release publishes the installed and tested package without rebuilding it. Linux updates use a new deb. The update manifest serves macOS and Android.
6. Edit the generated GitHub release notes in English. Describe the user-visible changes and keep the link to the full changelog.

For signing setup and platform checks, see [macOS](releasing-macos.md) and [Android](releasing-android.md).

## Update restarts with unsent attachments

Keep the native draft workspace open while it may hold unsent files. Cancelling an image paste hides the selection immediately. Allow an update restart only after removal succeeds and no other attachments remain, or a fresh snapshot confirms the workspace is empty.

When testing this guard, cancel an upload, fail the removal and then fail the status read. Verify that restart stays blocked until a successful read confirms an empty workspace.

## Update check analytics

Tagged builds with `UMMKA_RELEASE_UPDATES=1` use the repository variable `POSTHOG_PROJECT_TOKEN` (the public project token for PostHog US). All updater platforms use the same event, `update_check_started`. It counts a random installation UUID and records the installed app version, Tauri platform and check mode. Development and CI test runs do not need a token.

Keep **Discard client IP data** enabled in the PostHog project's privacy settings. The app disables GeoIP enrichment and person profiles for this event. Turning off app usage analytics in update settings deletes the local UUID and leaves update checks enabled.


The UUID survives in-place upgrades and account switches. Android cloud backup and device transfer exclude its native identity directory. They can restore the opt-out preference with the other settings. A restored installation generates its own UUID on its first enabled check.
