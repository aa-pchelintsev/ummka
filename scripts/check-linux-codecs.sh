#!/bin/sh
set -eu

# Mint's graphical installer and gdebi both use apt.debfile, unlike apt-get.
docker run --rm -i -v "$(realpath "${1:?Debian package}"):/tmp/ummka.deb:ro" ubuntu:24.04 sh -efs <<'CHECK'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y --no-install-recommends gdebi-core
plan=$(gdebi --apt-line /tmp/ummka.deb)
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx libavcodec60

apt-get install -y --no-install-recommends libavcodec-extra
plan=$(gdebi --apt-line /tmp/ummka.deb)
# The player still needs its GStreamer plugin. A trailing minus denotes a removal.
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx gstreamer1.0-libav
for change in $plan; do
    case "$change" in
        *-|libavcodec60) echo "Unexpected package change with extra codecs: $change" >&2; exit 1 ;;
    esac
done
CHECK
