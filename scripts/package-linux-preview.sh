#!/bin/sh
set -eu

# Cargo resolves relative target directories from the caller; Tauri bundles from src-tauri.
CARGO_TARGET_DIR=$(cargo metadata --manifest-path src-tauri/Cargo.toml --locked --format-version 1 --no-deps |
  node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).target_directory")
export CARGO_TARGET_DIR
# The desktop sound service reads PCM WAV, including on libcanberra desktops.
sounds=src-tauri/target/linux-notification-sounds
mkdir -p "$sounds"
for input in public/sounds/notifications/*.mp3; do
    name=$(basename "$input" .mp3)
    mpg123 -q -w "$sounds/$name.wav" "$input"
done
sh scripts/build-linux-pdf-worker.sh
sh scripts/build-linux-image-reader.sh
# The URI association belongs to the distribution package and its disposable runner.
build_profile=debug
case "${1:-}" in
    '') register_links=false ;;
    --register-links) register_links=true ;;
    --release-with-links) register_links=true; build_profile=release ;;
    *) exit 2 ;;
esac
# Ubuntu and Debian ship different JPEG ABIs. Record the packages that supply this worker's SONAMEs.
check=$(mktemp -d)
trap 'rm -rf "$check"' EXIT
arch=$(dpkg --print-architecture)
libs=$(sh scripts/linux-image-dependencies.sh src-tauri/target/linux-image)
# Only the Ubuntu 24.04 amd64 release build needs a second FFmpeg ABI.
extra=
case "$build_profile:$arch:$libs" in
    release:amd64:*libavcodec60*)
        sh scripts/package-linux-heif.sh "$check/ffmpeg8"
        extra=$(cat "$check/ffmpeg8")
        ;;
esac
config=$(node --input-type=commonjs - "$register_links" "${libs#shlibs:Depends=}" "${extra#shlibs:Depends=}" <<'JS'
const { depends } = require("./src-tauri/tauri.linux.conf.json").bundle.linux.deb;
// Each distribution supplies a matching libavutil through its libavcodec.
// Keep dpkg's version floors and name Mint's extra codec provider explicitly.
const provider = dep => dep.replace(/^libavcodec(\d+)( \(>= [^)]+\))?$/, "$& | libavcodec-extra$1$2");
const imageDeps = process.argv[3].split(", ").map(provider);
if (process.argv[4]) {
    const other = process.argv[4].split(", ").map(provider);
    for (const [oldName, newName] of [["libavcodec60", "libavcodec62"], ["libavutil58", "libavutil60"]]) {
        const index = imageDeps.findIndex(dep => dep.split(" ")[0] === oldName);
        const match = other.find(dep => dep.split(" ")[0] === newName);
        if (index < 0 || !match) throw new Error(`Missing FFmpeg dependency for ${oldName} or ${newName}`);
        imageDeps[index] += " | " + match;
    }
}
const config = { ...JSON.parse(process.env.TAURI_CONFIG || "{}"), bundle: { linux: { deb: { depends: [...depends, ...imageDeps] } } } };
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
profile="$CARGO_TARGET_DIR/$CARGO_BUILD_TARGET/$build_profile"
package="$profile/bundle/deb/Ummka_${version}_${arch}.deb"
test "$(dpkg-deb -f "$package" Package)" = ummka
test "$(dpkg-deb -f "$package" Version)" = "$version"
test "$(dpkg-deb -f "$package" Architecture)" = "$arch"
dpkg-deb --fsys-tarfile "$package" | tar -xO usr/bin/ummka | cmp "$profile/ummka" -
# Compare every license and both native binaries with the verified build inputs.
dpkg-deb --fsys-tarfile "$package" | tar -xf - -C "$check" usr/lib/Ummka/pdf usr/lib/Ummka/image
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
