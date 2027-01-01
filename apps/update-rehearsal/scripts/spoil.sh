#!/bin/bash
set -euo pipefail

if [[ "$(sysctl -n kern.hv_vmm_present)" != 1 ]]; then
  echo "This isn't a virtual Mac" >&2
  exit 70
fi
behavior="$1"
app=/Applications/Codevisor.app
home_update="$HOME/.codevisor/update"
source "$(dirname "$0")/looking.sh"

damage_of() {
  case "$1" in
    damages-first-page | damages-own-first-page) echo "the first page" ;;
    damages-middle | damages-own-middle) echo "in the middle" ;;
    cuts-off-data) echo "cut off" ;;
  esac
}

database_of() {
  case "$1" in
    damages-own-*) echo "$HOME/Library/Application Support/Codevisor/client.sqlite" ;;
    *) echo "$HOME/.codevisor/data/codevisor-server.sqlite" ;;
  esac
}

await_report_of() {
  until jq -e ".process == $1" "$home_update/first-launch.json" >/dev/null 2>&1; do
    kill -0 "$1" || return 0
    sleep 0.01
  done
}

old_build="$(build)"
spoiled=""
ends=$((SECONDS + 300))
while ((SECONDS < ends)); do
  case "$(state)" in *restored* | *healthy* | *restore_failed*) exit 0 ;; esac
  installed="$(build)"
  process="$(app_process)"
  if [[ "$installed" != "$old_build" && "$installed" != none && -n "$process" && "$process" != "$spoiled" ]] && kill -0 "$process"; then
    case "$behavior" in
      crashes-at-once) kill -SEGV "$process" ;;
      crashes)
        await_report_of "$process"
        kill -SEGV "$process"
        ;;
      hangs-at-once) kill -STOP "$process" ;;
      hangs)
        await_report_of "$process"
        kill -STOP "$process"
        ;;
      damages-* | cuts-*)
        kill -STOP "$process"
        until [[ "$(state)" == *starting* ]]; do sleep 0.02; done
        DAMAGED_DATABASE="$(database_of "$behavior")" DAMAGE="$(damage_of "$behavior")" \
          node "$(dirname "$0")/damage.mjs"
        kill -CONT "$process"
        ;;
      *) exit 0 ;;
    esac
    spoiled="$process"
    echo "$(date +%T) $behavior: process $process"
  fi
  sleep 0.02
done
