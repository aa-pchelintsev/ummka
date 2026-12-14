#!/bin/sh
# Exercise the release verifier and same-path replacement with a throwaway key.
set -eu
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
UMMKA_OLD_IMAGE=$(realpath -e -- "${1:?original AppImage}")
export UMMKA_TEST_IMAGE="$fixture/update.AppImage"
export UMMKA_TEST_KEY="$fixture/key.pub"
cp "${2:?new AppImage}" "$UMMKA_TEST_IMAGE"
npm run tauri -- signer generate --ci -p '' -w "$fixture/key" >/dev/null
npm run tauri -- signer sign -p '' -f "$fixture/key" --app-version 9.0.0 "$UMMKA_TEST_IMAGE" >/dev/null
# Use the original runtime to supervise the real update and restart code.
# A distinct payload gives each extraction its own content-derived directory.
export UMMKA_TEST_LAUNCHER="$fixture/Gear Lever.AppImage"
binary=$(cargo test --locked --manifest-path src-tauri/Cargo.toml --lib --no-run --message-format=json |
    jq -er 'select(.target.name == "ummka_lib" and .executable != null) | .executable')
mkdir -p "$fixture/AppDir/usr/bin"
cp "$binary" "$fixture/AppDir/usr/bin/ummka"
cat > "$fixture/AppDir/AppRun" <<'APP'
#!/bin/sh
set -eu
printf '%s\n' "$APPDIR" > "$TMPDIR/first-appdir"
exec "$APPDIR/usr/bin/ummka" --ignored --exact app_updates::linux::appimage::signed_appimage_upgrade
APP
chmod +x "$fixture/AppDir/AppRun"
head -c "$("$UMMKA_OLD_IMAGE" --appimage-offset)" "$UMMKA_OLD_IMAGE" > "$UMMKA_TEST_LAUNCHER"
mksquashfs "$fixture/AppDir" "$fixture/payload" -noappend -noD -quiet
cat "$fixture/payload" >> "$UMMKA_TEST_LAUNCHER"
chmod +x "$UMMKA_TEST_LAUNCHER"

unset APPIMAGE_EXTRACT_AND_RUN NO_CLEANUP
xvfb-run -a dbus-run-session -- sh -eu -s -- "$fixture" <<'SESSION'
mkdir "$1/tmp"
ln -s "$1/tmp" "$1/tmp-link"
export TMPDIR="$1/tmp-link" HOME="$1" GDK_BACKEND=x11
export XDG_DATA_HOME="$1/data" XDG_CONFIG_HOME="$1/config" XDG_CACHE_HOME="$1/cache"
timeout 60 "$UMMKA_TEST_LAUNCHER" --appimage-extract-and-run &
runtime=$!
pid=$(timeout 45 xdotool search --sync --onlyvisible --name '^Ummka$' getwindowpid)
exe=$(readlink "/proc/$pid/exe")
case "$exe" in
    "$1/tmp"/appimage_extracted_*/usr/bin/ummka) ;;
    *) echo "Unexpected replacement executable: $exe" >&2; exit 1 ;;
esac
trap 'kill "$pid" 2>/dev/null || true' EXIT
wait "$runtime"
old=$(cat "$TMPDIR/first-appdir")
test -n "$old"
if test -e "$old"; then
    echo "Old AppImage extraction still exists at $old" >&2
    exit 1
fi
test "$(readlink "/proc/$pid/exe")" = "$exe"
SESSION
