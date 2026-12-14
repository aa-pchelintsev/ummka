#!/bin/sh
# Run in a disposable D-Bus and X11 session after installing the package.
set -eu

profile_id=${1:-io.github.muxx.ummka.dev}
fixture=$(mktemp -d)
cleanup() {
    for pid in ${tray_pid:-} ${panel_pid:-} ${standalone_pid:-} ${closing_pid:-} ${contender_pid:-} ${peer_pid:-} ${main_pid:-} ${wm_pid:-}; do
        # WebKit can flush origin data after its parent exits. Capture its
        # PIDs before reparenting. The gio launcher also runs outside this shell.
        children=$(ps --ppid "$pid" -o pid= | xargs)
        kill "$pid" 2>/dev/null || true
        timeout 15 sh -s -- "$pid${children:+ $children}" <<'WAIT'
while ps -p "$1" -o stat= | grep -q '^[^Z]'; do sleep .1; done
WAIT
    done
    rm -rf "$fixture"
}
trap cleanup EXIT
export HOME="$fixture" XDG_DATA_HOME="$fixture/data" XDG_CACHE_HOME="$fixture/cache"
export XDG_CONFIG_HOME="$fixture/config" XDG_RUNTIME_DIR="$fixture/run"
mkdir -m 700 "$XDG_RUNTIME_DIR" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME"
export LANG=C.UTF-8 LANGUAGE=en MESA_SHADER_CACHE_DISABLE=true
dbus-update-activation-environment DISPLAY XAUTHORITY HOME XDG_RUNTIME_DIR XDG_DATA_HOME XDG_CACHE_HOME XDG_CONFIG_HOME LANG LANGUAGE
gdbus call --session --dest org.a11y.Bus --object-path /org/a11y/bus \
    --method org.freedesktop.DBus.Properties.Set org.a11y.Status IsEnabled '<true>' >/dev/null

for source in public/sounds/notifications/*.mp3; do
    sound=$(basename "$source" .mp3)
    file="/usr/lib/Ummka/sounds/$sound.wav"
    test "$(head -c 4 "$file")" = RIFF
    test "$(wc -c < "$file")" -gt 44
done

launcher=/usr/share/applications/Ummka.desktop
dpkg-query -S "$launcher" | grep -Fx "ummka: $launcher"
desktop-file-validate "$launcher"
grep -Fx "Exec=/usr/bin/ummka %u" "$launcher"
grep -Fx StartupNotify=true "$launcher"
test -s /usr/share/icons/hicolor/128x128/apps/ummka.png
# Marco enforces X11 focus timestamps even for an already mapped window.
marco --sm-disable >"$fixture/marco.log" 2>&1 &
wm_pid=$!
timeout 15 sh -c 'until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; do sleep .1; done'
# xdotool --sync exits on BadWindow if a window disappears during its tree walk.
# Repeat complete snapshots, accepting only a successful scan with a visible match.
visible_windows() {
    timeout 30 sh -s -- "$@" <<'WAIT'
until matches=$(xdotool search --onlyvisible --all "$@" --name '^Ummka$') && [ -n "$matches" ]; do
    sleep .1
done
printf '%s\n' "$matches"
WAIT
}
gio launch "$launcher"
window=$(visible_windows | head -n 1)
test -n "$window"
main_pid=$(xdotool getwindowpid "$window")
test "$(readlink "/proc/$main_pid/exe")" = /usr/bin/ummka
timeout 45 gjs scripts/check-linux-entry-form.js "$main_pid"
# A concurrent launch using a symlink to the same data profile must exit.
ln -s "$XDG_DATA_HOME" "$fixture/alias"
timeout 15 xdotool windowminimize --sync "$window"
XDG_DATA_HOME="$fixture/alias" timeout 20 /usr/bin/ummka
wait_active() {
    timeout 15 sh -s -- "$1" <<'WAIT'
until [ "$(xdotool getactivewindow 2>/dev/null)" = "$1" ]; do sleep .1; done
WAIT
}
wait_active "$window"
test "$(visible_windows)" = "$window"

# With the other profile in front, each launcher must reactivate only its own window.
mkdir "$fixture/other"
XDG_DATA_HOME="$fixture/other" /usr/bin/ummka &
peer_pid=$!
XDG_DATA_HOME="$fixture/other" /usr/bin/ummka &
contender_pid=$!
# Both processes start before either has a window. Only one can keep the profile.
timeout 30 sh -s -- "$peer_pid" "$contender_pid" <<'WAIT'
while kill -0 "$1" 2>/dev/null && kill -0 "$2" 2>/dev/null; do sleep .1; done
WAIT
if ! kill -0 "$peer_pid" 2>/dev/null; then
    wait "$peer_pid"
    peer_pid=$contender_pid
else
    wait "$contender_pid"
fi
contender_pid=
peer=$(visible_windows --pid "$peer_pid" | head -n 1)
test -n "$peer"
test "$peer" != "$window"
timeout 15 xdotool windowactivate --sync "$peer"
wait_active "$peer"
# An unsupported link must leave the other profile's foreground window alone.
timeout 20 /usr/bin/ummka 'ummka://chat.example.test/team/channels/town-square?unsupported=1'
test "$(xdotool getactivewindow)" = "$peer"
gio launch "$launcher"
wait_active "$window"
XDG_DATA_HOME="$fixture/other" timeout 20 /usr/bin/ummka
wait_active "$peer"
test "$(visible_windows | wc -l)" -eq 2
echo "Both profile launchers restored their original windows."

# Preserve an ordinary launch when the previous owner exits during the handoff.
test -d "$XDG_DATA_HOME/$profile_id"
closing="$fixture/closing"
mkdir -p "$closing/$profile_id"
key=$(printf %s "$(realpath "$closing/$profile_id")" | sha256sum | cut -d' ' -f1)
gjs scripts/check-linux-exiting-profile.js "io.github.muxx.ummka.Profile.p$key" >"$fixture/owner.log" &
closing_pid=$!
timeout 15 sh -s -- "$fixture/owner.log" <<'WAIT'
until grep -qx ready "$1"; do sleep .1; done
WAIT
XDG_DATA_HOME="$closing" /usr/bin/ummka &
contender_pid=$!
restored=$(visible_windows --pid "$contender_pid" | head -n 1)
test -n "$restored"
wait "$closing_pid"
closing_pid=
wait_active "$restored"
echo "The launcher took over when its previous owner exited."

# Opening the first window did not require a live session bus before profile activation.
DBUS_SESSION_BUS_ADDRESS="unix:path=$fixture/missing-bus" XDG_DATA_HOME="$fixture/standalone" /usr/bin/ummka &
standalone_pid=$!
standalone=$(visible_windows --pid "$standalone_pid" | head -n 1)
test -n "$standalone"
echo "The first window opened with the session bus unavailable."

# Start a quiet profile before the panel. Wait for the entry screen so
# registration cannot rely on another account, focus or unread change.
export XDG_DATA_HOME="$fixture/panel"
start_profile() {
    /usr/bin/ummka &
    tray_pid=$!
    tray_window=$(visible_windows --pid "$tray_pid" | head -n 1)
    wait_active "$tray_window"
    timeout 45 gjs scripts/check-linux-entry-form.js "$tray_pid"
}
start_panel() {
    gjs scripts/check-linux-panel.js "$1" "${2:-}" >"$fixture/panel.log" &
    panel_pid=$!
    timeout 15 sh -s -- "$fixture/panel.log" <<'WAIT'
until grep -qx ready "$1"; do sleep .1; done
WAIT
}
wait_item() {
    timeout 15 sh -s -- "$fixture/panel.log" "$tray_pid" "$1" "${2:-1}" <<'WAIT'
until item=$(grep "^${3}org\.kde\.StatusNotifierItem-$2-" "$1" | sed -n "${4}p") && [ -n "$item" ]; do sleep .1; done
printf '%s\n' "$item"
WAIT
}
stop_panel() {
    kill "$panel_pid"
    wait "$panel_pid" || true
    panel_pid=
}
start_profile
start_panel ready
wait_ready() {
    item=$(wait_item "" "${1:-1}")
    gdbus call --session -d "$item" -o /MenuBar -m com.canonical.dbusmenu.GetLayout 0 1 "['label']" | grep -F 'Quit Ummka'
    # ksni exports its menu before checking the host. Only a confirmed item
    # can hide the focused window on activation. Exercise that round trip.
    wait_active "$tray_window"
    timeout 15 sh -es -- "$item" "$tray_window" <<'WAIT'
until xwininfo -id "$2" | grep -q 'Map State: IsUnMapped'; do
    gdbus call --session -d "$1" -o /StatusNotifierItem -m org.kde.StatusNotifierItem.Activate 0 0
    sleep .1
done
WAIT
    gdbus call --session -d "$item" -o /StatusNotifierItem -m org.kde.StatusNotifierItem.Activate 0 0
    wait_visible
}
wait_visible() {
    timeout 15 sh -s -- "$tray_window" <<'WAIT'
until xwininfo -id "$1" | grep -q 'Map State: IsViewable'; do sleep .1; done
WAIT
    wait_active "$tray_window"
}
wait_ready
# Direct owner replacement can race ksni's own registration. Hold the old
# request and require its bus name to be gone when the new item is exported.
old_panel=$panel_pid
old_item=$item
start_panel replace "$old_item"
wait "$old_panel" || true
wait_item ""
gdbus call --session -d org.freedesktop.DBus -o /org/freedesktop/DBus -m org.freedesktop.DBus.NameHasOwner "$old_item" | grep -q false
wait_ready
wait_hidden() {
    timeout 15 sh -s -- "$tray_window" <<'WAIT'
until xwininfo -id "$1" | grep -q 'Map State: IsUnMapped'; do sleep .1; done
WAIT
}
tray_position() {
    xdotool getwindowgeometry --shell "$tray_window" | grep -E '^(X|Y)='
}
# Under Marco, GTK publishes the last input time on a separate X11 window.
time_window() {
    xprop -id "$1" _NET_WM_USER_TIME_WINDOW | awk '/window id #/ {print $NF}'
}
activate_from_peer() {
    timeout 15 xdotool windowactivate --sync "$peer"
    wait_active "$peer"
    # Wait until GTK has processed the peer key, not just the XTEST request.
    input=$(timeout 15 sh -es -- "$(time_window "$peer")" <<'WAIT'
stamp() {
    xprop -id "$1" _NET_WM_USER_TIME | awk '/CARDINAL/ {print $NF}'
}
previous=$(stamp "$1")
xdotool key Shift_L
until current=$(stamp "$1") && [ -n "$current" ] && [ "$current" != "$previous" ]; do sleep .05; done
echo "$current"
WAIT
)
    gdbus call --session -d "$item" -o /StatusNotifierItem -m org.kde.StatusNotifierItem.Activate 0 0
    wait_visible
    active=$(xprop -id "$(time_window "$tray_window")" _NET_WM_USER_TIME | awk '/CARDINAL/ {print $NF}')
    # X11 timestamps wrap every 2^32 milliseconds.
    test -n "$active"
    test "$(((active - input) & 4294967295))" -lt 2147483648
    test "$(tray_position)" = "$position"
}
timeout 15 xdotool windowsize --sync "$tray_window" 800 600
timeout 15 xdotool windowmove --sync "$tray_window" 260 160
position=$(tray_position)
xdotool key alt+F4
wait_hidden
activate_from_peer
activate_from_peer
echo "The panel restored the hidden and covered window in place."
xdotool key ctrl+w
wait_hidden
# Mint can lose the last host without releasing the watcher bus name.
set_host() {
    gdbus call --session -d org.kde.StatusNotifierWatcher -o /StatusNotifierWatcher -m org.kde.StatusNotifierWatcher.SetHost "$1"
}
set_host false
wait_visible
set_host true
wait_ready 2
xdotool key ctrl+w
wait_hidden
stop_panel
wait_visible
# Sway can announce a late host with a signal alone. Wait for ksni to
# release the first item after discovering the missing host.
start_panel late-host
missing=$(wait_item "")
timeout 15 sh -es -- "$missing" <<'WAIT'
until gdbus call --session -d org.freedesktop.DBus -o /org/freedesktop/DBus -m org.freedesktop.DBus.NameHasOwner "$1" | grep -q false; do sleep .1; done
WAIT
set_host true
wait_ready 2
xdotool key alt+F4
wait_hidden
stop_panel
wait_visible
# A replacement watcher owns its bus name but has not accepted the icon.
start_panel hold
wait_item 'pending '
xdotool key alt+F4
timeout 15 tail --pid="$tray_pid" -f /dev/null
wait "$tray_pid"
tray_pid=
stop_panel
echo "Late panel startup and unconfirmed registration handled."

start_panel ready
start_profile
wait_item ""
xdotool key ctrl+q
timeout 15 tail --pid="$tray_pid" -f /dev/null
wait "$tray_pid"
tray_pid=
echo "The panel, watcher loss and explicit quit restored or closed the same profile."
