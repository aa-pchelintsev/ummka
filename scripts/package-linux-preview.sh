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
mkdir -p "$check/debian/ummka/usr/lib/Ummka/image"
touch "$check/debian/control"
cp src-tauri/target/linux-image/ummka-*-reader src-tauri/target/linux-image/libheif.so.1 "$check/debian/ummka/usr/lib/Ummka/image/"
echo 'libheif 1 ummka' > "$check/debian/shlibs.local"
libs=$(cd "$check" && image=debian/ummka/usr/lib/Ummka/image && \
    dpkg-shlibdeps -O -xlibseccomp2 -xummka -l"$image" "$image"/ummka-*-reader "$image/libheif.so.1")
config=$(node --input-type=commonjs - "$register_links" "${libs#shlibs:Depends=}" <<'JS'
const { depends } = require("./src-tauri/tauri.linux.conf.json").bundle.linux.deb;
// Mint's installer needs the extra codec provider named explicitly. Keep the same ABI and version floor.
const imageDeps = process.argv[3].split(", ").map(dep =>
    dep.replace(/^libavcodec(\d+)( \(>= [^)]+\))?$/, "$& | libavcodec-extra$1$2"));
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
arch=$(dpkg --print-architecture)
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
