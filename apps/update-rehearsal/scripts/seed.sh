#!/bin/bash
set -euo pipefail
server="http://127.0.0.1:$(jq .port "$HOME/.codevisor/data/server-port.json")"
post() { curl -sS --fail-with-body -X POST -H 'content-type: application/json' -d "$2" "$server$1"; }

command -v codex >/dev/null || npm install -g @openai/codex >/dev/null 2>&1
echo sk-rehearsal-made-up | codex login --with-api-key 2>/dev/null

folder="$HOME/Projects/garden"
if [[ ! -d "$folder/.git" ]]; then
  mkdir -p "$folder"
  git -C "$folder" init -q
  echo '# Garden' >"$folder/README.md"
  git -C "$folder" add .
  git -C "$folder" -c user.name=Rehearsal -c user.email=rehearsal@example.com commit -qm Start
fi
project="$(post /v1/projects "{\"folderPath\":\"$folder\",\"name\":\"Garden\"}")"
echo "$project" | jq -c '{id, name}'
id="$(echo "$project" | jq -r .id)"
until [[ "$(curl -sS "$server/v1/harnesses" | jq -r '.[] | select(.id == "codex") | .enabled')" == true ]]; do sleep 1; done
post /v1/bots "{\"name\":\"Gardener\",\"symbolName\":\"leaf\",\"harnessId\":\"codex\",\"projectIds\":[\"$id\"]}" >/dev/null
post /v1/sessions "{\"projectId\":\"$id\",\"harnessId\":\"codex\",\"title\":\"Plan the beds\"}" >/dev/null
curl -sS "$server/v1/bots" | jq -c .
curl -sS "$server/v1/sessions" | jq -c .
