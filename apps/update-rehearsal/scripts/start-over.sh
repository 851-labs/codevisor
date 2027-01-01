#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
saved="$HOME/kit/start"
app=/Applications/Codevisor.app
agent="gui/$(id -u)/com.851labs.Codevisor.ServerAgent"
parts=(
  ".codevisor"
  "Library/Application Support/Codevisor"
  "Library/Application Support/com.851labs.HerdMan"
  "Library/WebKit/com.851labs.HerdMan"
)

app_processes() { pgrep -f "^$app/" || true; }

remove_despite_last_writes() {
  for _ in {1..20}; do
    rm -rf "$1" 2>/dev/null && return 0
    sleep 0.5
  done
  rm -rf "$1"
}

quit() {
  osascript -e 'quit app id "com.851labs.HerdMan"' 2>/dev/null || true
  for _ in {1..40}; do
    [[ -z "$(app_processes)" ]] && break
    sleep 0.25
  done
  launchctl bootout "$agent" 2>/dev/null || true
  for process in $(app_processes); do kill -9 "$process" 2>/dev/null || true; done
  sleep 1
}

quit
if [[ "${1:-}" == save ]]; then
  rm -rf "$saved"
  mkdir -p "$saved"
  for part in "${parts[@]}"; do
    if [[ -e "$HOME/$part" ]]; then
      mkdir -p "$saved/$(dirname "$part")"
      cp -cRp "$HOME/$part" "$saved/$part"
    fi
  done
  defaults export com.851labs.HerdMan "$saved/preferences.plist"
  cp -cRp "$app" "$saved/app"
else
  for part in "${parts[@]}"; do
    remove_despite_last_writes "${HOME:?}/$part"
    if [[ -e "$saved/$part" ]]; then cp -cRp "$saved/$part" "$HOME/$part"; fi
  done
  defaults import com.851labs.HerdMan "$saved/preferences.plist"
  rm -rf "$app"
  cp -cRp "$saved/app" "$app"
fi

open "$app"
port="$HOME/.codevisor/data/server-port.json"
for _ in {1..60}; do
  curl -sf "http://127.0.0.1:$(jq .port "$port" 2>/dev/null)/v1/projects" >/dev/null && exit 0
  sleep 0.5
done
echo "The app's server didn't answer" >&2
exit 1
