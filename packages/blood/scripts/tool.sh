#!/bin/sh
# Runs a tool of packages/blood/tools/, and builds it first when the code of the tools is newer than its program.
# Usage: packages/blood/scripts/tool.sh NAME [words]
set -eu
root=$(cd "$(dirname "$0")/../../.." && pwd)
name=$1
shift
tools=packages/blood/tools
if [ ! -f "$root/$tools/$name/main.blood" ]; then echo "There is no tool $name in $tools/" >&2; exit 2; fi
suffix=
case "$(uname -s)" in MINGW* | MSYS*) suffix=.exe ;; esac
made=$root/build/tools/$name$suffix
# Its own package and those of tools/ that it names. What those name themselves isn't looked at.
code=$(grep -o 'name: "tools\.[a-z_.]*"' "$root/$tools/$name/package.blood" | cut -d'"' -f2 | tr . / | sed 's|^|packages/blood/|')
if [ ! -x "$made" ] || [ -n "$(cd "$root" && find $code workspace.blood -newer "$made" | head -1)" ]; then
    mkdir -p "$root/build/tools"
    (
        . "$root/packages/blood/scripts/compiler.sh"
        cd "$root"
        "$blood" pkg fetch >/dev/null
        echo "Building the tool $name" >&2
        # Two at once each make their own, and the last one stays.
        said=$(queue --short "$blood" build "tools.$name.main" -o "$made.$$${suffix}" 2>&1) || { echo "$said" >&2; exit 1; }
        mv "$made.$$${suffix}" "$made"
    )
fi
MISO_ROOT=$root exec "$made" "$@"
