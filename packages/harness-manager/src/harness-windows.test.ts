import { expect, it } from "vitest"

import { windowsHarnessCommand } from "./harness-lifecycle-support.js"
import { npmGlobalPrefix } from "./harness-lifecycle-uninstall.js"

it("invokes native programs and Node behind shims with PowerShell literal arguments", () => {
  expect(windowsHarnessCommand("C:\\Program Files\\user's app.exe", ["upgrade", "$p & $(x)"])).toBe(
    "& 'C:\\Program Files\\user''s app.exe' 'upgrade' '$p & $(x)'"
  )
  expect(windowsHarnessCommand("C:\\npm\\agent.js", ["update"])).toBe(
    `& '${process.execPath.replaceAll("'", "''")}' 'C:\\npm\\agent.js' 'update'`
  )
})

it("only uninstalls Windows npm agents from their global prefix", () => {
  const env = { APPDATA: "C:\\Users\\Name\\AppData\\Roaming" }
  const global = env.APPDATA + "\\npm"
  const prefix = (path: string) => npmGlobalPrefix(path, "@openai/codex", env, "win32")
  expect(prefix(global + "\\node_modules\\@openai\\codex\\bin\\codex.js")).toBe(global)
  expect(prefix("C:/repo/node_modules/@openai/codex/bin/codex.js")).toBeUndefined()
  expect(prefix(global + "/node_modules/@openai/codex-fork/bin/codex.js")).toBeUndefined()
})
