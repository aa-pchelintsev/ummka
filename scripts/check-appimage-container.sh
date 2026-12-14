#!/bin/sh
set -eu

engine=${1:-docker}
file=scripts/linux-appimage.Dockerfile
tools=.check-tools/container
mkdir -p "$tools" artifacts
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT

sh scripts/contract/download-verified.sh "$tools/hadolint" \
    https://github.com/hadolint/hadolint/releases/download/v2.16.1/hadolint-linux-x86_64 \
    a61d39d96e6567f80066a978f37374116392ebae7024f1e09130eb1c96402244
chmod +x "$tools/hadolint"
"$tools/hadolint" "$file"

sh scripts/contract/download-verified.sh "$tools/trivy.tar.gz" \
    https://github.com/aquasecurity/trivy/releases/download/v0.70.0/trivy_0.70.0_Linux-64bit.tar.gz \
    8b4376d5d6befe5c24d503f10ff136d9e0c49f9127a4279fd110b727929a5aa9
tar -xzf "$tools/trivy.tar.gz" -C "$stage" trivy
export TRIVY_CACHE_DIR="$PWD/$tools/trivy-cache"
"$stage/trivy" config --misconfig-scanners dockerfile --severity HIGH,CRITICAL --exit-code 1 "$file"

# The scratch export contains only artifacts. Scan the environment that builds them.
"$engine" build --platform linux/amd64 --file "$file" --target toolchain --iidfile "$stage/id" .
"$engine" save --output "$stage/toolchain.tar" "$(cat "$stage/id")"
report=artifacts/trivy-appimage.json
set -- image --input "$stage/toolchain.tar" --scanners vuln --pkg-types os --no-progress
"$stage/trivy" "$@" \
    --db-repository ghcr.io/aquasecurity/trivy-db:2 --db-repository mirror.gcr.io/aquasec/trivy-db:2 \
    --format json --output "$report"
jq -e '.Metadata.OS.Family == "ubuntu" and .Metadata.OS.Name == "24.04" and
    any(.Results[]; .Class == "os-pkgs" and
        (["base-files", "gcc-13", "libwebkit2gtk-4.1-dev"] - [.Packages[].Name]) == [])' \
    "$report" >/dev/null || { echo 'Missing Ubuntu base or build packages in Trivy report.' >&2; exit 1; }

# Apply the gate against the same database while retaining unfixed advisories in the report.
"$stage/trivy" "$@" --skip-db-update --ignore-unfixed --severity HIGH,CRITICAL --exit-code 1
