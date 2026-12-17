#!/bin/sh
# Included by the install-deb tests inside a network-isolated Ubuntu container.
set -eu
test -f /.dockerenv
: "${UMMKA_DEB:?}" "${UMMKA_ARCHIVE:?}"
mkdir -p /tmp/repo /tmp/pkg/usr/share/ummka-probe
publish() {
    mv "$UMMKA_DEB" "/tmp/repo/$1"
    {
        dpkg-deb -f "/tmp/repo/$1"
        echo "Filename: $1"
        echo "Size: $(stat -c %s "/tmp/repo/$1")"
        echo "SHA256: $(sha256sum "/tmp/repo/$1" | cut -d' ' -f1)"
        echo
    } >> /tmp/repo/Packages
}

echo dependency >/tmp/pkg/usr/share/ummka-probe/dependency
build 1.0.0 ummka-probe-dep
publish dependency.deb
rm /tmp/pkg/usr/share/ummka-probe/dependency
echo other >/tmp/pkg/usr/share/ummka-probe/source
build 1.0.0 ummka 'Depends: ummka-probe-dep'
publish other.deb
echo local >/tmp/pkg/usr/share/ummka-probe/source
build 1.0.0 ummka 'Depends: ummka-probe-dep'
test "$(stat -c %s "$UMMKA_DEB")" = "$(stat -c %s /tmp/repo/other.deb)"

# Serve only the fixture files on loopback. Record the effective uid of APT's
# HTTP method during the dependency request, not during the index update.
cd /tmp/repo
perl -w -Mstrict -MIO::Socket::INET -e '
    my $server = IO::Socket::INET->new(LocalAddr=>"127.0.0.1", LocalPort=>17829, Listen=>4) or die;
    $| = 1;
    open my $ready, ">", "ready" or die;
    close $ready;
    while (my $client = $server->accept()) {
        my $request = <$client> || "";
        while (<$client>) { last if /^\r?\n$/ }
        unless ($request =~ m{^GET /(?:\./)?(Packages|dependency\.deb|other\.deb) HTTP/}) {
            print $client "HTTP/1.0 404 Not Found\r\n\r\n";
            next;
        }
        my $name = $1;
        if ($name eq "dependency.deb") {
            for my $file (glob "/proc/[0-9]*/status") {
                open my $status, "<", $file or next;
                next unless <$status> =~ /^Name:\s+http\s*$/;
                while (<$status>) { print "$1\n" if /^Uid:\s+\d+\s+(\d+)/ }
            }
        }
        open my $file, "<", $name or die;
        local $/;
        my $data = <$file>;
        print $client "HTTP/1.0 200 OK\r\nContent-Length: ".length($data)."\r\n\r\n", $data;
    }
' >http-uid &
server=$!
trap 'kill "$server"' EXIT
while [ ! -e ready ]; do kill -0 "$server"; sleep 0.05; done
mv /etc/apt/sources.list.d/ubuntu.sources /tmp/
echo 'deb [trusted=yes] http://127.0.0.1:17829 ./' >/etc/apt/sources.list.d/fixture.list
echo 'DPkg::Pre-Install-Pkgs { "cat >/tmp/dpkg-input"; };' >/etc/apt/apt.conf.d/99probe
apt-get update -qq
"$@"
test "$(cat http-uid)" = "$(id -u _apt)"
for file in "$UMMKA_ARCHIVE" "$UMMKA_DEB"; do
    setpriv --reuid=_apt --regid=nogroup --clear-groups test ! -r "$file"
done
grep -Fx "$UMMKA_ARCHIVE" /tmp/dpkg-input
test "$UMMKA_ARCHIVE" -ef "$UMMKA_DEB"
test "$(cat /usr/share/ummka-probe/dependency)" = dependency
test "$(cat /usr/share/ummka-probe/source)" = local
