#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
behavior="$1" results="$2/$1"
scripts="$(cd "$(dirname "$0")" && pwd)"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
data="$HOME/.codevisor/data"

rm -rf "$results"
mkdir -p "$results" "$HOME/rehearsal"
"$scripts/start-over.sh"
echo "$behavior" >"$HOME/rehearsal/behavior"
rm -f "$HOME/rehearsal/standin.json"
node "$scripts/snapshot.mjs" "$results/before.json"
sync

route -n get default | awk '/gateway/ {print $2}' >"$HOME/rehearsal/neighbor"

source "$scripts/looking.sh"

log "before: build $(build), state $(state)"

[[ -z "${REAL_CLIENT:-}" ]] || "$scripts/spoil.sh" "$behavior" >"$results/spoiled.log" 2>&1 &
echo '{}' >"$data/app-update-request.json"
log "asked the app to update"
source "$scripts/follow.sh"
sleep 15
log "after 15 more seconds: build $(build), $(state), app $(app_process)"
"$scripts/conclude.sh" "$behavior" "$2"
