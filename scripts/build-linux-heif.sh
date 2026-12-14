#!/bin/sh
set -eu

release=vendor/libheif/release.json
version=$(jq -er .version "$release")
archive=libheif-$version.tar.gz
sha=$(jq -er .sha256 "$release")
cache=.check-tools/heif
build=${1:?build directory}
dest=${2:?package directory}
mkdir -p "$cache"
sh scripts/contract/download-verified.sh "$cache/$archive" \
    "https://github.com/strukturag/libheif/releases/download/v$version/$archive" "$sha"
source_files="$dest/libheif-source"
mkdir "$source_files"
cp "$cache/$archive" vendor/libheif/build.sh vendor/libheif/rgb-profile.patch "$source_files/"
sh scripts/compile-linux-heif.sh "$source_files" "$build" "$dest"
cp "$build/libheif-$version/COPYING" "$source_files/"
