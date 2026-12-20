#!/usr/bin/env bash
# Before signing and again before deploying, check each prepared DEB against its exact tag.
# Neither a successful master run nor a previous attempt is sufficient.
set -euo pipefail
repo=muxx/ummka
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
while read -r version commit digest extra || [[ -n $version ]]; do
    [[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $commit =~ ^[0-9a-f]{40}$ ]]
    [[ $digest =~ ^[0-9a-f]{64}$ && -z $extra ]]
    tag=v$version
    if [[ $1 == --recheck ]]; then
        actual=$(gh api "repos/$repo/commits/$tag" --jq .sha)
        test "$actual" = "$commit"
    fi
    echo "Checking APT test results for $tag at $commit ($digest)"
    run=$(gh api --paginate --slurp "repos/$repo/actions/workflows/ci.yml/runs?event=push&head_sha=$commit&per_page=100" |
        jq -er --arg repo "$repo" --arg tag "$tag" --arg sha "$commit" '
            [.[].workflow_runs[] | select(.event == "push" and .path == ".github/workflows/ci.yml" and
                .head_repository.full_name == $repo and .head_branch == $tag and .head_sha == $sha)] |
            max_by(.id) | select(.id > 0 and .run_attempt > 0) | [.id, .run_attempt] | @tsv')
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
done < "$checks"
