# Release a new version

1. Start a `no-desktop/release/vX.Y.Z` branch from `master`. Run `npm version X.Y.Z --no-git-tag-version` to update `package.json` and `package-lock.json`. Commit both files and open a PR into `master`.
2. Merge once all required PR checks pass. The `no-desktop/` prefix skips the native macOS and Linux jobs only for pull requests from this repository. Shared UI tests still run, including the Linux configuration. CI on the release tag builds and checks macOS, Android and Linux.
3. Fetch `origin/master` and push an annotated `vX.Y.Z` tag on the PR's merge commit. The tag must match the version in `package.json` on that commit. Replace `X.Y.Z` and `MERGE_SHA` with the release version and the PR's merge SHA.

   ```sh
   git fetch origin master
   git tag -a vX.Y.Z MERGE_SHA -m 'Ummka vX.Y.Z'
   git push origin refs/tags/vX.Y.Z
   ```

4. The tag's **Native host** workflow checks a clean Linux install and publishes the tested deb and AppImage alongside the Mac and Android builds. Wait for the workflow to publish the GitHub release. Check that it includes `ummka-macos-arm64.zip`, `ummka-android-arm64.apk`, `ummka-linux-amd64.deb`, `ummka-linux-amd64.AppImage`, its `.sig` and `.zsync` files, the signed macOS update archive and its `.sig`, and `latest.json`. Check that the manifest has the release version, the macOS archive, Linux deb and AppImage URLs and signatures, and the Android version code and APK SHA-256.
5. Download the released deb and the Linux artifact from the same tag run. Confirm the package matches the tested artifact and verify its GitHub attestation. Replace `RUN_ID` and `MERGE_SHA` with that run and the tagged commit. Run in an empty directory inside the checkout.

   ```sh
   gh run download RUN_ID -n ummka-linux-candidate-amd64
   gh release download vX.Y.Z -p ummka-linux-amd64.deb
   cmp ummka-linux-candidate-amd64.deb ummka-linux-amd64.deb
   gh attestation verify ummka-linux-amd64.deb --repo muxx/ummka \
     --signer-workflow muxx/ummka/.github/workflows/ci.yml --source-ref refs/tags/vX.Y.Z \
     --source-digest MERGE_SHA --deny-self-hosted-runners
   ```

   Download the `ummka-linux-appimage` artifact and repeat the comparison and attestation check with `ummka-linux-amd64.AppImage`. Confirm that `platforms["linux-x86_64-appimage"]` points to the tagged AppImage and matches its version-bound signature. Check that the embedded update information names `ummka-linux-amd64.AppImage.zsync`. The sidecar must describe the exact published bytes.

   Linux users [install and update](linux.md) from the deb. Compare the signature in `platforms["linux-x86_64"]` with the tested deb’s `.sig` from the same run.
6. Edit the generated GitHub release notes in English. Describe the user-visible changes and keep the link to the full changelog.

For signing setup and platform checks, see [macOS](releasing-macos.md) and [Android](releasing-android.md).

### APT publication

When APT publication is enabled, a failed `linux-apt` check on a new tag blocks the GitHub release for all platforms. After the release, Pages publishes the APT index separately. Every publication requires a passing test for each DEB, matched by version, SHA-256 and the latest CI attempt.

1. In **Native host** for the exact tag and commit, open `publish-apt`. Save links to the successful signing step and Pages deployment. Follow [RFC 1169 for the first publication](https://github.com/muxx/ummka-docs/blob/d291517df34188e369f4f0ced08a19b429228a38/rfc/1169-p1-linux-apt-repository.md#первая-официальная-публикация).
2. If either step failed, was cancelled or skipped, or lacks evidence, keep the release and tag. Check the live site first. If needed, [retest the published DEB and run the full Linux APT workflow from protected `master`](https://github.com/muxx/ummka-docs/blob/d291517df34188e369f4f0ced08a19b429228a38/rfc/1169-p1-linux-apt-repository.md#как-восстановить-публикацию). Verify the live signature, `Valid-Until`, DEB digest and client index.
3. A scheduled or manual refresh can restore the site. Keep `UMMKA_DEB_APT_UPDATES` off until a successful tag run provides both links and the remaining activation checks in RFC 1169 pass.

## Frontend notices

When a release adds or updates third-party frontend code or data, check its source notice against the pinned version. Include required notices in `public/licenses/` and verify the production build copies them to `dist/licenses/` for the Tauri bundle. Check the packaged app or its distributed documentation for the notice. For the Russian time zone labels, compare `vendor/timezones/LICENSE` with `dist/licenses/unicode-cldr.txt`.

## Testing changes to Linux installation and storage

In the PR that changes the package, profile location or storage format, test an upgrade on the Linux runner setup with Docker. Use the previous stable deb and a higher-version candidate from the change. Run `sh scripts/check-minimal-linux-preview.sh --upgrade-from OLD.deb NEW.deb` and report both versions and the result in that PR. The check verifies the installed files and opens the same signed-in profile, cached message and unsent draft offline before and after the upgrade. Tag builds do not need an earlier release.

## Update restarts with unsent attachments

Keep the native draft workspace open while it may hold unsent files. Cancelling an image paste hides the selection immediately. Allow an update restart only after removal succeeds and no other attachments remain, or a fresh snapshot confirms the workspace is empty.

When testing this guard, cancel an upload, fail the removal and then fail the status read. Verify that restart stays blocked until a successful read confirms an empty workspace.

## Update check analytics

Tagged builds with `UMMKA_RELEASE_UPDATES=1` use the repository variable `POSTHOG_PROJECT_TOKEN` (the public project token for PostHog US). All updater platforms use the same event, `update_check_started`. It counts a random installation UUID and records the installed app version, Tauri platform and check mode. Development and CI test runs do not need a token.

Keep **Discard client IP data** enabled in the PostHog project's privacy settings. The app disables GeoIP enrichment and person profiles for this event. Turning off app usage analytics in update settings deletes the local UUID and leaves update checks enabled.


The UUID survives in-place upgrades and account switches. Android cloud backup and device transfer exclude its native identity directory. They can restore the opt-out preference with the other settings. A restored installation generates its own UUID on its first enabled check.
