import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { copyFile, mkdir, readFile, readdir, rename, rm } from "node:fs/promises"
import { join, relative } from "node:path"
import { fileURLToPath } from "node:url"

import { sharedNativeLibrary } from "../../devtools/src/native-library-store.ts"

const root = join(import.meta.dirname, "../../..")
const host = join(root, "packages/swift/CodevisorMacHost")
const library = "libCodevisorMacHost.dylib"

export async function stageHost({ source, output, arch, profile, toolchain, compile, environment }) {
  if (!["arm64", "x64"].includes(arch) || !["debug", "release"].includes(profile)) throw new Error("Unknown Mac host target")
  const hash = createHash("sha256").update(toolchain).update("\0").update(await readFile(fileURLToPath(import.meta.url)))
  const sharing = join(source, "../ScreenSharing")
  const control = join(source, "../ComputerUse")
  const inputs = [source, sharing, control].map((folder) => join(folder, "Package.swift"))
  const folders = [
    join(source, "Sources"), join(control, "Sources"), join(sharing, "CZlib"),
    join(sharing, "Sources/ScreenSharing"), join(sharing, "Sources/ScreenSharingV2")
  ]
  for (const folder of folders) {
    const entries = await readdir(folder, { recursive: true, withFileTypes: true })
    for (const file of entries) if (file.isFile() || file.isSymbolicLink()) inputs.push(join(file.parentPath, file.name))
  }
  for (const file of inputs.toSorted((a, b) => a.localeCompare(b))) hash.update("\0").update(relative(source, file)).update("\0").update(await readFile(file))
  const key = ["darwin", arch, profile, hash.digest("hex").slice(0, 20)].join("-")
  const cache = await sharedNativeLibrary({
    name: "mac-host", key, environment,
    async build(into) {
      const work = join(into, "work")
      await compile({ work, source, arch, profile, destination: join(into, library) })
      await rm(work, { recursive: true, force: true })
    }
  })
  await mkdir(output, { recursive: true })
  const next = join(output, `mac-host-next-${process.pid}`)
  await copyFile(join(cache, library), next)
  await rename(next, join(output, library))
}

async function buildSwift({ work, source, arch, profile, destination }) {
  const target = arch === "x64" ? "x86_64" : "arm64"
  const args = ["build", "--package-path", source, "--scratch-path", work, "--arch", target, "-c", profile]
  execFileSync("swift", [...args, "--product", "CodevisorMacHost", "--jobs", process.env.BLOOD_JOBS || "4"], { stdio: "inherit" })
  const bin = execFileSync("swift", [...args, "--show-bin-path"], { encoding: "utf8" }).trim()
  await copyFile(join(bin, library), destination)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const swift = execFileSync("swift", ["--version"], { encoding: "utf8" })
  const sdk = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-build-version"], { encoding: "utf8" })
  await stageHost({
    source: host, output: join(root, "build"), arch: process.argv[2], profile: process.argv[3],
    toolchain: swift + sdk, compile: buildSwift
  })
}
