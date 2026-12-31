#!/bin/sh
# ./b test with a bare word runs what reaches any function of that name: `disk` is one of the file browser's, and
# packages/blood/disk isn't tested at all. So a word that is a package's folder is refused, with the path to write instead.
wrong=0 before=
for argument in "$@"; do
    case "$before" in -k | --tag | --skip-tag | --trace | --replay | --engine | --timeout | --seed | --seeds | --fuzz) before=; continue ;; esac
    before=$argument
    case "$argument" in "" | -* | */* | *.* | *" "*) continue ;; esac
    folder=$(echo "$argument" | tr _ -)
    for manifest in $(find apps/client packages/blood \( -path "*/$argument/package.blood" -o -path "*/$folder/package.blood" \)); do
        echo "test: \"$argument\" can be any function. For the package: ./b test $(dirname "$manifest")" >&2
        wrong=2
    done
done
exit $wrong
