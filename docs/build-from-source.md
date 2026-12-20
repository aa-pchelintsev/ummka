# Build from source

Use Node.js 26.13.1 with its bundled npm 11.20.0, and install Rust through rustup. The repository selects Rust 1.95.0, rustfmt and Clippy. Install the locked JavaScript dependencies from the root of the checkout.

```sh
npm ci
```

Run `make check-js` for Biome, Knip, and the platform-independent UI and REST tests. GitHub Actions runs this target on Ubuntu in parallel with the native jobs.

The Linux reader check uses GCC 13.3.0 (Ubuntu 24.04 package `gcc-13`) and downloads the pinned GitHub CLI verifier and PDFium archive into `.check-tools/pdfium`. After the first run, `sh scripts/check-linux-pdf-source.sh` verifies the same archives, analyzes the Linux worker and its sandbox policy with GCC’s `-fanalyzer -Werror`, and opens the fixtures offline. Packaging uses the same verified archive. The deb installs the reader, PDFium and its license notices under `/usr/lib/Ummka/pdf`. The reader receives a read-only document and a private socket. It installs its seccomp policy before PDFium reads the first byte. With the test desktop disconnected from both networks, CI checks the installed reader against the same Unicode, rotated, scanned and text-limit pages used on Android. For both page rotations, it compares four rendered regions with the full page at 300% zoom. It also checks password-protected files, incomplete pixel transfers, and closing or signing out during an active read.

The Linux attachment image reader decodes PNG with libpng and JPEG with libjpeg, then uses LittleCMS for embedded color profiles. For original JPEGs it reads orientation with libexif. For original WebP files, Android and Linux share the first-frame renderer. Linux links system libwebp and libwebpdemux and converts embedded profiles with LittleCMS. Server thumbnails and previews retain their delivered orientation. It runs once per image under the PDF reader’s syscall filter. The Debian package records the codec library dependencies from the compiled executable. CI checks the installed reader offline with the shared attachment fixtures.

The Linux image reader builds libheif 1.23.7 from the pinned release archive with its built-in FFmpeg decoder. The DEB includes the replaceable shared library, upstream license, corresponding source and the color metadata patch in `/usr/lib/Ummka/image`. The distribution supplies libavcodec, libavutil and libjpeg. The reader decodes local HEIC originals on the existing image queue. The release manifest supplies the version for the build and the NVD check in `make check-linux`.

The amd64 release uses one DEB. Ubuntu 24.04 builds the application and the readers for FFmpeg 6 and libjpeg 8. Docker builds the FFmpeg 8 reader on Ubuntu 26.04 and the FFmpeg 7 and libjpeg 62 readers on Debian 13 from the same sources. The launchers select compatible readers at runtime. Development packages use the build host’s ABI.

The Linux DEB job shares downloaded Ubuntu packages across its clean containers. Each container fetches signed indexes before adding the local package mirror. Only master seeds the weekly Actions cache. To try it locally, create a dedicated directory writable by Docker and traversable by the container’s `_apt` user.

```sh
UMMKA_APT_CACHE=$(mktemp -d)
chmod 0755 "$UMMKA_APT_CACHE"
export UMMKA_APT_CACHE
```

Repeat the package check. Look for a `Get:` from `file:/ummka-apt` without a subsequent `Ign:` or HTTP download for the same package and version. Unset the variable to skip the mirror. If Ubuntu reports a hash mismatch on a cached archive, discard that cache and repeat the check with the current indexes.

Run `sh scripts/check-ubuntu-mirror-recovery.sh` to test same-size corruption and recovery on Ubuntu 24.04 and 26.04. It uses disposable mirrors and does not change your cache.

**Linux host.** On Ubuntu 24.04, install the native libraries and run the Linux build and tests.

```sh
sudo apt-get install jq patch gcc-13 g++ cmake ninja-build libavcodec-dev libavutil-dev dpkg-dev libseccomp-dev libpng-dev libjpeg-dev libexif-dev liblcms2-dev libwebp-dev libgif-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev xvfb xauth weston openbox marco mate-settings-daemon-common x11-utils xdotool dbus-x11 dunst mpg123 gjs gir1.2-atspi-2.0 at-spi2-core gnome-keyring
make check-linux
```

The packaged Linux window loads the bundled interface and plays video through a temporary HTTP listener on 127.0.0.1. Playback works with a manual desktop proxy and an empty bypass list. Mattermost requests use the native Rust transport. External links open in the system browser.

Saving a file uses a GTK dialog on Linux, including on KDE. CI exercises the dialog on isolated X11 and Wayland displays. Session restoration uses the desktop Secret Service. CI checks it against a disposable keyring on a private D-Bus. A separate XDG data profile has separate sessions and cached originals.

GTK 3 can reuse one Wayland drag context for successive gestures on the same seat. To check attachment selection, drag file A over the editor until the outline appears, move outside the editor and release over the source window. Drag file B into the same editor. Wait for B to appear in the attachment list and verify the list contains only B. Repeat in an open thread.

**Linux AppImage.** On x86-64, run `make package-linux-appimage` with Docker or `make package-linux-appimage CONTAINER_ENGINE=podman`. The Ubuntu 24.04 container exports an executable preview and zsync file into `artifacts/`. The preview uses its own `io.github.muxx.ummka.appimage` profile, omits URL associations and disables in-app release checks. Keep it separate from installed releases.

On x86-64 Linux, run `make check-appimage-container` with Docker or add `CONTAINER_ENGINE=podman`. CI runs the same check. Hadolint and Trivy check the Dockerfile. Trivy scans the Ubuntu toolchain stage, including its apt packages, before the application build. High and critical configuration findings and high and critical vulnerabilities with an available Ubuntu fix fail the check. The full report in `artifacts/trivy-appimage.json` includes unfixed advisories.

CI runs `sh scripts/package-linux-appimage.sh --candidate` on a disposable Ubuntu 24.04 runner with the production profile and links. Only tagged release builds enable in-app updates and embed the production update source for AppImage helpers. Preview and branch builds still generate a zsync file for local reconstruction tests. The build verifies the AppRun, linuxdeploy and embedded AppImage runtime downloads against pinned checksums.

When upgrading [type2-runtime](https://github.com/AppImage/type2-runtime), update the commit and SHA-256 next to `LDAI_RUNTIME_FILE` in `scripts/package-linux-appimage.sh`. Check the new runtime’s section offsets with `readelf -SW runtime-x86_64` and adjust the two `cmp` ranges if the layout changed. Run `make package-linux-appimage` to verify that the executable prefix matches the staged runtime before the build runs the image. Only the digest and update metadata sections are excluded from the comparison. Recheck the extracted directory naming convention used for restart with `sh scripts/check-appimage-upgrade.sh OLD.AppImage NEW.AppImage` on Linux with squashfs-tools, Xvfb, xdotool and a session bus. Repeat with a third argument of `fuse` on a host with FUSE 3 and access to `/dev/fuse` to verify that restart releases the old mount.

**Linux preview package.** On Debian or Ubuntu, run `make package-linux-preview` after installing the Linux build dependencies above. The Linux targets use the Rust host triple for both Cargo and Tauri. The package under `artifacts/` contains the checked development binary, embedded web assets and a desktop launcher. For a disposable desktop or CI, `make package-linux-preview-with-links` also registers `ummka://` in the packaged launcher. The ordinary developer package leaves system URL handlers alone.

For the release candidate, run `make package-linux-candidate`. On Ubuntu 24.04 amd64, your user must have access to a running Docker daemon. Docker needs `ubuntu:26.04` and `debian:13-slim` with access to their package archives. Run `sh scripts/check-linux-codecs.sh artifacts/ummka-linux-candidate-amd64.deb` to install that same package in disposable Ubuntu 24.04, Ubuntu 26.04 and Debian 13 containers. The checks open rotated JPEG and HEIC photos and repeat the test with libraries left over from another release.

The candidate uses the stable profile `muxx.ummka`. On the first launch after a development preview, sign in once. The preview account, history and drafts stay in the separate `io.github.muxx.ummka.dev` profile. CI builds the executable with Cargo’s release profile, checks that the package contains that executable and installs it with links on Ubuntu 24.04 amd64 and opens it through the launcher before uploading the artifact for seven days. Password sign-in requires a running, unlocked desktop Secret Service. The preview recommends GNOME Keyring. If your desktop already provides Secret Service, use its existing wallet. On a minimal Debian or Ubuntu installation without a provider, install `gnome-keyring` and unlock the login keyring in your desktop session. The .deb depends on the system CA certificates for HTTPS and the GTK SVG loader for its artwork.

To check HEIC support in the installed candidate, run `sh scripts/check-minimal-linux-preview.sh --heic artifacts/ummka-linux-candidate-amd64.deb`. This uses Docker Compose to start a private Mattermost server and a disposable Ubuntu 26.04 desktop. The check pauses uploads and verifies the orientation of the local thumbnail and the open photo.

Linux CI checks the GTK fields and their keyboard and pointer states against an in-memory test store. It separately installs the .deb without recommended packages on clean Ubuntu with a desktop keyring, signs in to the Mattermost fixture and restarts the application. The same channel must reopen without entering credentials. The password form supports a second factor when the server requests one. On Mattermost 10.10.3 and 12.1.0 with GitLab enabled, the Linux GitLab button opens a separate window. The preview labels other browser providers as unavailable.

Check the GitLab flow against a test installation with the [return address enabled](server-setup.md#allow-the-return-to-ummka). Compare the user's active Mattermost sessions before and after each cancellation.

1. Cancel at the authenticator prompt. The session count should stay the same.
2. Retry, complete GitLab sign-in and wait for the return link. Close the window before selecting it. Ummka should return to the method picker without saving an account. Mattermost has already created one mobile session. It stays active until revoked or expired under the server's session policy.
3. Retry and select the link on the Mattermost page. Open a message, disconnect the network and reopen the same message after restarting Ummka.

**Linux notification checks.** Sign in to two test servers with the same Mattermost site name. Minimize Ummka and have another user mention both recipients in a test channel. On GNOME and Plasma, check that each banner shows its server address. Click one and verify the account, channel and post that opens. In the account's notification settings, choose a melody. After the three-second sound interval, send another mention and compare it with the settings preview. Repeat with the desktop's Do Not Disturb enabled and check for silence. The Linux audio test also changes the policy during track decoding and checks both playback and silence at the moment the audio source would start.

On GNOME Flashback, disable Show Banners while Ummka is minimized. A subsequent mention should produce neither a popup nor sound. Re-enable the setting without focusing Ummka. The next eligible mention should appear. Linux CI also uses a private D-Bus service that accepts new cards while withholding replies to withdrawal requests, to check that startup recovers within one time budget.

Only the availability check may activate the desktop notification service. Discovery and policy requests have a one-second deadline. Delivery looks up the current owner without activating a replacement, so a service transition leaves the worker available to withdraw the previous owner's cards. The [private-bus checks](../scripts/check-linux-notifications.sh) exercise this with a service that releases its name immediately after posting.

Sign out and sign back in to the same account while the service is refusing withdrawals. Once it responds, the old cards should disappear before that account delivers new ones. Other recipients should continue to receive notifications throughout. While a single channel’s read withdrawal keeps timing out, send a mention in another channel of the same account. That mention should appear before the service recovers. Repeat after deleting a post. The retry keeps the original selection and excludes deliveries made since the first attempt, including reminders for the same post that reuse its system notification ID. The private-bus suite exercises that replacement against Dunst. The [coordinator tests](../src/mattermost/desktop-notifications.test.ts) exercise this ordering. In Plasma the application plays the melody on its own stream. Do Not Disturb silences it, while muting only the separate Notification Sounds stream can leave it audible.

Close Ummka normally with unread cards in the notification center. They should disappear. Then repeat with a forced stop after delivery, dismiss one card while Ummka is stopped and relaunch the same profile. Its remaining cards should disappear and other applications’ cards should stay. A crash while the daemon is still assigning an ID can leave the pending card until manual dismissal.

Withhold the next Notify reply on a private session bus and click an earlier card. Its message should open while the reply is held. When replacing an existing card, click the replacement and an unrelated card before releasing the reply. The unrelated message opens immediately. The replacement opens once its ID is confirmed. Repeat with Quit during delivery: release the pending reply, check that the daemon received both IDs for withdrawal and that the receipt store is empty after exit. `make check-linux` runs these gated scenarios and also checks replacement, reading and clicking against Dunst.

**macOS on Apple Silicon.** Install Xcode with the macOS SDK. CI uses Xcode 26.6. Run the checks and open the release bundle.

```sh
make check-macos
install_dir=$(mktemp -d)
ditto -x -k artifacts/ummka-macos-arm64.zip "$install_dir"
open "$install_dir/Ummka.app"
```

The first run downloads pinned versions of actionlint, ShellCheck, Trivy and jq into `.check-tools/`. To keep the locally built app, move the extracted `Ummka.app` to Applications in Finder. For live frontend editing, run `npm run tauri -- dev`.
To test the native PDF reader, launch the signed application bundle. macOS starts the PDFKit service in its `Contents/XPCServices` directory.

```sh
npm run tauri -- build --bundles app -- --locked
open src-tauri/target/release/bundle/macos/Ummka.app
```

The GitHub Actions ZIP is a development build. Tauri signs the bundle ad hoc by default. To use an Apple signing identity configured on your Mac, set `APPLE_SIGNING_IDENTITY` before building. For an internet release outside the App Store, Gatekeeper expects a Developer ID–signed, notarized app. [Apple notarization requirements](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution)

For the local window restoration check, grant your terminal or test runner access in **System Settings → Privacy & Security → Accessibility**. The check uses Accessibility to resize and move the window, invoke Zoom, and switch fullscreen modes. [Apple Accessibility settings](https://support.apple.com/en-ie/guide/mac-help/mh43185/27/mac/27)

Run `bash scripts/check-macos-window-state.sh` from the repository root. It builds a test app with its own embedded Tauri identifier and AppKit preferences domain, which isolates the installation registry, history database and Keychain sessions. The local test app leaves the `ummka://` scheme to the installed app. Run packaged-app checks that use the production identifier or associations on a disposable macOS user or runner. The window restoration script accepts an existing bundle only on a GitHub-hosted runner.

**Android ARM64.** Install Temurin 17.0.21.1+2 and the Android SDK command-line tools. Set `ANDROID_HOME` to your SDK and `JAVA_HOME` to this JDK for the build. Install the SDK packages and the Rust target before building the APK.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" \
  'platforms;android-37.0' 'platforms;android-36' 'build-tools;36.0.0' \
  'ndk;28.2.13676358' 'platform-tools'
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
rustup target add aarch64-linux-android
make check-android-package
"$ANDROID_HOME/platform-tools/adb" install -r artifacts/ummka-android-arm64-debug.apk
```

Gradle downloads the pinned GitHub CLI verifier and the selected PDFium archives into its dependency cache during the first Android build. Signature verification uses the checked-in evidence and works without a GitHub account. A warmed cache supports offline verification. [Android PDFium supply](../vendor/pdfium-android/README.md)

The APK uses Gradle's local debug signing key. Open **Ummka** from the launcher on an ARM64 device or emulator.

### Optional Android push

Before building, put the Firebase Android configuration for `muxx.ummka` in `src-tauri/gen/android/app/google-services.json`. This file is ignored. Never place service account credentials in the client. A normal source build without the file skips registration and the permission prompt. The native HTTP fixture always skips Firebase configuration.

Run [Ummka Push 0.1.0](https://github.com/muxx/ummka-push/tree/v0.1.0/service) behind HTTPS with credentials for the same Firebase project. Install [Mattermost plugin 0.2.0](https://github.com/muxx/ummka-push/tree/829ad08674c9e031b26fd4dae8b110d396583668/plugin), set the gateway URL and matching delivery secret, then enable it. Keep mobile push enabled and leave the official Mattermost push server URL unchanged.

On a device with Google Play services, open Ummka from the launcher, allow notifications and sign in to each server. Ummka registers the installation with each plugin using the current login. It retries temporary failures. The plugin and service use FCM registration tokens. The token stays out of the WebView.

Each change reads the registry ETag and sends it back in If-Match. A confirmed DELETE prevents older requests from restoring a binding. A timeout alone leaves the result unknown. The client keeps a pending flag until it reconciles the registration or removes the local login. It never keeps old credentials on disk for cleanup after sign-out. Local removal without connectivity can leave a remote registration active.

Before removing a binding for a login still on disk, Ummka requires confirmation that Android has scheduled recovery. If scheduling fails, a replacement must commit before removal. A stopped worker checks cancellation after blocking preparation and before sending a write. Sign-out interrupts an active refresh on that server. A local cleanup that outlives the three-second deadline keeps sync from replacing the registration until the write finishes.

Before a release, check the following on a test server.

1. With Ummka in the background, send a mention from another account. Check both Ummka and the official app. Tap the Ummka notification and verify the signed conversation and message. Repeat with a thread reply after the app process has stopped.
2. With the UI closed on Android 9 or later, block and unblock notifications in system settings. Check the registration is removed and restored without rotating the token. On older Android versions, resume the app after changing settings.
3. Sign out online. Verify the plugin receives an authenticated DELETE before Mattermost revokes the session. If logout is unconfirmed and you stay signed in, verify delivery resumes. Local-only sign-out drops the local binding even when the plugin is offline.
4. Interrupt local sign-out just after the credential transaction commits. Restart Ummka and verify that the signed-out login’s previews disappear while another login’s cards remain.
5. Keep the app closed and change notification permission while offline. Reboot and reconnect. Verify the registration matches the new permission without launching the UI. The network job uses Android’s boot permission to survive the reboot.
6. With two saved servers, hold the first registration request and disable notifications in Settings. Release the request. Verify the stopped job never registers on the second server and the next job reconciles both logins using the current permission.
7. Replace a saved login while sync is visiting another server. Check that the bounded attempt to remove the previous registration finishes before the replacement can register with a different token.
8. Hold a PUT beyond the client timeout. Confirm DELETE and let the delayed PUT finish. Check that the plugin refuses the stale revision and the device stays unregistered.
9. Hold an old logout response, start sync on that server and replace the saved login. Verify that sign-in completes before releasing the old response and sync retries with the new login.
10. Reject GET or DELETE with 405 after a successful registration or a lost PUT response. Restore access and verify that disabling notifications removes the binding.
11. Stop the worker while it saves the first pending marker. Verify that no PUT leaves the device.
12. Hold a refresh PUT on the server being signed out. Verify that DELETE reaches the plugin before logout and the delayed PUT fails its version check.
13. Confirm DELETE, delay the SQLite write past the deadline and refuse logout. Verify that sync waits for cleanup and then restores the surviving login. Repeat with a failed replacement sign-in.
14. On a clean install, decline notifications, sign in and close the activity. Grant notifications in Android Settings. Verify that Firebase automatic token refresh starts and a later token change updates the registration without opening Ummka.
15. In flat history, read a channel locally and on another device while the membership endpoint is unavailable. Check that the signed receipt clears covered replies and leaves newer ones. In collapsed mode, check that an unread thread stays visible.
16. With no pending sync, replace a login and stop the process after the plugin confirms DELETE but before SQLite commits. Keep the activity closed. Check that the persisted job registers the original login again. Repeat with an empty queue, scheduler refusal and a failed replacement commit. Verify the original binding never leaves the server.

### Android checks

`make check-android` builds the APK and verifies the native HTTP client on a disposable Android API 36 emulator. The network tests use the system OpenSSL CLI to generate temporary certificates. Install the emulator and its system image, replacing `arm64-v8a` with `x86_64` on an x86_64 host. The check packages all four Android ABIs in one release APK and verifies its PDFium libraries and licenses before installing it on the selected emulator.

```sh
"$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" 'emulator' 'system-images;android-36;default;arm64-v8a'
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
make check-android
```

Run `make check-android-unit` for the Android editor, native harness, push parser and picker acknowledgment unit tests. Pull requests run this target with the pinned JDK and Android compile SDK. PRs changing `src-tauri/gen/android` also run `make check-android-package` to compile the app and run Android Lint without Firebase credentials. The companion JVM tests run directly from a clean checkout and do not require an emulator or a generated Tauri app.

The target selects UI tests by path, including every `src/channels/ChannelsWorkspace.*.test.tsx` suite. When moving or splitting tests with Android-specific cases, check the paths in `Makefile`. Use `make -n check-android-unit` to see the Vitest commands. For discovery, keep `TAURI_ENV_PLATFORM=android` and the filters, and replace `vitest run` with `vitest list --staticParse=false`.

The network test builds a separate optimized APK and installs its temporary TLS root on that emulator. The same APK uses Android WebView to read a binary HTTPS response, cancel in-flight requests and check cleanup across a reload. Run `make check-android-http` to repeat both checks. On macOS, `make check-macos` exercises the same page in WKWebView and closes a hidden window with a pending request. The test root is limited to the test client on macOS. For the offline Android startup check, open the distributable APK twice in airplane mode, stopping its process between launches.

The native test app writes its terminal receipt to stdout. On failure, the receipt includes the operation and diagnostic in the same line so both platform launchers can report the cause on their first read.

The macOS check validates the actual window that anchors AuthenticationServices. The GitHub-hosted macOS job also opens the native file picker and starts and cancels a browser session.

The reaction surface check drives the ordinary channel and thread views in both palettes. It verifies the composited fills and the contrast of the selected count at rest, on hover and while pressed. The macOS CI job downloads Chrome Headless Shell 158.0.8127.88 and verifies the arm64 archive checksum. Download the same `chrome-headless-shell` release for your platform and set `CHROME_BIN` to its executable to run that check locally. [Chrome for Testing downloads](https://googlechromelabs.github.io/chrome-for-testing/)

```sh
CHROME_BIN="/path/to/chrome-headless-shell" npm run test:reaction-surfaces
```

The frontend and its REST tests use the generated ES modules and TypeScript declarations in `vendor/mattermost/`. A native connection supplies the generated client's `basePath` and `fetchApi`. The platform checks call `SystemApi.getPing` over HTTPS at the server root and under a path prefix. After `npm ci`, run `npm test` or `npm run build`.

When changing an HTTP cache policy, exercise mixed-case directives, expiry with and without an Age header, and eviction at the byte and entry limits with buffers that have spare capacity. Hold an older response body until a newer response for the same URL is cached, then verify the next read returns the newer bytes. For server-selected routes, switch routes while the previous response is fresh and verify the preview and original export.

The caller owns each signed native REST response body, including the body on a generated `ResponseError`. Read it to EOF, pass ownership to a caller that needs the payload, or cancel it before returning. When propagating only an HTTP refusal status, await `releaseErrorBody(error)` and rethrow the original error to preserve its status.

For signed writes that use `mutationFailure` to tell a confirmed refusal from an unknown outcome, set `errorBody` to `confirmMutationRefusal` in the operation catalog. Test the signed native projection with a Mattermost 4xx body whose status matches HTTP and with bodies that omit the status or return a different one.

A successful Mattermost ID batch can omit a restricted profile. The native batch writer commits the returned profiles. When reconciling data for a mounted profile, check an omitted ID through the ordered exact-profile lookup. A confirmed refusal withdraws the profile data. A failed request leaves visibility unknown.

To verify the bindings, set `JAVA_HOME` to Temurin 17 and run `make check-contract`. It selects operations from the pinned Mattermost 10.10.1 sources, applies the verified history corrections, compares the generated files and tests requests against a local HTTP server. The native connection checks each request against `contracts/mattermost/operations.json`. The verified document is written to `artifacts/mattermost-v10.10.1.openapi.json`. When updating the contract, run `make generate-bindings` with rsync installed and review the generated changes. [History corrections](../scripts/contract/history-corrections.ts)

When extending the TypeScript workspace server policy, either declare the stored field in the Rust policy or keep it in the live account overlay. Test the `store_workspace_policy` payload and `readWorkspaceSettings` after signed refreshes that enable and disable the setting.

For constrained request codecs, declare the actual Mattermost wire keys as the serializer's return type. Runtime predicates must check the field types they narrow to. Cover the declarations under strict TypeScript and capture the resulting HTTP body in the contract tests.

On a Mac with both native toolchains and Docker Compose, `make check` runs the JavaScript checks, both native builds, and the contract and compatibility checks used in GitHub Actions. To test channel history on Mattermost 10.10.1 and 12.1.0, run `make -j2 check-mattermost` with Docker running. These compatibility probes and the native test scripts load TypeScript directly with Node. Use erasable TypeScript syntax in the modules they import. Each run creates its own private network, test accounts and sample messages. The dependency scan covers npm, Cargo and Gradle and writes its report to `artifacts/trivy.json`. The disposable macOS runner also opens the unpacked application twice with its network interface disabled.

### WebView compatibility

Ummka supports **macOS 14 Sonoma and later on Apple Silicon**. Develop and review against the system WKWebView in Sonoma ([Safari 17.0](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/)). Earlier macOS versions are outside the support window even when the binary can launch there.

We support the current stable macOS release and the three preceding generations. Check [Apple’s version list](https://support.apple.com/en-us/109033) after each major release and review the minimum before the next Ummka release. Keep the README, AGENTS.md and product requirements in sync. Before raising the binary deployment target, verify that installed clients on older systems cannot replace their working copy with an incompatible update.

Android keeps `minSdk` at 24. The installed [WebView provider](https://developer.android.com/about/versions/nougat/android-7.0#webview) supplies the rendering engine. Android 7 can use Chrome 51 or a compatible standalone provider. The Android native HTTP fixture exercises API 36.

Run the following checks on both minimum supported engines, Sonoma’s Safari 17.0 WKWebView and Android 7’s Chrome 51 WebView.

- Verify initial rendering and the interaction that opens each browser-provided form control. When the engine presents a text field, show an example in the format it accepts.
- Check the events the installed WebView sends to custom touch controls and overlays. Exercise a tap with only `touchstart`, `touchend` and the synthesized click. Verify that scrolling and cancellation suppress the action and that dismissing an overlay does not activate a control underneath.
- Expose supplemental choice labels through `aria-label` or `aria-describedby` and verify the accessible name or description.
- Exercise the JavaScript options used by shared utilities such as timezone formatters.
- Verify the production CSS after minification. Use selectors supported by both WebViews for enabled, disabled and keyboard-focus states.
- Use layout primitives available at both engine floors to center first-read captions, paint their dots and reserve space for page actions.
- For spacing that must stay stable during a request, use units supported at the WebView floor and check the transition on the oldest available engine.

### Desktop updater signing key

Desktop release builds trust updater key `5118FE05B5C82278` in `src-tauri/tauri.conf.json`. Install manually to start receiving updates on macOS before v0.1.5 and Linux through v0.1.42. The tag job signs the notarized Mac archive and Linux deb separately with `TAURI_SIGNING_PRIVATE_KEY`. It includes the release version in each signature. Before publishing, the Tauri updater downloads each staged file and verifies the signature and version with the shipped public key. To check a transition, install the preceding supported release, check for updates, download and restart, then check the version in Settings.

For a DEB upgrade, start with the previous stable release and follow the [Linux upgrade checks](releasing.md#testing-changes-to-linux-installation-and-storage). On a disposable machine, use `UMMKA_RELEASE_UPDATES=1 UMMKA_DEB_APT_UPDATES=1 make package-linux-candidate` to test the in-app APT path. The first flag enables the update interface and restart detection. The second enables APT on machines with the Ummka source. Test the same build without the three setup files to verify GitHub updates. A partial setup must report an error.

The [privileged update rule](../AGENTS.md#engineering-principles) applies to in-app DEB updates. The helper ships only in the DEB. It checks for updates as the desktop user. On **Update**, `pkexec` starts the root-owned `/usr/lib/Ummka/ummka-install-deb --apt`. The app sends the offered version, SHA-256 and metadata for the three APT configuration files on standard input. An explicit GitHub retry adds the `github` prefix. The helper rejects a changed configuration and checks the source independently. For a normal APT update, it refreshes the signed Ummka index, checks the candidate and download URI, and asks APT to fetch the package and required dependencies into a private cache.

The helper moves the DEB into a root-only directory, compares its SHA-256, verifies the version-bound Tauri signature with the public key compiled from `src-tauri/tauri.conf.json`, and checks the package name, version and architecture. The [pre-install hook](https://manpages.debian.org/bookworm/apt/apt.conf.5.en.html#HOW_APT_CALLS_DPKG) checks that the archive path passed to dpkg still refers to that file. APT installs with further downloads disabled.

Run `cargo test --manifest-path src-tauri/linux/install-deb/Cargo.toml --locked` for the helper tests. On Linux with Docker, run `make check-linux-apt` to test both upgrade paths on Ubuntu 24.04, Ubuntu 26.04 and Debian 13, including a conflicting source, simultaneous downloads and archive substitution. Check the system authorization dialog separately on each target desktop.

The release owner keeps a copy in macOS Keychain under service `io.github.muxx.ummka.release-updater`, account `tauri-signing-key`, and in the private workspace directory `.keys/`. Rotation requires a manual installation. Publish a Developer ID signed and notarized release containing the next public key, sign its update archive with that key and record its version and key ID here. Link the manual installer and explain the key change on the release page. Existing clients that trust the previous key keep their current installation. The same procedure applies if every copy of the active key is lost.

### Android release signing certificate

Before publishing the APK and update manifest, the tag workflow verifies the APK signature and compares the SHA-256 digest of its signer with the [release association file](assetlinks.json). A mismatch stops publication. Before changing this fingerprint, verify an in-place upgrade from the previous public APK on the supported Android versions. The current updater requires the installed and downloaded APKs to have the same signer.
