#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "usage: publish-update-artifacts.sh <alpha|stable> <version> <tag> <build-number> <artifact-dir> <release-notes>" >&2
}

channel="${1:-}"
version="${2:-}"
tag="${3:-}"
build_number="${4:-}"
artifact_dir="${5:-}"
release_notes="${6:-}"
if [[ "$channel" != alpha && "$channel" != stable ]] || [[ -z "$version" || -z "$tag" || -z "$build_number" || -z "$artifact_dir" || -z "$release_notes" ]]; then
  usage
  exit 1
fi
for variable in AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY R2_S3_API_ENDPOINT SPARKLE_PRIVATE_KEY; do
  if [[ -z "${!variable:-}" ]]; then
    echo "$variable is required" >&2
    exit 1
  fi
done

export AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-auto}"
export AWS_REQUEST_CHECKSUM_CALCULATION="${AWS_REQUEST_CHECKSUM_CALCULATION:-when_required}"
export AWS_RESPONSE_CHECKSUM_VALIDATION="${AWS_RESPONSE_CHECKSUM_VALIDATION:-when_required}"
bucket="${R2_BUCKET:-herdman}"
origin="${CODEVISOR_UPDATE_ORIGIN:-https://updates.codevisor.dev}"
prefix="updates/$tag"
repository="${GITHUB_REPOSITORY:-851-labs/codevisor}"
aws() {
  local attempt
  for attempt in 1 2 3; do
    if command aws "$@"; then return; fi
    echo "aws $1 $2 failed (attempt $attempt of 3)" >&2
    if ((attempt < 3)); then sleep "${CODEVISOR_UPLOAD_PAUSE:-5}"; fi
  done
  return 1
}

work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT
sparkle_public_key="${CODEVISOR_SPARKLE_PUBLIC_KEY:-1FsNm9QTvUciP2sETZFfeTkWHCPjRNU6mEQ1wzqQz2k=}"

server_targets=(linux-arm64 linux-x64 darwin-arm64 darwin-x64)
if [[ "${WINDOWS_SERVER:-true}" != false ]]; then
  server_targets+=(windows-x64)
fi
archives=()
for target in "${server_targets[@]}"; do
  archives+=("$artifact_dir/codevisor-server-$target.tar.gz")
done
if [[ "${LINUX_RUNNER:-false}" == true ]]; then
  for arch in x64 arm64; do
    for part in "" -net -node -media; do
      archives+=("$artifact_dir/codevisor-runner$part-linux-$arch.tar.gz")
    done
  done
fi
for archive in "${archives[@]}"; do
  [[ -f "$archive" && -f "$archive.sha256" ]] || { echo "Missing archive or checksum for $archive" >&2; exit 1; }
  expected_checksum="$(awk '{print $1}' "$archive.sha256")"
  actual_checksum="$(sha256sum "$archive" | awk '{print $1}')"
  if [[ "$actual_checksum" != "$expected_checksum" ]]; then
    echo "Checksum validation failed for $archive" >&2
    exit 1
  fi
done

managed_server=false
runner_protocol=null
if [[ "${LINUX_RUNNER:-false}" == true ]]; then
  runner_protocol=1
  managed_server=true
  for arch in x64 arm64; do
    if ! protocol="$(tar -xOzf "$artifact_dir/codevisor-runner-linux-$arch.tar.gz" ./RUNNER_PROTOCOL 2>/dev/null)" || [[ "$protocol" != 1 ]]; then
      managed_server=false
      runner_protocol=null
      break
    fi
    if ! tar -tzf "$artifact_dir/codevisor-runner-linux-$arch.tar.gz" | grep -Fx -e './modules/managed-server.js' -e './bin/codevisor-server' >/dev/null; then
      managed_server=false
    fi
  done
fi

notes_name="release-notes-$tag.md"
aws s3 cp "$release_notes" "s3://$bucket/$prefix/$notes_name" \
  --endpoint-url "$R2_S3_API_ENDPOINT" \
  --content-type text/markdown \
  --cache-control "public, max-age=31536000, immutable"

mac_arches=(arm64)
for arch in "${mac_arches[@]}"; do
  archive="$artifact_dir/Codevisor-macOS-$arch.zip"
  [[ -f "$archive" ]] || { echo "Missing $archive" >&2; exit 1; }
  signature="$(node scripts/release/sign-sparkle-update.mjs "$archive" "$sparkle_public_key")"
  if [[ "$(uname -s)" == Darwin ]]; then
    length="$(stat -f %z "$archive")"
  else
    length="$(stat -c %s "$archive")"
  fi
  name="$(basename "$archive")"
  aws s3 cp "$archive" "s3://$bucket/$prefix/$name" \
    --endpoint-url "$R2_S3_API_ENDPOINT" \
    --content-type application/zip \
    --cache-control "public, max-age=31536000, immutable"

  old_feed="$work_dir/appcast-$arch-old.xml"
  new_feed="$work_dir/appcast-$arch.xml"
  curl --fail --silent --show-error "$origin/appcast-$arch.xml" --output "$old_feed" || true
  node scripts/release/update-appcast.mjs \
    --input "$old_feed" \
    --output "$new_feed" \
    --channel "$channel" \
    --version "$version" \
    --build "$build_number" \
    --url "$origin/$prefix/$name" \
    --signature "$signature" \
    --length "$length" \
    --release-notes-url "$origin/$prefix/$notes_name" \
    --release-page-url "https://github.com/$repository/releases/tag/$tag" \
    --full-release-notes-url "https://github.com/$repository/releases" \
    ${BLOOD_CROSSES_FROM:+--crosses-from "$BLOOD_CROSSES_FROM"}
  aws s3 cp "$new_feed" "s3://$bucket/appcast-$arch.xml" \
    --endpoint-url "$R2_S3_API_ENDPOINT" \
    --content-type application/xml \
    --cache-control "public, max-age=60"
done

for archive in "${archives[@]}"; do
  checksum="$archive.sha256"
  for file in "$archive" "$checksum"; do
    content_type=application/gzip
    [[ "$file" == *.sha256 ]] && content_type=text/plain
    aws s3 cp "$file" "s3://$bucket/$prefix/$(basename "$file")" \
      --endpoint-url "$R2_S3_API_ENDPOINT" \
      --content-type "$content_type" \
      --cache-control "public, max-age=31536000, immutable"
  done
done
manifest="$work_dir/$channel.json"
jq -n \
  --arg version "${tag#v}" \
  --argjson buildNumber "$build_number" \
  --arg releasePageURL "https://github.com/$repository/releases/tag/$tag" \
  --arg origin "$origin/$prefix" \
  --argjson runner "${LINUX_RUNNER:-false}" \
  --argjson managedServer "$managed_server" \
  --argjson runnerProtocol "$runner_protocol" \
  '{
    version: $version,
    buildNumber: $buildNumber,
    releasePageURL: $releasePageURL,
    targets: ($ARGS.positional | map({
      key: .,
      value: {
        archiveURL: ($origin + "/codevisor-server-" + . + ".tar.gz"),
        checksumURL: ($origin + "/codevisor-server-" + . + ".tar.gz.sha256")
      }
    }) | from_entries)
  } + (if $runner then {runnerArchiveBaseURL: $origin} else {} end)
    + (if $managedServer then {managedServer: true} else {} end)
    + (if $runnerProtocol then {runnerProtocol: $runnerProtocol} else {} end)' --args "${server_targets[@]}" > "$manifest"
if [[ -n "${BLOOD_CROSSES_FROM:-}" ]]; then
  curl --fail --silent --show-error "$origin/server/$channel.json" --output "$work_dir/$channel-old.json"
  node scripts/release/cross-server-feed.mjs --current "$work_dir/$channel-old.json" --release "$manifest" \
    --crosses-from "$BLOOD_CROSSES_FROM" --output "$work_dir/$channel-crossing.json"
  manifest="$work_dir/$channel-crossing.json"
fi
aws s3 cp "$manifest" "s3://$bucket/server/$channel.json" \
  --endpoint-url "$R2_S3_API_ENDPOINT" \
  --content-type application/json \
  --cache-control "public, max-age=60"

blood_packages=()
for system in ${BLOOD_SYSTEMS:-}; do
  case "$system" in
    macos-arm64-app) name=Codevisor-macOS-arm64.zip ;;
    linux-x64-app) name=Codevisor-Linux-x64.tar.gz ;;
    linux-arm64-app) name=Codevisor-Linux-arm64.tar.gz ;;
    windows-x64-app) name=Codevisor-Windows-x64.tar.gz ;;
    *-server) name="codevisor-server-${system%-server}.tar.gz" ;;
    *) echo "BLOOD_SYSTEMS names an unknown system: $system" >&2; exit 1 ;;
  esac
  [[ -f "$artifact_dir/$name" ]] || { echo "Missing $artifact_dir/$name for $system" >&2; exit 1; }
  if [[ "$system" == windows-*-app ]]; then
    node scripts/release/blood-app/windows-signature.mjs "$artifact_dir/$name"
  fi
  blood_packages+=(--package "$system=$artifact_dir/$name=$origin/$prefix/$name")
  if [[ "$system" == linux-*-app || "$system" == windows-*-app ]]; then
    aws s3 cp "$artifact_dir/$name" "s3://$bucket/$prefix/$name" \
      --endpoint-url "$R2_S3_API_ENDPOINT" \
      --content-type application/gzip \
      --cache-control "public, max-age=31536000, immutable"
  fi
done
if [[ "${#blood_packages[@]}" -gt 0 ]]; then
  node scripts/release/blood-app/update-feed.mjs --output "$work_dir/blood-$channel.json" \
    --version "$version" --build "$build_number" --public-key "$sparkle_public_key" "${blood_packages[@]}"
  aws s3 cp "$work_dir/blood-$channel.json" "s3://$bucket/blood/$channel.json" \
    --endpoint-url "$R2_S3_API_ENDPOINT" \
    --content-type application/json \
    --cache-control "public, max-age=60"
fi

if [[ -n "${BLOOD_CROSSES_FROM:-}" && "${#blood_packages[@]}" -gt 0 ]]; then
  last_swift="$work_dir/last-swift.zip"
  read -r last_swift_version last_swift_url < <(
    node scripts/release/appcast-item.mjs "$work_dir/appcast-arm64.xml" "$BLOOD_CROSSES_FROM"
  )
  curl --fail --silent --show-error "$last_swift_url" --output "$last_swift"
  node scripts/release/blood-app/update-feed.mjs --output "$work_dir/last-swift.json" \
    --version "$last_swift_version" --build "$BLOOD_CROSSES_FROM" --public-key "$sparkle_public_key" \
    --package "macos-arm64-app=$last_swift=$last_swift_url"
  aws s3 cp "$work_dir/last-swift.json" "s3://$bucket/blood/last-swift.json" \
    --endpoint-url "$R2_S3_API_ENDPOINT" \
    --content-type application/json \
    --cache-control "public, max-age=60"
fi

shopt -s nullglob
ghostty_archives=("$artifact_dir"/GhosttyKit-*.tar.gz)
if [[ "${#ghostty_archives[@]}" -ne 1 ]]; then
  echo "Expected exactly one GhosttyKit development artifact; found ${#ghostty_archives[@]}" >&2
  exit 1
fi
ghostty_archive="${ghostty_archives[0]}"
ghostty_checksum="$ghostty_archive.sha256"
[[ -f "$ghostty_checksum" ]] || { echo "Missing $ghostty_checksum" >&2; exit 1; }
ghostty_name="$(basename "$ghostty_archive")"
ghostty_stamp="${ghostty_name#GhosttyKit-}"
ghostty_stamp="${ghostty_stamp%.tar.gz}"
expected_checksum="$(awk '{print $1}' "$ghostty_checksum")"
actual_checksum="$(sha256sum "$ghostty_archive" | awk '{print $1}')"
if [[ ! "$expected_checksum" =~ ^[0-9a-fA-F]{64}$ || "$actual_checksum" != "$expected_checksum" ]]; then
  echo "GhosttyKit checksum validation failed" >&2
  exit 1
fi
for file in "$ghostty_archive" "$ghostty_checksum"; do
  published_name="GhosttyKit.xcframework.tar.gz"
  content_type=application/gzip
  if [[ "$file" == *.sha256 ]]; then
    published_name="$published_name.sha256"
    content_type=text/plain
  fi
  aws s3 cp "$file" "s3://$bucket/dev-artifacts/ghostty/$ghostty_stamp/$published_name" \
    --endpoint-url "$R2_S3_API_ENDPOINT" \
    --content-type "$content_type" \
    --cache-control "public, max-age=31536000, immutable"
done
