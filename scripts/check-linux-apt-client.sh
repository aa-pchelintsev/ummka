#!/usr/bin/env bash
# Called over stdin only inside the disposable, network-isolated test image.
set -euo pipefail
test -f /.dockerenv
test -f /fixtures/second/apt/ummka.sources
test -x /fixtures/probe
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
apt --version
mkdir -p /etc/apt/keyrings /srv/test
cp -r /fixtures/first/apt /fixtures/extra /fixtures/distro /fixtures/foreign /srv/test/
cd /srv/test
mv /etc/apt/sources.list.d/*.sources /tmp/
cp apt/ummka.gpg /etc/apt/keyrings/
cp apt/ummka.pref /etc/apt/preferences.d/
sed 's|https://127.0.0.1/|http://127.0.0.1:17829/|' apt/ummka.sources >/etc/apt/sources.list.d/ummka.sources
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] http://127.0.0.1:17829/extra ./' >/etc/apt/sources.list.d/extra.list
perl -Mstrict -MIO::Socket::INET -e '
    my $server = IO::Socket::INET->new(LocalAddr=>"127.0.0.1", LocalPort=>17829, Listen=>4) or die;
    $|=1;
    open my $ready, ">", "/tmp/ready" or die;
    close $ready;
    while(my $client=$server->accept()) {
        my $req=<$client> || "";
        while (<$client>) {last if /^\r?\n$/}
        my ($name)=$req =~ m{^GET /((?:apt|extra|distro|foreign|github)/[a-zA-Z0-9._/-]+) HTTP/};
        if (!$name || $name =~ /\.\./ || !-f $name) {
            print $client "HTTP/1.0 404 Not Found\r\n\r\n";
            next;
        }
        print "$name\n";
        if (-e "/tmp/offline-index" && $name eq "apt/dists/stable/InRelease") {
            close $client;
            next;
        }
        if ((-e "/tmp/offline-deb" && $name =~ m{^apt/pool/.*[.]deb$}) ||
            (-e "/tmp/offline-dep" && $name =~ m{^(?:distro|extra)/.*[.]deb$})) {
            print $client "HTTP/1.0 503 Service Unavailable\r\n\r\n";
            next;
        }
        if ((-e "/tmp/redirect-index" && $name eq "apt/dists/stable/InRelease") ||
            (-e "/tmp/redirect" && $name =~ m{^apt/pool/.*[.]deb$})) {
            my $target = $name =~ /InRelease$/ ? "same-index" : "same-version.deb";
            print $client "HTTP/1.0 302 Found\r\nLocation: http://localhost:17829/foreign/$target\r\n\r\n";
            next;
        }
        # Stop the first transfer long enough to attempt a normal system upgrade.
        if ($name =~ m{^apt/pool/.*[.]deb$} && -e "/tmp/pause-transfer") {
            open my $signal, ">", "/tmp/in-transfer" or die;
            close $signal;
            for (1..200) { last unless -e "/tmp/pause-transfer"; select undef,undef,undef,0.1 }
        }
        if ($name =~ /\.deb$/) {
            for my $file (glob "/proc/[0-9]*/status") {
                open my $stats, "<", $file or next;
                next unless <$stats> =~ /^Name:\s+http\s*$/;
                while (<$stats>) {print "$name uid=$1\n" if /^Uid:\s+\d+\s+(\d+)/}
            }
        }
        open my $in, "<", $name or die;
        local $/;
        my $body=<$in>;
        print $client "HTTP/1.0 200 OK\r\nContent-Length: ".length($body)."\r\n\r\n", $body;
    }
' >/tmp/requests &
server=$!
trap 'kill "$server"' EXIT
until test -f /tmp/ready; do kill -0 "$server"; sleep 0.05; done
update() { apt-get update -qq --error-on=any; }
candidate() { apt-cache policy "$1" | awk '/Candidate:/ {print $2}'; }
update
test "$(candidate ummka)" = 1.0.9
test "$(candidate ummka-apt-dep)" = '(none)'
# Simulate a user who installed the first DEB before adding the repository.
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
cp -r /fixtures/second/apt/. apt/
# Obtain dependencies from a different, trusted system source.
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] http://localhost:17829/distro ./' > /etc/apt/sources.list.d/distro.list
update
test "$(candidate ummka)" = 1.0.10
grep -q '/by-hash/SHA256/' /tmp/requests
apt-cache policy ummka | grep '9.0.0 -1'
# A broken mirror must not be able to substitute a DEB of the same size.
archive=apt/pool/main/ummka_1.0.10_amd64.deb
printf 'X' | dd of="$archive" bs=1 count=1 conv=notrunc status=none
if (cd /tmp && apt-get download ummka) >/tmp/out 2>&1; then echo 'Accepted modified DEB' >&2; exit 1; fi
grep -iq 'hash sum mismatch' /tmp/out
cp "/fixtures/second/$archive" "$archive"
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
apt-mark hold ummka >/dev/null
apt -s upgrade >/tmp/held
if grep -q '^Inst ummka ' /tmp/held; then exit 1; fi
test "$(apt-mark showhold)" = ummka
apt-mark unhold ummka >/dev/null
probe() {
    /fixtures/probe --exact repository::tests::inside_offline_container --nocapture
}
check() {
    UMMKA_APT_PROBE="$1" setpriv --reuid=nobody --regid=nogroup --clear-groups \
        /fixtures/probe --exact repository::tests::inside_offline_container --nocapture
}
if [[ ${UMMKA_APT_SPACE:-} == 1 ]]; then
    UMMKA_APT_PROBE=space probe
    test "$(cat /usr/share/ummka/version)" = 1.0.9
    test ! -f /limited/data
    echo 'Disk full during dpkg unpack reported correctly.'
    exit 0
fi
source_file=/etc/apt/sources.list.d/ummka.sources
key_file=/etc/apt/keyrings/ummka.gpg
pin_file=/etc/apt/preferences.d/ummka.pref
check configured
mv "$source_file" /tmp/original
check unconfigured
mv "$pin_file" /tmp/ummka.pref
check configured
mv "$key_file" /tmp/ummka.gpg
check standalone
ln -s /missing-source "$source_file"
check configured
unlink "$source_file"
chmod 0700 /etc/apt/keyrings
check configured
chmod 0755 /etc/apt/keyrings
mv /tmp/ummka.pref "$pin_file"
check configured
mv "$pin_file" /tmp/ummka.pref
cp /tmp/original "$source_file"
check configured
check unconfigured
mv /tmp/ummka.gpg "$key_file"
check unconfigured
mv /tmp/ummka.pref "$pin_file"
echo 'Trusted: yes' >> "$source_file"
check invalid
mv /tmp/original "$source_file"
# A root-owned, group-writable parent is enough to reject an otherwise valid source.
requests=$(wc -l </tmp/requests)
for entry in "$source_file" "$pin_file" "$key_file"; do
    mode=$(stat -c %a "$entry")
    chmod 0600 "$entry"
    check permissions
    UMMKA_APT_PROBE=permissions-changed probe
    chmod "$mode" "$entry"
done
for entry in "$source_file" "$pin_file"; do
    cp "$entry" /tmp/before-invalid
    printf '\377' >> "$entry"
    check invalid
    mv /tmp/before-invalid "$entry"
done
for entry in /etc/apt/sources.list.d /etc/apt/keyrings/ummka.gpg; do
    mode=$(stat -c %a "$entry")
    chmod g+w "$entry"
    check permissions
    UMMKA_APT_PROBE=permissions-changed probe
    chmod "$mode" "$entry"
done
test "$(wc -l </tmp/requests)" = "$requests"
echo 'APT::Update::Post-Invoke-Success { "touch /tmp/unwanted-hook"; };' >/etc/apt/apt.conf.d/99check
check check
test ! -f /tmp/unwanted-hook
mv /etc/apt/apt.conf.d/99check /tmp/
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$before"
apt upgrade -y --no-install-recommends >/tmp/upgrade
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(dpkg-query -W -f='${db:Status-Status} ${Version}' ummka)" = 'installed 1.0.10'
test -z "$(dpkg --verify ummka)"
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
grep -q "ummka_1.0.10_amd64.deb uid=$(id -u _apt)$" /tmp/requests
UMMKA_APT_PROBE=external probe
echo 'APT::Get::Force-Yes "true";' >/etc/apt/apt.conf.d/99force
UMMKA_APT_PROBE=older probe
mv /etc/apt/apt.conf.d/99force /tmp/
test "$(cat /usr/share/ummka/version)" = 1.0.10
check current
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
# Reset only the synthetic fixtures to test the in-app path independently.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
apt-mark hold ummka >/dev/null
UMMKA_APT_PROBE=held probe
apt-mark unhold ummka >/dev/null
# An interrupted system transaction must not run a third-party postinst.
dpkg --unpack /fixtures/ummka-unrelated-1.0.0.deb >/dev/null
UMMKA_APT_PROBE=pending probe
test "$(dpkg-query -W -f='${db:Status-Status}' ummka-unrelated)" = unpacked
test ! -e /tmp/configured-unrelated
dpkg --configure ummka-unrelated >/dev/null
test -e /tmp/configured-unrelated
UMMKA_APT_PROBE=busy probe
# Conversely, an existing system download blocks the helper before its first GET.
UMMKA_APT_PROBE=archive-lock probe &
holder=$!
until test -f /tmp/cache-locked; do kill -0 "$holder"; sleep 0.1; done
UMMKA_APT_PROBE=archive-busy probe
rm /tmp/cache-locked
wait "$holder"
UMMKA_APT_PROBE=changed probe
UMMKA_APT_PROBE=setup-changed probe
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] http://localhost:17829/foreign ./' > /etc/apt/sources.list.d/00-foreign.list
update
UMMKA_APT_PROBE=foreign probe
# The approved source first must not allow a fallback to identical bytes.
mv /etc/apt/sources.list.d/{00,zz}-foreign.list
update
mv "$archive" /tmp/unavailable
UMMKA_APT_PROBE=foreign probe
mv /tmp/unavailable "$archive"
mv /etc/apt/sources.list.d/zz-foreign.list /tmp/
distro_file=/etc/apt/sources.list.d/distro.list
sed -i 's|http://localhost:17829/distro|file:/srv/test/distro|' "$distro_file"
update
UMMKA_APT_PROBE=local probe
sed -i 's|file:/srv/test/distro|http://localhost:17829/distro|' "$distro_file"
update
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
# Neither signed indexes nor packages may redirect to a different host.
cp apt/dists/stable/InRelease foreign/same-index
touch /tmp/redirect-index
check redirect-index
rm /tmp/redirect-index
touch /tmp/redirect
UMMKA_APT_PROBE=redirect-deb probe
rm /tmp/redirect
test "$(grep -c '^foreign/same-' /tmp/requests)" = 0
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 2))"
test "$(cat /usr/share/ummka/version)" = 1.0.9
UMMKA_APT_PROBE=wrong-key probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version
# The final APT hook must reject a replacement between verification and dpkg.
cat >/etc/apt/apt.conf.d/99probe <<'EOF'
DPkg::Pre-Install-Pkgs { "ln -sf /dev/null $UMMKA_ARCHIVE"; };
EOF
UMMKA_APT_PROBE=replaced probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
test ! -f /usr/share/ummka-apt-dep/version
# Record the real dpkg input and make the shared cache contain same-size junk.
cat >/etc/apt/apt.conf.d/99probe <<'EOF'
APT::Install-Suggests "true";
APT::Install-Recommends-Sections { "ummka-test"; };
DPkg::Pre-Install-Pkgs { "cat >/tmp/paths && sha256sum $UMMKA_ARCHIVE >/tmp/digest"; };
EOF
# An administrator's optional dependencies apply to system upgrades only.
apt-get -s --no-install-recommends install --only-upgrade ummka:amd64=1.0.10 >/tmp/optional
grep -q '^Inst ummka-suggested ' /tmp/optional
truncate -s "$(stat -c %s "$archive")" /var/cache/apt/archives/ummka_1.0.10_amd64.deb
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
# A concurrent package manager must fail before either one fetches a second DEB.
touch /tmp/pause-transfer
UMMKA_APT_PROBE=install probe &
installer=$!
until test -f /tmp/in-transfer; do kill -0 "$installer"; sleep 0.1; done
if timeout 10 apt -y --download-only upgrade >/tmp/competing 2>&1; then exit 1; fi
grep -Fq /var/cache/apt/archives/lock /tmp/competing
rm /tmp/pause-transfer
wait "$installer"
test ! -e /usr/share/ummka-suggested/version
test ! -e /usr/share/ummka-recommended/version
test "$(grep -Ec 'ummka-(suggested|recommended).*\.deb$' /tmp/requests)" = 0
mv /etc/apt/apt.conf.d/99probe /tmp/
test "$(cut -d' ' -f1 /tmp/digest)" = "$(sha256sum "$archive" | cut -d' ' -f1)"
grep -Fxq -- "$(cut -d' ' -f3 /tmp/digest)" /tmp/paths
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(cat /usr/share/ummka-unrelated/version)" = 1.0.0
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
test "$(grep -c '^foreign/.*[.]deb$' /tmp/requests)" = 0
test "$(grep '^apt/pool/.*[.]deb uid=' /tmp/requests | tail -n 1)" = "apt/pool/main/ummka_1.0.10_amd64.deb uid=$(id -u _apt)"
test -z "$(dpkg --verify ummka)"
echo 'Unprivileged check, external upgrade and scoped installation passed.'
# Alternate transport with both a current signed index and no usable list.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
mkdir -p github/v1.0.10
asset=github/v1.0.10/ummka-linux-amd64.deb
url="http://127.0.0.1:17829/$asset"
digest=$(sha256sum "$archive" | cut -d' ' -f1)
signature=$(awk '/^X-Ummka-Signature: / {print $2}' apt/dists/stable/main/binary-amd64/Packages)
echo "{\"tag_name\":\"v1.0.10\",\"assets\":[{\"name\":\"ummka-linux-amd64.deb\",\"browser_download_url\":\"$url\",\"digest\":\"sha256:$digest\"}]}" >github/latest
echo "{\"version\":\"1.0.10\",\"platforms\":{\"linux-x86_64\":{\"url\":\"$url\",\"signature\":\"$signature\"}}}" >github/v1.0.10/latest.json
cp "$archive" "$asset"
UMMKA_APT_PROBE=github-mismatch probe
UMMKA_APT_PROBE=github-no-failure probe
touch /tmp/offline-dep
UMMKA_APT_PROBE=dependency-offline probe
UMMKA_APT_PROBE=github-no-failure probe
rm /tmp/offline-dep
touch /tmp/offline-deb
UMMKA_APT_PROBE=archive-offline probe
test "$(grep -c '^github/' /tmp/requests)" = 0
apt-mark hold ummka >/dev/null
UMMKA_APT_PROBE=github-held probe
apt-mark unhold ummka >/dev/null
test "$(grep -c '^github/' /tmp/requests)" = 0
printf 'X' | dd of="$asset" bs=1 count=1 conv=notrunc status=none
UMMKA_APT_PROBE=github-no-failure probe
UMMKA_APT_PROBE=archive-offline probe
UMMKA_APT_PROBE=github-corrupt probe
cp "$archive" "$asset"
UMMKA_APT_PROBE=github-no-failure probe
UMMKA_APT_PROBE=archive-offline probe
UMMKA_APT_PROBE=github-wrong-key probe
test "$(cat /usr/share/ummka/version)" = 1.0.9
UMMKA_APT_PROBE=archive-offline probe
before=$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)
UMMKA_APT_PROBE=github-install probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(grep -c "^$asset$" /tmp/requests)" = 3
grep -q "^$asset uid=$(id -u _apt)$" /tmp/requests
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$before"
rm /tmp/offline-deb
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
touch /tmp/offline-index
check offline
UMMKA_APT_PROBE=index-offline probe
test "$(grep -c '^github/latest$' /tmp/requests)" = 0
check github-check
github_requests=$(grep -c '^github/' /tmp/requests)
UMMKA_APT_PROBE=github-mismatch probe
test "$(grep -c '^github/' /tmp/requests)" = "$github_requests"
UMMKA_APT_PROBE=github-install probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
rm /var/lib/apt/lists/*_apt_dists_stable_*
github_requests=$(grep -c '^github/' /tmp/requests)
cp "$key_file" /tmp/key.orig
: >"$key_file"
check expired
UMMKA_APT_PROBE=github-invalid probe
printf 'corrupt keyring' >"$key_file"
check expired
UMMKA_APT_PROBE=github-invalid probe
mv /tmp/key.orig "$key_file"
cp "$source_file" /tmp/source.orig
sed -i '/^X-Ummka-Key-SHA256:/d' "$source_file"
check unconfigured
rm /tmp/offline-index
check check
touch /tmp/offline-index
mv /tmp/source.orig "$source_file"
test "$(grep -c '^github/' /tmp/requests)" = "$github_requests"
UMMKA_APT_PROBE=github-install probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(grep -c "^$asset$" /tmp/requests)" = 5
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$before"
rm /tmp/offline-index
# A user skipped a release. The last successful apt update still lists
# 1.0.9, but the verified GitHub release is already 1.0.10.
dpkg --purge ummka ummka-apt-dep >/dev/null
dpkg -i /fixtures/standalone.deb >/dev/null
cp -r /fixtures/first/apt/. apt/
update
test "$(candidate ummka)" = 1.0.9
touch /tmp/offline-index
check offline
check github-check
github_requests=$(grep -c '^github/' /tmp/requests)
printf 'Package: ummka:amd64\nPin: version 1.0.9\nPin-Priority: 1001\n' >/etc/apt/preferences.d/00-admin.pref
apt-cache policy ummka | grep -E '^ +1\.0\.9 +1001$'
UMMKA_APT_PROBE=github-pinned probe
rm /etc/apt/preferences.d/00-admin.pref
test "$(grep -c '^github/' /tmp/requests)" = "$github_requests"
UMMKA_APT_PROBE=github-install probe
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(grep -c "^$asset$" /tmp/requests)" = 6
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$before"
rm /tmp/offline-index
rm /var/lib/apt/lists/*_apt_dists_stable_*
cp -r /fixtures/second/apt/. apt/
update
echo 'Single download via GitHub, with and without APT metadata, passed.'
# Invalid signed metadata must not be accepted, even with usable old lists.
sed -i 's/^Label: Ummka/Label: Other/' apt/dists/stable/InRelease
if update >/tmp/out 2>&1; then echo 'Accepted modified InRelease' >&2; exit 1; fi
grep -Eiq 'signature|signed|verification' /tmp/out
cp /fixtures/expired apt/dists/stable/InRelease
if update >/tmp/out 2>&1; then echo 'Accepted expired InRelease' >&2; exit 1; fi
grep -iq 'expired' /tmp/out
check expired
dpkg --purge ummka >/dev/null
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
UMMKA_APT_PROBE=github-invalid probe
test "$(grep -c "^$asset$" /tmp/requests)" = 6
echo 'Upgrade, dependency, hold, pin, sandbox, modified DEB, invalid and expired metadata checks passed.'
