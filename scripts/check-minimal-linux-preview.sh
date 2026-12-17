#!/bin/sh
# Run on the Docker host. Mattermost is reachable only on the private fixture network.
set -eu
desktop_image=ubuntu:24.04
draft_photo=card-oriented.jpg
gtk_test=
upgrade=
if [ "$1" = --heic ]; then
    desktop_image=ubuntu:26.04
    draft_photo=card-oriented.heic
elif [ "$1" = --upgrade-from ]; then
    upgrade=$(realpath "${3:?New Debian package}")
else
    gtk_test=$(realpath "${1:?GTK test executable}")
fi
package=$(realpath "${2:?Debian preview package}")
fixture=$(mktemp -d)
project="ummka-preview-$(openssl rand -hex 6)"
desktop="$project-desktop"
UMMKA_FIXTURE_DB_PASSWORD=$(openssl rand -hex 24)
UMMKA_FIXTURE_GITLAB_SECRET=$(openssl rand -hex 24)
UMMKA_FIXTURE_SERVER_IMAGE=$(sh scripts/contract/mattermost-image.sh 12.1.0)
export UMMKA_FIXTURE_DB_PASSWORD UMMKA_FIXTURE_GITLAB_SECRET UMMKA_FIXTURE_SERVER_IMAGE
compose() { docker compose -p "$project" -f scripts/contract/compatibility/compose.yaml -f "$fixture/tls.yaml" "$@"; }
cleanup() {
    docker rm -f "$desktop" >/dev/null 2>&1 || true
    compose down --volumes
    rm -rf "$fixture"
}
trap cleanup EXIT
trap 'exit 1' INT TERM HUP

cat > "$fixture/tls.yaml" <<EOF
services:
  lan:
    image: nginx@sha256:8eb04fe3b385090e9aa02961f77398ad09b6bf33ab07f6669a5bb7acce22c0d3
    depends_on:
      mattermost:
        condition: service_healthy
    volumes:
      - "$PWD/scripts/contract/compatibility/preview-lan.conf:/etc/nginx/nginx.conf:ro"
      - "$fixture/ca.crt:/tls/ca.crt:ro"
      - "$fixture/server.crt:/tls/server.crt:ro"
      - "$fixture/server.key:/tls/server.key:ro"
      - "$fixture/gate:/gate"
  mattermost:
    environment:
      MM_PLUGINSETTINGS_ENABLE: "false"
      MM_SERVICESETTINGS_SITEURL: "https://lan:8065"
      MM_SERVICESETTINGS_CONNECTIONSECURITY: TLS
      MM_SERVICESETTINGS_TLSCERTFILE: /tls/server.crt
      MM_SERVICESETTINGS_TLSKEYFILE: /tls/server.key
    volumes:
      - "$fixture/ca.crt:/tls/ca.crt:ro"
      - "$fixture/server.crt:/tls/server.crt:ro"
      - "$fixture/server.key:/tls/server.key:ro"
EOF
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=Ummka preview test CA' \
    -keyout "$fixture/ca.key" -out "$fixture/ca.crt" 2>/dev/null
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=mattermost' \
    -keyout "$fixture/server.key" -out "$fixture/server.csr" 2>/dev/null
printf '%s\n' 'subjectAltName=DNS:mattermost,DNS:lan' 'extendedKeyUsage=serverAuth' 'basicConstraints=CA:FALSE' > "$fixture/leaf.conf"
openssl x509 -req -in "$fixture/server.csr" -CA "$fixture/ca.crt" -CAkey "$fixture/ca.key" \
    -CAcreateserial -days 1 -extfile "$fixture/leaf.conf" -out "$fixture/server.crt"
# The service runs as a non-root UID. The parent directory is private on the host.
chmod 644 "$fixture/server.key"
mkdir "$fixture/gate"
# Sticky permissions allow the desktop user to remove only its own gate file.
chmod 1777 "$fixture/gate"
compose up -d --wait --wait-timeout 180 lan
password="Aa1!$(openssl rand -hex 20)"
mmctl() { compose exec -T mattermost /mattermost/bin/mmctl --local "$@"; }
# Mattermost promotes its first user. Exercise the desktop as an ordinary member.
mmctl user create --email fixture-admin@example.test --username fixture-admin --password "Aa1!$(openssl rand -hex 20)" --email-verified
mmctl user create --email preview@example.test --username preview --password "$password" --email-verified
mmctl user search preview --json | jq -e '.roles == "system_user"' >/dev/null
mmctl team create --name preview --display-name Preview
mmctl team users add preview preview
mmctl team create --name local --display-name "Local team"
mmctl team users add local preview

mmctl channel create --private --team preview --name dev-test-group --display-name "Link checks"
mmctl channel users add preview:dev-test-group preview
as_preview() { compose exec -T -e SSL_CERT_FILE=/tls/ca.crt mattermost /mattermost/bin/mmctl --config /tmp/link-check/config "$@"; }
printf '%s' "$password" | as_preview auth login https://lan:8065 --name preview --username preview --password-file /dev/stdin
documents="$PWD/scripts/native-http/fixtures/documents"
compose cp "$documents/quarter.csv" mattermost:/tmp/quarter.csv
compose cp "$documents/guide.md" mattermost:/tmp/guide.md
as_preview post create preview:dev-test-group --message "Document reading check" --file /tmp/quarter.csv --file /tmp/guide.md
document_post=$(as_preview post list preview:dev-test-group --number 5 --json | jq -er '.[] | select(.message == "Document reading check") | .id')
as_preview post create preview:dev-test-group --message "Link arrival text"
link_post=$(as_preview post list preview:dev-test-group --number 5 --json | node -p "JSON.parse(require('node:fs').readFileSync(0)).find(p => p.message === 'Link arrival text').id")

# Use the same rotated, scanned and text-limit pages as the Android instrumentation.
node --input-type=module -e 'import { readablePdfFixture } from "./scripts/native-http/pdf.ts"; process.stdout.write(readablePdfFixture())' > "$fixture/pages.pdf"
compose cp "$fixture/pages.pdf" mattermost:/tmp/roadmap.pdf
compose cp "$PWD/scripts/native-http/fixtures/grayscale-scan.pdf" mattermost:/tmp/checklist.pdf
as_preview post create preview:dev-test-group --message "PDF reading check" --file /tmp/roadmap.pdf
pdf_post=$(as_preview post list preview:dev-test-group --number 5 --json | node -p "JSON.parse(require('node:fs').readFileSync(0)).find(p => p.message === 'PDF reading check').id")
as_preview post create preview:dev-test-group --reply-to "$pdf_post" --message "Scanned checklist" --file /tmp/checklist.pdf
compose cp "$PWD/scripts/native-http/fixtures/attachment-images/gallery-stripes.png" mattermost:/tmp/panorama.png
compose cp "$PWD/scripts/native-http/fixtures/attachment-images/preview.jpg" mattermost:/tmp/panels.jpg
compose cp "$PWD/scripts/native-http/fixtures/attachment-images/two-frames.gif" mattermost:/tmp/two-frames.gif
as_preview post create preview:dev-test-group --message "Gallery check" --file /tmp/panorama.png --file /tmp/panels.jpg --file /tmp/two-frames.gif
photo_post=$(as_preview post list preview:dev-test-group --number 5 --json | node -p "JSON.parse(require('node:fs').readFileSync(0)).find(p => p.message === 'Gallery check').id")
compose cp "$PWD/scripts/native-http/fixtures/video-seek.mp4" mattermost:/tmp/clip.mp4
compose cp "$PWD/scripts/native-http/fixtures/attachment-images/preview.jpg" mattermost:/tmp/video-neighbor.jpg
as_preview post create preview:dev-test-group --message "Video playback check" --file /tmp/clip.mp4 --file /tmp/video-neighbor.jpg
video_post=$(as_preview post list preview:dev-test-group --number 5 --json | jq -er '.[] | select(.message == "Video playback check") | .id')
docker run -d --name "$desktop" -v "$package:/tmp/ummka.deb:ro" \
    ${UMMKA_APT_CACHE:+-v "$UMMKA_APT_CACHE:/ummka-apt"} \
    -v "$fixture/pages.pdf:/tmp/ummka-fixture-pages.pdf:ro" \
    -v "$fixture/gate:/gate" -v "$fixture/ca.crt:/usr/local/share/ca-certificates/ummka-test.crt:ro" \
    -v "$PWD/scripts/native-http/fixtures/attachment-images/camera-size.heic:/tmp/ummka-camera-size.heic:ro" \
    -e PREVIEW_DRAFT_PHOTO="$draft_photo" \
    -v "$PWD/scripts/native-http/fixtures/attachment-images/$draft_photo:/home/ubuntu/$draft_photo:ro" \
    -v "$PWD/scripts/native-http/fixtures/clip.mp4:/tmp/clip.mp4:ro" \
    -v "$PWD/scripts/check-minimal-linux-links.sh:/tmp/check-links.sh:ro" \
    -v "$PWD/scripts/check-linux-wayland-drop.sh:/tmp/check-wayland-drop.sh:ro" \
    -v "$PWD/scripts/update-ubuntu-apt.sh:/tmp/update-ubuntu-apt.sh:ro" \
    -v "$PWD/scripts/check-linux-entry-form.js:/tmp/check-entry.js:ro" "$desktop_image" sleep infinity >/dev/null
if [ -n "$upgrade" ]; then
    docker cp "$upgrade" "$desktop:/tmp/update.deb"
elif [ -n "$gtk_test" ]; then
    docker cp "$gtk_test" "$desktop:/tmp/gtk-test"
fi
docker exec "$desktop" sh /tmp/update-ubuntu-apt.sh -qq
if [ -n "${GITHUB_ACTIONS:-}" ] && [ -n "${UMMKA_APT_CACHE:-}" ]; then
    # The preceding codec check seeded gdebi-core for each Ubuntu release.
    # A missing file can log a local Get before falling back to HTTP.
    docker exec -w /tmp "$desktop" apt-get download gdebi-core hello > "$fixture/downloads.log"
    cat "$fixture/downloads.log"
    grep -Eq '^Get:[0-9]+ file:/ummka-apt .* gdebi-core ' "$fixture/downloads.log"
    if grep -Eq '^Get:[0-9]+ https?:.* gdebi-core ' "$fixture/downloads.log"; then exit 1; fi
    grep -Eq '^Get:[0-9]+ https?:.* hello ' "$fixture/downloads.log"
fi
docker exec "$desktop" sh -ec '
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/ummka.deb time gstreamer1.0-tools xvfb xauth xdotool dbus-x11 gjs gir1.2-gtk-3.0 gir1.2-atspi-2.0 at-spi2-core gnome-keyring libsecret-tools openbox x11-utils curl sqlite3 libglib2.0-bin
    sh /tmp/update-ubuntu-apt.sh --save
    update-ca-certificates
'
docker exec --user ubuntu "$desktop" sh -ec '
    # The fixture has 15 H.264 frames. The installed deb provides the decoder.
    gst-launch-1.0 -q filesrc location=/tmp/clip.mp4 ! decodebin ! videoconvert ! video/x-raw,format=RGB,width=64,height=48 ! filesink location=/tmp/clip.rgb
    test "$(wc -c < /tmp/clip.rgb)" -eq "$((15 * 64 * 48 * 3))"
'
docker network connect "${project}_default" "$desktop"
card_post=
card_reply=
run_stages() {
    docker exec -i --user ubuntu -e PREVIEW_PASSWORD="$password" -e PREVIEW_LINK_POST="$link_post" -e PREVIEW_DOCUMENT_POST="$document_post" -e PREVIEW_PDF_POST="$pdf_post" -e PREVIEW_PHOTO_POST="$photo_post" -e PREVIEW_CARD_POST="$card_post" -e PREVIEW_CARD_REPLY="$card_reply" -e PREVIEW_VIDEO_POST="$video_post" -e PREVIEW_STAGES="$*" "$desktop" sh -ec '
    export XDG_RUNTIME_DIR=$(mktemp -d) GTK_MODULES=gail:atk-bridge GDK_BACKEND=x11 LANG=C.UTF-8
    exec xvfb-run -a -s "-screen 0 1280x1024x24 -noreset" dbus-run-session -- sh -es
' <<'SESSION'
dbus-update-activation-environment DISPLAY XAUTHORITY XDG_RUNTIME_DIR
if [ "$PREVIEW_STAGES" = sign-in ]; then
    touch /gate/closed
fi
if [ "$PREVIEW_STAGES" = sign-in ] && [ -f /tmp/gtk-test ]; then
    /tmp/gtk-test password_page::view::tests::maps_password_and_code_at_full_width_without_resizing --exact --ignored > /tmp/gtk.log || { cat /tmp/gtk.log; exit 1; }
    grep -F "1 passed; 0 failed" /tmp/gtk.log
fi
mkdir -m 700 "$XDG_RUNTIME_DIR/keyring"
printf %s preview-keyring | gnome-keyring-daemon --unlock --control-directory="$XDG_RUNTIME_DIR/keyring"
gnome-keyring-daemon --start --components=secrets --control-directory="$XDG_RUNTIME_DIR/keyring"
if [ "$PREVIEW_STAGES" = wayland-drop ]; then exec timeout 100 sh /tmp/check-wayland-drop.sh; fi
if [ "$PREVIEW_STAGES" = external-links ]; then exec sh /tmp/check-links.sh; fi
for stage in $PREVIEW_STAGES; do
    if [ "$stage" = history-reset-close ]; then
        openbox --sm-disable >/tmp/close-wm.log 2>&1 &
        wm=$!
        timeout 15 sh -c 'until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id #"; do sleep .1; done'
        # Seed the only disposable profile with a local-only draft while the app is closed.
        set -- "${XDG_DATA_HOME:-$HOME/.local/share}"/*/history/*.sqlite
        test "$#" -eq 1
        test -f "$1"
        db=$1
        sqlite3 "$db" "PRAGMA foreign_keys=ON; INSERT INTO composer_draft(channel_id,root_id,message,revision) VALUES ('abcdefghijklmnopqrstuvwxyz','','keep when closing',lower(hex(randomblob(16))));"
        secret-tool clear xdg:schema io.github.muxx.ummka.Session installation https://lan:8065
    fi
    echo "Checking installed preview: $stage"
    xdotool getdisplaygeometry
    case "$stage" in
        card-image) card_target=$PREVIEW_CARD_POST ;;
        card-image-thread|card-image-restored) card_target=$PREVIEW_CARD_REPLY ;;
        *) card_target= ;;
    esac
    if [ -n "$card_target" ]; then
        openbox --sm-disable >/tmp/card-wm.log 2>&1 &
        wm=$!
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$card_target" &
    elif [ "$stage" = prepare-upgrade ]; then
        openbox --sm-disable >/tmp/upgrade-wm.log 2>&1 &
        wm=$!
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_LINK_POST" &
    elif [ "$stage" = documents ]; then
        openbox --sm-disable >/tmp/documents-wm.log 2>&1 &
        wm=$!
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_DOCUMENT_POST" &
    elif [ "$stage" = video ]; then
        # A manual HTTP proxy with no exceptions would receive localhost traffic from a default WebView.
        export XDG_CURRENT_DESKTOP=GNOME GIO_USE_PROXY_RESOLVER=gnome GSETTINGS_BACKEND=keyfile
        gsettings set org.gnome.system.proxy.http host lan
        gsettings set org.gnome.system.proxy.http port 18080
        gsettings set org.gnome.system.proxy use-same-proxy false
        gsettings set org.gnome.system.proxy ignore-hosts "[]"
        gsettings set org.gnome.system.proxy mode manual
        gjs -c 'const proxy = imports.gi.Gio.ProxyResolver.get_default().lookup("http://127.0.0.1:12345/", null); if (proxy[0] !== "http://lan:18080") throw Error("Manual HTTP proxy is inactive");'
        test "$(curl --noproxy "" --proxy http://lan:18080 -sS -o /dev/null -w '%{http_code}' http://127.0.0.1/test-proxy)" = 502
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_VIDEO_POST" &
    elif [ "$stage" = photo-gallery ]; then
        openbox --sm-disable >/tmp/photo-wm.log 2>&1 &
        wm=$!
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_PHOTO_POST" &
    elif [ "$stage" = clipboard-thread ] || [ "$stage" = clipboard-edit ] || [ "$stage" = file-drop-thread ]; then
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_PDF_POST" &
    elif [ "$stage" = pdf-card ] || [ "$stage" = draft-gallery ]; then
        openbox --sm-disable >/tmp/pdf-wm.log 2>&1 &
        wm=$!
        /usr/bin/ummka "ummka://lan:8065/preview/pl/$PREVIEW_PDF_POST" &
    else
        /usr/bin/ummka &
    fi
    pid=$!
    trap 'kill "$pid" 2>/dev/null || true' EXIT
    timeout 240 gjs /tmp/check-entry.js "$pid" "$stage"
    if [ "$stage" = prepare-upgrade ]; then
        # The editor updates before the asynchronous local write commits.
        timeout 20 sh -ec '
            set -- "$HOME"/.local/share/muxx.ummka/history/*.sqlite
            test "$#" -eq 1 && test -f "$1" || exit 1
            until sqlite3 -readonly "$1" "SELECT message FROM composer_draft" | grep -Fx "Draft before upgrade"; do sleep .1; done
        '
    fi
    if [ "$stage" = history-reset-close ] || [ "$stage" = history-handoff-close ]; then
        if [ "$stage" = history-handoff-close ]; then
            # Hold the profile writer only after the form has opened.
            exec 9>"${db%/history/*}/session-writes.lock"
            flock -x 9
            issued=$(grep -cx 200 /gate/logins.log)
            timeout 30 gjs /tmp/check-entry.js "$pid" submit-before-close
            timeout 20 sh -c 'until [ "$(grep -cx 200 /gate/logins.log)" -gt "$1" ]; do sleep .1; done' sh "$issued"
        fi
        previous=$(grep -c '^POST 200 .* OK$' /gate/logouts.log 2>/dev/null || true)
        # Prime the delay only for the first close. Count a completed POST for each close.
        if [ "$stage" = history-reset-close ]; then
            curl -sS -o /dev/null https://lan:8065/api/v4/users/logout
        fi
        window=$(xdotool getactivewindow)
        test "$(xdotool getwindowpid "$window")" = "$pid"
        xdotool key alt+F4
        # The writer stays locked until both process exit and confirmed revocation.
        timeout 40 tail --pid="$pid" -f /dev/null
        wait "$pid"
        cat /gate/logouts.log
        test "$(grep -c '^POST 200 .* OK$' /gate/logouts.log)" -eq "$((${previous:-0} + 1))"
        grep -qx 'POST 200 DELAYED OK' /gate/logouts.log
        test "$(sqlite3 -readonly "$db" "SELECT count(*) FROM composer_draft WHERE message='keep when closing'")" -eq 1
        if [ "$stage" = history-handoff-close ]; then
            flock -u 9
            exec 9>&-
            kill "$wm"
            wait "$wm" || true
        fi
    else
        kill "$pid"
        wait "$pid" || test "$?" -eq 143
    fi
    if [ "$stage" = pdf-card ]; then cmp /tmp/ummka-fixture-pages.pdf /tmp/saved-roadmap.pdf; fi
    if [ "$stage" = prepare-upgrade ] || [ "$stage" = photo-gallery ] || [ "$stage" = pdf-card ] || [ "$stage" = draft-gallery ] || [ "$stage" = documents ] || [ -n "$card_target" ]; then
        kill "$wm"
        wait "$wm" || true
    fi
    trap - EXIT
done
SESSION
}

wait_for_gallery() {
    attempts=0
    while [ ! -f "$fixture/gate/$1" ]; do
        kill -0 "$gallery" || return 1
        [ "$attempts" -lt 90 ] || return 1
        sleep 1
        attempts=$((attempts + 1))
    done
}

check_draft_gallery() {
    # Hold the private ingress only while choosing the file and reading its local pixels.
    # The desktop signals each transition, so the test also works on a slow runner.
    run_stages draft-gallery &
    gallery=$!
    wait_for_gallery chooser-open
    compose pause lan
    touch "$fixture/gate/upload-held"
    if ! wait_for_gallery local-photo-visible; then
        compose unpause lan
        wait "$gallery" || true
        exit 1
    fi
    compose unpause lan
    wait "$gallery"
}

# The private network reaches Mattermost but supplies no default route.
docker network disconnect bridge "$desktop"
run_stages sign-in
if [ "$1" = --heic ]; then
    docker network connect bridge "$desktop"
    run_stages choose-team
    check_draft_gallery
    mkdir -p artifacts/draft-gallery
    cp "$fixture/gate/draft-gallery-1180.png" artifacts/draft-gallery/heic-1180.png
    echo 'The installed Ubuntu 26.04 application displayed the oriented HEIC before upload.'
    exit 0
fi
if [ -n "$upgrade" ]; then
    docker network connect bridge "$desktop"
    run_stages choose-team prepare-upgrade
    docker network disconnect "${project}_default" "$desktop"
    docker network disconnect bridge "$desktop"
    run_stages verify-upgrade
    docker network connect bridge "$desktop"
    docker exec "$desktop" sh -ec '
        old=$(dpkg-query -W -f="\${Version}" ummka)
        new=$(dpkg-deb -f /tmp/update.deb Version)
        dpkg --compare-versions "$old" lt "$new"
        DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends /tmp/update.deb
        test "$(dpkg-query -W -f="\${Version}" ummka)" = "$new"
        dpkg --verify ummka > /tmp/verify
        test ! -s /tmp/verify
    '
    docker network disconnect bridge "$desktop"
    run_stages verify-upgrade
    echo 'Linux upgrade retained the signed account, cached message and unsent draft offline.'
    exit 0
fi
docker network disconnect "${project}_default" "$desktop"
docker exec --user ubuntu "$desktop" sh -ec '
    pdf_profile=$(mktemp -d)
    export XDG_DATA_HOME="$pdf_profile/data" XDG_CONFIG_HOME="$pdf_profile/config" XDG_CACHE_HOME="$pdf_profile/cache"
    export UMMKA_HEIF_TEST_PHOTO="$pdf_profile/example.heic"
    tar -xOzf /usr/lib/Ummka/image/libheif-source/libheif-*.tar.gz --wildcards "*/examples/example.heic" > "$UMMKA_HEIF_TEST_PHOTO"
    tar -xOzf /usr/lib/Ummka/image/libheif-source/libheif-*.tar.gz --wildcards "*/tests/data/lightning_mini.heif" > "$pdf_profile/compact.heic"
    for photo in "$UMMKA_HEIF_TEST_PHOTO" "$pdf_profile/compact.heic" /tmp/ummka-camera-size.heic; do
        /usr/bin/time -f "HEIC ${photo##*/}: %e s, %M KiB peak RSS" \
            /usr/lib/Ummka/image/ummka-heif-reader 128 128 original < "$photo" > /dev/null
    done
    for check in pdf::linux::image::tests::installed_heic_photos \
        pdf::linux::image::tests::installed_apng_posters \
        pdf::linux::image::tests::installed_gif_frames \
        pdf::linux::image::tests::installed_webp_frames \
        pdf::linux::image::tests::installed_original_images pdf::linux::image::tests::installed_images \
        rest_ipc::image_resource::linux_tests::installed_failed_heic_preview_keeps_upload_bytes \
        rest_ipc::image_resource::linux_tests::installed_selected_draft_revokes_active_frame \
        rest_ipc::image_pixels::linux_tests::installed_account_image_lifetime \
        pdf::linux::raster_tests::installed_image_scan pdf::linux::raster_tests::installed_regions \
        pdf::linux::tests::installed_document pdf::linux::tests::installed_pages \
        rest_ipc::pdf::lifecycle_tests::installed_close_and_logout_interrupt_raster_delivery \
        rest_ipc::pdf::lifecycle_tests::installed_reader_exit_releases_the_open_resource \
        rest_ipc::pdf::lifecycle_tests::installed_pending_open_is_cancelled_by_its_caller \
        rest_ipc::pdf::lifecycle_tests::installed_draft_opens_and_revocation_cancels_the_reader \
        rest_ipc::pdf::lifecycle_tests::installed_draft_revocation_interrupts_final_history_check \
        rest_ipc::pdf::lifecycle_tests::installed_close_reaps_while_blocking_io_is_busy; do
        xvfb-run -a /tmp/gtk-test "$check" --exact --ignored > /tmp/pdf.log || { cat /tmp/pdf.log; exit 1; }
        grep -F "1 passed; 0 failed" /tmp/pdf.log
    done
'
run_stages saved-teams
docker network connect "${project}_default" "$desktop"
docker network connect bridge "$desktop"
run_stages choose-team restore history-reset-close history-handoff-close history-reset
echo 'The installed package read teams over the LAN, restored them offline, and reopened Town Square.'
docker exec "$desktop" sh -ec 'DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends sway'
run_stages wayland-drop
run_stages external-links
run_stages documents
for name in quarter.csv guide.md; do
    docker cp "$desktop:/tmp/saved-$name" "$fixture/saved-$name"
    cmp "$documents/$name" "$fixture/saved-$name"
done
run_stages clipboard-edit clipboard clipboard-thread
run_stages video
# Only the explicit control request reached the proxy during playback and seeking.
test "$(cat "$fixture/gate/media-proxy.log")" = 502
run_stages file-drop file-drop-thread photo-gallery pdf-card
docker cp "$desktop:/tmp/saved-animation.gif" "$fixture/saved-animation.gif"
cmp scripts/native-http/fixtures/attachment-images/two-frames.gif "$fixture/saved-animation.gif"
check_draft_gallery
mkdir -p artifacts/draft-gallery
cp "$fixture"/gate/draft-gallery-*.png artifacts/draft-gallery/
docker network disconnect "${project}_default" "$desktop"
docker network disconnect bridge "$desktop"
run_stages pdf-offline photo-offline

docker network connect "${project}_default" "$desktop"
docker network connect bridge "$desktop"
# Exercise the integration’s normal entry point with two real files in this private channel.
gallery_post=$(as_preview post list preview:dev-test-group --number 12 --json | jq -ce --arg id "$photo_post" '.[] | select(.id == $id)')
hook=$(mmctl webhook create-incoming --user "$(echo "$gallery_post" | jq -er .user_id)" \
    --channel "$(echo "$gallery_post" | jq -er .channel_id)" --display-name "Linux card fixture" --lock-to-channel --json | jq -er .id)
publish_card() {
    echo "$gallery_post" | jq -c --arg name "$1" --arg root "$2" '{
        text: $name, root_id: $root, attachments: [{title: $name,
        image_url: ("https://lan:8065/api/v4/files/" + (.metadata.files[] | select(.name == "panels.jpg") | .id)),
        thumb_url: ("https://lan:8065/api/v4/files/" + (.metadata.files[] | select(.name == "panorama.png") | .id))}]}' |
        docker exec -i "$desktop" curl -fsS -H 'Content-Type: application/json' --data-binary @- "https://lan:8065/hooks/$hook" >/dev/null
    as_preview post list preview:dev-test-group --number 12 --json | jq -er --arg name "$1" --arg root "$2" '.[] | select(.message == $name and (.root_id // "") == $root) | .id'
}
card_post=$(publish_card "Build report" "")
card_reply=$(publish_card "Reply report" "$card_post")
card_channel=$(echo "$gallery_post" | jq -er .channel_id)
card_version=$(as_preview post list preview:dev-test-group --number 12 --json |
    jq -er --arg id "$card_reply" '.[] | select(.id == $id) | .update_at')
check_card_read() {
    docker exec --user ubuntu -e PREVIEW_PASSWORD="$password" -e PREVIEW_CARD_CHANNEL="$card_channel" \
        -e PREVIEW_CARD_REPLY="$card_reply" -e PREVIEW_CARD_VERSION="$card_version" \
        -e PREVIEW_CARD_ACCESS="$1" "$desktop" sh -ec '
        /tmp/gtk-test rest::card_image_sources::raster::tests::installed_private_card_access --exact --ignored >/tmp/card-access.log || { cat /tmp/card-access.log; exit 1; }
        grep -F "1 passed; 0 failed" /tmp/card-access.log || { cat /tmp/card-access.log; exit 1; }
    '
}
check_card_read allowed
run_stages card-image card-image-thread &
card_check=$!
# The timeout child receives the marker and process ID as positional arguments.
# shellcheck disable=SC2016
timeout 150 sh -ec 'until test -f "$1"; do kill -0 "$2"; sleep .1; done' sh "$fixture/gate/card-view-open" "$card_check"
mmctl channel users remove preview:dev-test-group preview
wait "$card_check"
check_card_read denied
docker cp "$desktop:/tmp/saved-card-original.jpg" "$fixture/card-original.jpg"
cmp "$fixture/card-original.jpg" scripts/native-http/fixtures/attachment-images/preview.jpg

# Reopen the same reply with the same profile that observed the removal.
mmctl channel users add preview:dev-test-group preview
check_card_read allowed
run_stages card-image-restored
