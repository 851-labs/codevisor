#!/bin/sh
# What CI does for the client, for .github/workflows/check-client-blood-mac.yml and -linux.yml. It is here because GitHub
# refuses a release's tag when the files of the workflows differ from main.
#
# ci.sh plan: the parts, each of them a job, and the runner they need.
# ci.sh run PART: does one.
# ci.sh files PART: the files with the tests of one.
# ci.sh run linux: what only Linux can say, and the packages, which ci.sh run linux-package makes alone.
# ci.sh run pictures: the pictures of the window, which both of them draw, and Windows too.
set -eu
cd "$(dirname "$0")/../../.."
# ci-tests.mjs says which tests the changes since BASE_COMMIT can affect, or takes all without it, and splits them into
# jobs of up to ten minutes. A file stays in its job, where its results are kept, whatever else comes or goes.
tests() {
    if [ -n "${BASE_COMMIT:-}" ]; then
        CHANGED_FILES=$(git diff --name-only --no-renames "$BASE_COMMIT" HEAD)
        if [ "$(compiler "$BASE_COMMIT")" != "$(compiler HEAD)" ]; then CHANGED_FILES="the client's compiler"; fi
        export CHANGED_FILES
    fi
    node packages/blood/scripts/ci-tests.mjs "$1"
}
compiler() { git show "$1:scripts/blood.lock.json" | sed -n 's/^ *"client": "\(.*\)",*$/\1/p'; }
timed() {
    began=$(date +%s)
    result=0
    "$@" || result=$?
    echo "ci: $* took $(($(date +%s) - began)) s" | cut -c1-200
    return $result
}
# Several areas change their look every hour, so a picture that differs is told, and only one that can't be drawn fails.
pictures() {
    result=0
    timed ./b pictures || result=$?
    if [ $result != 3 ]; then return $result; fi
    echo "::warning::Some pictures aren't the approved ones. This run keeps them: client-pictures-*"
}
case "${1:-} ${2:-}" in
"plan ")
    # The one with macOS 27. Its letters and materials are those of the approved pictures, and macos-26 draws others.
    echo runner=xcode-27
    echo "parts=$(tests parts | sed 's/^\[\]$/["check"]/; s/^\["test/["check","test/')"
    ;;
"files test-"*) tests "$2" ;;
"run check")
    failed=
    timed ./b style || failed="$failed style"
    timed ./b check --all || failed="$failed check"
    pictures || failed="$failed pictures"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run linux")
    failed=
    timed ./b check --all || failed="$failed check"
    # A build brings wgpu, which the two after it need.
    pictures || failed="$failed pictures"
    timed sh packages/blood/ui/renderer/test.sh || failed="$failed renderer"
    timed sh packages/blood/ui/linux/test.sh || failed="$failed desktop"
    timed sh packages/blood/scripts/linux/starter-test.sh || failed="$failed starter"
    timed ./b test apps/client packages/blood/dev_tools packages/blood/terminal --all --skip-tag screen || failed="$failed test"
    timed ./b package || failed="$failed package"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run linux-package") timed ./b package ;;
"run pictures") pictures ;;
"run test-"*)
    # Blood's own place for it goes by the folder of the checkout, which is a new one in each run.
    export BLOOD_DB="$HOME/.codevisor-development/artifacts/blood/ci-store"
    result=0
    # shellcheck disable=SC2046
    timed ./b test $(tests "$2") --all --skip-tag screen --slowest 15 || result=$?
    # The finished test programs are nine tenths of the store, and only what compiled them is of use to the next run.
    find "$BLOOD_DB" -path '*/k2-tests/cohort/cb-*' -prune -exec rm -rf {} +
    exit $result
    ;;
*) sed -n '2,9s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
