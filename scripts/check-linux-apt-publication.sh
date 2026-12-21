#!/usr/bin/env bash
# Exercise both callers without a network, signing credentials or a deployment.
set -euo pipefail
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export GITHUB_RUN_ID=42 GITHUB_RUN_ATTEMPT=2 GITHUB_SHA=1234567890123456789012345678901234567890
printf '1.2.3\n' >"$work/versions"
echo "$GITHUB_SHA" >"$work/1.2.3.commit"
echo candidate >"$work/ummka_1.2.3.deb"
digest=$(sha256sum "$work/ummka_1.2.3.deb" | cut -d' ' -f1)
cat >"$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$*" in
    *commits/v1.2.3*) cat "$fixtures/commit" ;;
    *releases/tags/v1.2.3)
        if [[ -f $fixtures/release-runs ]]; then mv "$fixtures/release-runs" "$fixtures/runs"; fi
        test -f "$fixtures/release" && cat "$fixtures/release" ;;
    *actions/workflows/ci.yml/runs*) cat "$fixtures/runs" ;;
    *actions/runs/42/attempts/2/jobs*)
        # A retry can start while GitHub is still serving the old attempt's jobs.
        if [[ -f $fixtures/next-runs ]]; then mv "$fixtures/next-runs" "$fixtures/runs"; fi
        case ${CHANGE_DURING_JOBS:-} in
            withdraw) rm "$fixtures/release" ;;
            replace) jq '.assets[1].digest = "sha256:replaced"' "$fixtures/stable" > "$fixtures/release" ;;
            retag) echo moved > "$fixtures/commit" ;;
        esac
        cat "$fixtures/jobs" ;;
    *actions/runs/42/attempts/3/jobs*) cat "$fixtures/retried" ;;
    *'/releases?per_page='*) cat "$fixtures/releases" ;;
    *) exit 2 ;;
esac
MOCK
chmod +x "$work/gh"
export fixtures=$work PATH="$work:$PATH"
jq -n --arg digest "sha256:$digest" '
    {tag_name:"v1.2.3", draft:false, prerelease:false,
     assets:[{name:"latest.json"}, {name:"ummka-linux-amd64.deb", state:"uploaded", digest:$digest,
        browser_download_url:"https://github.com/muxx/ummka/releases/download/v1.2.3/ummka-linux-amd64.deb"}]}' > "$work/stable"
jq -n --arg sha "$GITHUB_SHA" '
    {event:"push", path:".github/workflows/ci.yml", head_repository:{full_name:"muxx/ummka"},
     head_branch:"v1.2.3", head_sha:$sha, id:42, run_attempt:2} as $run |
    [{workflow_runs:[($run + {id:43,head_branch:"master"}),($run + {id:41})]}, {workflow_runs:[$run]}]' > "$work/good"
jq -n --arg sha "$GITHUB_SHA" --arg digest "$digest" '
    {status:"completed",conclusion:"success"} as $ok |
    [{jobs:[]},{jobs:[($ok + {name:"linux-apt",run_id:42,run_attempt:2,head_branch:"v1.2.3",head_sha:$sha,
      steps:[($ok + {name:("APT verified v1.2.3 2:" + $digest)})]})]}]' > "$work/success"
verify() { bash scripts/verify-linux-apt-tests.sh "$work" >/dev/null; }
deploy() { bash scripts/verify-linux-apt-tests.sh --recheck "$work/prepared" >/dev/null; }
block_deploy() {
    if deploy; then echo "Unsafe deployment allowed for $1" >&2; exit 1; fi
}
reject() {
    if verify; then echo "Unsafe APT publication allowed for $1" >&2; exit 1; fi
}
for RELEASE_TAG in '' v1.2.3; do
    export RELEASE_TAG
    cp "$work/good" "$work/runs"
    cp "$work/success" "$work/jobs"
    verify
    # Approval can arrive after a new tag attempt. Keep the exact prepared
    # inputs and change only what GitHub reports while the job waits.
    cp "$work/1.2.3.commit" "$work/commit"
    cp "$work/checks" "$work/prepared"
    cp "$work/stable" "$work/release"
    deploy
    for change in withdraw replace retag; do
        CHANGE_DURING_JOBS=$change block_deploy "$change while checking the jobs"
        cp "$work/stable" "$work/release"
        cp "$work/1.2.3.commit" "$work/commit"
    done
    deploy
    for change in '.[1].workflow_runs[0].run_attempt = 3' '.[1].workflow_runs[0].id = 44'; do
        jq "$change" "$work/good" > "$work/next-runs"
        reject "run changed while checking the jobs: $change" 2>"$work/error"
        grep -qx 'CI run or attempt changed while checking v1.2.3' "$work/error"
        cp "$work/good" "$work/runs"
        jq "$change" "$work/good" > "$work/next-runs"
        block_deploy "run changed while checking the jobs: $change" 2>"$work/error"
        grep -qx 'CI run or attempt changed while checking v1.2.3' "$work/error"
        cp "$work/good" "$work/runs"
        jq "$change" "$work/good" > "$work/release-runs"
        block_deploy "run changed during the release lookup: $change" 2>"$work/error"
        grep -qx 'CI run or attempt changed while checking v1.2.3' "$work/error"
        cp "$work/good" "$work/runs"
    done
    deploy
    rm "$work/release"
    block_deploy "withdrawn release"
    for change in '.tag_name = "v1.2.4"' '.draft = true' '.prerelease = true' \
        'del(.assets[1])' '.assets += [.assets[1]]' '.assets[1].state = "starter"' \
        'del(.assets[1].digest)' '.assets[1].digest = "sha256:replaced"' \
        '.assets[1].browser_download_url += ".other"'; do
        jq "$change" "$work/stable" > "$work/release"
        block_deploy "$change"
    done
    cp "$work/stable" "$work/release"
    deploy
    echo moved > "$work/commit"
    block_deploy "moved tag"
    cp "$work/1.2.3.commit" "$work/commit"
    : > "$work/prepared"
    block_deploy "missing job output"
    printf '\n' > "$work/prepared"
    block_deploy "empty job output"
    echo "1.2.3 $GITHUB_SHA" > "$work/prepared"
    block_deploy "missing digest"
    cp "$work/checks" "$work/prepared"
    printf 'truncated' >> "$work/prepared"
    block_deploy "truncated package list"
    cp "$work/checks" "$work/prepared"
    echo "1.2.3 $GITHUB_SHA ${digest//?/0}" >> "$work/prepared"
    block_deploy "another untested package"
    cp "$work/checks" "$work/prepared"
    for change in 'del(.[])' '.[] |= (.jobs = [])' \
        '.[1].jobs[0].conclusion = "failure"' '.[1].jobs[0].status = "in_progress"' \
        '.[1].jobs[0].run_attempt = 1' '.[1].jobs[0].head_sha = "different"' \
        '.[1].jobs[0].steps[0].conclusion = "skipped"' \
        '.[1].jobs[0].steps[0].name = "APT verified v1.2.2"'; do
        jq "$change" "$work/success" > "$work/jobs"
        reject "$change"
        block_deploy "$change"
    done
    cp "$work/success" "$work/jobs"
    echo replaced >"$work/ummka_1.2.3.deb"
    reject "other DEB with identical version"
    echo candidate >"$work/ummka_1.2.3.deb"
    jq '.[1].workflow_runs[0].run_attempt = 3' "$work/good" >"$work/runs"
    echo '[{"jobs":[]}]' >"$work/retried"
    reject "new attempt without test result"
    block_deploy "new attempt without test result"
    jq '.[1].jobs[0] |= (.run_attempt = 3 | .conclusion = "failure")' "$work/success" >"$work/retried"
    block_deploy "failed retry after preparation"
    jq '.[1].jobs[0].run_attempt = 3' "$work/success" >"$work/retried"
    GITHUB_RUN_ATTEMPT=3 reject "successful job copied from a previous attempt"
    jq '.[1].jobs[0].steps[0].name |= sub(" 2:"; " 3:")' "$work/retried" >"$work/rechecked"
    jq '.[1].jobs[0].steps[0].name += "other"' "$work/rechecked" >"$work/retried"
    GITHUB_RUN_ATTEMPT=3 reject "different rebuilt package"
    cp "$work/rechecked" "$work/retried"
    GITHUB_RUN_ATTEMPT=3 verify
    if [[ -z $RELEASE_TAG ]]; then
        deploy
    else
        block_deploy "previous tag attempt"
    fi
    echo '[]' > "$work/runs"
    reject "missing run"
done
cp "$work/good" "$work/runs"
GITHUB_RUN_ID=41 reject "different tag run"
# A retry before release still needs the build artifact. Once published, a
# retry of an older tag must pick exactly that release, even after the cutoff.
unset RELEASE_TAG
printf 'v1.2.4\t2025-01-02T00:00:00Z\n' > "$work/releases"
bash scripts/collect-linux-apt.sh "$work/absent" 1.2.3 --recheck
test ! -s "$work/absent/versions"
printf 'v1.2.3\t2025-01-01T00:00:00Z\n' >> "$work/releases"
# Stop before fetching real assets or running Cargo.
printf '#!/usr/bin/env bash\nexit 1\n' > "$work/cargo"
chmod +x "$work/cargo"
if bash scripts/collect-linux-apt.sh "$work/retry" 1.2.3 --recheck; then exit 1; fi
test "$(cat "$work/retry/versions")" = 1.2.3
echo 'Tag and scheduled APT publication checks passed.'
