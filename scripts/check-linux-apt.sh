#!/usr/bin/env bash
# Synthetic DEBs, a disposable OpenPGP certificate and offline containers.
set -euo pipefail
export LC_ALL=C
images=(ubuntu:24.04 ubuntu:26.04)
if [[ ${1:-} == --debian ]]; then
    images+=(debian:13-slim)
    shift
fi
work=$(mktemp -d)
export GNUPGHOME=$work/gnupg
trap 'gpgconf --kill gpg-agent; rm -rf "$work"' EXIT
mkdir -m 700 "$GNUPGHOME"
mkdir "$work/fixtures"
fixtures=$work/fixtures
gpg --batch --pinentry-mode loopback --passphrase '' --quick-generate-key \
    'Ummka APT CI <apt@example.invalid>' rsa3072 cert 1d
primary=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr"{print $10;exit}')
gpg --batch --pinentry-mode loopback --passphrase '' --quick-add-key "$primary" rsa3072 sign 1d
UMMKA_APT_SIGNER=$(gpg --batch --with-colons --list-keys | awk -F: '$1=="fpr"{fingerprint=$10} END{print fingerprint}')
export UMMKA_APT_SIGNER
test "$primary" != "$UMMKA_APT_SIGNER"

if [[ ${1:-} == --release || ${1:-} == --candidate ]]; then
    if [[ $1 == --candidate ]]; then
        latest=$(dpkg-deb -f "$2" Version)
        [[ $3 == "v$latest" ]]
        cargo run --quiet --locked --manifest-path src-tauri/linux/install-deb/Cargo.toml \
            --example verify-apt -- "$latest" "$2" "$2.sig"
        bash scripts/build-linux-apt.sh "$fixtures/live" https://repo.example.invalid/apt "$2"
    else
        bash scripts/collect-linux-apt.sh "$work/verified" "$2"
        bash scripts/build-linux-apt.sh "$fixtures/live" https://repo.example.invalid/apt "$work/verified/"*.deb
        latest=$(head -n1 "$work/verified/versions")
    fi
    for image in "${images[@]}"; do
        docker run --rm --pull=never --network none --platform linux/amd64 \
            -v "$fixtures/live/apt:/repo:ro" "$image" bash -ec '
                mv /etc/apt/sources.list.d/*.sources /tmp/
                mkdir -p /etc/apt/keyrings
                cp /repo/ummka.gpg /etc/apt/keyrings/
                sed "s|https://repo.example.invalid/apt|file:/repo|" /repo/ummka.sources >/etc/apt/sources.list.d/ummka.sources
                apt-get update -qq --error-on=any
                cd /tmp
                apt-get download "ummka:amd64=$1"
                cmp "ummka_${1}_amd64.deb" "/repo/pool/main/ummka_${1}_amd64.deb"
                sha256sum "ummka_${1}_amd64.deb"
            ' bash "$latest"
    done
    exit 0
fi

[[ $# -eq 0 ]]
# This key exists only for synthetic DEBs. Never mount its private half.
unset TAURI_SIGNING_PRIVATE_KEY TAURI_SIGNING_PRIVATE_KEY_PATH TAURI_SIGNING_PRIVATE_KEY_PASSWORD
node_modules/.bin/tauri signer generate --ci -p '' -w "$work/test.key" >/dev/null 2>&1
cp "$work/test.key.pub" "$fixtures/public.key"
probe=$(cargo test --locked --manifest-path src-tauri/linux/install-deb/Cargo.toml \
    --bin ummka-install-deb --no-run --message-format=json |
    jq -er 'select(.reason=="compiler-artifact" and .target.name=="ummka-install-deb" and .profile.test) | .executable')
cp "$probe" "$fixtures/probe"
chmod 755 "$fixtures" "$fixtures/probe"
package() {
    local name=$1 version=$2 dest=$work/$1-$2
    mkdir -p "$dest/DEBIAN" "$dest/usr/share/$name"
    echo "$version" > "$dest/usr/share/$name/version"
    {
        echo "Package: $name"
        echo "Version: $version"
        echo 'Architecture: amd64'
        echo 'Maintainer: Test <apt@example.invalid>'
        echo 'Description: Offline APT test'
        if [[ $version == 1.0.10 ]]; then echo 'Depends: ummka-apt-dep'; fi
        if [[ $name == ummka-apt-dep ]]; then
            echo 'Section: ummka-test'
            echo 'Recommends: ummka-recommended'
            echo 'Suggests: ummka-suggested'
        fi
    } > "$dest/DEBIAN/control"
    if [[ $name == ummka && $version == 1.0.10 ]]; then
        mkdir "$dest/limited"
        dd if=/dev/zero of="$dest/limited/data" bs=1M count=2 status=none
    fi
    if [[ $name == ummka-unrelated ]]; then
        printf '%s\n' '#!/bin/sh' 'touch /tmp/configured-unrelated' > "$dest/DEBIAN/postinst"
        chmod 755 "$dest/DEBIAN/postinst"
    fi
    dpkg-deb --root-owner-group -b "$dest" "$dest.deb" > /dev/null
    node_modules/.bin/tauri signer sign -f "$work/test.key" -p '' --app-version "$version" "$dest.deb" >/dev/null
}
package ummka 1.0.8
cp "$work/ummka-1.0.8.deb" "$fixtures/standalone.deb"
package ummka 1.0.9
package ummka 1.0.10
package ummka-apt-dep 1.0.0
package ummka-recommended 1.0.0
package ummka-suggested 1.0.0
package ummka 9.0.0
package ummka-unrelated 1.0.0
package ummka-unrelated 1.0.1
old=$work/ummka-1.0.9.deb
new=$work/ummka-1.0.10.deb
build() { bash scripts/build-linux-apt.sh "$fixtures/$1" https://127.0.0.1/apt "${@:2}"; }
reject() {
    if build "$@" >/dev/null 2>&1; then echo "Accepted invalid input: $1" >&2; exit 1; fi
}
reject duplicate "$old" "$old"
reject wrong-name "$work/ummka-apt-dep-1.0.0.deb"
build first "$old"
build second "$new" "$old"
cmp "$new" "$fixtures/second/apt/pool/main/ummka_1.0.10_amd64.deb"
cmp "$old" "$fixtures/second/apt/pool/main/ummka_1.0.9_amd64.deb"
for f in "$fixtures/first/apt/dists/stable/main/binary-amd64/by-hash/SHA256/"*; do
    cmp "$f" "$fixtures/second/apt/dists/stable/main/binary-amd64/by-hash/SHA256/${f##*/}"
done
mkdir "$fixtures/distro"
cp "$work/ummka-unrelated-1.0.0.deb" "$fixtures/"
cp "$work/ummka-unrelated-1.0.1.deb" "$fixtures/distro/"
mkdir "$fixtures/foreign"
cp "$new" "$fixtures/foreign/same-version.deb"
cp "$work/ummka-apt-dep-1.0.0.deb" "$work/ummka-9.0.0.deb" "$fixtures/distro/"
cp "$work"/ummka-{recommended,suggested}-1.0.0.deb "$fixtures/distro/"
cp "$fixtures/second/apt/dists/stable/Release" "$work/stale"
sed -i "s/^Valid-Until:.*/Valid-Until: $(date -u -R -d 'yesterday')/" "$work/stale"
gpg --batch --local-user "$UMMKA_APT_SIGNER!" --clearsign --output "$fixtures/expired" "$work/stale"
# The same untrusted name must be excluded from this origin by ummka.pref.
mkdir "$fixtures/extra"
cp "$work/ummka-apt-dep-1.0.0.deb" "$fixtures/extra/"
for fixture in extra distro foreign; do (
    cd "$fixtures/$fixture"
    dpkg-scanpackages . > Packages
    apt-ftparchive release . > ../Release
    mv ../Release .
    gpg --batch --local-user "$UMMKA_APT_SIGNER!" --clearsign --output InRelease Release
); done
for image in "${images[@]}"; do
    docker run --rm --pull=never --network none --platform linux/amd64 \
      -v "$fixtures:/fixtures:ro" -i "$image" bash -seu < scripts/check-linux-apt-client.sh
    # Fail during dpkg unpack, after APT has successfully downloaded the archives.
    docker run --rm --pull=never --network none --platform linux/amd64 \
      --tmpfs /limited:size=1m -e UMMKA_APT_SPACE=1 \
      -v "$fixtures:/fixtures:ro" -i "$image" bash -seu < scripts/check-linux-apt-client.sh
done
