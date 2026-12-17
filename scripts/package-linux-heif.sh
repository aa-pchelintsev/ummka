#!/bin/sh
# Keep the release and updater on one deb. Each worker loads its own libheif via $ORIGIN.
set -eu
image=$(realpath src-tauri/target/linux-image)
mkdir "$image/ffmpeg8"
docker run --rm -i -v "$PWD/scripts:/src/scripts:ro" \
    ${UMMKA_APT_CACHE:+-v "$UMMKA_APT_CACHE:/ummka-apt"} \
    -v "$PWD/src-tauri/native:/src/src-tauri/native:ro" \
    -v "$image/libheif-source:/source:ro" -v "$image/ffmpeg8:/out" \
    -w /src ubuntu:26.04 sh -es <<'BUILD'
export DEBIAN_FRONTEND=noninteractive
sh scripts/update-ubuntu-apt.sh -qq
apt-get install -y --no-install-recommends gcc-13 g++ cmake ninja-build pkg-config patch dpkg-dev \
    libavcodec-dev libavutil-dev liblcms2-dev libseccomp-dev
sh scripts/update-ubuntu-apt.sh --save
mkdir /build
sh scripts/compile-linux-heif.sh /source /build /out
sh scripts/linux-image-dependencies.sh /out > /out/shlibs
BUILD
mv "$image/ffmpeg8/shlibs" "${1:?dependency file}"
mkdir "$image/ffmpeg6"
mv "$image/ummka-heif-reader" "$image/libheif.so.1" "$image/ffmpeg6/"
install -m 755 scripts/linux-heif-reader.sh "$image/ummka-heif-reader"
