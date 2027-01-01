#!/bin/sh
# Compiles the Mac host for the programs in this folder, and prints the folder with an object for each of its files. They
# are made once for what they are made of, because each of forty tests would spend five seconds of a core on the same.
# It runs in the root of the repository.
set -eu
ui=packages/blood/ui
flags="-std=gnu23 -fobjc-arc -Wall -Wextra -Werror -DUI_METAL_TEST -I$ui/mac -I$ui"
made_of=$(
    {
        echo "$flags"
        xcrun clang --version
        xcrun --show-sdk-version
        find $ui/mac $ui -maxdepth 1 -type f \( -name '*.m' -o -name '*.c' -o -name '*.h' -o -name '*.inc' \) | sort -u | xargs shasum
    } | shasum | cut -c1-16
)
all=build/mac-host-objects
made=$all/$made_of
if [ ! -d "$made" ]; then
    mkdir -p "$all"
    # Of tests side by side one compiles and the others wait for it.
    exec 9>>"$all/lock"
    lockf -s 9
    if [ ! -d "$made" ]; then
        find "$all" -mindepth 1 -maxdepth 1 -type d -mtime +1 -exec rm -rf {} +
        new=$(mktemp -d "$all/new.XXXXXX")
        for file in shell_mac.m metal_mac.m a11y_mac.m probe_mac.m stacks_mac.c; do
            # shellcheck disable=SC2086
            xcrun clang $flags -c "$ui/mac/$file" -o "$new/$file.o" 9>&- >&2
        done
        mv "$new" "$made"
    fi
fi
echo "$made"
