#!/bin/sh
# Builds renderer_test.c with the wgpu of ../package.blood and runs it: `sh packages/blood/ui/renderer/test.sh`. What
# comes after goes to the program, such as a file for a picture. UI_GPU=software takes the GPU that is always the same,
# and UI_GPU=opengl does without Vulkan.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
case "$(uname -s)" in Linux) system=linux ;; Darwin) echo "renderer: the Mac draws with Metal"; exit 0 ;; *) system=windows ;; esac
case "$(uname -m)" in arm64 | aarch64) system=$system-arm64 ;; *) system=$system-x64 ;; esac
sum=$(sed -n "s/.*target: \"$system\".*sha256: \"\([0-9a-f]*\)\".*/\1/p" "$here/../package.blood")
root=$(cd "$here/../../../.." && pwd)
. "$root/packages/blood/scripts/compiler.sh"
wgpu=$(find "${BLOOD_PKG_CACHE:-$BLOOD_CACHE_DIR}" -type d -name "$sum" -prune 2>/dev/null | head -1)
if [ -z "$wgpu" ]; then echo "renderer: wgpu is not here yet. Run ./b check first." >&2; exit 2; fi
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
clang=${CLANG:-$(command -v clang || command -v clang-20 || command -v clang-19 || command -v clang-18 || echo cc)}
case "$system" in
linux-*) libraries="-L$wgpu/lib -l:libwgpu_native.a -lm -ldl -lpthread -lgcc_eh" ;;
*)
    wgpu=$(cygpath -m "$wgpu")
    libraries="$wgpu/lib/wgpu_native.lib -luserenv -lws2_32 -lntdll"
    ;;
esac
# shellcheck disable=SC2086
"$clang" -std=c23 -O1 -g -Wall -Wextra -Werror ${CFLAGS:-} "-I$wgpu/include" "$here/renderer.c" "$here/renderer_test.c" -o "$folder/test.exe" $libraries
"$folder/test.exe" "$@"

# The Windows client check runs this script after fetching wgpu. Exercise the whole window on WARP too.
if [ "${GITHUB_ACTIONS:-}" = true ] && [ "$#" = 0 ]; then
    case "$system" in windows-*) (cd "$root" && sh ./b pictures) ;; esac
fi
