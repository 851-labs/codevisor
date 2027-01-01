import { chmodSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { findClang, portable, unpackSysroot } from "../../../packages/devtools/src/blood-linux.ts"
import { kept, keyOf } from "./library.mjs"
import { ARCH, IS_CROSS, MACHINE } from "./target.mjs"

const PINS = readFileSync(new URL("linux-sysroot.lock.json", import.meta.url), "utf8")
const OLDEST_CLANG = ARCH === "arm64" ? 18 : 16
const TRIPLE = `${MACHINE}-unknown-linux-gnu`
const QUIETLY = ["--start-no-unused-arguments", "--end-no-unused-arguments"]
const LINKER = QUIETLY.join(" -fuse-ld=lld ")
const PASS_LIBRARIES = `for folder in $(echo "$LIBRARY_PATH" | tr : ' '); do
  set -- ${QUIETLY.join(' "-L$folder" ')} "$@"
done
`

export { portable }

export async function linuxCompiler(output) {
  const sysroot = await linuxSysroot(output)
  const clang = process.env.BLOOD_CC ?? (await findClang(OLDEST_CLANG))
  const folder = await kept(
    join(output, "compiler", keyOf(sysroot, clang, LINKER, PASS_LIBRARIES)),
    (staging) => {
      const file = join(staging, "clang")
      const words = `--target=${TRIPLE} --sysroot='${sysroot}' ${LINKER} "$@"`
      writeFileSync(file, `#!/bin/sh\n${IS_CROSS ? PASS_LIBRARIES : ""}exec '${clang}' ${words}\n`)
      chmodSync(file, 0o755)
    }
  )
  return join(folder, "clang")
}

function linuxSysroot(output) {
  return kept(join(output, "sysroot", `${ARCH}-${keyOf(PINS)}`), (staging) =>
    unpackSysroot(staging, JSON.parse(PINS), ARCH)
  )
}
