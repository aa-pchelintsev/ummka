#!/usr/bin/env bash
# Before signing and again before deploying, check each prepared DEB against its exact tag.
# Neither a successful master run nor a previous attempt is sufficient.
set -euo pipefail
repo=muxx/ummka

latest_run() {
    local tag=$1 commit=$2
    gh api --paginate --slurp "repos/$repo/actions/workflows/ci.yml/runs?event=push&head_sha=$commit&per_page=100" |
        jq -er --arg repo "$repo" --arg tag "$tag" --arg sha "$commit" '
            [.[].workflow_runs[] | select(.event == "push" and .path == ".github/workflows/ci.yml" and
                .head_repository.full_name == $repo and .head_branch == $tag and .head_sha == $sha)] |
            max_by(.id) | select(.id > 0 and .run_attempt > 0) | [.id, .run_attempt] | @tsv'
}

if [[ ${1:-} == --recheck ]]; then
    checks=${2:?prepared package list}
else
    dest=${1:?verified releases}
    checks=$dest/checks
    test -s "$dest/versions"
    while read -r version; do
        [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
        commit=$(cat "$dest/$version.commit")
        [[ $commit =~ ^[0-9a-f]{40}$ ]]
        digest=$(sha256sum "$dest/ummka_$version.deb" | cut -d' ' -f1)
        echo "$version $commit $digest"
    done < "$dest/versions" > "$checks"
fi
test -s "$checks"
declare -A verified
while read -r version commit digest extra || [[ -n $version ]]; do
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $commit =~ ^[0-9a-f]{40}$ ]]
    [[ $digest =~ ^[0-9a-f]{64}$ && -z $extra ]]
    tag=v$version
    echo "Checking APT test results for $tag at $commit ($digest)"
    run=$(latest_run "$tag" "$commit")
    read -r id attempt <<< "$run"
    [[ $id =~ ^[0-9]+$ && $attempt =~ ^[0-9]+$ ]]
    if [[ ${RELEASE_TAG:-} == "$tag" ]]; then
        [[ $id == "$GITHUB_RUN_ID" && $attempt == "$GITHUB_RUN_ATTEMPT" && $commit == "$GITHUB_SHA" ]]
    fi
    # Partial reruns also list copied jobs under the new attempt number.
    # The marker retains the attempt on which the check actually ran.
    gh api --paginate --slurp "repos/$repo/actions/runs/$id/attempts/$attempt/jobs?per_page=100" |
        jq -e --arg sha "$commit" --arg tag "$tag" --argjson attempt "$attempt" --argjson id "$id" \
            --arg marker "APT verified $tag $attempt:$digest" '
            def passed: .status == "completed" and .conclusion == "success";
            [.[].jobs[] | select(.name == "linux-apt")] |
            length == 1 and (.[0] | .run_id == $id and .run_attempt == $attempt and
                .head_sha == $sha and .head_branch == $tag and passed and
                any(.steps[]; .name == $marker and passed))' >/dev/null
    verified["$tag $commit $digest"]=$run
done < "$checks"

# Jobs from a superseded attempt remain available. Recheck the whole set
# after fetching the job results, including the first package in a batch.
recheck_attempts() {
    local release tag commit current
    for release in "${!verified[@]}"; do
        read -r tag commit _ <<< "$release"
        current=$(latest_run "$tag" "$commit")
        if [[ $current != "${verified[$release]}" ]]; then
            echo "CI run or attempt changed while checking $tag" >&2
            exit 1
        fi
    done
}
recheck_attempts

# Check live release metadata after all jobs. A release can be withdrawn or replaced
# while GitHub is still serving successful jobs for its original commit.
if [[ $1 == --recheck ]]; then
    for release in "${!verified[@]}"; do
        read -r tag commit digest <<< "$release"
        actual=$(gh api "repos/$repo/commits/$tag" --jq .sha)
        test "$actual" = "$commit"
        # A release or its asset can change without moving the tag.
        asset=ummka-linux-amd64.deb
        gh api "repos/$repo/releases/tags/$tag" |
            jq -e --arg tag "$tag" --arg name "$asset" --arg digest "sha256:$digest" \
                --arg url "https://github.com/$repo/releases/download/$tag/$asset" '
                .tag_name == $tag and .draft == false and .prerelease == false and
                ([.assets[] | select(.name == $name)] |
                    length == 1 and (.[0] | .state == "uploaded" and
                        .browser_download_url == $url and .digest == $digest))' >/dev/null
    done
    # A tag can be retested during any of the release lookups.
    recheck_attempts
fi
