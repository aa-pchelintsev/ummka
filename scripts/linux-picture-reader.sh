#!/bin/sh
# The two libjpeg ABIs use different structure layouts.
set -eu
lib=/usr/lib/x86_64-linux-gnu
reader=jpeg8
if [ -e "$lib/libjpeg.so.62" ]; then
    # Ubuntu can have both libraries installed. Keep its original reader.
    # shellcheck source=/dev/null
    . /etc/os-release
    if [ ! -e "$lib/libjpeg.so.8" ] || [ "${VERSION_CODENAME:-}" = trixie ]; then
        reader=jpeg62
    fi
fi
exec "${0%/*}/$reader/ummka-image-reader" "$@"
