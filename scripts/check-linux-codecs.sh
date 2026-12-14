#!/bin/sh
set -eu

# Mint's graphical installer and gdebi both use apt.debfile, unlike apt-get.
package=$(realpath "${1:?Debian package}")
photo="$PWD/scripts/native-http/fixtures/attachment-images/card-oriented.heic"
for release in 24.04 26.04; do
    docker run --rm -i -v "$package:/tmp/ummka.deb:ro" -v "$photo:/tmp/photo.heic:ro" \
        "ubuntu:$release" sh -efs <<'CHECK'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
codec=$(apt-cache depends gstreamer1.0-libav | awk '/Depends: libavcodec[0-9]/ { print $2; exit }')
apt-get install -y --no-install-recommends gdebi-core
plan=$(gdebi --apt-line /tmp/ummka.deb)
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx "$codec"

apt-get install -y --no-install-recommends libavcodec-extra
plan=$(gdebi --apt-line /tmp/ummka.deb)
# The player still needs its GStreamer plugin. A trailing minus denotes a removal.
printf '%s\n' "$plan" | tr ' ' '\n' | grep -Fx gstreamer1.0-libav
for change in $plan; do
    case "$change" in
        *-|"$codec") echo "Unexpected package change with extra codecs: $change" >&2; exit 1 ;;
    esac
done

# Exercise the installed worker with the extra provider still in place.
apt-get install -y --no-install-recommends --no-remove /tmp/ummka.deb
/usr/lib/Ummka/image/ummka-heif-reader 12 12 original </tmp/photo.heic >/tmp/frame
# Five 32-bit fields (source size, HEIF format, output size) followed by 6 × 12 RGBA pixels.
test "$(od -An -tu4 -w20 -N20 /tmp/frame | xargs)" = "24 48 6 6 12"
test "$(wc -c </tmp/frame)" -eq 308
CHECK
done
