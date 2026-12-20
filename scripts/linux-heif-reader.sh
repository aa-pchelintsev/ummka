#!/bin/sh
# Old FFmpeg libraries can survive an Ubuntu upgrade. Mint identifies its Ubuntu base here too.
set -eu
# shellcheck source=/dev/null
. /etc/os-release
case ${UBUNTU_CODENAME:-${VERSION_CODENAME:-}} in
    noble) reader=ffmpeg6 ;;
    resolute) reader=ffmpeg8 ;;
    trixie) reader=ffmpeg7 ;;
    *)
        # Other distributions may provide any of the supported ABI pairs.
        reader=ffmpeg6
        if [ -e /usr/lib/x86_64-linux-gnu/libavcodec.so.62 ] && [ -e /usr/lib/x86_64-linux-gnu/libavutil.so.60 ]; then
            reader=ffmpeg8
        elif [ -e /usr/lib/x86_64-linux-gnu/libavcodec.so.61 ] && [ -e /usr/lib/x86_64-linux-gnu/libavutil.so.59 ]; then
            reader=ffmpeg7
        fi
        ;;
esac
exec "${0%/*}/$reader/ummka-heif-reader" "$@"
