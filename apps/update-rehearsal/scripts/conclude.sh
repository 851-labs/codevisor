#!/bin/bash
set -euo pipefail
results="$2/$1"
node "$(dirname "$0")/snapshot.mjs" "$results/after.json"
node "$(dirname "$0")/compare.mjs" "$results/before.json" "$results/after.json" >"$results/difference.txt" || true
cp "$HOME/.codevisor/update/update.json" "$results/" 2>/dev/null || true
cp "$HOME/rehearsal/standin.json" "$results/" 2>/dev/null || true
cat "$results/difference.txt"
if [[ -f "$results/standin.json" ]]; then jq -r '.findings[] | "\(.name): \(.answer)"' "$results/standin.json"; fi
