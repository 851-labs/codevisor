#!/usr/bin/env bash
set -eu
dir=$(dirname "$0")
root=$(mktemp -d)
export XDG_RUNTIME_DIR="$root" PIPEWIRE_RUNTIME_DIR="$root" XDG_CONFIG_HOME="$root/config"
export XDG_STATE_HOME="$root/state" PULSE_SERVER="unix:$root/pulse/native"
pids=()
cleanup() {
    for pid in "${pids[@]}"; do kill -TERM "$pid" 2>/dev/null || true; done
    wait || true
    rm -rf "$root"
}
trap cleanup EXIT
node scripts/heavy.mjs cc -std=c11 -Wall -Wextra -Werror "$dir/device.c" "$dir/test.c" -ldl -o "$root/test"
mkdir -p "$XDG_CONFIG_HOME/pipewire/pipewire.conf.d"
cat >"$XDG_CONFIG_HOME/pipewire/pipewire.conf.d/test.conf" <<'CONF'
context.objects = [
  { factory = adapter args = { factory.name = support.null-audio-sink node.name = voice_test media.class = Audio/Sink audio.position = [ FL FR ] } }
]
CONF
pipewire >"$root/pipewire.log" 2>&1 &
pids+=($!)
for i in {1..100}; do test -S "$root/pipewire-0" && break; sleep .03; done
test -S "$root/pipewire-0"
wireplumber >"$root/session.log" 2>&1 &
pids+=($!)
pipewire-pulse >"$root/pulse.log" 2>&1 &
pids+=($!)
sleep 1
test -S "$root/pulse/native"
pw-link -o | grep -q '^voice_test:monitor'
if pw-link -o | grep -v '^voice_test:monitor'; then exit 1; fi
"$root/test"
