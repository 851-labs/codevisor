#!/bin/bash
set -euo pipefail
umask 077

[[ "$GITHUB_REPOSITORY" = 851-labs/codevisor && "$GITHUB_REF" = refs/heads/main ]]
[[ "$GITHUB_EVENT_NAME" = workflow_dispatch && "$GITHUB_REF_PROTECTED" = true ]]
[[ "$RUNNER_ENVIRONMENT" = github-hosted && "$RUNNER_OS" = macOS && "$RUNNER_ARCH" = ARM64 ]]
[[ "$RUNNER_TEMP" = /* && -d "$RUNNER_TEMP" ]]
[[ "$APPLE_TEAM_ID" =~ ^[A-Z0-9]{10}$ ]]

work="$(mktemp -d "$RUNNER_TEMP/blood-apple.XXXXXXXX")"
keychain="$work/preview.keychain-db"
app="dist/sign/Codevisor Blood.app"
output=dist/Codevisor-Blood-macOS-arm64.zip
bundle=com.851labs.Codevisor.Blood.Preview
[[ $# -eq 1 ]]
case "$1" in
  sign-local|notarize-local)
    bundle=com.851labs.Codevisor.Blood
    output=dist/Codevisor-Blood-Local-macOS-arm64.zip ;;
  sign|notarize) ;;
  *) exit 2 ;;
esac

original=()
set_search_list() {
  if [[ ${#original[@]} -gt 0 ]]; then
    set -- "$@" "${original[@]}"
  fi
  security list-keychains -d user -s "$@"
}

restore=0
cleanup() {
  local status=$?
  if [[ "$restore" = 1 ]]; then
    set_search_list || status=1
  fi
  if [[ -f "$keychain" ]]; then
    security delete-keychain "$keychain" || echo 'Temporary keychain could not be deregistered' >&2
  fi
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

verify_signature() {
  local identity="${2:-$bundle}"
  codesign --verify --strict --deep -R="anchor apple generic and identifier \"$identity\" and certificate leaf[subject.OU] = \"$APPLE_TEAM_ID\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$1"
  codesign -dvvv "$1" 2>"$work/signature"
  grep -Eq '^CodeDirectory .+flags=0x[0-9a-f]+\(runtime\)' "$work/signature"
  grep -Eq '^Authority=Developer ID Application: ' "$work/signature"
  grep -Fxq "TeamIdentifier=$APPLE_TEAM_ID" "$work/signature"
  grep -Eq '^Timestamp=.' "$work/signature"
  if [[ "$bundle" == com.851labs.Codevisor.Blood ]]; then
    codesign --display --entitlements - --xml "$1" >"$work/entitlements"
    if [[ "$identity" == "$bundle" ]]; then
      local permissions
      permissions="$(plutil -convert json -o - "$work/entitlements")"
      [[ "$permissions" == '{"com.apple.security.device.audio-input":true}' ]]
    else
      [[ ! -s "$work/entitlements" ]]
    fi
  fi
}

verify_app() {
  if [[ "$bundle" == com.851labs.Codevisor.Blood ]]; then
    verify_signature "$1/Contents/Frameworks/BloodImaging.node" "$bundle.Imaging"
    verify_signature "$1/Contents/Helpers/CodevisorReader" "$bundle.Reader"
  fi
  verify_signature "$1"
}

sign() {
  : "${APPLE_CERTIFICATE_BASE64:?Missing Developer ID certificate}"
  : "${APPLE_CERTIFICATE_PASSWORD:?Missing certificate password}"
  [[ -f "$app/Contents/MacOS/Codevisor Blood" && ! -L "$app" ]]
  local password identities
  password="$(openssl rand -hex 32)"
  printf '%s' "$APPLE_CERTIFICATE_BASE64" | base64 --decode >"$work/signing.p12"
  unset APPLE_CERTIFICATE_BASE64
  security list-keychains -d user >"$work/search"
  while IFS= read -r line; do
    if [[ "$line" =~ ^[[:space:]]*\"(/[^\"]+)\"[[:space:]]*$ ]]; then
      original+=("${BASH_REMATCH[1]}")
    else
      echo "Unexpected keychain search list" >&2
      exit 1
    fi
  done <"$work/search"
  restore=1
  security create-keychain -p "$password" "$keychain"
  set_search_list "$keychain"
  security set-keychain-settings -lut 900 "$keychain"
  security unlock-keychain -p "$password" "$keychain"
  security import "$work/signing.p12" -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -f pkcs12 -T /usr/bin/codesign
  unset APPLE_CERTIFICATE_PASSWORD
  rm "$work/signing.p12"
  security set-key-partition-list -S apple-tool:,apple: -s -k "$password" "$keychain" >/dev/null
  identities="$(security find-identity -v -p codesigning "$keychain" |
    awk -v team="$APPLE_TEAM_ID" '/"Developer ID Application: / && index($0, "(" team ")\"") { print $2 }')"
  if [[ ! "$identities" =~ ^[A-F0-9]{40}$ ]]; then
    echo "A unique, valid Developer ID Application identity from the expected team is required" >&2
    exit 1
  fi
  if ! security find-identity -v -p codesigning |
    awk -v signer="$identities" '$2 == signer { found=1 } END { exit !found }'; then
    echo "The selected Developer ID is missing from the keychain search list" >&2
    exit 1
  fi
  umask 022
  local signer=(bash scripts/release/codesign-with-timestamp-retry.sh --force --sign "$identities" --options runtime --timestamp)
  if [[ "$bundle" == com.851labs.Codevisor.Blood ]]; then
    local imaging="$app/Contents/Frameworks/BloodImaging.node"
    local reader="$app/Contents/Helpers/CodevisorReader"
    [[ -f "$imaging" && ! -L "$imaging" && -f "$reader" && ! -L "$reader" ]]
    "${signer[@]}" --identifier "$bundle.Imaging" "$imaging"
    verify_signature "$imaging" "$bundle.Imaging"
    "${signer[@]}" --identifier "$bundle.Reader" "$reader"
    verify_signature "$reader" "$bundle.Reader"
    cat >"$work/call.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict><key>com.apple.security.device.audio-input</key><true/></dict>
</plist>
PLIST
    signer+=(--entitlements "$work/call.plist")
  fi
  "${signer[@]}" "$app"
  verify_app "$app"
}

staple() {
  local step
  for step in 1 2 3 4 5; do
    xcrun stapler staple "$app" && return 0
    echo "Checking for ticket propagation (attempt $step)" >&2
    sleep 30
  done
  return 1
}

notarize() {
  verify_app "$app"
  : "${APP_STORE_CONNECT_API_KEY_BASE64:?Missing notary API key}"
  : "${APP_STORE_CONNECT_API_KEY_ID:?Missing key ID}"
  : "${APP_STORE_CONNECT_ISSUER_ID:?Missing issuer}"
  local key="$work/key.p8" response="$work/notary.json" submission digest
  printf '%s' "$APP_STORE_CONNECT_API_KEY_BASE64" | base64 --decode >"$key"
  unset APP_STORE_CONNECT_API_KEY_BASE64
  ditto --norsrc -c -k --keepParent "$app" "$work/preview.zip"
  xcrun notarytool submit "$work/preview.zip" --key "$key" --key-id "$APP_STORE_CONNECT_API_KEY_ID" \
    --issuer "$APP_STORE_CONNECT_ISSUER_ID" --wait --timeout 30m --output-format json >"$response"
  rm "$key"
  submission="$(jq -er '.id | select(type == "string" and test("^[0-9a-fA-F-]{36}$"))' "$response")"
  if ! jq -e '.status == "Accepted"' "$response" >/dev/null; then
    echo "Apple did not accept the Blood app (submission $submission)" >&2
    exit 1
  fi
  echo "Notarization accepted ($submission)"
  staple
  xcrun stapler validate "$app"
  verify_app "$app"
  [[ ! -e "$output" ]]
  ditto --norsrc -c -k --keepParent "$app" "$output"
  ditto -x -k "$output" "$work/reopened"
  local reopened="$work/reopened/Codevisor Blood.app"
  verify_app "$reopened"
  xcrun stapler validate "$reopened"
  spctl --assess --type execute --verbose=2 "$reopened"
  digest="$(shasum -a 256 "$output" | awk '{print $1}')"
  printf 'sha256=%s\n' "$digest" >>"$GITHUB_OUTPUT"
}

case "$1" in
  sign|sign-local) sign ;;
  notarize|notarize-local) notarize ;;
  *) exit 2 ;;
esac
