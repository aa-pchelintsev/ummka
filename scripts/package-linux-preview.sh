#!/bin/sh
set -eu

# Cargo resolves relative target directories from the caller; Tauri bundles from src-tauri.
CARGO_TARGET_DIR=$(cargo metadata --manifest-path src-tauri/Cargo.toml --locked --format-version 1 --no-deps |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).target_directory")
export CARGO_TARGET_DIR
sh scripts/build-linux-resources.sh
# The URI association belongs to the distribution package and its disposable runner.
build_profile=debug
case "${1:-}" in
    '') register_links=false ;;
    --register-links) register_links=true ;;
    --release-with-links) register_links=true; build_profile=release ;;
    *) exit 2 ;;
esac
profile="$CARGO_TARGET_DIR/${CARGO_BUILD_TARGET:?run make package-linux-preview}/$build_profile"
if [ "$build_profile" = release ]; then
    cargo build --manifest-path src-tauri/linux/install-deb/Cargo.toml --locked --release
else
    cargo build --manifest-path src-tauri/linux/install-deb/Cargo.toml --locked
fi
helper="$profile/ummka-install-deb"
# Ubuntu and Debian ship different JPEG ABIs. Record the packages that supply this worker's SONAMEs.
check=$(mktemp -d)
trap 'rm -rf "$check"' EXIT
arch=$(dpkg --print-architecture)
libs=$(sh scripts/linux-image-dependencies.sh src-tauri/target/linux-image)
# The Ubuntu 24.04 amd64 release carries readers for all supported ABIs.
extra=
debian=
case "$build_profile:$arch:$libs" in
    release:amd64:*libavcodec60*)
        sh scripts/package-linux-heif.sh "$check/ffmpeg8"
        extra=$(cat "$check/ffmpeg8")
        sh scripts/package-linux-debian.sh "$check/debian"
        debian=$(cat "$check/debian")
        ;;
esac
config=$(node --input-type=commonjs - "$register_links" "${libs#shlibs:Depends=}" "${extra#shlibs:Depends=}" "$helper" "${debian#shlibs:Depends=}" <<'JS'
const { depends } = require("./src-tauri/tauri.linux.conf.json").bundle.linux.deb;
// Each distribution supplies a matching libavutil through its libavcodec.
// Keep dpkg's version floors and name Mint's extra codec provider explicitly.
const provider = dep => dep.replace(/^libavcodec(\d+)( \(>= [^)]+\))?$/, "$& | libavcodec-extra$1$2");
const imageDeps = process.argv[3].split(", ").map(provider);
function alternative(other, base, name) {
    const index = imageDeps.findIndex(dep => dep.split(" ")[0] === base);
    const match = other.find(dep => dep.split(" ")[0] === name);
    if (index < 0 || !match) throw new Error(`Missing image dependency for ${base} or ${name}`);
    imageDeps[index] += " | " + match;
}
if (process.argv[4]) {
    const resolute = process.argv[4].split(", ").map(provider);
    const trixie = process.argv[6].split(", ");
    alternative(resolute, "libavcodec60", "libavcodec62");
    alternative(resolute, "libavutil58", "libavutil60");
    alternative(trixie, "libavcodec60", "libavcodec61");
    alternative(trixie, "libavutil58", "libavutil59");
    alternative(trixie, "libjpeg8", "libjpeg62-turbo");
}
// Only DEBs ship the installer. AppImage also reads the base config's file map.
const files = { "/usr/lib/Ummka/ummka-install-deb": process.argv[5] };
const config = { ...JSON.parse(process.env.TAURI_CONFIG || "{}"), bundle: { linux: { deb: { files, depends: [...depends, ...imageDeps] } } } };
if (process.argv[2] === "true") config.plugins = { "deep-link": { desktop: { schemes: ["ummka"] } } };
process.stdout.write(JSON.stringify(config));
JS
)
set -- --config "$config"
if [ "$build_profile" = debug ]; then
    set -- "$@" --debug
fi
# Check the installed executable against the exact Cargo build selected above.
npm run tauri -- bundle "$@" --no-binary-patching --bundles deb --target "${CARGO_BUILD_TARGET:?run make package-linux-preview}" --ci
version=$(node -p "require('./package.json').version")
package="$profile/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
dpkg-deb --fsys-tarfile "$package" | tar -xO usr/bin/ummka | cmp "$profile/ummka" -
# Check executable permissions and contents in the packaged tree.
dpkg-deb --fsys-tarfile "$package" | tar -xf - -C "$check" usr/lib/Ummka/pdf usr/lib/Ummka/image usr/lib/Ummka/ummka-install-deb
test -x "$check/usr/lib/Ummka/ummka-install-deb"
cmp "$helper" "$check/usr/lib/Ummka/ummka-install-deb"
diff -qr src-tauri/target/linux-image "$check/usr/lib/Ummka/image"
test -x "$check/usr/lib/Ummka/image/ummka-image-reader"
test -x "$check/usr/lib/Ummka/image/ummka-heif-reader"
diff -qr src-tauri/target/linux-pdf "$check/usr/lib/Ummka/pdf"
test -x "$check/usr/lib/Ummka/pdf/ummka-pdf-reader"
launcher=$(dpkg-deb --fsys-tarfile "$package" | tar -xO usr/share/applications/Ummka.desktop)
if "$register_links"; then
    printf '%s\n' "$launcher" | grep -Fx 'MimeType=x-scheme-handler/ummka'
elif printf '%s\n' "$launcher" | grep -q '^MimeType='; then
    echo 'Local test package advertises an association' >&2
    exit 1
fi
mkdir -p artifacts
if [ "$build_profile" = release ]; then
    cp "$package" "artifacts/ummka-linux-candidate-$arch.deb"
else
    cp "$package" "artifacts/ummka-linux-preview-$arch.deb"
fi
