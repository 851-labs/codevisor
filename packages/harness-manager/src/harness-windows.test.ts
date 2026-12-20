import { expect, it } from "vitest"

import { windowsHarnessCommand } from "./harness-lifecycle-support.js"
import { npmGlobalPrefix, windowsCodexUninstall } from "./harness-lifecycle-uninstall.js"

it("invokes native programs and Node behind shims with PowerShell literal arguments", () => {
  expect(windowsHarnessCommand("C:\\Program Files\\user's app.exe", ["upgrade", "$p & $(x)"])).toBe(
    "& 'C:\\Program Files\\user''s app.exe' 'upgrade' '$p & $(x)'"
  )
  expect(windowsHarnessCommand("C:\\npm\\agent.js", ["update"])).toBe(
    `& '${process.execPath.replaceAll("'", "''")}' 'C:\\npm\\agent.js' 'update'`
  )
})

it("limits native Codex removal to its bin junction and standalone releases", () => {
  const env = { USERPROFILE: "C:\\Users\\Dylan", LOCALAPPDATA: "C:\\Users\\Dylan\\AppData\\Local" }
  const path = env.LOCALAPPDATA + "\\Programs\\OpenAI\\Codex\\bin\\codex.exe"
  const root = env.USERPROFILE + "\\.codex\\packages\\standalone"
  const target = root + "\\releases\\1.2.3-x86_64-pc-windows-msvc\\bin\\codex.exe"
  const plan = windowsCodexUninstall(path, target, env, (p) => p)
  expect(plan?.extraEnv).toEqual({
    CODEVISOR_CODEX_BIN: path.slice(0, -10),
    CODEVISOR_CODEX_STANDALONE: root
  })
  expect(plan?.command).toContain("Junction")
  expect(windowsCodexUninstall(path, target, env, () => "C:\\other")).toBeUndefined()
  expect(windowsCodexUninstall("C:\\other\\codex.exe", target, env, (p) => p)).toBeUndefined()
  expect(windowsCodexUninstall(path, root + "\\other\\codex.exe", env, (p) => p)).toBeUndefined()
})

it("only uninstalls Windows npm agents from their global prefix", () => {
  const env = { APPDATA: "C:\\Users\\Name\\AppData\\Roaming" }
  const global = env.APPDATA + "\\npm"
  const prefix = (path: string) => npmGlobalPrefix(path, "@openai/codex", env, "win32")
  expect(prefix(global + "\\node_modules\\@openai\\codex\\bin\\codex.js")).toBe(global)
  expect(prefix("C:/repo/node_modules/@openai/codex/bin/codex.js")).toBeUndefined()
  expect(prefix(global + "/node_modules/@openai/codex-fork/bin/codex.js")).toBeUndefined()
})
