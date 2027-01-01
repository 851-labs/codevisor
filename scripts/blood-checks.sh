#!/usr/bin/env bash
set -euo pipefail

repository="repos/$GITHUB_REPOSITORY/actions"
blood_macs=2
workflows_with_macs="build-client-blood check-client-blood-mac check-client-pictures check-server-blood-mac
  check-updater-blood release-blood release-blood-mac"

last_pass() {
  gh api "$repository/workflows/$1/runs?branch=main&status=success&per_page=1$2" \
    --jq '.workflow_runs[0].head_sha // empty'
}

merges_since_pass() {
  local workflow="$1" base="" since="" paths=() path
  if [[ "$GITHUB_REF" != refs/heads/main ]]; then
    base="$(git merge-base origin/main HEAD)"
    since="$base"
  elif [[ "$GITHUB_EVENT_NAME" == push ]]; then
    base="$(last_pass "$workflow" "")"
    since="$base"
  else
    since="$(last_pass "$workflow" "&event=schedule")"
    since="${since:-$(last_pass "$workflow" "")}"
  fi
  if [[ -z "$base" ]] || ! git merge-base --is-ancestor "$base" HEAD; then
    base=""
    echo "This run checks everything." | tee -a "$GITHUB_STEP_SUMMARY"
  fi
  echo "base=$base" >>"$GITHUB_OUTPUT"
  if [[ -z "$since" ]] || ! git merge-base --is-ancestor "$since" HEAD; then return; fi
  while IFS= read -r path; do paths+=(":(glob)$path"); done \
    < <(yq '.on.push.paths[]' ".github/workflows/$workflow")
  {
    echo "### Changes since the last pass, at ${since:0:9}"
    echo
    git log --format='- %h %s' "$since..HEAD" -- "${paths[@]}"
  } | tee -a "$GITHUB_STEP_SUMMARY"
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
  releases="$(hosted_macs '"queued"' build release-alpha nightly)" || return 1
  if [[ -n "$releases" ]]; then
    echo "These go first: ${releases//$'\n'/, }"
    return 1
  fi
  checks="$(hosted_macs '"queued", "in_progress"' $workflows_with_macs)" || return 1
  if [[ -n "$checks" ]]; then taken="$(wc -l <<<"$checks")"; fi
  echo "Checks of Blood use $((taken)) Macs."
  ((taken < blood_macs))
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
wait-for-macs) wait_for_macs ;;
*)
  echo "usage: blood-checks.sh merges-since-pass <workflow file> | wait-for-macs" >&2
  exit 2
  ;;
esac
