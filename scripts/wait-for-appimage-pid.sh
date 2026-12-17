#!/bin/sh
set -eu
# A mapped window can disappear during the X11 scan or PID lookup.
until pid=$(xdotool search --onlyvisible --name '^Ummka$' getwindowpid %1) && [ -n "$pid" ]; do
    sleep .1
done
printf '%s\n' "$pid"
