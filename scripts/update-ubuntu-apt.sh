#!/bin/sh
set -eu

# Export only repository packages, under the paths from the signed indexes.
if [ "${1:-}" = --save ]; then
    [ -d /ummka-apt ] || exit 0
    set -- /var/cache/apt/archives/*.deb
    [ -f "$1" ] || exit 0
    sha256sum "$@" > /tmp/ummka-debs
    awk '
        FILENAME == ARGV[1] { files[$1] = $2; next }
        $1 in files { print files[$1], $2 }
    ' /tmp/ummka-debs /tmp/ummka-index > /tmp/ummka-matches
    while read -r archive path; do
        install -D -m 644 "$archive" "/ummka-apt/$path"
    done < /tmp/ummka-matches
    exit 0
fi

# A mirror can publish an index before all packages listed in it are available.
# Let APT try another official mirror for the same signed package.
printf '%s\tpriority:%s\n' \
    'http://archive.ubuntu.com/ubuntu/' 2 \
    'http://azure.archive.ubuntu.com/ubuntu/' 3 > /etc/apt/ummka-mirrors.txt
sed -i 's|^URIs:.*$|URIs: mirror+file:/etc/apt/ummka-mirrors.txt|' /etc/apt/sources.list.d/ubuntu.sources
apt-get --error-on=any update "$@" || { sleep 5; apt-get --error-on=any update "$@"; }

[ -d /ummka-apt ] || exit 0
rm -f /etc/apt/apt.conf.d/docker-clean
# Include every version in the signed lists, even when APT prefers an update.
/usr/lib/apt/apt-helper cat-file /var/lib/apt/lists/*_Packages* > /tmp/ummka-packages
awk '
    /^Package:/ { path = "" }
    /^Filename: pool\// { path = $2 }
    /^SHA256:/ && path && !seen[path]++ { print $2, path }
' /tmp/ummka-packages > /tmp/ummka-index
rm /tmp/ummka-packages
test -s /tmp/ummka-index

# Noble aborts on a hash mismatch but falls back to Ubuntu for missing files.
# APT still verifies the local downloads against its own signed metadata.
cd /ummka-apt
[ -d pool ] || exit 0
find pool -type f -name '*.deb' -exec sha256sum {} + > /tmp/ummka-cached
awk '
    FILENAME == ARGV[1] { hashes[$2] = $1; next }
    $2 in hashes && hashes[$2] != $1 { print $2 }
' /tmp/ummka-cached /tmp/ummka-index > /tmp/ummka-invalid
while read -r path; do
    rm -f "$path"
done < /tmp/ummka-invalid
printf 'file:/ummka-apt/\tpriority:1 type:deb\n' >> /etc/apt/ummka-mirrors.txt
