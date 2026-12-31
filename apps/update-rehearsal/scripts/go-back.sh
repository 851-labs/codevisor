#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
scripts="$(cd "$(dirname "$0")" && pwd)"
results="$1/go-back"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
source "$scripts/looking.sh"

"$scripts/case.sh" works "$1" >/dev/null
rm -rf "$results"
mkdir -p "$results"
cp "$1/works/before.json" "$results/"
log "the new version works: build $(build), $(state), app $(app_process)"
"$home_update/codevisor-update" restore "$home_update/update.json" &
sleep 0.3
source "$scripts/follow.sh"
sleep 15
log "after 15 more seconds: build $(build), $(state), app $(app_process)"
"$scripts/conclude.sh" go-back "$1"
