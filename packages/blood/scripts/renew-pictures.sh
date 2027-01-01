#!/bin/sh
# Takes what the newest finished checks on main drew as the approved pictures: renew-pictures.sh [mac] [linux] [windows]
# Only GitHub's machines draw the pictures of all three systems. Look at each changed one before you ship them.
set -eu
cd "$(dirname "$0")/../../.."
[ $# -gt 0 ] || set -- mac linux windows
drawn=$(mktemp -d)
trap 'rm -rf "$drawn"' EXIT
finished='[.[] | select(.conclusion == "success" or .conclusion == "failure")][0].databaseId // empty'
for system in "$@"; do
    case $system in
    mac) approved=apps/client/pictures ;;
    linux | windows) approved=apps/client/pictures/$system ;;
    *) sed -n '2s/^# //p' "$0" >&2; exit 2 ;;
    esac
    run=$(gh run list --workflow "check-client-blood-$system.yml" --branch main --limit 50 \
        --json databaseId,conclusion --jq "$finished")
    if [ -z "$run" ]; then echo "$system: no finished check"; continue; fi
    if ! gh run download "$run" --name "client-pictures-$system" --dir "$drawn/$system" 2>/dev/null; then
        echo "$system: check $run has no pictures that differ"
        continue
    fi
    find "$drawn/$system" -name '*.diff.png' -delete
    cp "$drawn/$system"/client/*.png "$approved/"
    echo "$system: $(find "$drawn/$system/client" -name '*.png' | wc -l | tr -d ' ') pictures from check $run"
done
