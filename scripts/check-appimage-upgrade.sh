#!/bin/sh
# Exercise the release verifier and same-path replacement with a throwaway key.
set -eu
fixture=$(mktemp -d)
# Session helpers can finish a cache write after the replacement exits.
# Only retry removal of this private fixture. Keep the upgrade's exit status.
discard_fixture() {
    for delay in 0.1 0.2 0.4; do
        rm -rf --one-file-system "$fixture" && return 0
        sleep "$delay"
    done
    rm -rf --one-file-system "$fixture"
}
trap '
    result=$?
    if ! discard_fixture && [ "$result" -eq 0 ]; then
        exit 1
    fi
    exit "$result"
' EXIT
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
if [ "$UMMKA_TEST_MODE" = fuse ]; then
    mountpoint -q "$APPDIR"
fi
printf '%s\n' "$APPDIR" > "$TMPDIR/first-appdir"
exec "$APPDIR/usr/bin/ummka" --ignored --exact app_updates::linux::appimage::signed_appimage_upgrade
APP
chmod +x "$fixture/AppDir/AppRun"
head -c "$("$UMMKA_OLD_IMAGE" --appimage-offset)" "$UMMKA_OLD_IMAGE" > "$UMMKA_TEST_LAUNCHER"
mksquashfs "$fixture/AppDir" "$fixture/payload" -noappend -noD -quiet
cat "$fixture/payload" >> "$UMMKA_TEST_LAUNCHER"
chmod +x "$UMMKA_TEST_LAUNCHER"

export UMMKA_TEST_MODE="${3:-extract}"
unset APPIMAGE_EXTRACT_AND_RUN NO_CLEANUP
xvfb-run -a dbus-run-session -- sh -eu -s -- "$fixture" <<'SESSION'
export HOME="$1" GDK_BACKEND=x11 TMPDIR="$1/tmp"
mkdir "$TMPDIR"
case "$UMMKA_TEST_MODE" in
    extract)
        ln -s "$TMPDIR" "$1/tmp-link"
        TMPDIR="$1/tmp-link"
        flag=--appimage-extract-and-run
        # Identical images share an extraction even with separate portable homes.
        cp "$UMMKA_TEST_LAUNCHER" "$1/second.AppImage"
        mkdir "$1/second.AppImage.home"
        UMMKA_TEST_SECOND=1 timeout 90 "$1/second.AppImage" "$flag" &
        second=$!
        timeout 20 sh -c 'until test -f "$TMPDIR/second-ready"; do sleep 0.1; done'
        ;;
    fuse) flag= ;;
    *) exit 2 ;;
esac
export XDG_DATA_HOME="$1/data" XDG_CONFIG_HOME="$1/config" XDG_CACHE_HOME="$1/cache"
timeout 60 "$UMMKA_TEST_LAUNCHER" ${flag:+"$flag"} &
runtime=$!
pid=$(timeout 45 xdotool search --sync --onlyvisible --name '^Ummka$' getwindowpid)
exe=$(readlink "/proc/$pid/exe")
case "$UMMKA_TEST_MODE:$exe" in
    extract:"$1/tmp"/appimage_extracted_*/usr/bin/ummka) ;;
    fuse:"$1/tmp"/.mount_*/usr/bin/ummka) ;;
    *) echo "Unexpected replacement executable: $exe" >&2; exit 1 ;;
esac
wait_for_unmount() {
    timeout 10 sh -c 'while mountpoint -q "$1"; do sleep 0.1; done' sh "$1" || {
        echo "AppImage still mounted at $1" >&2
        return 1
    }
}
cleanup() {
    kill "$pid" 2>/dev/null || true
    # The replacement is not a child of this shell. Keep its temporary
    # home and session alive until the process has stopped writing.
    timeout 10 sh -c 'while test -e "/proc/$1/exe"; do sleep 0.1; done' sh "$pid" || {
        echo "Replacement AppImage did not exit" >&2
        return 1
    }
    if [ "$UMMKA_TEST_MODE" = fuse ]; then
        wait "$runtime" || true
        wait_for_unmount "${exe%/usr/bin/ummka}"
    fi
}
trap cleanup EXIT
old=$(cat "$TMPDIR/first-appdir")
test -n "$old"
if [ "$UMMKA_TEST_MODE" = fuse ]; then
    wait_for_unmount "$old"
    mountpoint -q "${exe%/usr/bin/ummka}"
else
    wait "$runtime"
    test -x "$old/usr/bin/ummka"
    touch "$TMPDIR/first-exited"
    wait "$second"
    if test -e "$old"; then
        echo "Old AppImage extraction still exists at $old" >&2
        exit 1
    fi
fi
test "$(readlink "/proc/$pid/exe")" = "$exe"
SESSION
