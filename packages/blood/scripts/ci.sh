#!/bin/sh
# What CI does for the client, for check-client-blood-mac.yml, -linux.yml and check-client-pictures.yml in
# .github/workflows. It is here because GitHub refuses a release's tag when the files of the workflows differ from main.
#
# ci.sh plan: the parts, each of them a job, and the runner they need.
# ci.sh run PART: does one.
# ci.sh files PART: the files with the tests of one.
# ci.sh run linux: what only Linux can say, and the packages, which ci.sh run linux-package makes alone.
# ci.sh run pictures: the pictures of the window, on each of the three systems.
set -eu
cd "$(dirname "$0")/../../.."
# ci-tests.mjs says which tests the changes since BASE_COMMIT can affect, or takes all without it, and splits them into
# jobs of up to ten minutes. A file stays in its job, where its results are kept, whatever else comes or goes.
tests() { node packages/blood/scripts/ci-tests.mjs "$1"; }
timed() {
    began=$(date +%s)
    result=0
    "$@" || result=$?
    echo "ci: $* took $(($(date +%s) - began)) s" | cut -c1-200
    return $result
}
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
    echo "parts=$(echo "$parts" | sed 's/^\[\]$/["check"]/; s/^\["test/["check","test/')"
    ;;
"files test-"*) tests "$2" ;;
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
    timed ./b test apps/client packages/blood/dev_tools packages/blood/terminal --all --skip-tag screen || failed="$failed test"
    timed ./b package || failed="$failed package"
    if [ -n "$failed" ]; then echo "Failed:$failed" >&2; exit 1; fi
    ;;
"run linux-package") timed ./b package ;;
"run pictures") pictures error ;;
"run test-"*)
    # Blood's own place for it goes by the folder of the checkout, which is a new one in each run.
    export BLOOD_DB="$HOME/.codevisor-development/artifacts/blood/ci-store"
    result=0
    files=$(tests "$2")
    # shellcheck disable=SC2086
    timed ./b test $files --all --skip-tag screen --slowest 15 || result=$?
    # The finished test programs are nine tenths of the store, and only what compiled them is of use to the next run.
    find "$BLOOD_DB" -path '*/k2-tests/cohort/cb-*' -prune -exec rm -rf {} +
    exit $result
    ;;
*) sed -n '2,9s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
