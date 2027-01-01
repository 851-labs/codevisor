#!/bin/sh
set -eu
cd "$(dirname "$0")"
case "${1:-build}" in
    test) shift; exec cargo test --locked "$@" ;;
    build) cargo build --locked ;;
    *) exit 2 ;;
esac
out=../../../../build
mkdir -p "$out"
case "$(uname -s)" in
    Darwin) library=libscreen_channel.dylib ;;
    Linux) library=libscreen_channel.so ;;
    *) library=screen_channel.dll ;;
esac
cp "${CARGO_TARGET_DIR:-target}/debug/$library" "$out/$library.next"
mv "$out/$library.next" "$out/$library"
