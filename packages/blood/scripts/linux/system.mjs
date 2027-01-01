import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { chmod, cp, mkdir, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { availableParallelism } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { linuxCompiler } from "../../../../apps/server-blood/native/linux-compiler.mjs"
import { netLibrary } from "../../../../apps/server-blood/native/net.mjs"
import { ensureStoreEntry, pruneStore, touchStoreEntry } from "../../../devtools/src/apfs-clone.ts"
import { withArtifactLock } from "../../../devtools/src/artifact-lock.ts"
import { bloodArtifactsRoot } from "../../../devtools/src/blood-artifact.ts"
import { findClang, onPath, pinnedBytes, unpackSysroot } from "../../../devtools/src/blood-linux.ts"
import { OLDEST_CLANG, smallWgpu } from "./wgpu.mjs"

const MACHINES = { arm64: "aarch64", x64: "x86_64" }
const HARFBUZZ_WITHOUT_LIBSTDCXX =
  "-std=c++17 -fno-exceptions -fno-rtti -fno-threadsafe-statics -DHAVE_FREETYPE=1 -DHAVE_PTHREAD=1".split(" ")
const FREETYPE_FLAGS = "-DFT2_BUILD_LIBRARY -DFT_CONFIG_OPTION_USE_PNG -DFT_CONFIG_OPTION_SYSTEM_ZLIB".split(" ")
const FREETYPE = `autofit/autofit base/ftbase base/ftbbox base/ftbitmap base/ftdebug base/ftfstype base/ftgasp base/ftglyph
  base/ftinit base/ftlcdfil base/ftmm base/ftstroke base/ftsynth base/ftsystem bdf/bdf cff/cff cid/type1cid gzip/ftgzip
  hvf/hvf lzw/ftlzw pcf/pcf pfr/pfr psaux/psaux pshinter/pshinter psnames/psnames raster/raster sdf/sdf sfnt/sfnt
  smooth/smooth svg/svg truetype/truetype type1/type1 type42/type42 winfonts/winfnt`.split(/\s+/)
const WUFFS = "BASE ADLER32 BMP CRC32 DEFLATE GIF JPEG LZW NETPBM PNG VP8 WEBP ZLIB".split(" ")
const WUFFS_FLAGS = ["-DWUFFS_IMPLEMENTATION", "-DWUFFS_CONFIG__MODULES", ...WUFFS.map((name) => `-DWUFFS_CONFIG__MODULE__${name}`)]
const HARFBUZZ = ["harfbuzz", "hb-raster-draw", "hb-raster-image", "hb-raster-paint"]
const PART_OF_THE_PROGRAM = `xcb-cursor xcb-image xcb-present xcb-randr xcb-render xcb-render-util xcb-shape xcb-shm xcb-sync xcb-util
  xcb-xfixes xcb-xinput xcb-xkb png16 z`.split(/\s+/)
const WHAT_THEY_NEED = ["xcb-image", "xcb-render-util", "xcb-render", "xcb-shm", "xcb-util", "png16", "z"]
const COMMON = ["-O2", "-fPIC", "-fvisibility=hidden", "-ffunction-sections", "-fdata-sections", "-w"]

const run = promisify(execFile)
const here = import.meta.dirname
const machine = MACHINES[process.arch]
if (machine === undefined) throw new Error(`The client isn't built for ${process.arch}`)
const triple = `${machine}-unknown-linux-gnu`
const libraries = `usr/lib/${machine}-linux-gnu`

console.log(join(await linuxSystem(), "clang"))

async function linuxSystem() {
  const clang = await findClang(OLDEST_CLANG)
  const texts = await Promise.all(
    ["sysroot.lock.json", "libraries.lock.json", "system.mjs"].map((name) => readFile(join(here, name), "utf8"))
  )
  const wgpu = await smallWgpu(clang)
  const net = await networking()
  const key = createHash("sha256").update([clang, wgpu, net, ...texts].join("\0")).digest("hex").slice(0, 16)
  const store = join(bloodArtifactsRoot(), "linux-system")
  const entry = `${process.arch}-${key}`
  const [sysroot, sources] = texts.map((text, index) => (index < 2 ? JSON.parse(text) : text))
  const folder = await withArtifactLock(join(store, `.${entry}.lock`), () =>
    ensureStoreEntry(store, entry, (staging) => build(staging, { clang, wgpu, net, sysroot, sources }))
  )
  await touchStoreEntry(store, entry)
  await pruneStore(store, Date.now(), new Set([entry]))
  return folder
}

async function networking() {
  if ((await onPath("cargo")) === undefined) return undefined
  const repo = join(here, "../../../..")
  const output = join(repo, "tmp/blood-server")
  return netLibrary(repo, output, await linuxCompiler(output))
}

async function build(folder, { clang, wgpu, net, sysroot, sources }) {
  console.error("Making the Linux that the client is built for. This happens once.")
  await unpackSysroot(join(folder, "sysroot"), sysroot, process.arch)
  await writeCompiler(folder, clang)
  await mkdir(join(folder, "lib"))
  for (const name of PART_OF_THE_PROGRAM) await symlink(`../sysroot/${libraries}/lib${name}.a`, join(folder, `lib/lib${name}.a`))

  await mkdir(join(folder, "fonts"))
  await writeFile(join(folder, "fonts/NotoColorEmoji.ttf"), await pinnedBytes(sources.emoji.places, sources.emoji.sha256))
  if (wgpu) await cp(wgpu, join(folder, "lib/libwgpu_native.a"))
  else console.error("Without Rust and libclang the client takes the released wgpu, which needs 60 MB more with some GPUs.")

  if (net) {
    await cp(join(net, "libcodevisor_net_c.a"), join(folder, "lib/libcurl.a"))
    await cp(join(net, "include/curl"), join(folder, "include/curl"), { recursive: true })
  } else console.error("Without Rust the client can be checked, but not built: its networking library needs it.")

  const work = join(folder, "work")
  const freetype = await unpackSource(work, sources.freetype)
  const harfbuzz = await unpackSource(work, sources.harfbuzz)
  await cp(join(freetype, "include"), join(folder, "include/freetype2"), { recursive: true })
  await mkdir(join(folder, "include/harfbuzz"))
  for (const name of await readdir(join(harfbuzz, "src"))) {
    if (name.endsWith(".h")) await cp(join(harfbuzz, "src", name), join(folder, "include/harfbuzz", name))
  }

  await writeFile(join(folder, "include/wuffs.h"), await pinnedBytes(sources.wuffs.places, sources.wuffs.sha256))

  const compiler = join(folder, "clang")
  const compile = (source, object, flags) => () =>
    run(compiler, [...COMMON, ...flags, "-c", source, "-o", join(work, object)])
  const png = `-I${join(folder, "sysroot/usr/include/libpng16")}`
  await sideBySide([
    ...HARFBUZZ.map((part) =>
      compile(join(harfbuzz, `src/${part}.cc`), `harfbuzz-${part}.o`, HARFBUZZ_WITHOUT_LIBSTDCXX)
    ),
    compile(join(folder, "include/wuffs.h"), "wuffs.o", ["-xc", ...WUFFS_FLAGS]),
    ...FREETYPE.map((part) =>
      compile(join(freetype, `src/${part}.c`), `freetype-${part.split("/")[1]}.o`, [...FREETYPE_FLAGS, png])
    )
  ])
  const objects = (await readdir(work)).filter((name) => name.endsWith(".o"))
  for (const name of ["freetype", "harfbuzz", "wuffs"]) {
    const own = objects.filter((object) => object.startsWith(name)).toSorted()
    await run("ar", ["rcs", join(folder, `lib/lib${name}.a`), ...own.map((object) => join(work, object))])
  }
  await rm(work, { recursive: true })
}

async function writeCompiler(folder, clang) {
  const words = [
    "-fuse-ld=lld",
    ...["", "/freetype2", "/harfbuzz"].map((name) => `"-I$here/include${name}"`),
    ...["usr/include/dbus-1.0", `${libraries}/dbus-1.0/include`].map((name) => `"-I$here/sysroot/${name}"`),
    '"-L$here/lib"',
    "-Wl,--exclude-libs,ALL",
    ...WHAT_THEY_NEED.map((name) => `-l${name}`)
  ]
  const file = join(folder, "clang")
  const quietly = `--start-no-unused-arguments ${words.join(" ")} --end-no-unused-arguments`
  await writeFile(
    file,
    `#!/bin/sh\nhere=\${0%/*}\nexec '${clang}' --target=${triple} "--sysroot=$here/sysroot" ${quietly} "$@"\n`
  )
  await chmod(file, 0o755)
}

async function unpackSource(work, { places, sha256 }) {
  const folder = join(work, places[0].split("/").at(-1).replace(".tar.xz", ""))
  await mkdir(folder, { recursive: true })
  await writeFile(`${folder}.tar.xz`, await pinnedBytes(places, sha256))
  await run("tar", ["-xJf", `${folder}.tar.xz`, "--strip-components=1", "-C", folder])
  return folder
}

async function sideBySide(jobs) {
  const ahead = [...jobs]
  const workers = Number(process.env.BLOOD_JOBS) || Math.min(4, availableParallelism())
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let job = ahead.shift(); job !== undefined; job = ahead.shift()) await job()
    })
  )
}
