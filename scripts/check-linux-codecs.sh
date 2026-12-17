#!/bin/sh
set -eu

# Mint's graphical installer and gdebi both use apt.debfile, unlike apt-get.
package=$(realpath "${1:?Debian package}")
photo="$PWD/scripts/native-http/fixtures/attachment-images/card-oriented.heic"
for release in 24.04 26.04; do
    docker run --rm -i -v "$package:/tmp/ummka.deb:ro" -v "$photo:/tmp/photo.heic:ro" \
        ${UMMKA_APT_CACHE:+-v "$UMMKA_APT_CACHE:/ummka-apt"} \
        -v "$PWD/scripts/update-ubuntu-apt.sh:/tmp/update-ubuntu-apt.sh:ro" \
        "ubuntu:$release" sh -efs <<'CHECK'
export DEBIAN_FRONTEND=noninteractive
sh /tmp/update-ubuntu-apt.sh -qq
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
sh /tmp/update-ubuntu-apt.sh --save
if [ -d /ummka-apt ]; then
    # Check the package for this Ubuntu release even on a cold CI runner.
    archive=$(apt-cache --no-all-versions show gdebi-core | awk '/^Filename:/ { print $2 }')
    test -f "/ummka-apt/$archive"
fi
reader=/usr/lib/Ummka/image/ummka-heif-reader
env -i "$reader" 12 12 original </tmp/photo.heic >/tmp/frame
# Five 32-bit fields (source size, HEIF format, output size) followed by 6 × 12 RGBA pixels.
test "$(od -An -tu4 -w20 -N20 /tmp/frame | xargs)" = "24 48 6 6 12"
test "$(wc -c </tmp/frame)" -eq 308
# Both SONAME pairs can exist after an upgrade. The other ABI must not be loaded,
# even if its libraries are present but unusable.
lib=/usr/lib/x86_64-linux-gnu
case "$codec" in
    libavcodec60) touch "$lib/libavcodec.so.62" "$lib/libavutil.so.60" ;;
    libavcodec62) touch "$lib/libavcodec.so.60" "$lib/libavutil.so.58" ;;
    *) echo "Unexpected codec package: $codec" >&2; exit 1 ;;
esac
env -i "$reader" 12 12 original </tmp/photo.heic >/tmp/mixed
cmp /tmp/frame /tmp/mixed
CHECK
done
