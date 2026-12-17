#!/bin/sh
# Deliberately corrupt a package in a disposable mirror, never in the shared pool.
set -eu
for release in 24.04 26.04; do
    docker run --rm -i --platform linux/amd64 --tmpfs /ummka-apt \
        -v "$PWD/scripts/update-ubuntu-apt.sh:/tmp/update.sh:ro" \
        "ubuntu:$release" sh -es <<'CHECK'
sh /tmp/update.sh -qq
# Select the original release version even when an update is preferred.
version=$(apt-cache madison sqlite3 | awk 'END { print $3 }')
test -n "$version"
apt-cache show "sqlite3=$version" > /tmp/record
archive=$(awk '/^Filename: pool\// { print $2; exit }' /tmp/record)
digest=$(awk '/^SHA256:/ { print $2; exit }' /tmp/record)
test -n "$archive"
cd /tmp
apt-get download "sqlite3=$version"
install -D "${archive##*/}" "/ummka-apt/$archive"
printf 'X' | dd of="/ummka-apt/$archive" conv=notrunc status=none
rm "${archive##*/}"

sh /tmp/update.sh -qq
test ! -e "/ummka-apt/$archive"
apt-get download "sqlite3=$version"
printf '%s  %s\n' "$digest" "${archive##*/}" | sha256sum --check
CHECK
done
