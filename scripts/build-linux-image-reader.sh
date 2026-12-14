#!/bin/sh
set -eu
native=src-tauri/native/image
dest=src-tauri/target/linux-image
mkdir -p src-tauri/target
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
stage="$build/image"
mkdir "$stage"
sh scripts/build-linux-heif.sh "$build" "$stage"
for source in "$native"/*.c; do
    gcc-13 -I"$build/install/include" -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -c "$source" -o /dev/null
done
set -- -std=c11 -O2 -Wall -Wextra -Wconversion -Werror -Wl,-z,now,-z,relro
gcc-13 "$@" "$native/LinuxImage.c" "$native/LinuxPictures.c" "$native/LinuxPng.c" \
    "$native/LinuxJpeg.c" "$native/LinuxGif.c" "$native/LinuxExif.c" "$native/LinuxWebp.c" \
    "$native/WebpFrame.c" -lpng -lgif -ljpeg -lexif -llcms2 -lwebpdemux -lwebp -lm -lseccomp \
    -o "$stage/ummka-image-reader"
# Replace the complete generated bundle only after both workers build successfully.
rm -rf "$dest"
mv "$stage" "$dest"
