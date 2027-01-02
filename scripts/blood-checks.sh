#!/usr/bin/env bash
set -euo pipefail

repository="repos/$GITHUB_REPOSITORY/actions"
settings="$(dirname "$0")/blood-queue.json"

last_pass() {
  gh api "$repository/workflows/$1/runs?branch=main&status=success&per_page=100" \
    --jq "[.workflow_runs[] | select(.display_title | test(\"$2\"))][0].head_sha // empty"
}

paths_of() {
  jq -r --arg check "${1%.yml}" \
    '.checks[$check] as $it | ($it.paths[] | ":(glob)" + .), ((.never + ($it.except // []))[] | ":(exclude,glob)" + .)' \
    "$settings"
}

last_look() {
  node "$(dirname "$0")/blood-look.mjs" "$1" >&2
  sed -n 's/^base=//p' "$GITHUB_OUTPUT" | tail -1
}

merges_since_pass() {
  local workflow="$1" base="" since="" paths=() path
  if [[ "$GITHUB_REF" != refs/heads/main ]]; then
    base="$(git merge-base origin/main HEAD)"
    since="$base"
  elif [[ "${SCOPE:-}" == merges ]]; then
    base="$(last_pass "$workflow" "^[^:]*$")"
    since="$base"
    if [[ "${COUNTS_FROM:-}" == look ]]; then base="$(last_look "$workflow")"; fi
  else
    since="$(last_pass "$workflow" "[(]daily[)]$")"
    since="${since:-$(last_pass "$workflow" "^[^:]*$")}"
  fi
  if [[ -z "$base" ]] || ! git merge-base --is-ancestor "$base" HEAD; then
    base=""
    echo "This run checks everything." | tee -a "$GITHUB_STEP_SUMMARY"
  fi
  echo "base=$base" >>"$GITHUB_OUTPUT"
  if [[ -z "$since" ]] || ! git merge-base --is-ancestor "$since" HEAD; then return; fi
  while IFS= read -r path; do paths+=("$path"); done < <(paths_of "$workflow")
  {
    echo "### Changes since the last pass, at ${since:0:9}"
    echo
    git log --format='- %h %s' "$since..HEAD" -- "${paths[@]}"
  } | tee -a "$GITHUB_STEP_SUMMARY"
}

server_differs() {
  local system="$1" differs=true
  if [[ -n "$BASE_COMMIT" ]] && git diff --quiet "$BASE_COMMIT" HEAD -- \
    ":(glob)apps/server-blood/**/*$system*" ":(glob)apps/server-blood/**/*$system*/**" \
    apps/server-blood/native apps/server-blood/release apps/server-blood/updates \
    apps/server-blood/dev.mjs scripts/blood.lock.json ".github/workflows/check-server-blood-$system.yml"; then
    differs=false
  fi
  echo "differs=$differs" | tee -a "$GITHUB_OUTPUT"
}

runs_of() {
  local workflow status
  for workflow in "$@"; do
    for status in queued in_progress; do
      gh api "$repository/workflows/$workflow.yml/runs?status=$status&per_page=20" --jq '.workflow_runs[].id' || return 1
    done
  done
}

hosted_macs() {
  local wanted="$1" runs run
  shift
  runs="$(runs_of "$@")" || return 1
  for run in $runs; do
    gh api --paginate "$repository/runs/$run/jobs?per_page=100" --jq ".jobs[]
      | select(.status | IN($wanted))
      | select(.labels | any(test(\"^(macos|xcode)-\")))
      | .name" || return 1
  done
}

macs_are_free() {
  local releases checks taken=0
  releases="$(hosted_macs '"queued"' $(jq -r '.first[]' "$settings"))" || return 1
  if [[ -n "$releases" ]]; then
    echo "These go first: ${releases//$'\n'/, }"
    return 1
  fi
  checks="$(hosted_macs '"queued", "in_progress"' $(jq -r '.checks | to_entries[] | select(.value.macs > 0).key' "$settings"))" || return 1
  if [[ -n "$checks" ]]; then taken="$(wc -l <<<"$checks")"; fi
  echo "Checks of Blood use $((taken)) Macs."
  ((taken < $(jq .macs "$settings")))
}

wait_for_macs() {
  while true; do
    until macs_are_free; do sleep 120; done
    sleep $((RANDOM % 45))
    if macs_are_free; then return; fi
  done
}

case "${1:-}" in
merges-since-pass) merges_since_pass "$2" ;;
server-differs) server_differs "$2" ;;
wait-for-macs) wait_for_macs ;;
*)
  echo "usage: blood-checks.sh merges-since-pass <workflow file> | server-differs <system> | wait-for-macs" >&2
  exit 2
  ;;
esac
