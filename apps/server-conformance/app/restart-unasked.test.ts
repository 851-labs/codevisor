import { readFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test, vi } from "vitest"

import { answering, codevisor, homeOfServer, homeWithTmp } from "./command-line.js"
import { parsed, shaped } from "./reading.js"
import { freePort } from "./served.js"

const PATIENCE = { interval: 25, timeout: 5000 }
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) })
const UNASKED = post({ reason: "systemUpdate" })

const ownServer = async () => {
  const home = homeWithTmp()
  onTestFinished(async () => void (await codevisor(["stop"], { home })))
  const port = String(await freePort())
  await codevisor(["start", "--port", port], { home })
  const ask = async (path: string, init?: RequestInit) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      headers: { "content-type": "application/json" },
      ...init
    })
    const text = await answer.text()
    return { status: answer.status, body: text === "" ? undefined : parsed<unknown>(text) }
  }
  const pid = () => Number(readFileSync(join(home, ".codevisor/data/server.pid"), "utf8"))
  return { home, ask, pid }
}

test("waits while a command runs in the background", async () => {
  const { ask } = await ownServer()
  const command = { command: "sleep 30", description: "Watch", run_in_background: true }
  const started = await ask("/v1/exec", post(command))

  expect(await ask("/v1/restart/drain", UNASKED)).toMatchObject({
    status: 409,
    body: { code: "workRuns", error: "A command runs in the background" }
  })
  expect((await ask("/v1/restart/drain")).body).toMatchObject({ state: "idle" })

  const { taskId } = shaped<{ taskId: string }>(started.body)
  await ask(`/v1/exec/tasks/${taskId}/stop`, post({}))
  await vi.waitFor(
    async () => expect((await ask("/v1/restart/drain", UNASKED)).status).toBe(202),
    PATIENCE
  )
})

test("waits while a program runs in a terminal, and not for a shell at its prompt", async () => {
  const { home, ask } = await ownServer()
  const open = (sessionId: string, args: ReadonlyArray<string>) =>
    ask("/v1/terminals", post({ sessionId, cwd: home, shell: "/bin/sh", args, cols: 80, rows: 24 }))
  await open("idle", [])
  await open("busy", ["-ic", "sleep 30; true"])

  await vi.waitFor(
    async () =>
      expect(await ask("/v1/restart/drain", UNASKED)).toMatchObject({
        status: 409,
        body: { error: "A program runs in a terminal" }
      }),
    PATIENCE
  )

  await ask("/v1/terminals/session/busy", { method: "DELETE" })
  await vi.waitFor(
    async () => expect((await ask("/v1/restart/drain", UNASKED)).status).toBe(202),
    PATIENCE
  )
})

const pretendServer = async (answers: Parameters<typeof answering>[0]) => {
  const { asked, port } = await answering(answers)
  return { home: await homeOfServer(port), asked }
}

test("the command leaves a server alone that can't pause, and says why", async () => {
  const { home, asked } = await pretendServer({
    "POST /v1/restart/drain": { status: 409, body: { error: "A program runs in a terminal" } }
  })

  const kept = await codevisor(["restart", "--when-paused"], { home })

  expect(kept).toMatchObject({
    code: 75,
    err: "Codevisor goes on with the version that runs until its next start. A program runs in a terminal.\n"
  })
  expect(asked.map(({ route }) => route)).not.toContain("POST /v1/shutdown")
})

test("the command gives up on chats that don't pause in the end, and lets them go on", async () => {
  const { home, asked } = await pretendServer({
    "POST /v1/restart/drain": { status: 202, body: { state: "draining" } },
    "GET /v1/restart/drain": { status: 200, body: { state: "idle" } }
  })

  expect(await codevisor(["restart", "--when-paused"], { home })).toMatchObject({ code: 75 })
  expect(asked.at(-1)?.route).toBe("DELETE /v1/restart/drain")
})

test("the command puts a new server in the place of one that is at rest", async () => {
  const { home, pid } = await ownServer()
  const old = pid()

  expect(await codevisor(["restart", "--when-paused"], { home })).toMatchObject({ code: 0 })
  expect(pid()).not.toBe(old)
  expect(() => process.kill(old, 0)).toThrow(/ESRCH/)
})
