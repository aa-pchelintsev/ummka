#!/bin/sh
# The codec and preview containers refresh their signed indexes independently.
set -eu
apt-cache --no-all-versions show gdebi-core > /tmp/ummka-gdebi
archive=$(awk '/^Filename: pool\// { print $2 }' /tmp/ummka-gdebi)
test -n "$archive"
if [ "$1" = seed ]; then
    test -f "/ummka-apt/$archive"
    exit 0
fi

cd /tmp
apt-get download gdebi-core hello > downloads.log
cat downloads.log
if [ -f "/ummka-apt/$archive" ]; then
    # A missing file can log a local Get before falling back to HTTP.
    grep -Eq '^Get:[0-9]+ file:/ummka-apt .* gdebi-core ' downloads.log
    if grep -Eq '^Get:[0-9]+ https?:.* gdebi-core ' downloads.log; then exit 1; fi
else
    # Ubuntu selected a new version or the integrity check evicted the file.
    grep -Eq '^Get:[0-9]+ https?:.* gdebi-core ' downloads.log
fi
grep -Eq '^Get:[0-9]+ https?:.* hello ' downloads.log
