#!/bin/sh
# Select at launch so the same installed package survives a distribution upgrade.
set -eu
if [ -e /usr/lib/x86_64-linux-gnu/libavcodec.so.60 ] && [ -e /usr/lib/x86_64-linux-gnu/libavutil.so.58 ]; then
    exec "${0%/*}/ffmpeg6/ummka-heif-reader" "$@"
fi
exec "${0%/*}/ffmpeg8/ummka-heif-reader" "$@"
