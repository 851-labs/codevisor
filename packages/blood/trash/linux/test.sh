#!/bin/sh
# The Trash with a home folder that is made up: sh packages/blood/trash/linux/test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
folder=$(mktemp -d)
other=
trap 'rm -rf "$folder" ${other:+"$other"}' EXIT
"$BLOOD_CC" -std=c23 -O1 -Wall -Wextra -Werror "$here/trash.c" "$here/trash_test.c" -o "$folder/put"
export HOME="$folder/home"
unset XDG_DATA_HOME
trash=$HOME/.local/share/Trash
fail() { echo "trash: $1" >&2; exit 1; }
expect() { said=$("$folder/put" "$2" ${3:+"$3"}); [ "$said" = "$1" ] || fail "$2: $said went and not $1"; }

mkdir -p "$HOME" "$folder/work/a b/deep" "$folder/work/again"
echo one >"$folder/work/a b/deep/ü%.txt"
echo two >"$folder/work/again/a b"
expect 1 "$folder/work/a b/"
grep -qx one "$trash/files/a b/deep/ü%.txt" || fail "what is in a folder went along"
grep -qx "Path=$folder/work/a%20b" "$trash/info/a b.trashinfo" || fail "the note says where it was"
grep -Eqx 'DeletionDate=[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}' "$trash/info/a b.trashinfo" || fail "and when it went"
expect 1 "$folder/work/again/a b"
grep -qx two "$trash/files/a b.2" || fail "one with the same name replaces nothing"
[ -d "$trash/files/a b" ] || fail "and the first one is still there"
ln -s "$folder/work" "$folder/link"
expect 1 "$folder/link"
[ -d "$folder/work/again" ] || fail "a link goes, and not what it leads to"
expect 0 "$folder/work/nothing" "work/again"
ls "$trash/info" | grep -q nothing && fail "what didn't go leaves no note"
if [ -d /dev/shm ] && [ "$(stat -c %d /dev/shm)" != "$(stat -c %d "$folder")" ]; then
    other=$(mktemp -d /dev/shm/trash.XXXXXX)
    echo three >"$other/far"
    there=/dev/shm/.Trash-$(id -u)
    had=$([ -e "$there" ] && echo yes || echo no)
    expect 1 "$other/far"
    note=$(grep -l "Path=${other#/dev/shm/}/far" "$there"/info/far*.trashinfo) || fail "another disk has a Trash of its own"
    name=$(basename "$note" .trashinfo)
    grep -qx three "$there/files/$name" || fail "and it is in there"
    rm "$there/files/$name" "$note"
    [ "$had" = yes ] || rm -r "$there"
fi
echo "trash: ok"
