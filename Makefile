export PATH := $(CURDIR)/.check-tools:$(PATH)

.PHONY: check check-scripts check-linux-apt check-js build-linux check-linux package-linux-preview package-linux-preview-with-links package-linux-candidate linux-web-assets check-macos check-macos-fullscreen-pointer package-macos check-android check-android-package check-android-http check-android-unit check-contract generate-bindings check-mattermost check-mattermost-10.10.1 check-mattermost-12.1.0
check: check-js check-macos check-android check-contract check-mattermost

check-js:
	npm run lint
	npm run unused
	node --test scripts/release-app-links.test.ts
	npm test
	TAURI_ENV_PLATFORM=darwin npm exec -- vitest run --environment jsdom src/channels/ChannelsWorkspace.desktop.test.tsx -t "macOS update menu keeps the workspace draft"
	TAURI_ENV_PLATFORM=linux npm exec -- vitest run --environment jsdom src

build-linux check-linux package-linux-preview package-linux-preview-with-links package-linux-candidate: override export CARGO_BUILD_TARGET = $(shell rustc --print host-tuple)

linux-web-assets:
	TAURI_ENV_PLATFORM=linux npm run build

build-linux: linux-web-assets
	cargo build --manifest-path src-tauri/Cargo.toml --locked --features tauri/custom-protocol

check-linux: check-scripts build-linux
	sh scripts/check-linux-heif-advisories.sh
	sh scripts/check-linux-pdf-source.sh
	TAURI_ENV_PLATFORM=linux npm exec -- vite build scripts/webview-check/linux-brand --config vite.config.ts --base ./ --outDir "$(CURDIR)/.check-tools/linux-brand"
	GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- timeout 45 gjs scripts/webview-check/linux-brand/check.js .check-tools/linux-brand/index.html
	cargo test --manifest-path src-tauri/linux/install-deb/Cargo.toml --locked
	xvfb-run -a cargo test --manifest-path src-tauri/Cargo.toml --locked --lib
	GDK_BACKEND=x11 GDK_SCALE=1 LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a -s "-screen 0 1280x1200x24" dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib linux_wheel::desktop_check::fractional_mouse_steps -- --exact --ignored
	GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- cargo test --manifest-path src-tauri/Cargo.toml --locked --lib password_page::view::tests::maps_password_and_code_at_full_width_without_resizing -- --exact --ignored
	GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib authentication::system_browser::linux::manual_return::desktop_check::return_page_actions -- --exact --ignored
	xvfb-run -a sh scripts/check-linux-notifications.sh
	sh scripts/check-linux-export.sh
	sh scripts/check-linux-keyring.sh
	cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --features tauri/custom-protocol --no-run
	GDK_BACKEND=x11 xvfb-run -a dbus-run-session -- timeout 60 cargo test --manifest-path src-tauri/Cargo.toml --locked --lib --features tauri/custom-protocol registry_ipc::tests::parallel_installation_reads_in_wry -- --exact --ignored
	cd src-tauri && cargo clippy --workspace --all-targets --all-features --locked -- -D clippy::all

package-linux-preview: build-linux
	sh scripts/package-linux-preview.sh

package-linux-preview-with-links: package-linux-preview
	sh scripts/package-linux-preview.sh --register-links

package-linux-candidate: export TAURI_CONFIG = {"identifier":"muxx.ummka"}
package-linux-candidate: linux-web-assets
	cargo build --manifest-path src-tauri/Cargo.toml --release --locked --features tauri/custom-protocol
	sh scripts/package-linux-preview.sh --release-with-links

check-mattermost: check-mattermost-10.10.1 check-mattermost-12.1.0

check-mattermost-10.10.1 check-mattermost-12.1.0:
	sh scripts/check-mattermost.sh $(@:check-mattermost-%=%)

check-contract:
	sh scripts/check-contract.sh

generate-bindings:
	sh scripts/check-contract.sh --write-bindings

.check-tools/installed: scripts/install-check-tools.sh scripts/contract/download-verified.sh
	sh scripts/install-check-tools.sh
	touch $@

check-macos-fullscreen-pointer:
	xcrun clang --analyze -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -fobjc-arc -Wall -Wextra -Werror scripts/webview-check/macos-fullscreen-pointer.m

.check-tools/macos-notification-filter: scripts/webview-check/macos-notification-filter.m src-tauri/native/notifications/NotificationFilter.h
	@mkdir -p .check-tools
	xcrun clang -fobjc-arc -Wall -Wextra -Werror -framework Foundation $< -o $@

.check-tools/macos-notification-presentation: scripts/webview-check/macos-notification-presentation.m src-tauri/native/notifications/MacNotifications.m src-tauri/native/notifications/NotificationFilter.h
	@mkdir -p .check-tools
	xcrun clang -fobjc-arc -Wall -Wextra -Werror -framework AppKit -framework UserNotifications -framework Intents -framework Security $(filter %.m,$^) -o $@

check-linux-apt:
	bash scripts/check-linux-apt-publication.sh
	bash scripts/check-linux-apt.sh --debian

check-scripts: .check-tools/installed
	node scripts/check-linux-apt-queue.js
	.check-tools/actionlint -shellcheck .check-tools/shellcheck .github/workflows/*.yml
	.check-tools/shellcheck scripts/*.sh vendor/libheif/build.sh

check-macos: check-scripts check-macos-fullscreen-pointer .check-tools/macos-notification-filter .check-tools/macos-notification-presentation
	xcrun clang --analyze -Xanalyzer -analyzer-werror -Xanalyzer -analyzer-output=text -fobjc-arc -Wall -Wextra -Werror src-tauri/src/external_post_link/Receiver.m
	.check-tools/macos-notification-presentation
	.check-tools/macos-notification-filter
	TAURI_ENV_PLATFORM=darwin npm exec -- vitest run --environment jsdom src/desktop src/App.routing.test.tsx src/channels/navigation.*.test.tsx
	TAURI_ENV_PLATFORM=darwin npm exec -- vitest run --environment jsdom src/channels/ChannelsWorkspace.drafts.test.tsx -t "the reading address follows a parked Threads view"
	npm run tauri -- build --bundles app -- --locked
	codesign --verify --deep --strict src-tauri/target/release/bundle/macos/Ummka.app
	$(if $(filter github-hosted,$(RUNNER_ENVIRONMENT)),bash scripts/check-macos-window-state.sh src-tauri/target/release/bundle/macos/Ummka.app)
	test "$$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw src-tauri/target/release/bundle/macos/Ummka.app/Contents/Info.plist)" = ummka
	codesign -d --entitlements :- src-tauri/target/release/bundle/macos/Ummka.app/Contents/XPCServices/Reader.xpc | plutil -convert json -o - - | jq -es '. == [{"com.apple.security.app-sandbox": true}]'
	cd src-tauri && cargo fmt --all -- --check
	cd src-tauri && cargo clippy --all-targets --all-features --locked -- -D warnings
	cd src-tauri && cargo test --locked --features native-http-check
	node --test scripts/webview-check/macos.test.ts
	$(if $(filter github-hosted,$(RUNNER_ENVIRONMENT)),UMMKA_CHECK_MACOS_INBOX_FOCUS=1) npm run test:native-http -- macos
	sh scripts/check-security.sh
	$(MAKE) package-macos

package-macos:
	bash scripts/package-macos.sh src-tauri/target/release/bundle/macos/Ummka.app artifacts/ummka-macos-arm64.zip

check-android: check-android-package check-android-http

check-android-package:
	npm run tauri -- android build --debug --apk --target aarch64 -- --locked
	mkdir -p artifacts
	cp src-tauri/gen/android/app/build/outputs/apk/universal/debug/app-universal-debug.apk artifacts/ummka-android-arm64-debug.apk
	"$(ANDROID_HOME)/build-tools/36.0.0/apksigner" verify artifacts/ummka-android-arm64-debug.apk
	"$(ANDROID_HOME)/build-tools/36.0.0/aapt" dump badging artifacts/ummka-android-arm64-debug.apk | awk '\
		/^package:/ { id = / name=\047muxx\.ummka\047 / } \
		/^application-label:/ { app = $$0 == "application-label:\047Ummka\047" } \
		/^launchable-activity:/ { launcher = / label=\047Ummka\047 / } \
		END { if (!(id && app && launcher)) { print "Expected application ID muxx.ummka and Ummka labels." > "/dev/stderr"; exit 1 } }'
	sh scripts/check-pdfium-apk.sh artifacts/ummka-android-arm64-debug.apk arm64-v8a

check-android-unit:
	TAURI_ENV_PLATFORM=android npm exec -- vitest run --environment jsdom src/mattermost/native-rest.test.ts src/App.routing.test.tsx src/channels/system-post-app.test.tsx src/channels/settings-app.test.tsx -t "a visit stores only its signed membership|cancels a slow saved server|an Android saved server resumes language confirmation|keeps the team icon check|a system reply still needs a signed thread page|an Android push opens|a queued Android tap|a system banner received|a system banner for a former login"
	TAURI_ENV_PLATFORM=android npm exec -- vitest run --environment jsdom src/mattermost/account-thread-read-state.test.ts src/entry/EntryWindow.test.tsx src/channels/ChannelsFrame.test.tsx src/channels/close-conversation.test.tsx src/channels/channel-favorite.test.tsx src/channels/ChannelTimeline.test.tsx src/channels/ChannelsWorkspace.*.test.tsx src/channels/navigation.*.test.tsx src/channels/sidebar-custom-categories.test.tsx
	node --test scripts/native-http/*.test.ts
	cd src-tauri/gen/android && ./gradlew -PummkaCompanionOnly=true :viewer-check:testDebugUnitTest --max-workers=2

check-android-http: check-android-unit
	npm run test:native-http -- android

.PHONY: package-linux-appimage check-appimage-container
CONTAINER_ENGINE ?= docker
check-appimage-container:
	sh scripts/check-appimage-container.sh "$(CONTAINER_ENGINE)"

package-linux-appimage:
	$(CONTAINER_ENGINE) build --platform linux/amd64 --file scripts/linux-appimage.Dockerfile --output type=local,dest=artifacts .
