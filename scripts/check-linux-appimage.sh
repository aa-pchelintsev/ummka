#!/bin/sh
set -eu
image="$PWD/artifacts/ummka-linux-amd64.AppImage"
fixture=$(mktemp -d)
export GDK_BACKEND=x11
export HOME="$fixture" XDG_DATA_HOME="$fixture/data" XDG_CACHE_HOME="$fixture/cache"
export XDG_CONFIG_HOME="$fixture/config" XDG_RUNTIME_DIR="$fixture/run"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
export LANG=C.UTF-8 LANGUAGE=en MESA_SHADER_CACHE_DISABLE=true
dbus-update-activation-environment DISPLAY XAUTHORITY HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_CACHE_HOME XDG_CONFIG_HOME LANG LANGUAGE
dbus-send --session --print-reply --dest=org.a11y.Bus /org/a11y/bus \
    org.freedesktop.DBus.Properties.Set string:org.a11y.Status string:IsEnabled variant:boolean:true >/dev/null

APPIMAGE_EXTRACT_AND_RUN=1 "$image" >"$fixture/log" 2>&1 &
launcher=$!
cleanup() {
    cat "$fixture/log"
    kill "${pid:-$launcher}" 2>/dev/null || true
    rm -rf "$fixture"
}
trap cleanup EXIT
window=$(timeout 45 xdotool search --sync --onlyvisible --name '^Ummka$' | head -n 1)
test -n "$window"
pid=$(xdotool getwindowpid "$window")
timeout 45 gjs scripts/check-linux-entry-form.js "$pid"
test -d "$XDG_DATA_HOME/${1:-muxx.ummka}"
