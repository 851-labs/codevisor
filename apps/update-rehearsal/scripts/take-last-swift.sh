#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
results="$1/last-swift" wanted="$2"
scripts="$(cd "$(dirname "$0")" && pwd)"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
data="$HOME/.codevisor/data"

rm -rf "$results"
mkdir -p "$results"
"$scripts/start-over.sh"
node "$scripts/snapshot.mjs" "$results/before.json"
source "$scripts/looking.sh"

log "before: build $(build), app $(app_process)"
echo '{}' >"$data/app-update-request.json"
for _ in {1..400}; do
  [[ "$(build)" == "$wanted" && -n "$(app_process)" ]] && break
  sleep 0.3
done
log "now: build $(build), state $(state), app $(app_process)"
[[ "$(build)" == "$wanted" ]]
sleep 15
node "$scripts/snapshot.mjs" "$results/after.json"
node "$scripts/compare.mjs" "$results/before.json" "$results/after.json" | tee "$results/difference.txt"
"$scripts/start-over.sh" save
