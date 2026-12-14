#!/bin/sh
# Exercise the release verifier and same-path replacement with a throwaway key.
set -eu
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
UMMKA_OLD_IMAGE=$(realpath -e -- "${1:?original AppImage}")
export UMMKA_OLD_IMAGE
export UMMKA_TEST_IMAGE="$fixture/update.AppImage"
export UMMKA_TEST_KEY="$fixture/key.pub"
cp "${2:?new AppImage}" "$UMMKA_TEST_IMAGE"
npm run tauri -- signer generate --ci -p '' -w "$fixture/key" >/dev/null
npm run tauri -- signer sign -p '' -f "$fixture/key" --app-version 9.0.0 "$UMMKA_TEST_IMAGE" >/dev/null
unset APPIMAGE_EXTRACT_AND_RUN
xvfb-run -a dbus-run-session -- cargo test --locked --manifest-path src-tauri/Cargo.toml --lib app_updates::linux::appimage::signed_appimage_upgrade -- --ignored --exact
