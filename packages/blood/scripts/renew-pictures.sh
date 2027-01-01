#!/bin/sh
# Takes what the newest finished `Check client pictures` on main drew as the approved pictures. Only GitHub's machines
# draw those of all three systems. Look at each changed one before you ship them.
# renew-pictures.sh [mac] [linux] [windows]
set -eu
cd "$(dirname "$0")/../../.."
[ $# -gt 0 ] || set -- mac linux windows
drawn=$(mktemp -d)
trap 'rm -rf "$drawn"' EXIT
# A busy day can cancel hundreds of checks while a Mac is occupied.
latest() {
    gh run list --workflow check-client-pictures.yml --branch main --status "$1" --limit 1 \
        --json number,databaseId,headSha --jq '.[] | [.number, .databaseId, .headSha] | @tsv'
}
passed=$(latest success)
failed=$(latest failure)
latest_run=$(printf '%s\n' "$passed" "$failed" | sort -rn | head -1)
run=$(echo "$latest_run" | cut -f2)
commit=$(echo "$latest_run" | cut -f3)
if [ -z "$run" ]; then echo "There is no finished check" >&2; exit 1; fi
git merge-base --is-ancestor "$commit" HEAD || { echo "Update from main before you renew pictures" >&2; exit 1; }
for system in "$@"; do
    case $system in
    mac) approved=apps/client/pictures ;;
    linux | windows) approved=apps/client/pictures/$system ;;
    *) sed -n '4s/^# //p' "$0" >&2; exit 2 ;;
    esac
    artifact=client-pictures-$system
    available=$(gh api "repos/{owner}/{repo}/actions/runs/$run/artifacts?name=$artifact" --jq '.total_count')
    if [ "$available" = 0 ]; then
        echo "$system: check $run kept none: all are approved, or the build failed"
        continue
    fi
    gh run download "$run" --name "$artifact" --dir "$drawn/$system"
    find "$drawn/$system" -name '*.diff.png' -delete
    count=0
    for picture in "$drawn/$system"/client/*.png; do
        [ -f "$picture" ] || continue
        target=$approved/${picture##*/}
        if git diff --quiet "$commit" HEAD -- "$target"; then
            cp "$picture" "$target"
            count=$((count + 1))
        else
            echo "Keeping newer $target"
        fi
    done
    for gone in "$drawn/$system"/client/*.gone; do
        target=$approved/$(basename "$gone" .gone).png
        if [ -f "$target" ] && git diff --quiet "$commit" HEAD -- "$target"; then
            rm "$target"
            echo "Removed $target, which nothing draws any more"
        fi
    done
    echo "$system: $count pictures from check $run"
done
