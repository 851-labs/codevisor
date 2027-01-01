import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFile, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

import { checkOut, onPath } from "../../../devtools/src/blood-linux.ts"
import { sharedNativeLibrary } from "../../../devtools/src/native-library-store.ts"

export const OLDEST_CLANG = 19

const LIBRARY = "libwgpu_native.a"
const LARGE_BLOCKS = "memory_hints: Default::default(),"
const SMALL_BLOCKS = "memory_hints: wgt::MemoryHints::Manual { suballocated_device_memory_block_size: 4 << 20..32 << 20 },"
const SETTINGS = {
  CARGO_PROFILE_RELEASE_LTO: "fat",
  CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "1",
  CARGO_PROFILE_RELEASE_PANIC: "abort"
}

const run = promisify(execFile)
const here = import.meta.dirname
const root = join(here, "../../../..")

export async function smallWgpu(clang) {
  const libclang = await folderOfLibclang(clang)
  if (libclang === undefined || (await onPath("cargo")) === undefined) return undefined
  const files = ["packages/blood/scripts/linux/wgpu.mjs", "rust-toolchain.toml", "packages/blood/ui/package.blood"]
  const [script, toolchain, package_] = await Promise.all(files.map((name) => readFile(join(root, name), "utf8")))
  const { wgpu } = JSON.parse(await readFile(join(here, "libraries.lock.json"), "utf8"))
  if (!package_.includes(`/${wgpu.version}/`)) throw new Error(`packages/blood/ui/package.blood doesn't use wgpu ${wgpu.version}`)

  const key = createHash("sha256")
    .update([process.arch, JSON.stringify(wgpu), script, toolchain].join("\0"))
    .digest("hex")
    .slice(0, 16)
  const folder = await sharedNativeLibrary({ name: "wgpu", key, build: (into) => build(into, wgpu, clang, libclang) })
  return join(folder, LIBRARY)
}

async function build(folder, wgpu, clang, libclang) {
  console.error("Building wgpu with small blocks of memory. This happens once.")
  const sources = join(folder, "sources")
  await checkOut(sources, wgpu)
  await useSmallBlocks(join(sources, "src/conv.rs"))
  const words = ["rustc", "--release", "--locked", "--lib", "--crate-type", "staticlib"]
  const features = ["--no-default-features", "--features", "vulkan,gles,wgsl"]
  await run("cargo", [...words, ...features, "--manifest-path", join(sources, "Cargo.toml"), "--target-dir", join(sources, "target")], {
    cwd: root,
    env: { ...process.env, ...SETTINGS, ...linkerOf(clang), LIBCLANG_PATH: libclang, CLANG_PATH: clang },
    maxBuffer: 1 << 28
  })
  await copyFile(join(sources, "target/release", LIBRARY), join(folder, LIBRARY))
  await rm(sources, { recursive: true })
}

async function useSmallBlocks(file) {
  const text = await readFile(file, "utf8")
  const parts = text.split(LARGE_BLOCKS)
  if (parts.length !== 2) throw new Error(`wgpu asks for its memory in another way now, see ${file}`)
  await writeFile(file, parts.join(SMALL_BLOCKS))
}

function linkerOf(clang) {
  const machine = process.arch === "arm64" ? "AARCH64" : "X86_64"
  return { [`CARGO_TARGET_${machine}_UNKNOWN_LINUX_GNU_LINKER`]: clang }
}

async function folderOfLibclang(clang) {
  const { stdout } = await run(clang, ["-print-resource-dir"])
  for (const folder of [join(stdout.trim(), "../.."), "/usr/lib64", "/usr/lib"]) {
    const names = await readdir(folder).catch(() => [])
    if (names.some((name) => /^libclang(-[\d.]+)?\.so/.test(name))) return folder
  }
  return undefined
}
