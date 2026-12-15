#!/bin/sh
set -eu
test "$(uname -m)" = x86_64
# Pin the executables the locked Tauri CLI otherwise downloads on demand.
export XDG_CACHE_HOME="$PWD/.check-tools/appimage-cache"
tools="$XDG_CACHE_HOME/tauri"
mkdir -p "$tools"
base=https://github.com/tauri-apps/binary-releases/releases/download
sh scripts/contract/download-verified.sh "$tools/AppRun-x86_64" \
    "$base/apprun-old/AppRun-x86_64" f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f
sh scripts/contract/download-verified.sh "$tools/linuxdeploy-07333c6-x86_64.AppImage" \
    "$base/linuxdeploy-07333c6/linuxdeploy-x86_64.AppImage" 36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62
sh scripts/contract/download-verified.sh "$tools/linuxdeploy-plugin-appimage.AppImage" \
    https://github.com/linuxdeploy/linuxdeploy-plugin-appimage/releases/download/continuous/linuxdeploy-plugin-appimage-x86_64.AppImage \
    31e9f25d8f6169cd27cf443facf36232f95a47dd890b007adcda375cacc1b098
chmod +x "$tools/AppRun-x86_64" "$tools"/*.AppImage
# AppImage/type2-runtime fedfad51acc2860b2916a1eef32ba4a500ff31ef.
# Without this override appimagetool downloads a new runtime during assembly.
export LDAI_RUNTIME_FILE="$tools/runtime-x86_64"
sh scripts/contract/download-verified.sh "$LDAI_RUNTIME_FILE" \
    https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64 \
    617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
sh scripts/build-linux-resources.sh
version=$(jq -er .version package.json)
if [ "${GITHUB_REF_TYPE:-}" = tag ]; then
    test "v$version" = "$GITHUB_REF_NAME"
fi
# Helpers replace the relative command with the path of their managed copy.
{
    sed 's@^Exec=/usr/bin/@Exec=@' src-tauri/linux/Ummka.desktop.hbs
    printf '\nX-AppImage-Version=%s\n' "$version"
} > src-tauri/target/AppImage.desktop.hbs

# The sandboxed workers clear LD_LIBRARY_PATH. Keep their dependency closure private.
for dir in src-tauri/target/linux-image src-tauri/target/linux-pdf; do
    for worker in "$dir"/ummka-*-reader; do
        ldd "$worker" | awk '$2 == "=>" && $3 ~ /^\// {print $3}' |
        while read -r lib; do
            case ${lib##*/} in
                libc.so.*|libm.so.*|libdl.so.*|libpthread.so.*|librt.so.*|libresolv.so.*|libheif.so.*|libpdfium.so*) continue ;;
            esac
            cp -L "$lib" "$dir/"
        done
        patchelf --force-rpath --set-rpath \$ORIGIN "$worker"
    done
done
id=io.github.muxx.ummka.appimage
links=false
if [ "${1:-}" = --candidate ]; then
    id=muxx.ummka
    links=true
fi
config=$(jq -c --arg id "$id" --argjson links "$links" '
    {identifier:$id,bundle:{linux:{
      deb:{desktopTemplate:"target/AppImage.desktop.hbs"},
      appimage:{bundleMediaFramework:true,files:.bundle.linux.deb.files}
    }}} + (if $links then {plugins:{"deep-link":{desktop:{schemes:["ummka"]}}}} else {} end)
' src-tauri/tauri.linux.conf.json)
# Never let a helper replace a preview with a production release.
unset UPDATE_INFORMATION
if [ "$links" = true ] && [ "${GITHUB_REF_TYPE:-}" = tag ]; then
    export UPDATE_INFORMATION='gh-releases-zsync|muxx|ummka|latest|ummka-linux-amd64.AppImage.zsync'
fi
npm run tauri -- build --ci --bundles appimage --config "$config" -- --locked
mkdir -p artifacts
image=ummka-linux-amd64.AppImage
cp src-tauri/target/release/bundle/appimage/*.AppImage "artifacts/$image"
cd artifacts
# Verify the embedded runtime before executing it. Only .digest_md5 and
# .upd_info are populated by appimagetool in this pinned ELF layout.
cmp -n $((0xe3900)) "$LDAI_RUNTIME_FILE" "$image"
cmp -i $((0xe3d10)) -n "$(($(stat -c %s "$LDAI_RUNTIME_FILE") - 0xe3d10))" "$LDAI_RUNTIME_FILE" "$image"
metadata=$(./"$image" --appimage-updateinformation)
test "$metadata" = "${UPDATE_INFORMATION:-}"
zsyncmake -u "$image" "$image"
./"$image" --appimage-extract >/dev/null
cd squashfs-root
grep -aq __TAURI_BUNDLE_TYPE_VAR_APP usr/bin/ummka
test -s usr/lib/gstreamer-1.0/libgstlibav.so
test -x usr/lib/gstreamer1.0/gstreamer-1.0/gst-plugin-scanner
for worker in usr/lib/Ummka/*/ummka-*-reader; do
    if ldd "$worker" | grep 'not found'; then exit 1; fi
done
desktop-file-validate Ummka.desktop
grep -Fx 'Exec=ummka %u' Ummka.desktop
grep -Fx "X-AppImage-Version=$version" Ummka.desktop
test -s ummka.png
if [ "$links" = true ]; then
    grep -F 'x-scheme-handler/ummka' Ummka.desktop
elif grep -q '^MimeType=' Ummka.desktop; then
    exit 1
fi
test -s Ummka.png
test -x AppRun
test -x usr/lib/Ummka/pdf/ummka-pdf-reader
test -x usr/lib/Ummka/image/ummka-image-reader
test -x usr/lib/Ummka/image/ummka-heif-reader
