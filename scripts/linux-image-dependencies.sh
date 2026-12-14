#!/bin/sh
# Record the dependencies of the compiled workers, excluding their private libheif.
set -eu
check=$(mktemp -d)
trap 'rm -rf "$check"' EXIT
image=debian/ummka/usr/lib/Ummka/image
mkdir -p "$check/$image" "$check/debian/ummka/DEBIAN"
cp "$1"/ummka-*-reader "$1/libheif.so.1" "$check/$image/"
cd "$check"
touch debian/control
echo 'libheif 1 ummka' > debian/shlibs.local
dpkg-shlibdeps -O -xlibseccomp2 -xummka -l"$image" "$image"/ummka-*-reader "$image/libheif.so.1"
