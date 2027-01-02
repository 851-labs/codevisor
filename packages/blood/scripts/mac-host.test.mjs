import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { stageHost } from "./mac-host.mjs"

const staged = (tree) => readFile(join(tree.output, "libCodevisorMacHost.dylib"), "utf8")

test("two worktrees build one Mac host per input and publish the matching library", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "mac-host-"))
  t.after(() => rm(root, { recursive: true, force: true }))
  let builds = 0
  const environment = { CODEVISOR_BLOOD_ARTIFACTS_ROOT: join(root, "store") }
  const compile = async ({ destination }) => writeFile(destination, String(++builds))
  async function checkout(name) {
    const source = join(root, name, "CodevisorMacHost")
    const sharing = join(root, name, "ScreenSharing")
    for (const folder of ["CZlib", "Sources/ScreenSharing", "Sources/ScreenSharingV2"]) {
      await mkdir(join(sharing, folder), { recursive: true })
    }
    await writeFile(join(sharing, "Package.swift"), "capture")
    const control = join(root, name, "ComputerUse")
    await mkdir(join(control, "Sources"), { recursive: true })
    await writeFile(join(control, "Package.swift"), "control")
    const output = join(source, "build")
    await mkdir(join(source, "Sources", "ComputerUse"), { recursive: true })
    await writeFile(join(source, "Package.swift"), "host")
    await writeFile(join(source, "Sources", "ComputerUse", "Call.swift"), "first")
    return { source, output, environment, compile, arch: "arm64", profile: "debug", toolchain: "one" }
  }
  const a = await checkout("a")
  const b = await checkout("b")
  await Promise.all([stageHost(a), stageHost(b)])
  assert.equal(builds, 1)
  assert.equal(await staged(a), "1")
  assert.equal(await staged(b), "1")
  await writeFile(join(b.source, "Sources", "ComputerUse", "Call.swift"), "second")
  await stageHost(b)
  assert.equal(await staged(b), "2")
  assert.equal(await staged(a), "1")
  await stageHost({ ...a, profile: "release" })
  await stageHost({ ...a, toolchain: "two" })
  await stageHost({ ...a, arch: "x64" })
  assert.equal(builds, 5)
  await writeFile(join(b.source, "../ScreenSharing/Sources/ScreenSharingV2/Encoder.swift"), "new")
  await stageHost(b)
  assert.equal(await staged(b), "6")
  await stageHost(a)
  assert.equal(await staged(a), "1")
})
