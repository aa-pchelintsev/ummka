#!/bin/sh
set -eu

# Cinnamon owns the name directly. Keep system activation files (including Dunst's)
# off the test bus so a running service does not imply it can be activated.
activation_dir=$(mktemp -d)
trap 'rm -rf "$activation_dir"' EXIT
mkdir "$activation_dir/services"
cat > "$activation_dir/bus.conf" <<XML
<busconfig><type>session</type><listen>unix:tmpdir=/tmp</listen>
<servicedir>$activation_dir/services</servicedir>
<policy context="default"><allow send_destination="*"/><allow receive_sender="*"/><allow own="*"/></policy>
</busconfig>
XML

check() {
    dbus-run-session --config-file="$activation_dir/bus.conf" -- sh -es -- "$@" <<'SESSION'
        name=$1
        shift
        "$@" &
        service=$!
        trap "kill $service 2>/dev/null || true" EXIT
        gdbus wait --session --timeout 15 org.freedesktop.Notifications
        cargo test --manifest-path src-tauri/Cargo.toml --locked --lib \
            "rest_ipc::linux_notifications::service_tests::$name" -- --exact --ignored
SESSION
}

check two_recipients_can_replace_read_and_activate_one_post_independently dunst
check retried_local_visit_preserves_a_replacement_with_the_same_daemon_id dunst
check recovery_preserves_stalled_receipts_and_accepts_new_delivery gjs scripts/check-linux-notification-stall.js
check quitting_cancels_the_probe_before_withdrawing_a_delivered_card gjs scripts/check-linux-notification-stall.js probe
check quitting_during_withdrawal_spends_one_budget_and_preserves_receipts gjs scripts/check-linux-notification-stall.js
check signout_withdraws_while_the_notification_service_withholds_capabilities gjs scripts/check-linux-notification-stall.js probe
check delivered_action_opens_before_the_next_delivery_reply gjs scripts/check-linux-notification-stall.js delivery
check replacing_card_waits_for_its_reply_while_another_action_opens gjs scripts/check-linux-notification-stall.js replace
check quit_during_notify_waits_and_withdraws_both_confirmed_cards gjs scripts/check-linux-notification-stall.js delivery
check read_withdrawal_routes_the_click_that_preceded_its_reply gjs scripts/check-linux-notification-stall.js click

# A marker distinguishes a real bus activation from an ordinary missing owner.
export UMMKA_ACTIVATION_MARKER="$activation_dir/activated"
cat > "$activation_dir/services/org.freedesktop.Notifications.service" <<SERVICE
[D-BUS Service]
Name=org.freedesktop.Notifications
Exec=/usr/bin/touch "$UMMKA_ACTIVATION_MARKER"
SERVICE
check worker_withdraws_from_the_previous_owner_without_activating_a_replacement gjs scripts/check-linux-notification-stall.js release
