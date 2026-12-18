#!/bin/sh
set -eu

log=$(mktemp)
trap 'rm -f "$log"' EXIT
# xdotool may be the only X client between launch and the first GTK window.
# Keep the server from resetting between probes on this private display.
xvfb-run -a -e "$log" -s "-screen 0 1280x1024x24 -noreset" dbus-run-session -- "$@" || {
    status=$?
    cat "$log" >&2
    exit "$status"
}
