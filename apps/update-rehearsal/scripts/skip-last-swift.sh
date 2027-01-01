#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
results="$1/skips-last-swift" blood="$2"
scripts="$(cd "$(dirname "$0")" && pwd)"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
client="$HOME/Library/Application Support/Codevisor/client.sqlite"
mark="key = 'update_guard.opened_by_build'"

rm -rf "$results"
mkdir -p "$results"
"$scripts/start-over.sh"
node "$scripts/snapshot.mjs" "$results/before.json"
source "$scripts/looking.sh"

osascript -e 'quit app id "com.851labs.HerdMan"'
while [[ -n "$(app_process)" ]]; do sleep 0.3; done
launchctl bootout "gui/$(id -u)/com.851labs.Codevisor.ServerAgent" 2>/dev/null || true
sqlite3 "$client" "delete from client_metadata where $mark"
rm -rf "$app" "$home_update"
cp -cRp "$blood" "$app"
wanted="$(build)"
open "$app"
log "opened build $wanted on data without the mark"

before=""
for _ in {1..800}; do
  now="build $(build), $(state), app $(app_process), mark $(sqlite3 "$client" "select value from client_metadata where $mark" 2>/dev/null || true)"
  if [[ "$now" != "$before" ]]; then
    log "$now"
    before="$now"
  fi
  [[ "$(build)" -ge "$wanted" && "$(state)" == *healthy* ]] && break
  sleep 0.3
done
sleep 10
"$scripts/conclude.sh" skips-last-swift "$1"
[[ "$(build)" -ge "$wanted" && "$(state)" == *healthy* ]]
