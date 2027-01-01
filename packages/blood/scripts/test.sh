#!/bin/sh
# ./b test, with the compiler in $1. It runs in the root of the repository.
#
# --callers: with the tests of all that calls the code in the paths, as Blood does it.
# --live: those that use real files, processes, windows or clocks, which have the tag. --all: both. Without either the
# ordinary ones, whose result only depends on the code.
set -eu
blood=$1
scripts=$(cd "$(dirname "$0")" && pwd)
shift
# Some tests start small Mac programs. They stay behind every window too.
export MISO_BACKGROUND=1
# Beside other builds a test takes longer than alone, and that is no failure.
export BLOOD_TEST_TIMEOUT_MS="${BLOOD_TEST_TIMEOUT_MS:-90000}"
has_callers=no which=ordinary
for argument in "$@"; do
    shift
    if [ "$argument" = --callers ]; then has_callers=yes
    elif [ "$argument" = --live ]; then which=live
    elif [ "$argument" = --all ]; then which=all
    else set -- "$@" "$argument"; fi
done
# Whoever replays a failure has its token from one or the other.
if [ -n "${MISO_REPLAY:-}" ]; then which=all; fi
runner=blood
case "$(uname -s):$has_callers" in
    MINGW*:no)
        case "$*" in
            packages/blood/ui | packages/blood/ui/ | "packages/blood/ui --slot all-ui --timeout "*) runner=windows-ui ;;
        esac ;;
esac
sh "$scripts/test-names.sh" "$@"
if [ "$has_callers" = no ]; then
    # No namespace has a space.
    set -- "$@" $(sh "$scripts/own-tests.sh" "$@")
fi
# The token of a failure from packages/blood/random_tests. Whoever replays it wants to see that it ran, also when all is
# well.
if [ -n "${MISO_REPLAY:-}" ]; then
    if [ $# = 0 ]; then echo "test: with MISO_REPLAY name the file of the test" >&2; exit 2; fi
    export BLOOD_NO_VERDICT_CACHE=1
    set -- "$@" --show-output
    # In the environment of the tests it would keep every random test from being cached, so it goes into the code.
    replay=packages/blood/random_tests/replay.blood
    trap 'git checkout -q -- "$replay"' EXIT
    trap 'exit 130' INT TERM
    token=$(printf %s "$MISO_REPLAY" | sed 's/[\\"]/\\&/g; s/\$/$$/g')
    cat >"$replay" <<END
namespace random_tests

priv const REPLAY_TOKEN: str = "$token"
priv fn report_passed_replay(name: str) { let _ = dbg("\$name: nothing is wrong in this replay") }
END
fi
# Without anything all of them, as groups that call this again.
if [ $# = 0 ]; then
    case "$which" in ordinary) ;; *) set -- "--$which" ;; esac
    # It runs two groups at once.
    BLOOD_JOBS=$(((${BLOOD_JOBS:-4} + 1) / 2)) exec sh "$scripts/tool.sh" test_all "$@"
fi
case " $* " in *" --tag "* | *" --tag="* | *" --last "*) ;; *)
    case "$which" in ordinary) set -- "$@" --skip-tag live ;; live) set -- "$@" --tag live ;; esac ;;
esac
# Blood runs one test command at a time in a store. While another one runs, this one takes a store of its own, which
# makes the first run there slower and costs disk: 100 MB for a small package. With all of them taken it waits.
store=
take_store() {
    mkdir -p build/test-stores
    for name in main side-1 side-2; do
        exec 9>>"build/test-stores/$name"
        if command -v lockf >/dev/null; then lockf -s -t 0 9 || continue
        elif command -v flock >/dev/null; then flock -n 9 || continue
        fi
        store=$name
        break
    done
    echo "${store:-main}" >build/test-stores/last
}
case " $* " in
*" --slot "* | *" --db "* | *" --db="*) ;;
# What ran last is in the store where it ran.
*" --last "* | *" --failed "*) store=$(cat build/test-stores/last 2>/dev/null || echo main) ;;
*) if [ -z "${BLOOD_DB:-}" ]; then take_store; fi ;;
esac
case "$store" in side-*) set -- "$@" --slot "$store" ;; esac
result=0
if [ "$runner" = windows-ui ]; then
    node "$scripts/test-ui-windows.mjs" "$blood" "$@" || result=$?
else
    "$blood" test "$@" 9>&- || result=$?
fi
if [ "$result" != 0 ] && [ "$which" = ordinary ]; then
    echo "test: live tests were left out. --live runs those, and --all both." >&2
fi
exit "$result"
