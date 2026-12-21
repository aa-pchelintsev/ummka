#!/usr/bin/env bash
# Called over stdin only inside the disposable, network-isolated test image.
set -euo pipefail
test -f /.dockerenv && test -f /fixtures/second/apt/ummka.sources
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
apt --version
mkdir -p /etc/apt/keyrings /srv/test
cp -r /fixtures/first/apt /fixtures/extra /fixtures/distro /srv/test/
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
        my ($name)=$req =~ m{^GET /((?:apt|extra)/[a-zA-Z0-9._/-]+) HTTP/};
        if (!$name || $name =~ /\.\./ || !-f $name) {
            print $client "HTTP/1.0 404 Not Found\r\n\r\n";
            next;
        }
        print "$name\n";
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
test "$(candidate ummka-apt-foreign)" = '(none)'
# Simulate a user who installed the first DEB before adding the repository.
dpkg -i /fixtures/first/apt/pool/main/ummka_1.0.9_amd64.deb >/dev/null
cp -r /fixtures/second/apt/. apt/
# Obtain dependencies from a different, trusted system source.
echo 'deb [signed-by=/etc/apt/keyrings/ummka.gpg] file:/srv/test/distro ./' > /etc/apt/sources.list.d/distro.list
update
test "$(candidate ummka)" = 1.0.10
grep -q '/by-hash/SHA256/' /tmp/requests
apt-cache policy ummka | grep '9.0.0 -1'
check_pins() {
    apt-cache policy ummka:amd64 | grep -E '^ +1\.0\.10 +500$'
    apt-cache policy ummka-apt-foreign | grep -E '^ +1\.0\.0 +-1$'
    test "$(candidate ummka-apt-foreign)" = '(none)'
    apt-cache policy ummka-apt-dep | grep -E "^ +1\.0\.0 +$1$"
}
check_pins 500
echo 'APT::Default-Release "stable";' > /etc/apt/apt.conf.d/99target
check_pins 990
rm /etc/apt/apt.conf.d/99target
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
apt upgrade -y --no-install-recommends >/tmp/upgrade
test "$(cat /usr/share/ummka/version)" = 1.0.10
test "$(cat /usr/share/ummka-apt-dep/version)" = 1.0.0
test "$(dpkg-query -W -f='${db:Status-Status} ${Version}' ummka)" = 'installed 1.0.10'
test -z "$(dpkg --verify ummka)"
test "$(grep -c '^apt/pool/.*[.]deb$' /tmp/requests)" = "$((before + 1))"
grep -q "ummka_1.0.10_amd64.deb uid=$(id -u _apt)$" /tmp/requests
# Invalid signed metadata must not be accepted, even with usable old lists.
sed -i 's/^Label: Ummka/Label: Other/' apt/dists/ummka-stable/InRelease
if update >/tmp/out 2>&1; then echo 'Accepted modified InRelease' >&2; exit 1; fi
grep -Eiq 'signature|signed|verification' /tmp/out
cp /fixtures/expired apt/dists/ummka-stable/InRelease
if update >/tmp/out 2>&1; then echo 'Accepted expired InRelease' >&2; exit 1; fi
grep -iq 'expired' /tmp/out
echo 'Upgrade, dependency, hold, pin, sandbox, modified DEB, invalid and expired metadata checks passed.'
