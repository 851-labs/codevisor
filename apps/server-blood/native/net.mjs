import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFileSync, cpSync, existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join, relative } from "node:path"

import { sharedNativeLibrary } from "../../../packages/devtools/src/native-library-store.ts"
import { requireRust } from "../../../packages/devtools/src/rust.ts"
import { OLDEST_MACOS } from "./macos.mjs"
import { ARCH, MACHINE } from "./target.mjs"

const LIBRARY = process.platform === "win32" ? "codevisor_net_c.lib" : "libcodevisor_net_c.a"
const CRATE = "codevisor-net-c"
const MESSAGE_BYTES = 256 * 1024 * 1024

export async function netLibrary(repo, output, compiler) {
  const root = join(repo, "apps/server-blood/native/net")
  return sharedNativeLibrary({
    name: "net",
    key: keyOf(repo, root, compiler),
    build: async (folder) => {
      await requireRust(repo)
      await buildInto(folder, root, join(output, "net-target"), compiler)
    }
  })
}

async function buildInto(folder, root, target, compiler) {
  console.error("Building the networking library once for every checkout on this computer")
  const headers = compiled(root, target, compiler)
  copyFileSync(join(target, triple(), "release", LIBRARY), join(folder, LIBRARY))
  cpSync(headers, join(folder, "include"), { recursive: true })
  rmSync(target, { recursive: true })
}

function compiled(root, target, compiler) {
  const args = [
    "build",
    "--release",
    "--locked",
    "-p",
    CRATE,
    "--target",
    triple(),
    "--target-dir",
    target
  ]
  const said = execFileSync("cargo", [...args, "--message-format=json-render-diagnostics"], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ...compilerFor(compiler), MACOSX_DEPLOYMENT_TARGET: OLDEST_MACOS },
    maxBuffer: MESSAGE_BYTES,
    stdio: ["ignore", "pipe", "inherit"]
  })
  const messages = said.split("\n").filter(Boolean).map(JSON.parse)
  const ran = messages.find((message) => isOwnBuild(message))
  return join(ran.out_dir, "include")
}

function triple() {
  if (process.platform === "win32") return `${MACHINE}-pc-windows-msvc`
  return `${MACHINE}-${process.platform === "darwin" ? "apple-darwin" : "unknown-linux-gnu"}`
}

function compilerFor(compiler) {
  if (!compiler) return {}
  const target = triple().replaceAll("-", "_")
  return {
    [`CC_${target}`]: compiler,
    [`CARGO_TARGET_${target.toUpperCase()}_LINKER`]: compiler
  }
}

function isOwnBuild({ reason, package_id: id }) {
  return reason === "build-script-executed" && id.includes(CRATE)
}

function keyOf(repo, root, compiler) {
  const compilerInCheckout = compiler?.replace(repo, "")
  const hash = createHash("sha256").update(
    `${process.platform}-${ARCH}-${OLDEST_MACOS}-${compilerInCheckout}`
  )
  const shared = join(repo, "packages/net")
  const files = [
    join(repo, "rust-toolchain.toml"),
    join(shared, "Cargo.toml"),
    ...sourcesIn(join(shared, "crates/codevisor-net")),
    ...sourcesIn(root)
  ]
  for (const file of files.toSorted(byName))
    hash.update(relative(repo, file)).update(readFileSync(file))
  return hash.digest("hex").slice(0, 16)
}

function byName(left, right) {
  if (left === right) return 0
  return left < right ? -1 : 1
}

function sourcesIn(crate) {
  const listed = readdirSync(join(crate, "src"), { recursive: true, withFileTypes: true })
  const sources = listed.filter((entry) => entry.isFile())
  const own = ["Cargo.toml", "Cargo.lock", "build.rs"]
    .map((name) => join(crate, name))
    .filter((file) => existsSync(file))
  return [...own, ...sources.map((entry) => join(entry.parentPath, entry.name))]
}
