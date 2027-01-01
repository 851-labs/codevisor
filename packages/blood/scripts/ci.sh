#!/bin/sh
# What CI does for the client, for .github/workflows/check-client-blood-mac.yml. It is here because GitHub refuses a
# release's tag when the files of the workflows differ from main.
#
# ci.sh plan: the parts, each of them a job, and the runner they need.
# ci.sh run PART: does one.
# ci.sh files PART: the files with the tests of one.
set -eu
cd "$(dirname "$0")/../../.."
# The jobs that the tests are split into. Each takes up to ten minutes when nothing is compiled yet.
TEST_PARTS=8

files_with_tests() {
    grep -rlE '^ *(@.*\) *)?test "' --include='*.blood' apps/client packages/blood | sort
}
# Each file goes by its name, so that it stays in its part, where its results are kept, whatever else comes or goes.
tests_of() {
    files_with_tests | while read -r file; do
        sum=$(printf %s "$file" | cksum | cut -d' ' -f1)
        if [ $((sum / 7 % TEST_PARTS + 1)) = "$1" ]; then echo "$file"; fi
    done
}
timed() {
    began=$(date +%s)
    result=0
    "$@" || result=$?
    echo "ci: $* took $(($(date +%s) - began)) s" | cut -c1-200
    return $result
}
case "${1:-} ${2:-}" in
"plan ")
    # The one with macOS 27. Its letters and materials are those of the approved pictures, and macos-26 draws others.
    echo runner=xcode-27
    printf 'parts=["check"'
    for n in $(seq "$TEST_PARTS"); do printf ',"test-%s"' "$n"; done
    echo ']'
    ;;
"files test-"*) tests_of "${2#test-}" ;;
"run check")
    failed=
    timed ./b style || failed="$failed style"
    timed ./b check --all || failed="$failed check"
    timed ./b pictures || failed="$failed pictures"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run test-"*)
    # Blood's own place for it goes by the folder of the checkout, which is a new one in each run.
    export BLOOD_DB="$HOME/.codevisor-development/artifacts/blood/ci-store"
    result=0
    # shellcheck disable=SC2046
    timed ./b test $(tests_of "${2#test-}") --all --skip-tag screen --slowest 15 || result=$?
    # The finished test programs are nine tenths of the store, and only what compiled them is of use to the next run.
    find "$BLOOD_DB" -path '*/k2-tests/cohort/cb-*' -prune -exec rm -rf {} +
    exit $result
    ;;
*) sed -n '2,7s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
