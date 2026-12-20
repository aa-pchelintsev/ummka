#!/bin/sh
# Called inside each test image with the same installed DEB and rotated photos.
set -eu
frame=${1:?frame prefix}
readers=/usr/lib/Ummka/image
env -i "$readers/ummka-heif-reader" 12 12 original </photos/card-oriented.heic >"$frame.heic"
env -i "$readers/ummka-image-reader" 12 12 original </photos/card-oriented.jpg >"$frame.jpg"
# Source dimensions, format and output dimensions, then 6 × 12 RGBA pixels.
test "$(od -An -tu4 -w20 -N20 "$frame.heic" | xargs)" = "24 48 6 6 12"
test "$(od -An -tu4 -w20 -N20 "$frame.jpg" | xargs)" = "24 48 2 6 12"
test "$(wc -c <"$frame.heic")" -eq 308
test "$(wc -c <"$frame.jpg")" -eq 308
