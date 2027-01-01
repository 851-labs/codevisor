import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from "node:fs"
import { dirname, join, relative } from "node:path"

import { kept, keyOf } from "./library.mjs"
import { ARCH, IS_CROSS, MACHINE } from "./target.mjs"

const PINS = readFileSync(new URL("linux-sysroot.lock.json", import.meta.url), "utf8")
const TRIPLE = `${MACHINE}-unknown-linux-gnu`
const QUIETLY = ["--start-no-unused-arguments", "--end-no-unused-arguments"]
const LINKER = QUIETLY.join(" -fuse-ld=lld ")
const PASS_LIBRARIES = `for folder in $(echo "$LIBRARY_PATH" | tr : ' '); do
  set -- ${QUIETLY.join(' "-L$folder" ')} "$@"
done
`
const CLANGS = ["clang", ...[23, 22, 21, 20, 19, 18, 17, 16].map((version) => `clang-${version}`)]

export function portable(compiler) {
  return { BLOOD_CC: compiler, BLOOD_NO_RELR: "1", BLOOD_CPU: process.env.BLOOD_CPU ?? "generic" }
}

export async function linuxCompiler(output) {
  const sysroot = await linuxSysroot(output)
  const clang = realClang()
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
  const { source, packages } = JSON.parse(PINS)
  const pinned = Object.entries(packages[ARCH])
  return kept(join(output, "sysroot", `${ARCH}-${keyOf(PINS)}`), async (staging) => {
    for (const [path, sha256] of pinned) await addPackage(staging, `${source}/${path}`, sha256)
    makeLinksRelative(staging, staging)
  })
}

async function addPackage(root, url, sha256) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`${url} doesn't match its pinned SHA-256`)
  }

  const work = join(root, ".package")
  mkdirSync(work)
  writeFileSync(join(work, "package.deb"), bytes)
  execFileSync("ar", ["x", "package.deb"], { cwd: work })
  execFileSync("tar", ["-xJf", join(work, "data.tar.xz"), "-C", root])
  rmSync(work, { recursive: true })
}

function makeLinksRelative(root, folder) {
  for (const name of readdirSync(folder)) {
    const path = join(folder, name)
    const kind = lstatSync(path)
    if (kind.isDirectory()) makeLinksRelative(root, path)
    if (!kind.isSymbolicLink() || !readlinkSync(path).startsWith("/")) continue
    const target = join(root, readlinkSync(path))
    unlinkSync(path)
    symlinkSync(relative(dirname(path), target), path)
  }
}

function realClang() {
  const given = process.env.BLOOD_CC
  const found = given ?? CLANGS.map(pathOf).find((path) => path !== undefined)
  if (found === undefined) throw new Error("Install clang 16 or newer and lld to build on Linux")
  return found
}

function pathOf(name) {
  try {
    return execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim()
  } catch {
    return undefined
  }
}
