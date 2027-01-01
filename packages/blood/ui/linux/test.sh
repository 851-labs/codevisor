#!/bin/sh
# Builds raster_test.c, text_test.c, desktop_test.c, ibus_test.c and a11y_test.c with the host and runs each on a bus of its own: `sh packages/blood/ui/linux/test.sh`.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../../.." && pwd)
case "$(uname -m)" in arm64 | aarch64) system=linux-arm64 ;; *) system=linux-x64 ;; esac
sum=$(sed -n "s/.*target: \"$system\".*sha256: \"\([0-9a-f]*\)\".*/\1/p" "$here/../package.blood")
. "$root/packages/blood/scripts/compiler.sh"
wgpu=$(find "${BLOOD_PKG_CACHE:-$BLOOD_CACHE_DIR}" -type d -name "$sum" -prune 2>/dev/null | head -1)
if [ -z "$wgpu" ]; then echo "desktop: wgpu is not here yet. Run ./b check first." >&2; exit 2; fi
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
clang=${CLANG:-$BLOOD_CC}
# The files and the libraries are those of ../package.blood.
files=$(sed -n '/linux: Link/,/^        }/p' "$here/../package.blood" | grep -o '"[a-z]*/[a-z_0-9]*\.c"' | tr -d '"' | sed "s#^#$here/../#")
libraries=$(sed -n '/linux: Link/,/^        }/p' "$here/../package.blood" | grep ' libs:' | grep -o '"[^"]*"' | tr -d '"' | sed 's/^wgpu_static$/:libwgpu_native.a/; s/^/-l/')
flags="-std=c23 -O1 -g -Wall -Wextra -Werror ${CFLAGS:-} -I$here/.. -I$wgpu/include"
# shellcheck disable=SC2086
(cd "$folder" && "$clang" $flags -c $files)
for test in raster text desktop ibus a11y; do
    # shellcheck disable=SC2086
    "$clang" $flags "$here/${test}_test.c" "$folder"/*.o -o "$folder/$test" "-L$wgpu/lib" $libraries
    HOME=$folder UI_GPU=${UI_GPU:-software} dbus-run-session -- "$folder/$test"
done
# A font of colored shapes, as Fedora has it. The one in test_fonts is the smiling face of its Noto Color Emoji.
cat > "$folder/fonts.conf" <<END
<fontconfig><dir>$here/test_fonts</dir><cachedir>$folder/cache</cachedir></fontconfig>
END
FONTCONFIG_FILE=$folder/fonts.conf "$folder/text" emoji
