#!/bin/sh
# What CI does for the client, for check-client-blood-mac.yml, -linux.yml and check-client-pictures.yml in
# .github/workflows. It is here because GitHub refuses a release's tag when the files of the workflows differ from main.
#
# ci.sh plan: the parts, each of them a job, and the runner they need.
# ci.sh run PART: does one.
# ci.sh files PART: the files with the tests of one.
# ci.sh run linux: what only Linux can say. ci.sh run linux-package: the packages.
# ci.sh run pictures: the pictures of the window, on each of the three systems.
#
# CLIENT_TESTS=live takes the tests that use real files, processes, windows or clocks, and without it all run. The result of
# the others only depends on the code, so after a merge one system is enough for them, and that is Linux. Mac and Windows
# run them once a day. Windows also runs those of the client after a merge that changed a folder of it, or how the engine
# lays out or measures: ci.sh plan differs answers for that. A Mac doesn't, because there are only a few. CLIENT_SYSTEM is
# mac, linux or windows, and mac without it.
#
# After a merge, BASE_COMMIT is the last commit of main that a run looked at, whether it passed or not. RED_TESTS has the
# tests that failed in it, one in each line. Their packages run again until
# they pass, on a Mac with their ordinary tests only if an ordinary one was red.
set -eu
cd "$(dirname "$0")/../../.."
# ci-tests.mjs says which tests the changes since BASE_COMMIT can affect, or takes all without it, and splits them into
# jobs of up to ten minutes. A file stays in its job, where its results are kept, whatever else comes or goes. The files of
# a package go into the same job, because Blood runs the tests of a package that reach the code of a file with that file.
tests() { node packages/blood/scripts/ci-tests.mjs "$1"; }
# In a shell of its own, so that its result doesn't take the place of the caller's.
timed() (
    began=$(date +%s)
    result=0
    "$@" || result=$?
    echo "ci: $* took $(($(date +%s) - began)) s" | cut -c1-200
    exit $result
)
# A picture that differs fails only the check that is there for it, so that it hides nothing in the others.
pictures() {
    result=0
    timed ./b pictures || result=$?
    if [ $result != 3 ]; then return $result; fi
    echo "::$1::Waits for approval: some pictures aren't the approved ones. The agent for icons and pictures looks at each" \
        "in the evening and in the morning, and approves them for all three systems. Nobody else has to. If you see one that" \
        "you didn't mean to change, repair it. This run keeps them: client-pictures-*"
    [ "$1" = warning ]
}
case "${1:-} ${2:-}" in
"plan ")
    # The one with macOS 27. Its letters and materials are those of the approved pictures, and macos-26 draws others.
    echo runner=xcode-27
    parts=$(tests parts)
    if [ "${CLIENT_SYSTEM:-mac}" != mac ]; then echo "parts=$parts"; exit; fi
    echo "parts=$(echo "$parts" | sed 's/^\[\]$/["check"]/; s/^\["\([ct][le]\)/["check","\1/')"
    ;;
"plan differs") echo "differs=$(tests differs)" ;;
"files test-"* | "files client-"*) tests "$2" ;;
"run check")
    failed=
    timed ./b style || failed="$failed style"
    timed ./b check --all || failed="$failed check"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run linux")
    failed=
    timed ./b check --all || failed="$failed check"
    # The two after it need wgpu, which a build brings. The jobs that install the package expect these pictures.
    pictures warning || failed="$failed pictures"
    timed sh packages/blood/ui/renderer/test.sh || failed="$failed renderer"
    timed sh packages/blood/ui/linux/test.sh || failed="$failed desktop"
    timed sh packages/blood/scripts/linux/starter-test.sh || failed="$failed starter"
    timed sh packages/blood/login_item/linux/test.sh || failed="$failed login"
    timed sh packages/blood/trash/linux/test.sh || failed="$failed trash"
    timed sh apps/client/saving/linux/test.sh || failed="$failed pdf"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run linux-package")
    timed ./b package
    sh packages/blood/webview/linux/test.sh --build build/packages/page-test
    ;;
"run pictures") pictures error ;;
"run test-"* | "run client-"*)
    # Blood's own place for it goes by the folder of the checkout, which is a new one in each run.
    export BLOOD_DB="$HOME/.codevisor-development/artifacts/blood/ci-store"
    # It names every file that a change reaches, and some have no test of the kind that runs here.
    export BLOOD_TEST_MAY_RUN_NONE=1
    result=0
    files=$(tests "$2")
    # Those of the engine that use a real system are for the Mac's, except in these folders.
    elsewhere=
    if [ "${CLIENT_SYSTEM:-mac}" = linux ]; then
        both='^apps/client/|^packages/blood/(dev_tools|terminal)/'
        elsewhere=$(echo "$files" | grep -vE "$both" || true)
        files=$(echo "$files" | grep -E "$both" || true)
    fi
    which=--all
    if [ "${CLIENT_TESTS:-all}" = live ]; then which=--live; fi
    case "$2" in client-*) which= ;; esac
    # shellcheck disable=SC2086
    if [ -n "$files" ]; then timed ./b test $files $which --skip-tag screen --slowest 15 || result=$?; fi
    # shellcheck disable=SC2086
    if [ -n "$elsewhere" ]; then timed ./b test $elsewhere --skip-tag screen --slowest 15 || result=$?; fi
    # The finished test programs are nine tenths of the store, and only what compiled them is of use to the next run.
    find "$BLOOD_DB" -path '*/k2-tests/cohort/cb-*' -prune -exec rm -rf {} +
    exit $result
    ;;
*) sed -n '2,9s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
