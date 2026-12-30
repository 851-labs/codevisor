import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { bundleReader } from "./bundle.mjs"
import { exerciseHelper } from "./exercise.mjs"
import { installRuntime } from "./runtime.mjs"

const source = import.meta.dirname
const frameworks = [
  "Foundation",
  "AppKit",
  "CoreFoundation",
  "CoreGraphics",
  "ImageIO",
  "Security",
  "UniformTypeIdentifiers"
]

export function compile(files, output, options = []) {
  const args = [
    "clang",
    "-arch",
    "arm64",
    "-mmacosx-version-min=15",
    "-O2",
    "-fobjc-arc",
    "-fobjc-exceptions",
    "-fobjc-arc-exceptions",
    "-fvisibility=hidden",
    ...frameworks.flatMap((name) => ["-framework", name]),
    ...options,
    ...files.map((file) => join(source, file)),
    "-o",
    output
  ]
  execFileSync("/usr/bin/xcrun", args, { stdio: "inherit", timeout: 90000 })
}

function imageTests(scratch) {
  for (const [file, suite] of [
    ["Avatar.m", "AvatarTests"],
    ["Markup.m", "MarkupTests"],
    ["Pixels.m", "PixelTests"],
    ["Recycle.m", "RecycleTests"]
  ]) {
    const path = join(scratch, suite)
    compile([file, suite + ".m"], path)
    execFileSync(path, suite === "RecycleTests" ? [scratch] : [], {
      stdio: "inherit",
      timeout: 90000
    })
  }
}

function cloudTests(scratch) {
  for (const [suite, files] of [
    ["CloudIdentityTests", ["CloudIdentityTests.m"]],
    ["CloudRequestsTests", ["CloudRequests.m", "CloudRequestsTests.m"]],
    ["CloudProviderTests", ["CloudAccount.m", "CloudProviderTests.m"]],
    ["CloudDeviceTests", ["CloudAccount.m", "CloudDeviceTests.m"]],
    ["CloudAgentTests", ["CloudAccount.m", "CloudRequests.m", "CloudAgentTests.m"]],
    ["CloudDeletionTests", ["CloudAccount.m", "CloudDeletionTests.m"]],
    ["CloudBrowserTests", ["CloudBrowserTests.m"]],
    ["CloudAccountTests", ["CloudAccount.m", "CloudAccountTests.m"]]
  ]) {
    const program = join(scratch, suite)
    const extra = suite === "CloudBrowserTests" ? ["-framework", "AuthenticationServices"] : []
    compile(files, program, ["-Wall", "-Wextra", "-Werror", ...extra])
    execFileSync(program, { stdio: "inherit", timeout: 30000 })
  }
}

export async function buildReader(contents, scratch) {
  if (process.platform !== "darwin" || process.arch !== "arm64")
    throw new Error("The bundled Blood reader requires an Apple silicon Mac")
  const repo = resolve(source, "../../..")
  const sdk = join(scratch, "sdk")
  for (const dir of [sdk, join(contents, "Helpers"), join(contents, "Frameworks")])
    mkdirSync(dir, { mode: dir === sdk ? 0o700 : 0o755 })
  const runtime = await installRuntime(sdk)
  imageTests(scratch)
  cloudTests(scratch)
  const addon = join(contents, "Frameworks", "BloodImaging.node")
  compileAddon(addon, runtime.headers)

  const output = join(contents, "Helpers", "CodevisorReader")
  const notices = await bundleReader({ runtime, repo, scratch: join(scratch, "sea"), output })
  for (const [path, suffix] of [
    [addon, "Imaging"],
    [output, "Reader"]
  ]) {
    execFileSync(
      "/usr/bin/codesign",
      ["-fs", "-", "--identifier", "com.851labs.Codevisor.Blood." + suffix, path],
      { stdio: "inherit" }
    )
  }
  await exerciseHelper(output)
  return notices
}

export function compileAddon(addon, headers) {
  compile(
    [
      "Imaging.m",
      "Markup.m",
      "Pixels.m",
      "Avatar.m",
      "Recycle.m",
      "CloudBridge.m",
      "CloudAccount.m",
      "CloudIdentity.m",
      "CloudRequests.m"
    ],
    addon,
    ["-bundle", "-undefined", "dynamic_lookup", "-I", headers]
  )
}

export async function testReader() {
  const root = mkdtempSync(join(tmpdir(), "blood-reader-"))
  try {
    const contents = join(root, "Contents")
    mkdirSync(contents)
    await buildReader(contents, root)
    console.log("Verified the standalone reader, images, browsing, attachments and submission.")
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

if (import.meta.main) await testReader()
