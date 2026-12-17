#!/bin/sh
# The codec and preview containers refresh their signed indexes independently.
set -eu
release=$(sed -n 's/^VERSION_CODENAME=//p' /etc/os-release)
test -n "$release"
seed="/ummka-apt/gdebi-core-$release"
apt-cache --no-all-versions show gdebi-core > /tmp/ummka-gdebi
awk '/^Filename: pool\// { path = $2 } /^SHA256:/ && path { print $2 "  " path }' \
    /tmp/ummka-gdebi > /tmp/ummka-selected
test -s /tmp/ummka-selected
if [ "$1" = seed ]; then
    cd /ummka-apt
    sha256sum --check /tmp/ummka-selected
    cp /tmp/ummka-selected "$seed"
    exit 0
fi

cd /tmp
test -s "$seed"
apt-get download gdebi-core hello > downloads.log
cat downloads.log
if cmp -s "$seed" /tmp/ummka-selected || (cd /ummka-apt && sha256sum --check --status /tmp/ummka-selected); then
    # A missing file can log a local Get before falling back to HTTP.
    grep -Eq '^Get:[0-9]+ file:/ummka-apt .* gdebi-core ' downloads.log
    if grep -Eq '^Get:[0-9]+ https?:.* gdebi-core ' downloads.log; then exit 1; fi
else
    grep -Eq '^Get:[0-9]+ https?:.* gdebi-core ' downloads.log
fi
grep -Eq '^Get:[0-9]+ https?:.* hello ' downloads.log
