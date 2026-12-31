import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { startBloodRunner } from "./blood-runner.mjs"
import { outcome, until } from "./terminals.mjs"

test(
  "Windows terminal input, exit and runner restart",
  { skip: process.platform !== "win32" },
  async () => {
    const home = mkdtempSync(join(tmpdir(), "blood-terminal-"))
    const data = join(home, "data")
    mkdirSync(data)
    try {
      for (const sessionId of ["first", "second"]) {
        const runner = startBloodRunner(data, {
          env: {
            HOME: home,
            USERPROFILE: home,
            LOCALAPPDATA: home,
            APPDATA: home,
            TEMP: home,
            TMP: home,
            SystemRoot: process.env.SystemRoot,
            ANSWER: "terminal-ready"
          }
        })
        try {
          await runner.started
          await runCommand(runner.terminals, home, sessionId)
        } finally {
          runner.close()
          assert.equal(await runner.process.exited, 0)
        }
      }
    } finally {
      rmSync(home, { recursive: true, force: true, maxRetries: 5 })
    }
  }
)

async function runCommand(terminals, cwd, sessionId) {
  const made = await outcome(
    terminals.createTerminal({
      sessionId,
      cwd,
      cols: 80,
      rows: 24,
      shell: process.env.ComSpec,
      args: ["/d", "/q"]
    })
  )
  assert.equal(made.failure, undefined)
  const { terminalId } = made.value
  const frames = []
  const connected = await outcome(
    terminals.connectTerminal(terminalId, 0, (frame) => frames.push(frame))
  )
  assert.equal(connected.failure, undefined)
  const type = (clientSeq, data) =>
    outcome(
      terminals.handleClientFrame(terminalId, { clientId: "test", clientSeq, type: "input", data })
    )
  await type(1, "echo %ANSWER%\r")
  await until(
    () =>
      frames
        .map((frame) => frame.data)
        .join("")
        .includes("terminal-ready"),
    "command output"
  )
  await type(2, "exit 17\r")
  const exit = await until(() => frames.find((frame) => frame.type === "exit"), "terminal exit")
  assert.equal(exit.exitCode, 17)
}
