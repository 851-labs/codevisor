#!/bin/sh
set -eu
root=$(cd "$(dirname "$0")" && pwd)
scripts=$root/packages/blood/scripts
tool() { sh "$scripts/tool.sh" "$@"; }
case "${1:-}" in help | -h | "") exec sh "$scripts/tool.sh" help ;; esac
case "${1:-} ${2:-}" in "drive start") ;; "drive "*) shift; exec sh "$scripts/tool.sh" drive "$@" ;; esac
can_link_without_rust=$([ "$(uname -s)" = Linux ] || echo yes)
if [ -z "$can_link_without_rust" ]; then
    case " $* " in
    " speed "*" --help "* | " speed "*" -h "* | " compare "*" --help "* | " compare "*" -h "* | " compare "*" --list "* | " compare "*" --picture "*) ;;
    " client "* | " drive "* | " speed "* | " pictures "* | " compare "* | " package "*) node "$scripts/rust.mjs" ;;
    esac
fi
. "$scripts/compiler.sh"
cd "$root"
if ! packages=$("$blood" pkg fetch 2>&1); then echo "$packages" >&2; exit 1; fi
if [ "$(uname -s)" = Darwin ] && [ -z "${CODEVISOR_BUILD_CORES:-}${CI:-}" ]; then
    needs=
    case "${1:-} ${2:-}" in
    "check --all") needs="--gigabytes 3" ;;
    "test ") needs="--gigabytes 8" ;;
    "check "*) needs=--short ;;
    "test "*)
        needs="--short --gigabytes 3"
        for word in "$@"; do
            case "${word%/}" in
            apps/client | apps/client/flows* | apps/client/window*) needs="--short --gigabytes 9"; break ;;
            packages/blood | packages/blood/ui | packages/blood/kit) needs="--gigabytes 5" ;;
            esac
        done
        ;;
    esac
    if [ -n "$needs" ]; then
        result=0
        queue $needs sh "$root/b" "$@" || result=$?
        exit $result
    fi
fi
build_unoptimized_on_mac() { if [ "$(uname -s)" = Darwin ]; then BLOOD_FLAGS=${BLOOD_FLAGS:---dev}; fi; }
build_app() (
    mkdir -p build
    arch=${platform#*-}
    profile=${1:-debug} companion_kind=${2:-}
    case "$platform:${PROCESSOR_ARCHITEW6432:-${PROCESSOR_ARCHITECTURE:-}}" in
    win32-arm64:* | win32-*:ARM64)
        if [ -n "${VCToolsInstallDir:-}" ] && [ -n "${WindowsSdkDir:-}" ] && [ -n "${WindowsSDKVersion:-}" ]; then
            sdk="$(cygpath -m "$WindowsSdkDir")/Lib/${WindowsSDKVersion%\\}"
            vc="$(cygpath -m "$VCToolsInstallDir")/lib/arm64"
            export LIB="$vc;$sdk/ucrt/arm64;$sdk/um/arm64"
        fi
        arch=arm64
        set -- --target aarch64-pc-windows-msvc
        ;;
    *) set -- ;;
    esac
    if [ "$profile" != pictures ]; then
        queue node "$scripts/screen-channel.mjs" "$arch" "$profile" >&2
        case "$platform" in linux-*) node "$scripts/linux/pdfium.mjs" "$arch" >&2 ;; esac
    fi
    if [ "$companion_kind" = host ] && [ "${platform%-*}" = darwin ]; then
        queue node "$scripts/mac-host.mjs" "$arch" "$profile" >&2
    fi
    case "$platform" in
    win32-*)
        . "$root/packages/blood/ui/windows/shaders/link.sh"
        folder=build/next-$$ next=build/next-$$/Codevisor.exe
        mkdir -p "$folder"
        trap 'rm -rf "$folder"' EXIT
        MSYS2_ARG_CONV_EXCL='*' rc.exe -nologo "-fo$folder/app.res" apps/client/installed/windows/app.rc >&2
        export LINK="\"$(cygpath -am "$folder/app.res")\" -map:\"$(cygpath -am "$folder/client.map")\" ${LINK:-}"
        queue "$blood" build client.main -o "$next" "$@" ${BLOOD_FLAGS:-} >&2
        MSYS2_ARG_CONV_EXCL='*' mt.exe -nologo "-inputresource:$next;#1" -manifest packages/blood/ui/windows/controls.manifest "-outputresource:$next;#1" >&2
        node "$scripts/publish-windows-build.mjs" "$next"
        mv "$folder/client.map" build/client.map
        ;;
    *) queue "$blood" build client.main -o build/client "$@" ${BLOOD_FLAGS:-} >&2 ;;
    esac
)
case "${1:-}" in
server)
    shift
    exec node "$scripts/server.mjs" "$@"
    ;;
client)
    shift
    companion=host is_measured=no window=yes
    for argument in "$@"; do
        case "$argument" in --bench) is_measured=yes ;; esac
        case "$argument" in
        --samples) companion=off ;;
        --pictures) companion=off; window=no; export MISO_BACKGROUND=1 ;;
        --bench | --script | --shot | --headless) companion=off; export MISO_BACKGROUND=1 ;;
        esac
    done
    if [ "$is_measured" = no ]; then build_unoptimized_on_mac; fi
    build_app debug "$companion"
    if [ $# = 0 ]; then set -- --server-data "$(node "$scripts/server.mjs" --folder)" --cache build/client-cache; fi
    case "$platform" in
    win32-*) if [ "$window" = yes ]; then node "$scripts/browser/windows.mjs"; fi ;;
    linux-*) if [ "$window" = yes ]; then node "$scripts/browser/linux.mjs"; fi ;;
    esac
    if [ "$platform" = darwin-arm64 ] && [ "$window" = yes ]; then
        queue sh "$scripts/browser/client.sh"
        exec build/cef/CodevisorClient.app/Contents/MacOS/CodevisorClient "$@"
    fi
    exec build/client "$@"
    ;;
drive)
    shift
    build_unoptimized_on_mac
    build_app
    exec sh "$scripts/tool.sh" drive "$@"
    ;;
speed)
    shift
    if [ "${1:-}" = --startup ]; then
        shift
        case "$platform" in win32-*) ;; *) echo "speed --startup needs a Windows desktop" >&2; exit 2 ;; esac
        build_app
        exec powershell.exe -NoProfile -File "$scripts/startup-windows.ps1" "$@"
    fi
    case " $* " in *" --help "* | *" -h "*) ;; *)
        build_app
        tool drive help >/dev/null
        ;;
    esac
    exec sh "$scripts/tool.sh" speed "$@"
    ;;
pictures)
    shift
    build_app pictures
    case "$platform" in linux-* | win32-*) export UI_GPU="${UI_GPU:-software}" ;; esac
    case "$platform" in linux-*) . "$scripts/linux/fonts.sh" && fonts_from "${BLOOD_CC%/*}/fonts" ;; esac
    MISO_BACKGROUND=1 exec build/client --pictures "$@"
    ;;
compare)
    shift
    case " $* " in *" --help "* | *" -h "* | *" --list "* | *" --picture "*) ;; *) build_app ;; esac
    exec node "$root/scripts/reference/compare.mjs" "$@"
    ;;
package)
    shift
    case "$platform" in
    linux-* | darwin-* | win32-*) BLOOD_FLAGS="--symbols ${BLOOD_FLAGS:-}" ;;
    esac
    BLOOD_FLAGS="--release ${BLOOD_FLAGS:-}"
    build_app release host
    case "$platform" in
    win32-*) node "$scripts/browser/windows.mjs" ;;
    linux-*)
        node "$scripts/browser/linux.mjs"
        exec node "$scripts/linux/package.mjs" "$@"
        ;;
    esac
    case "$platform" in
    *) exec node "$scripts/package-desktop.mjs" "$@" ;;
    esac
    ;;
headers) exec sh "$scripts/headers.sh" ;;
api) exec bun "$root/packages/api/blood/generate.ts" ;;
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
    case " $* " in *" apps/server-blood"*) exec sh "$scripts/test-server.sh" "$@" ;; esac
    exec sh "$scripts/test.sh" "$blood" "$@"
    ;;
*) exec "$blood" "$@" ;;
esac
