#!/usr/bin/env bash
set -euo pipefail
umask 077

: "${APPLE_CERTIFICATE:?Set the APPLE_CERTIFICATE secret}"
: "${APPLE_CERTIFICATE_PASSWORD:?Set the APPLE_CERTIFICATE_PASSWORD secret}"
: "${APPLE_SIGNING_IDENTITY:?Set the APPLE_SIGNING_IDENTITY secret}"
: "${APPLE_API_ISSUER:?Set the APPLE_API_ISSUER secret}"
: "${APPLE_API_KEY:?Set the APPLE_API_KEY secret}"
: "${APPLE_API_PRIVATE_KEY:?Set the APPLE_API_PRIVATE_KEY secret}"
if [[ "$APPLE_SIGNING_IDENTITY" != 'Developer ID Application:'* ]]; then
    echo 'Expected a Developer ID Application signing identity.' >&2
    exit 1
fi

scratch=$(mktemp -d "${RUNNER_TEMP:?}/ummka-signing.XXXXXXXX")
keychain="$scratch/release.keychain-db"
certificate="$scratch/release.p12"
intermediate="$scratch/DeveloperIDG2CA.cer"
profile="$scratch/app-links.provisionprofile"
bundle_args=(--bundles app)
export APPLE_API_KEY_PATH="$scratch/notary.p8"

original_keychains=$(security list-keychains -d user)
keychains=()
while IFS= read -r entry; do
    if [[ $entry =~ \"(.*)\" ]]; then
        keychains+=("${BASH_REMATCH[1]}")
    fi
done <<< "$original_keychains"
cleanup() {
    local status=$?
    rm -f "$certificate" "$intermediate" "$APPLE_API_KEY_PATH" "$profile" \
        "$scratch/profile.plist" "$scratch/app-links.json" "$scratch/app-links.plist" \
        "$scratch/signed.plist" || status=1
    if [[ -f "$keychain" ]]; then
        security list-keychains -d user -s ${keychains[@]+"${keychains[@]}"} || status=1
        security delete-keychain "$keychain" || status=1
    fi
    rmdir "$scratch" || status=1
    exit "$status"
}
trap cleanup EXIT

has_hosts=false
if [[ ${UMMKA_APP_LINK_HOSTS:-} =~ [^[:space:]] ]]; then
    has_hosts=true
    : "${APPLE_APP_LINKS_PROFILE_BASE64:?Set the APPLE_APP_LINKS_PROFILE_BASE64 secret for App Links}"
fi
focus_key=com.apple.developer.usernotifications.communication
focus=false
if [[ -n ${APPLE_APP_LINKS_PROFILE_BASE64:-} ]]; then
    printf '%s' "$APPLE_APP_LINKS_PROFILE_BASE64" | base64 --decode > "$profile"
    security cms -D -i "$profile" -o "$scratch/profile.plist"
    if [[ $(/usr/libexec/PlistBuddy -c "Print :Entitlements:$focus_key" "$scratch/profile.plist" 2>/dev/null) == true ]]; then
        focus=true
    fi
    if "$has_hosts"; then
        /usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.developer.associated-domains' "$scratch/profile.plist" >/dev/null
    fi
    if "$has_hosts" || "$focus"; then
        app_id=$(/usr/libexec/PlistBuddy -c 'Print :Entitlements:com.apple.application-identifier' "$scratch/profile.plist")
        node scripts/release-app-links.ts macos "$scratch" "$app_id" "$focus"
        bundle_args+=(--config "$scratch/app-links.json")
    fi
fi
unset APPLE_APP_LINKS_PROFILE_BASE64

printf '%s' "$APPLE_CERTIFICATE" | base64 --decode > "$certificate"
printf '%s\n' "$APPLE_API_PRIVATE_KEY" > "$APPLE_API_KEY_PATH"

keychain_password=$(openssl rand -hex 32)
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 21600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$certificate" -P "$APPLE_CERTIFICATE_PASSWORD" \
    -t cert -f pkcs12 -T /usr/bin/codesign -k "$keychain"
intermediate_sha256='f16cd3c54c7f83cea4bf1a3e6a0819c8aaa8e4a1528fd144715f350643d2df3a'
keychain_certificates=$(security find-certificate -a -Z "$keychain")
if ! grep -Fxqi "SHA-256 hash: $intermediate_sha256" <<< "$keychain_certificates"; then
    sh scripts/contract/download-verified.sh "$intermediate" \
        'https://www.apple.com/certificateauthority/DeveloperIDG2CA.cer' "$intermediate_sha256"
    security add-certificates -k "$keychain" "$intermediate"
fi
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$keychain_password" "$keychain"
security list-keychains -d user -s "$keychain" ${keychains[@]+"${keychains[@]}"}
rm "$certificate"
unset APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_PRIVATE_KEY keychain_password

identities=$(security find-identity -v -p codesigning "$keychain")
if [[ "$identities" != *"\"$APPLE_SIGNING_IDENTITY\""* ]]; then
    echo 'The temporary keychain has no valid identity matching APPLE_SIGNING_IDENTITY.' >&2
    exit 1
fi

npm run tauri -- bundle "${bundle_args[@]}"

if [[ -f "$scratch/app-links.json" ]]; then
    app=src-tauri/target/release/bundle/macos/Ummka.app
    cmp "$profile" "$app/Contents/embedded.provisionprofile"
    codesign -d --entitlements - --xml "$app" > "$scratch/signed.plist"
    if "$has_hosts"; then
        expected_domains=$(/usr/libexec/PlistBuddy -x -c 'Print :com.apple.developer.associated-domains' "$scratch/app-links.plist")
        signed_domains=$(/usr/libexec/PlistBuddy -x -c 'Print :com.apple.developer.associated-domains' "$scratch/signed.plist")
        test "$signed_domains" = "$expected_domains"
    fi
    if "$focus"; then
        test "$(/usr/libexec/PlistBuddy -c "Print :$focus_key" "$scratch/signed.plist")" = true
    fi
fi
