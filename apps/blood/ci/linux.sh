#!/usr/bin/env bash
set -euo pipefail

[[ ${RUNNER_OS:-} == Linux && ${RUNNER_TEMP:-} == /* && -x ${BLOOD_BIN:?} ]]
export PATH="/usr/lib/llvm-19/bin:$PATH"
export BLOOD_CC=/usr/lib/llvm-19/bin/clang
export XDG_RUNTIME_DIR
XDG_RUNTIME_DIR=$(mktemp -d "$RUNNER_TEMP/blood-runtime.XXXXXXXX")
drivers=(/usr/share/vulkan/icd.d/lvp_icd*.json)
[[ ${#drivers[@]} == 1 && -f ${drivers[0]} ]]
export VK_ICD_FILENAMES=${drivers[0]}

check=$XDG_RUNTIME_DIR
cc=(clang-19 -std=c23 -Wall -Wextra -Werror)
"${cc[@]}" -DTEST_WGPU -shared -fPIC apps/blood/test/linux_shader.c -o "$check/libtestwgpu.so"
"${cc[@]}" apps/blood/linux_shader.c apps/blood/test/linux_shader.c -L"$check" -ltestwgpu -ldl -Wl,-rpath,"$check" -o "$check/test"
"$check/test" 2>"$check/expected"
[[ $(cat "$check/expected") == "Blood shader error: Rejected" ]]

node --input-type=module -e 'import {dependencies} from "./apps/blood/ci/build.mjs"; dependencies()'
node apps/blood/dev.mjs test
node apps/blood/dev.mjs preview --build-only

export binary="$PWD/tmp/blood/preview/codevisor-blood"
export output="$PWD/dist/blood-linux"
mkdir -m 700 -p "$output"
node --input-type=module <<'JS'
import { smokeLinux } from "./apps/blood/ci/smoke.mjs"
const { binary, output, PATH, VK_ICD_FILENAMES, XDG_RUNTIME_DIR } = process.env
smokeLinux(binary, output, { PATH, VK_ICD_FILENAMES, XDG_RUNTIME_DIR, HOME: XDG_RUNTIME_DIR, LANG: "C.UTF-8" })
JS

export HOME=$XDG_RUNTIME_DIR
unset WAYLAND_DISPLAY DISPLAY
timeout 180 xvfb-run -a -s '-screen 0 1600x1050x24 -dpi 96 -nolisten tcp' bash -eu -c '
  openbox >"$XDG_RUNTIME_DIR/openbox.log" 2>&1 &
  until xprop -root _NET_SUPPORTING_WM_CHECK | grep -q "window id"; do sleep 0.05; done
  bash apps/blood/ci/linux-window.sh "$binary" "$output"
'
