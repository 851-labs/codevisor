#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")" && pwd)
scripts=$root/packages/blood/scripts
tool() { sh "$scripts/tool.sh" "$@"; }
case "${1:-}" in help | -h | "") exec sh "$scripts/tool.sh" help ;; esac
case "${1:-} ${2:-}" in "drive start") ;; "drive "*) shift; exec sh "$scripts/tool.sh" drive "$@" ;; esac
. "$scripts/compiler.sh"
cd "$root"
if ! packages=$("$blood" pkg fetch 2>&1); then echo "$packages" >&2; exit 1; fi
if [ "$(uname -s)" = Darwin ] && [ -z "${CODEVISOR_BUILD_CORES:-}" ]; then
    pace=
    case "${1:-} ${2:-}" in "check --all" | "test ") pace=long ;; "check "* | "test "*) pace=--short ;; esac
    if [ -n "$pace" ]; then
        result=0
        queue ${pace#long} sh "$root/b" "$@" || result=$?
        exit $result
    fi
fi
build_app() { mkdir -p build && queue "$blood" build client.main -o build/client ${BLOOD_FLAGS:-} >&2; }
case "${1:-}" in
client)
    shift
    build_app
    for argument in "$@"; do
        case "$argument" in --bench | --script | --shot | --pictures | --headless) export MISO_BACKGROUND=1 ;; esac
    done
    exec build/client "$@"
    ;;
drive)
    shift
    build_app
    exec sh "$scripts/tool.sh" drive "$@"
    ;;
speed)
    shift
    case " $* " in *" --help "* | *" -h "*) ;; *)
        build_app
        tool drive help >/dev/null
        ;;
    esac
    exec sh "$scripts/tool.sh" speed "$@"
    ;;
pictures)
    shift
    build_app
    MISO_BACKGROUND=1 exec build/client --pictures "$@"
    ;;
headers) exec sh "$scripts/headers.sh" ;;
tree | style | upstream)
    name=$1
    shift
    exec sh "$scripts/tool.sh" "$name" "$@"
    ;;
check)
    if [ "$(uname -s)" = Darwin ]; then sh packages/blood/ui/mac/build-metallib.sh --check; fi
    case "${2:-}" in
    "") where="apps/client packages/blood/tools" ;;
    --all) where="" ;;
    *) exec "$blood" "$@" ;;
    esac
    copy=$(tool without_tests)
    BLOOD_JOBS=$(half_the_jobs)
    (cd "$copy" && "$blood" check $where) >build/without-tests.txt 2>&1 &
    second=$!
    result=0
    "$blood" check $where || result=$?
    if ! wait $second; then
        if [ $result = 0 ]; then
            cat build/without-tests.txt >&2
            echo "The client doesn't build: this uses names that only _tests.blood files have." >&2
        fi
        result=1
    fi
    exit $result
    ;;
test)
    shift
    exec sh "$scripts/test.sh" "$blood" "$@"
    ;;
*) exec "$blood" "$@" ;;
esac
