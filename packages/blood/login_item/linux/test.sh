#!/bin/sh
# Opening at login with a home folder that is made up: sh packages/blood/login_item/linux/test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
mkdir -p "$folder/app/bin" "$folder/home"
"$BLOOD_CC" -std=c23 -O1 -Wall -Wextra -Werror "$here/login_item.c" "$here/login_item_test.c" -o "$folder/app/bin/app"
export HOME="$folder/home"
unset XDG_CONFIG_HOME
file=$HOME/.config/autostart/dev.codevisor.Codevisor.desktop
expect() {
    said=$("$folder/app/bin/app" $3)
    if [ "$said" != "$2" ]; then echo "login item: $1. It said \"$said\" and not \"$2\"" >&2; exit 1; fi
}

expect "a build of a developer has nothing to open" unavailable on
if [ -e "$HOME/.config" ]; then echo "login item: and it left something" >&2; exit 1; fi
echo '{"buildNumber":5}' >"$folder/app/BUILD.json"
expect "it is off at first" off ""
expect "it goes on, and makes the folder" on on
grep -qx "Exec=codevisor-app" "$file"
expect "it stays on" on ""
echo "Hidden=true" >>"$file"
expect "the desktop's settings turned it off" off ""
expect "and here it comes back" on on
echo "X-GNOME-Autostart-enabled=false" >>"$file"
expect "GNOME turned it off" off ""
expect "it goes off" off off
if [ -e "$file" ]; then echo "login item: the file is still there" >&2; exit 1; fi
expect "off twice is no problem" off off
export XDG_CONFIG_HOME="$folder/other"
expect "it uses the person's own folder for settings" on on
test -s "$folder/other/autostart/dev.codevisor.Codevisor.desktop"
if ls -A "$folder/other/autostart" | grep -v '^dev.codevisor.Codevisor.desktop$'; then echo "login item: something else is there" >&2; exit 1; fi
rm -r "$folder/other" && mkdir "$folder/other" && : >"$folder/other/autostart"
expect "it says so when it can't" off on
echo "login item: ok"
