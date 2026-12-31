#!/bin/bash
set -euo pipefail
scripts="$(cd "$(dirname "$0")" && pwd)"
results="$2/$1"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
source "$scripts/looking.sh"
log "the power is back: build $(build), $(state), app $(app_process), guard $(pgrep -f "codevisor-update watch" | tr '\n' ' ' || true)"
open "$app"
source "$scripts/follow.sh"
sleep 15
log "after 15 more seconds: build $(build), $(state), app $(app_process)"
"$scripts/conclude.sh" "$1" "$2"
