#!/bin/sh
# Writes the headers that C and Metal share with Blood: ./b headers.
#
# It builds a copy without any C and Objective-C: that includes these headers, so it may not compile until
# they are new.
set -eu
root=$PWD
. packages/blood/scripts/compiler.sh
work="$root/build/headers"
mkdir -p "$work/headers"
rsync -a --delete --delete-excluded --exclude '*_tests.blood' --exclude '*.png' --exclude docs --exclude tools \
    --exclude scripts packages/blood "$work/packages/"
find "$work/packages" -name package.blood -exec sed -i.bak -e '/^ *c_sources: \[$/,/^ *\]$/d' -e '/^ *c_sources:/d' -e 's/c_sources: \[[^]]*\],* *//' -e '/^ *test_deps: \[.*\]$/d' {} +
sed 's|^    members: \[.*|    members: ["headers", "packages/blood/**"]|' workspace.blood >"$work/workspace.blood"
cat >"$work/headers/package.blood" <<'END'
Package {
    name: "headers"
    entry: "headers.main"
    caps: [.Fs]
    deps: [Dep { name: "ui", allow_ffi: true }, Dep { name: "kit", allow_ffi: true }]
}
END
cat >"$work/headers/main.blood" <<'END'
namespace headers

fn main() needs { std.sys.Fs } fails { std.sys.IoError } {
    std.sys.write_text("ui_host_abi_gen.h", ui.host_abi_c_header())?
    std.sys.write_text("ui_types.h", ui.engine.abi_c_header())?
    std.sys.write_text("ui_types.metal.inc", ui.engine.abi_metal_header())?
    std.sys.write_text("kit.h", kit.records_c_header())?
}
END
cd "$work"
# The engine takes a few packages from Blood.
"$blood" pkg lock >/dev/null
queue "$blood" run --release headers.main
put() {
    if cmp -s "$1" "$root/$2"; then return; fi
    cp "$1" "$root/$2"
    echo "wrote $2"
}
put ui_host_abi_gen.h packages/blood/ui/ui_host_abi_gen.h
put ui_types.h packages/blood/ui/mac/ui_types.h
put ui_types.metal.inc packages/blood/ui/mac/ui_types.metal.inc
put kit.h packages/blood/kit/pickers/records_gen.h
echo "ok: headers"
