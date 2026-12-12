#!/bin/sh
set -eu

project="ummka-history-$(openssl rand -hex 8)"
UMMKA_FIXTURE_DB_PASSWORD=$(openssl rand -hex 24)
UMMKA_FIXTURE_GITLAB_SECRET=$(openssl rand -hex 24)
export UMMKA_FIXTURE_DB_PASSWORD UMMKA_FIXTURE_GITLAB_SECRET
UMMKA_FIXTURE_SERVER_IMAGE=$(sh scripts/contract/mattermost-image.sh "${1-}")
export UMMKA_FIXTURE_SERVER_IMAGE
compose() {
    docker compose -p "$project" -f scripts/contract/compatibility/compose.yaml "$@"
}
compose config -q
sources=$(mktemp)
trap 'rm -f "$sources"; compose down --volumes' EXIT
trap 'exit 1' HUP INT TERM
# Snapshot the generated bindings and probe together. A macOS shared mount can
# expose an old file length to Node's module loader after a binding is replaced.
# The probe has an internal network. Include the lockfile-installed, platform-neutral
# dependencies imported by the published-post and outgoing mention parsers.
COPYFILE_DISABLE=1 tar -cf "$sources" package.json src vendor scripts/contract/compatibility/*.ts \
    scripts/native-http/fixtures/attachment-images/card-oriented.jpg scripts/native-http/fixtures/attachment-images/static.gif \
    node_modules/marked node_modules/entities
compose up -d --wait --wait-timeout 180 database images gitlab smtp mattermost
# The startup orphan-draft migration can delete root drafts written by the probe.
remaining=90
while :; do
    migration=$(compose exec -T database psql -U ummka -d mattermost -v ON_ERROR_STOP=1 -Atc \
        "SELECT value FROM systems WHERE name = 'delete_orphan_drafts_migration'")
    [ "$migration" != true ] || break
    if [ "$remaining" -eq 0 ]; then
        echo 'Mattermost did not complete its orphan-draft startup migration' >&2
        exit 1
    fi
    remaining=$((remaining - 1))
    sleep 1
done
# An inert custom role lets the probe verify that changing scheme roles keeps explicit roles.
compose exec -T database psql -U ummka -d mattermost -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO roles (id, name, displayname, description, createat, updateat, deleteat, permissions, schememanaged, builtin)
VALUES (repeat('f', 26), 'fixture_channel_member', 'Fixture channel member', '', 1, 1, 0, '', false, false);
-- Fail one synthetic address before SMTP without affecting other fixture tokens.
ALTER TABLE tokens ADD CONSTRAINT fixture_skip_team_invitation
CHECK (extra NOT LIKE '%team-invite-token-failure@example.test%');
-- Fail the reminder write for one synthetic invitation after SMTP handoff.
ALTER TABLE jobs ADD CONSTRAINT fixture_fail_invitation_reminder
CHECK (data::text NOT LIKE '%team-invite-reminder-failure@example.test%');
SQL
compose run --rm --no-deps -T probe sh -ec "tar -xf - && exec node scripts/contract/compatibility/history.ts '$1'" <"$sources"
