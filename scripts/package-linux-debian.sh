#!/bin/sh
# Debian 13 uses FFmpeg 7 and the JPEG 6b ABI. Reuse the release's pinned sources.
set -eu
image=$(realpath src-tauri/target/linux-image)
mkdir "$image/ffmpeg7" "$image/jpeg62" "$image/jpeg8"
docker run --rm -i -v "$PWD/scripts:/src/scripts:ro" \
    -v "$PWD/src-tauri/native:/src/src-tauri/native:ro" \
    -v "$PWD/vendor/libheif:/src/vendor/libheif:ro" \
    -v "$image/libheif-source:/src/.check-tools/heif:ro" -v "$image/ffmpeg7:/out" \
    -w /src debian:13-slim sh -es <<'BUILD'
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq --error-on=any
apt-get install -y --no-install-recommends gcc-13 g++ cmake ninja-build pkg-config patch dpkg-dev jq \
    libavcodec-dev libavutil-dev liblcms2-dev libseccomp-dev libpng-dev libjpeg-dev libexif-dev libwebp-dev libgif-dev
sh scripts/build-linux-image-reader.sh
stage=src-tauri/target/linux-image
sh scripts/linux-image-dependencies.sh "$stage" > /out/shlibs
cp "$stage"/ummka-*-reader "$stage/libheif.so.1" /out/
BUILD
mv "$image/ffmpeg7/shlibs" "${1:?dependency file}"
mv "$image/ffmpeg7/ummka-image-reader" "$image/jpeg62/"
mv "$image/ummka-image-reader" "$image/jpeg8/"
install -m 755 scripts/linux-picture-reader.sh "$image/ummka-image-reader"
