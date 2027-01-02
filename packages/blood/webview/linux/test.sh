#!/bin/sh
# Builds page_test.c and runs it with the browser program: `sh packages/blood/webview/linux/test.sh [FOLDER]`. Without a
# folder that is the one of this checkout in build/browser, which it brings up to date. Otherwise it is FOLDER/browser. With
# --build FILE it only builds the test, for a computer without a compiler. There it looks for the browser beside itself.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
build() { "$BLOOD_CC" -std=c23 -g -Wall -Wextra -Werror "$here/page.c" "$here/page_test.c" -lpthread -o "$1"; }
if [ "${1:-}" = --build ]; then
    build "$2"
    exit
fi
if [ $# = 0 ]; then node "$root/packages/blood/scripts/browser/linux.mjs"; fi
browser=$(cd "${1:-$root/build}/browser" && pwd)
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
build "$folder/page-test"
ln -s "$browser" "$folder/browser"
HOME=$folder "$folder/page-test"
