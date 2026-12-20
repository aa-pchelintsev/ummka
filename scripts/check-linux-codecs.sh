#!/bin/sh
set -eu

# Mint's graphical installer and gdebi both use apt.debfile, unlike apt-get.
package=$(realpath "${1:?Debian package}")
photos="$PWD/scripts/native-http/fixtures/attachment-images"
check="$PWD/scripts/check-linux-image-readers.sh"
for release in 24.04 26.04; do
    docker run --rm -i -v "$package:/tmp/ummka.deb:ro" -v "$photos:/photos:ro" \
        -v "$check:/check.sh:ro" \
        ${UMMKA_APT_CACHE:+-v "$UMMKA_APT_CACHE:/ummka-apt"} \
        -v "$PWD/scripts/check-ubuntu-mirror.sh:/tmp/check-ubuntu-mirror.sh:ro" \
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
if [ -d /ummka-apt ]; then sh /tmp/check-ubuntu-mirror.sh seed; fi
sh /check.sh /tmp/frame
# Old libraries can survive an upgrade. Do not select an incompatible ABI.
lib=/usr/lib/x86_64-linux-gnu
touch "$lib/libavcodec.so.61" "$lib/libavutil.so.59" "$lib/libjpeg.so.62"
case "$codec" in
    libavcodec60) touch "$lib/libavcodec.so.62" "$lib/libavutil.so.60" ;;
    libavcodec62) touch "$lib/libavcodec.so.60" "$lib/libavutil.so.58" ;;
    *) echo "Unexpected codec package: $codec" >&2; exit 1 ;;
esac
sh /check.sh /tmp/mixed
cmp /tmp/frame.heic /tmp/mixed.heic
cmp /tmp/frame.jpg /tmp/mixed.jpg
CHECK
done

docker run --rm -i -v "$package:/tmp/ummka.deb:ro" -v "$photos:/photos:ro" \
    -v "$check:/check.sh:ro" debian:13-slim sh -efs <<'CHECK'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq --error-on=any
apt-get install -y --no-install-recommends --no-remove /tmp/ummka.deb
sh /check.sh /tmp/frame
lib=/usr/lib/x86_64-linux-gnu
touch "$lib/libavcodec.so.62" "$lib/libavutil.so.60" "$lib/libjpeg.so.8"
sh /check.sh /tmp/mixed
cmp /tmp/frame.heic /tmp/mixed.heic
cmp /tmp/frame.jpg /tmp/mixed.jpg
CHECK
