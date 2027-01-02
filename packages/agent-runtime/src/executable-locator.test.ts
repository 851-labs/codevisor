import { expect, it } from "vitest"

import {
  harnessInvocation,
  locateExecutableOnPath,
  windowsShimTarget
} from "./executable-locator.js"

it("resolves a local or global npm shim without executing cmd.exe", () => {
  const shim = "C:\\My Tools\\node_modules\\.bin\\codex.cmd"
  const line = 'endLocal & "%_prog%" "%dp0%\\..\\@openai\\codex\\bin\\codex.js" %*'
  const target = windowsShimTarget(shim, line)
  expect(target).toBe("C:\\My Tools\\node_modules\\@openai\\codex\\bin\\codex.js")
  const args = ["app-server", "with spaces", "50% & (test)"]
  expect(harnessInvocation(target!, args, "win32")).toEqual([process.execPath, [target, ...args]])
  expect(
    windowsShimTarget(
      "C:\\Node\\npx.cmd",
      'SET "NPX_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npx-cli.js"'
    )
  ).toBe("C:\\Node\\node_modules\\npm\\bin\\npx-cli.js")
  expect(windowsShimTarget(shim, "echo arbitrary batch script")).toBeUndefined()
})

it("keeps native executables and Unix launcher scripts intact", () => {
  expect(harnessInvocation("C:\\bin\\agent.exe", ["--help"], "win32")).toEqual([
    "C:\\bin\\agent.exe",
    ["--help"]
  ])
  expect(harnessInvocation("/bin/sample.js", ["--version"], "linux")).toEqual([
    "/bin/sample.js",
    ["--version"]
  ])
})

it("runs extensionless Node programs behind Windows npm launchers", () => {
  const path = "C:\\npm\\node_modules\\agent\\bin\\agent"
  expect(harnessInvocation(path, ["acp"], "win32")).toEqual([process.execPath, [path, "acp"]])
  expect(harnessInvocation("git", ["status"], "win32")).toEqual(["git", ["status"]])
})

it.skipIf(process.platform === "win32")("keeps a trial away from programs in fixed places", () => {
  const base = { HOME: "/trial/home", PATH: "/trial/bin:/bin" }
  const sealed = { ...base, CODEVISOR_DEV_EXACT_PATH: "1" }
  expect(locateExecutableOnPath("/usr/bin/env", base)).toBe("/usr/bin/env")
  expect(locateExecutableOnPath("/usr/bin/env", sealed)).toBeUndefined()
  expect(locateExecutableOnPath("/bin/sh", sealed)).toBe("/bin/sh")
  expect(locateExecutableOnPath("sh", sealed)).toBe("/bin/sh")
})
