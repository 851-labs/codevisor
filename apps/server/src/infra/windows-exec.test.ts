import { mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { commandShell } from "@codevisor/processes/commands"
import { expect, it, onTestFinished, vi } from "vitest"

import { jsonRequest, makeServices, startWithApp, tempDirs } from "../test-support.js"
import { makeExecTasks } from "./exec-tasks.js"
import { launchWindowsCommand } from "./windows-exec.js"

it.runIf(process.platform === "win32")("cleans up when spawning a long command throws", () => {
  const home = mkdtempSync(join(tmpdir(), "long-spawn-"))
  tempDirs.push(home)
  vi.stubEnv("TEMP", home)
  vi.stubEnv("TMP", home)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  const launch = () =>
    launchWindowsCommand("x".repeat(40000), (source) => {
      expect(source.length).toBeLessThan(1000)
      expect(readdirSync(home)).toHaveLength(1)
      throw new Error("Cannot start shell")
    })
  expect(launch).toThrow("Cannot start shell")
  expect(readdirSync(home)).toEqual([])
})

it.runIf(process.platform === "win32")(
  "runs long commands and removes the script after exit or timeout",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "long 'command-"))
    tempDirs.push(home)
    vi.stubEnv("TEMP", home)
    vi.stubEnv("TMP", home)
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const { services } = await makeServices("server-a")
    const execTasks = makeExecTasks({
      directory: join(home, "logs"),
      shell: commandShell(process.env),
      env: () => ({ ...process.env, HOME: home, USERPROFILE: home })
    })
    onTestFinished(() => execTasks.closeAll())
    const server = await startWithApp({ ...services, execTasks })
    const run = async (script: string, timeout: number) => {
      const command = "$text = '" + "x".repeat(40000) + "'\n" + script
      const result = await jsonRequest(server, "/v1/exec", {
        method: "POST",
        body: JSON.stringify({ command, cwd: home, timeout })
      })
      expect(result.status).toBe(200)
      expect(readdirSync(home).filter((name) => name.endsWith(".ps1"))).toEqual([])
      return result.body
    }
    expect(
      await run('[Console]::Write("long \u2713 " + $text.Length)\nexit 7', 30000)
    ).toMatchObject({
      exitCode: 7,
      output: "long \u2713 40000",
      timedOut: false
    })
    expect(await run("Start-Sleep 30", 500)).toMatchObject({ timedOut: true })
  }
)
