#!/bin/sh
set -eu

source_files=${1:?libheif source directory}
build=${2:?build directory}
dest=${3:?package directory}
native=src-tauri/native/image
sh "$source_files/build.sh" "$build"
gcc-13 -std=c11 -O0 -fanalyzer -Wall -Wextra -Wconversion -Werror -I"$build/install/include" \
    scripts/check-linux-heif-codecs.c -L"$build/install/lib" -Wl,-rpath,"$build/install/lib" \
    -lheif -o "$build/check-codecs"
"$build/check-codecs"
cp -L "$build/install/lib/libheif.so.1" "$dest/libheif.so.1"
gcc-13 -std=c11 -O2 -Wall -Wextra -Wconversion -Werror -Wl,-z,now,-z,relro \
    -I"$build/install/include" "$native/LinuxImage.c" "$native/LinuxHeif.c" \
    -L"$build/install/lib" -Wl,-rpath,\$ORIGIN -lheif -lavutil -llcms2 -lm -lseccomp -o "$dest/ummka-heif-reader"
