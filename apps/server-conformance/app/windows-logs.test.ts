import { execFileSync, spawn } from "node:child_process"
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test, vi } from "vitest"

import { temporaryHome } from "./stand-in-server.js"

test.runIf(process.platform === "win32")(
  "reads and follows Windows logs across a truncation",
  async () => {
    const binary = process.env["CODEVISOR_BLOOD_SERVER"] ?? ""
    const home = temporaryHome()
    const logs = join(home, "logs [test]")
    const env = {
      SystemRoot: process.env["SystemRoot"],
      USERPROFILE: home,
      HOME: home,
      LOCALAPPDATA: home,
      APPDATA: home,
      TEMP: home,
      TMP: home,
      CODEVISOR_LOGS_DIR: logs
    }
    const patience = { interval: 50, timeout: 5000 }
    const run = () =>
      execFileSync(binary, ["cli", "logs"], { env, encoding: "utf8", timeout: 10000 })
    mkdirSync(logs)
    writeFileSync(
      join(logs, "server.log"),
      Array.from({ length: 110 }, (_, i) => "entry-" + i).join("\n")
    )
    expect(run().trim().split(/\r?\n/)).toEqual(
      Array.from({ length: 100 }, (_, i) => "entry-" + (i + 10))
    )
    const log = join(logs, "server.log")
    const longLine = "\u03b1".repeat(40000)
    writeFileSync(log, "old\n" + longLine + "\n" + "row\r\n".repeat(99))
    expect(run()).toBe(longLine + "\n" + "row\r\n".repeat(99))
    writeFileSync(log, "before\n")
    const watching = spawn(binary, ["cli", "logs", "--follow"], { env })
    onTestFinished(() => {
      watching.kill()
    })
    let seen = ""
    watching.stdout.setEncoding("utf8").on("data", (line: string) => {
      seen += line
    })
    await vi.waitFor(() => expect(seen).toBe("before\n"), patience)
    appendFileSync(log, "after\n")
    await vi.waitFor(() => expect(seen).toBe("before\nafter\n"), patience)
    writeFileSync(log, "new\n")
    await vi.waitFor(() => expect(seen).toBe("before\nafter\nnew\n"), patience)
  }
)
