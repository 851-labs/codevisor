#!/bin/sh
# ./b test with a path runs the tests that are in it. For code with tests in the same file Blood adds those of all
# that calls it, which --callers keeps. This prints what leaves them out: `-k` with each namespace of the paths.
set -eu
paths= before=
for argument in "$@"; do
    case "$before" in --tag | --skip-tag | --engine | --timeout | --seed | --seeds | --fuzz | --trials | --shrink-probes | --slowest | --slot | --db) before=; continue ;; esac
    before=$argument
    case "$argument" in
    # Whoever says which tests, or takes the last ones again, gets those.
    -k | --exact | --all-reaching | --last | --failed | --trace | --replay | --replay=*) exit 0 ;;
    -*) continue ;;
    esac
    # The name of a function or of a test.
    if [ ! -e "$argument" ]; then exit 0; fi
    paths="$paths $argument"
done
if [ -z "$paths" ]; then exit 0; fi
# No path of ours has a space.
files=$(find $paths -name '*.blood' ! -name package.blood)
if [ -z "$files" ]; then exit 0; fi
# A test without a namespace has no name to go by, so then all run.
if [ -n "$(grep -L '^namespace ' $files)" ]; then exit 0; fi
# One that lies in another is in it already.
sed -n 's/^namespace \([^ ;{]*\).*/\1./p' $files | sort -u |
    awk 'last == "" || index($0, last) != 1 { print "-k"; print; last = $0 }'
