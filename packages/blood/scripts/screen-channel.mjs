import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFile, mkdir, mkdtemp, readFile, readdir, rename, rm } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { unpackSysroot } from "../../devtools/src/blood-linux.ts"
import { sharedNativeLibrary } from "../../devtools/src/native-library-store.ts"
import { requireRust } from "../../devtools/src/rust.ts"

const root = join(import.meta.dirname, "../../..")
const channel = join(root, "packages/blood/screen_media/channel")
const net = join(root, "packages/net")
const arch = process.argv[2]
const profile = process.argv[3]
const library = { linux: "libscreen_channel.so", darwin: "libscreen_channel.dylib", win32: "screen_channel.dll" }[process.platform]
if (!library || !["arm64", "x64"].includes(arch) || !["debug", "release"].includes(profile)) throw new Error("Unknown screen channel target")

const hash = createHash("sha256")
for (const file of [fileURLToPath(import.meta.url), join(root, "rust-toolchain.toml"), join(net, "Cargo.toml"), join(channel, "Cargo.lock")]) await include(file)
const vendored = (await readdir(join(channel, "vendor"))).toSorted().map((name) => join(channel, "vendor", name))
for (const crate of [channel, join(net, "crates/codevisor-net"), join(net, "crates/codevisor-media"), ...vendored]) {
  await include(join(crate, "Cargo.toml"))
  const entries = await readdir(join(crate, "src"), { recursive: true, withFileTypes: true })
  const files = entries.filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name))
  for (const file of files.toSorted()) await include(file)
}
if (process.platform === "linux") await include(join(import.meta.dirname, "linux/sysroot.lock.json"))
const key = [process.platform, arch, profile, hash.digest("hex").slice(0, 20)].join("-")
const cache = await sharedNativeLibrary({ name: "screen-channel", key, build })
const next = join(root, "build", `screen-next-${process.pid}`)
await mkdir(dirname(next), { recursive: true })
await copyFile(join(cache, library), next)
if (process.platform === "win32") {
  execFileSync(process.execPath, [join(import.meta.dirname, "publish-windows-build.mjs"), next, library])
} else await rename(next, join(root, "build", library))

async function include(file) {
  hash.update(relative(root, file)).update("\0").update(await readFile(file)).update("\0")
}

async function build(into) {
  await requireRust(root)
  console.error(`Building the native screen channel for ${process.platform} ${arch} (${profile}).`)
  const work = join(into, "work")
  const own = await targetFolder(work)
  const target = process.env.CARGO_TARGET_DIR || own
  const env = { ...process.env, CARGO_PROFILE_DEV_DEBUG: "0", CMAKE_POLICY_VERSION_MINIMUM: "3.5", OPUS_STATIC: "1", OPUS_NO_PKG: "1" }
  const args = ["rustc", "--lib", "--locked", "--target-dir", target, "--jobs", process.env.BLOOD_JOBS || "4"]
  if (profile === "release") args.push("--release")
  let triple = ""
  if (process.platform === "win32") {
    triple = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc"
    const staticRuntime = "-Ctarget-feature=+crt-static"
    const compilerSuffix = "_CL_"
    env[compilerSuffix] = [env[compilerSuffix], "/MT"].filter(Boolean).join(" ")
    if (env.CARGO_ENCODED_RUSTFLAGS !== undefined) {
      env.CARGO_ENCODED_RUSTFLAGS = [env.CARGO_ENCODED_RUSTFLAGS, staticRuntime].filter(Boolean).join("\x1f")
    } else env.RUSTFLAGS = [env.RUSTFLAGS, staticRuntime].filter(Boolean).join(" ")
    args.push("--target", triple)
    Object.assign(env, windowsLinkers(env.VCToolsInstallDir))
  }
  if (process.platform === "linux") {
    const pkg = await alsa(join(work, "alsa"))
    env.PKG_CONFIG_PATH = join(pkg, "pkgconfig")
    env.PKG_CONFIG_SYSROOT_DIR = join(work, "alsa")
    args.push("--", "-C", "linker=" + process.env.BLOOD_CC, "-L", "native=" + pkg)
  }
  execFileSync("cargo", args, { cwd: channel, env, stdio: "inherit" })
  await copyFile(join(target, triple, profile, library), join(into, library))
  for (const folder of [work, own]) await rm(folder, { recursive: true, force: true })
}

async function targetFolder(work) {
  if (process.platform !== "win32") return join(work, "target")
  const outsideTempWhereScannersHoldNewFiles = join(homedir(), ".codevisor-development")
  await mkdir(outsideTempWhereScannersHoldNewFiles, { recursive: true })
  return mkdtemp(join(outsideTempWhereScannersHoldNewFiles, "sc-"))
}

function windowsLinkers(tools) {
  if (!tools) return {}
  const builtHere = join(tools, "bin", `Host${process.arch}`)
  return {
    CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: join(builtHere, "x64", "link.exe"),
    CARGO_TARGET_AARCH64_PC_WINDOWS_MSVC_LINKER: join(builtHere, "arm64", "link.exe")
  }
}

async function alsa(folder) {
  const pins = {
    source: "https://deb.debian.org/debian/pool/main/a/alsa-lib",
    packages: {
      x64: {
        "libasound2_1.2.8-1+b1_amd64.deb": "44c77b076a7b11ae99712439022d822245b1994c435da564ebd320bb676faf4c",
        "libasound2-dev_1.2.8-1+b1_amd64.deb": "6eddd5b43c03cdd769f6b6f4506abcbc84c19d4bada2b3036d1fd921a9875d7a"
      },
      arm64: {
        "libasound2_1.2.8-1+b1_arm64.deb": "9fa889400fcee4b92c8f4a2fafbb7f2cd33444d9ec1665a71002ab67c06114bb",
        "libasound2-dev_1.2.8-1+b1_arm64.deb": "263668e5ce831d3a8426bd342beba7e94925e893a4a5a285252b8f3ed6b3f5ee"
      }
    }
  }
  await unpackSysroot(folder, pins, arch)
  return join(folder, "usr/lib", arch === "arm64" ? "aarch64-linux-gnu" : "x86_64-linux-gnu")
}
