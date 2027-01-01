#!/usr/bin/env bash
set -euo pipefail

repository="repos/$GITHUB_REPOSITORY/actions"
blood_macs=2

merges_since_pass() {
  local workflow="$1" base="" paths=() path
  if [[ "$GITHUB_REF" != refs/heads/main ]]; then
    base="$(git merge-base origin/main HEAD)"
  elif [[ "$GITHUB_EVENT_NAME" != schedule ]]; then
    base="$(gh api "$repository/workflows/$workflow/runs?branch=main&status=success&per_page=1" \
      --jq '.workflow_runs[0].head_sha // empty')"
  fi
  if [[ -z "$base" ]] || ! git merge-base --is-ancestor "$base" HEAD; then
    echo "base=" >>"$GITHUB_OUTPUT"
    echo "This run checks everything." | tee -a "$GITHUB_STEP_SUMMARY"
    return
  fi
  echo "base=$base" >>"$GITHUB_OUTPUT"
  while IFS= read -r path; do paths+=(":(glob)$path"); done \
    < <(yq '.on.push.paths[]' ".github/workflows/$workflow")
  {
    echo "### Changes since the last pass, at ${base:0:9}"
    echo
    git log --format='- %h %s' "$base..HEAD" -- "${paths[@]}"
  } | tee -a "$GITHUB_STEP_SUMMARY"
}

macs_of() {
  local workflow="$1" wanted="$2" runs run
  runs="$(gh api "$repository/workflows/$workflow/runs?per_page=10" \
    --jq '.workflow_runs[] | select(.status != "completed") | .id')" || return 1
  for run in $runs; do
    gh api --paginate "$repository/runs/$run/jobs?per_page=100" --jq ".jobs[]
      | select(.status | IN($wanted))
      | select(.labels | any(test(\"^(macos|xcode)-\")))
      | .name" || return 1
  done
}

macs_are_free() {
  local build checks workflow taken=0
  build="$(macs_of build.yml '"queued"')" || return 1
  if [[ -n "$build" ]]; then
    echo "Build waits for a Mac: ${build//$'\n'/, }"
    return 1
  fi
  for workflow in check-client-blood-mac.yml check-client-pictures.yml check-server-blood-mac.yml check-updater-blood.yml; do
    checks="$(macs_of "$workflow" '"queued", "in_progress"')" || return 1
    if [[ -n "$checks" ]]; then taken=$((taken + $(wc -l <<<"$checks"))); fi
  done
  echo "Checks of Blood use $taken Macs."
  ((taken < blood_macs))
}

case "${1:-}" in
merges-since-pass) merges_since_pass "$2" ;;
wait-for-macs) until macs_are_free; do sleep 120; done ;;
*)
  echo "usage: blood-checks.sh merges-since-pass <workflow file> | wait-for-macs" >&2
  exit 2
  ;;
esac
