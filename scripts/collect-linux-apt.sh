#!/usr/bin/env bash
# Read stable, attested releases only. This step has no APT signing key.
set -euo pipefail
export LC_ALL=C
repo=muxx/ummka
dest=$1
first=$2
mkdir "$dest"
# Keep each version that might have been current during the lifetime of a
# signed index, including the last release before the cutoff. The first
# admitted version prevents backfilling the site with pre-migration packages.
gh api --paginate "repos/$repo/releases?per_page=100" --jq \
    '.[] | select(.draft == false and .prerelease == false) | [.tag_name,.published_at] | @tsv' \
    > "$dest/releases"
jq -Rnr --arg first "$first" --arg mode "${3:-}" '
    def version: split(".") | map(tonumber);
    def stable: test("^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$");
    if ($first | stable | not) then error("Invalid first release") else . end |
    [inputs | split("\t") | select(.[0] | startswith("v")) |
        {v: .[0][1:], date: .[1]} | select(.v | stable) |
        select((.v|version) >= ($first|version))] | sort_by(.v|version) | reverse |
    if $mode == "--recheck" then map(select(.v == $first))
    elif length == 0 then error("No eligible release") else . end |
    (now - 9*86400) as $cutoff |
    (map(select((.date|fromdateiso8601) >= $cutoff)) +
     (map(select((.date|fromdateiso8601) < $cutoff))[:1])) |
    .[].v' "$dest/releases" > "$dest/versions"
# On a retried tag the release may already exist. Never attest a rebuild
# in place of its original bytes. An unreleased tag uses the CI artifact.
if [[ ${3:-} == --recheck && ! -s $dest/versions ]]; then exit 0; fi
test -s "$dest/versions"
latest=$(head -n1 "$dest/versions")
if [[ -n ${RELEASE_TAG:-} && $RELEASE_TAG != "v$latest" ]]; then
    echo 'Only the newest stable release may advance the repository.' >&2
    exit 1
fi
# Check the manifest against the stable tag, then the release bytes against
# both the tagged workflow and the version-bound key embedded in the app.
manifest=src-tauri/linux/install-deb/Cargo.toml
cargo build --quiet --locked --manifest-path "$manifest" --example verify-apt
while read -r version; do
    tag=v$version
    deb=$dest/ummka_$version.deb
    asset=ummka-linux-amd64.deb
    commit=$(gh api "repos/$repo/commits/$tag" --jq .sha)
    [[ $commit =~ ^[0-9a-f]{40}$ ]]
    echo "$commit" > "$dest/$version.commit"
    echo "Checking $tag at $commit"
    gh release download "$tag" -R "$repo" -p latest.json -O - |
        jq -ejr --arg version "$version" --arg url "https://github.com/$repo/releases/download/$tag/$asset" '
            select(.version == $version) | .platforms["linux-x86_64"] |
            select(.url == $url) | .signature | strings | select(length > 0)' > "$deb.sig"
    gh release download "$tag" -R "$repo" -p "$asset" -O "$deb"
    gh attestation verify "$deb" --repo "$repo" --signer-workflow "$repo/.github/workflows/ci.yml" \
        --source-ref "refs/tags/$tag" --source-digest "$commit" --deny-self-hosted-runners
    cargo run --quiet --locked --manifest-path "$manifest" --example verify-apt -- "$version" "$deb" "$deb.sig"
    test "$(dpkg-deb -f "$deb" Version)" = "$version"
done < "$dest/versions"
if [[ -n ${RELEASE_TAG:-} ]]; then
    test "$(gh api "repos/$repo/commits/$RELEASE_TAG" --jq .sha)" = "$GITHUB_SHA"
    cmp "$dest/ummka_$latest.deb" linux/ummka-linux-candidate-amd64.deb
    test "$(cat "$dest/ummka_$latest.deb.sig")" = "$(cat linux/ummka-linux-candidate-amd64.deb.sig)"
fi
