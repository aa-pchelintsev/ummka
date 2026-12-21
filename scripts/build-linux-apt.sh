#!/usr/bin/env bash
# Build a new Pages tree, never edit a published suite in place. Input files are
# the tested release candidates with their original, version-bound Tauri signatures.
set -euo pipefail
export LC_ALL=C
: "${GNUPGHOME:?Use an isolated signing keyring}" "${UMMKA_APT_SIGNER:?Missing signing subkey fingerprint}"
[[ $UMMKA_APT_SIGNER =~ ^[A-F0-9]{40}$ ]]
output=$1
url=$2
shift 2
[[ $url =~ ^https://([a-zA-Z0-9.-]+)(/[a-zA-Z0-9._-]+)*$ && $# -gt 0 ]]
host=${BASH_REMATCH[1]}
# A pin by origin applies to the whole hostname, not a URL path.
[[ $host != .* && $host != *. && $url != *..* && $url == */apt ]]
mkdir "$output"
output=$(realpath "$output")
repo=$output/apt
suite=$repo/dists/ummka-stable
binary=$suite/main/binary-amd64
mkdir -p "$binary/by-hash/SHA256" "$repo/pool/main"
latest=
for deb in "$@"; do
    version=$(dpkg-deb -f "$deb" Version)
    [[ $version =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
    [[ $(dpkg-deb -f "$deb" Package) == ummka && $(dpkg-deb -f "$deb" Architecture) == amd64 ]]
    signature=$(cat "$deb.sig")
    [[ $signature =~ ^[a-zA-Z0-9+/]+={0,2}$ && ${#signature} -le 4096 ]]
    rel="pool/main/ummka_${version}_amd64.deb"
    [[ ! -e $repo/$rel ]] || { echo "Repeated version: $version" >&2; exit 1; }
    cp "$deb" "$repo/$rel"
    cmp "$deb" "$repo/$rel"
    # Keep one immutable index per release so clients with an older InRelease
    # can still retrieve its by-hash files after a Pages deployment.
    dpkg-deb -f "$repo/$rel" > "$output/Packages"
    if grep -Eiq '^(Filename|Size|MD5sum|SHA[0-9]+|X-Ummka-Signature):' "$output/Packages"; then
        echo 'Unexpected archive fields in DEB control data' >&2
        exit 1
    fi
    {
        echo "Filename: $rel"
        echo "Size: $(stat -c %s "$repo/$rel")"
        echo "SHA256: $(sha256sum "$repo/$rel" | cut -d' ' -f1)"
        echo "X-Ummka-Signature: $signature"
        echo
    } >> "$output/Packages"
    gzip -n -9 -c "$output/Packages" > "$output/Packages.gz"
    for index in Packages Packages.gz; do
        digest=$(sha256sum "$output/$index" | cut -d' ' -f1)
        cp "$output/$index" "$binary/by-hash/SHA256/$digest"
    done
    if [[ -z $latest ]] || dpkg --compare-versions "$version" gt "$latest"; then
        latest=$version
        cp "$output/Packages" "$output/Packages.gz" "$binary/"
    fi
done
rm "$output/Packages" "$output/Packages.gz"
# Refuse to deploy an oversized Pages site. Keep room for the index and keys.
(( $(du -sb "$output" | cut -f1) < 950000000 ))
{
    echo 'Origin: Ummka'
    echo 'Label: Ummka'
    echo 'Suite: ummka-stable'
    echo 'Codename: ummka-stable'
    echo 'Architectures: amd64'
    echo 'Components: main'
    echo 'Acquire-By-Hash: yes'
    echo "Valid-Until: $(date -u -R -d '+7 days')"
    (cd "$suite" && apt-ftparchive --no-md5 --no-sha1 --no-sha512 release .)
} > "$output/Release"
mv "$output/Release" "$suite/"
signer="$UMMKA_APT_SIGNER!"
gpg --batch --export-options export-minimal --export "$signer" > "$repo/ummka.gpg"
test -s "$repo/ummka.gpg"
gpg --batch --local-user "$signer" --digest-algo SHA256 --clearsign --output "$suite/InRelease" "$suite/Release"
gpg --batch --local-user "$signer" --digest-algo SHA256 --armor --detach-sign --output "$suite/Release.gpg" "$suite/Release"
gpgv --keyring "$repo/ummka.gpg" "$suite/InRelease"
gpgv --keyring "$repo/ummka.gpg" "$suite/Release.gpg" "$suite/Release"
key_sha256=$(sha256sum < "$repo/ummka.gpg" | cut -d" " -f1)
cat > "$repo/ummka.sources" <<EOF
Types: deb
URIs: $url
Suites: ummka-stable
Components: main
Architectures: amd64
Signed-By: /etc/apt/keyrings/ummka.gpg
X-Ummka-Key-SHA256: $key_sha256
EOF
cat > "$repo/ummka.pref" <<EOF
Package: ummka:amd64
Pin: origin "$host"
Pin-Priority: 500

Package: ummka:amd64
Pin: version *
Pin-Priority: -1

Package: *
Pin: origin "$host"
Pin-Priority: -1
EOF
echo "Prepared Ummka $latest for $url"
