#!/bin/sh
# ./b test with folders of apps/server-blood: dev.mjs there builds the library that these tests need.
set -eu
for argument in "$@"; do
    shift
    case "$argument" in
    apps/server-blood | apps/server-blood/) set -- "$@" . ;;
    apps/server-blood/*) set -- "$@" "${argument#apps/server-blood/}" ;;
    */*)
        echo "test: $argument isn't of the server. Test it by itself." >&2
        exit 2
        ;;
    *) set -- "$@" "$argument" ;;
    esac
done
exec node apps/server-blood/dev.mjs test "$@"
