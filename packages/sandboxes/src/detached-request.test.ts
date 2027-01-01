import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { expect, it, onTestFinished, vi } from "vitest"

import { beginDetached, detachedState, lookAtDetached } from "./detached-request.js"
import type { ExecRequest, ExecResult } from "./provider.js"

const clone = { method: "POST", path: "/v1/projects/from-git?background=1", body: { url: "it's" } }

const openSandbox = async () => {
  const folder = await mkdtemp(join(tmpdir(), "detached-"))
  onTestFinished(() => rm(folder, { recursive: true, force: true }))
  const bodies: Array<string> = []
  const finish = Promise.withResolvers<{ status: number; reply: string }>()
  const server = createServer(async (request, response) => {
    const parts: Array<Buffer> = []
    for await (const part of request) parts.push(part)
    bodies.push(`${request.method} ${request.url} ${Buffer.concat(parts).toString()}`)
    const { status, reply } = await finish.promise
    response.writeHead(status).end(reply)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing test port")
  const exec = (request: ExecRequest) =>
    new Promise<ExecResult>((resolve) => {
      const child = execFile(
        "sh",
        ["-c", request.script],
        { env: { ...process.env, TMPDIR: folder } },
        (error, stdout, stderr) => resolve({ exitCode: error ? 1 : 0, stdout, stderr })
      )
      child.stdin?.end(request.stdin)
    })
  return {
    bodies,
    finish: finish.resolve,
    closeConnections: () => server.closeAllConnections(),
    begin: async () => detachedState(await exec(beginDetached("clone-1", clone, address.port))),
    look: async () => detachedState(await exec(lookAtDetached("clone-1")))
  }
}

const unix = it.runIf(process.platform !== "win32")

unix(
  "keeps a request going after the command that started it, and asks only once",
  async () => {
    const sandbox = await openSandbox()

    expect(await sandbox.begin()).toEqual({ state: "running" })
    expect(await sandbox.begin()).toEqual({ state: "running" })
    expect(await sandbox.look()).toEqual({ state: "running" })

    sandbox.finish({ status: 200, reply: '{"id":"project"}' })
    await vi.waitFor(async () =>
      expect(await sandbox.look()).toMatchObject({
        state: "ended",
        result: { exitCode: 0, stdout: '{"id":"project"}' }
      })
    )
    expect(sandbox.bodies).toEqual([
      `POST /v1/projects/from-git?background=1 ${JSON.stringify(clone.body)}`
    ])
  },
  20_000
)

unix(
  "answers at once when the server does, and passes on a refusal with its reason",
  async () => {
    const sandbox = await openSandbox()
    sandbox.finish({ status: 422, reply: '{"error":"no such repository"}' })

    expect(await sandbox.begin()).toMatchObject({
      state: "ended",
      result: { exitCode: 22, stdout: '{"error":"no such repository"}' }
    })
  },
  20_000
)

unix("says so when the sandbox lost the request", async () => {
  const sandbox = await openSandbox()

  expect(await sandbox.look()).toMatchObject({
    state: "ended",
    result: { exitCode: 1, stderr: expect.stringContaining("Try again") }
  })
})
