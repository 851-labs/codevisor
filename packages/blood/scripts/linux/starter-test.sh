#!/bin/sh
# Starts made-up versions with the real starter: sh packages/blood/scripts/linux/starter-test.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
installed=$folder/installed
export HOME="$folder/home"
unset CODEVISOR_DATA_DIR CODEVISOR_LOGS_DIR
mine=$HOME/.codevisor
"$BLOOD_CC" -std=c23 -O1 -Wall -Wextra -Werror "-DINSTALLED=\"$installed\"" "$root/apps/client/installed/linux/starter.c" -o "$folder/starter"

version() {
    mkdir -p "$1/bin"
    echo "{\"version\":\"1.0.0\",\"buildNumber\":$2}" >"$1/BUILD.json"
    for program in codevisor-app codevisor-server codevisor; do
        printf '#!/bin/sh\necho "%s %s:" "$@"\n' "$program" "$2" >"$1/bin/$program"
        chmod +x "$1/bin/$program"
    done
}
expect() {
    what=$1 wanted=$2
    shift 2
    said=$("$@" 2>&1) || true
    if [ "$said" != "$wanted" ]; then
        echo "starter: $what. It said \"$said\" and not \"$wanted\"" >&2
        exit 1
    fi
}
pointer() { echo "$1" >"$mine/linux-build"; }

version "$installed/app" 5
version "$mine/versions/linux-7" 7
expect "without a pointer the installed version starts" "codevisor-app 5: --open feed" "$folder/starter" --open feed
pointer 7
expect "the pointer chooses a newer version" "codevisor-app 7:" "$folder/starter"
pointer 8
expect "a version that isn't there doesn't start" "codevisor-app 5:" "$folder/starter"
pointer 4
expect "an older one doesn't start" "codevisor-app 5:" "$folder/starter"
pointer nonsense
expect "a damaged pointer is as good as none" "codevisor-app 5:" "$folder/starter"
version "$mine/versions/linux-9" 7
pointer 9
expect "a folder with another build in it doesn't start" "codevisor-app 5:" "$folder/starter"
pointer 7
data=$HOME/.codevisor/data
words="serve --host 0.0.0.0 --db $data/codevisor-server.sqlite --upgrade-status $data/data-upgrade.json --auth token --kind local --service-managed 1"
expect "the server is of the same version" "codevisor-server 7: $words" "$folder/starter" --server
expect "without systemd it says nothing" "" "$folder/starter" --server-in-background
expect "its words are in the log" "codevisor-server 7: $words" cat "$HOME/.codevisor/logs/server.log"
ln -s "$folder/starter" "$folder/codevisor"
expect "the command is of the same version" "codevisor 7: start --port 5" "$folder/codevisor" start --port 5
printf '#!/bin/sh\necho "$CODEVISOR_APP_HOSTED $CODEVISOR_APP_STARTER $CODEVISOR_APP_UPDATE_REQUEST_PATH"\n' >"$mine/versions/linux-7/bin/codevisor"
expect "the command knows whose server it starts" "1 $installed/codevisor-app $data/app-update-request.json" "$folder/codevisor"

# A program with the name of a server that a person started. /bin/sh is no program of ours.
mkdir -p "$data"
printf '#!/bin/sh\nsleep 30\n' >"$folder/codevisor-server"
sh "$folder/codevisor-server" serve &
other=$!
trap 'kill $other; rm -rf "$folder"' EXIT
echo "{\"pid\": $other}" >"$data/codevisor-server.sqlite.server-owner.json"
expect "the person's own server stays the only one" "Codevisor: process $other is the server of this data already" "$folder/starter" --server
echo "{\"pid\": $$}" >"$data/codevisor-server.sqlite.server-owner.json"
expect "a number that another program has by now isn't a server" "codevisor-server 7: $words" "$folder/starter" --server
echo "starter: all good"
