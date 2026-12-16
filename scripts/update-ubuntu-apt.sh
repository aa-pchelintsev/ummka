#!/bin/sh
set -eu

# A mirror can publish an index before all packages listed in it are available.
# Let APT try another official mirror for the same signed package.
printf '%s\tpriority:%s\n' \
    'http://archive.ubuntu.com/ubuntu/' 1 \
    'http://azure.archive.ubuntu.com/ubuntu/' 2 > /etc/apt/ummka-mirrors.txt
sed -i 's|^URIs:.*$|URIs: mirror+file:/etc/apt/ummka-mirrors.txt|' /etc/apt/sources.list.d/ubuntu.sources
apt-get --error-on=any update "$@" || { sleep 5; apt-get --error-on=any update "$@"; }
