#!/bin/sh
set -eu

# Export only repository packages, under the paths from the signed indexes.
# APT verifies these again as downloads, unlike files in its archives directory.
if [ "${1:-}" = --save ]; then
    [ -d /ummka-apt ] || exit 0
    set -- /var/cache/apt/archives/*.deb
    [ -f "$1" ] || exit 0
    sha256sum "$@" > /tmp/ummka-debs
    apt-cache dumpavail | awk '
        FILENAME != "-" { files[$1] = $2; next }
        /^Package:/ { path = "" }
        /^Filename: pool\// { path = $2 }
        /^SHA256:/ && path && $2 in files { print files[$2], path }
    ' /tmp/ummka-debs - | while read -r archive path; do
        install -D -m 644 "$archive" "/ummka-apt/$path"
    done
    exit 0
fi

# A mirror can publish an index before all packages listed in it are available.
# Let APT try another official mirror for the same signed package.
printf '%s\tpriority:%s\n' \
    'http://archive.ubuntu.com/ubuntu/' 2 \
    'http://azure.archive.ubuntu.com/ubuntu/' 3 > /etc/apt/ummka-mirrors.txt
sed -i 's|^URIs:.*$|URIs: mirror+file:/etc/apt/ummka-mirrors.txt|' /etc/apt/sources.list.d/ubuntu.sources
apt-get --error-on=any update "$@" || { sleep 5; apt-get --error-on=any update "$@"; }

if [ -d /ummka-apt ]; then
    rm -f /etc/apt/apt.conf.d/docker-clean
    if [ -d /ummka-apt/pool ]; then
        printf 'file:/ummka-apt/\tpriority:1 type:deb\n' >> /etc/apt/ummka-mirrors.txt
    fi
fi
