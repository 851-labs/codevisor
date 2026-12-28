import { once } from "node:events"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { decode, MachineStats } from "@codevisor/api"
import { makeLocalFiles } from "@codevisor/files"
import { makeTerminalManager, type TerminalHandlers } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished } from "vitest"
import { WebSocket } from "ws"

import { sampler } from "./machine-stats-test-support.js"
import type { MachineStatsSampler } from "./machine-stats.js"
import { serveMachineRoutes } from "./serve.js"

const folder = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "machine-routes-")))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const serve = async (root: string, machineStats?: MachineStatsSampler) => {
  const shells: Array<TerminalHandlers> = []
  const terminal = makeTerminalManager({
    spawner: {
      spawn: (_request, handlers) =>
        Effect.sync(() => {
          shells.push(handlers)
          return { write: () => undefined, resize: () => undefined, kill: () => handlers.onExit(0) }
        })
    }
  })
  const served = await serveMachineRoutes({
    files: { ...makeLocalFiles({ previewCache: root }), homeDirectory: async () => root },
    checkouts: makeLocalCheckouts({
      gitEnvironment: () => Promise.resolve(process.env),
      findPullRequest: () => Promise.resolve(undefined)
    }),
    terminal,
    ...(machineStats === undefined ? {} : { machineStats }),
    sessionCwd: async (sessionId) => (sessionId === "chat" ? root : undefined),
    ownedBranch: async () => undefined
  })
  return { ...served, shells }
}

const json = async (response: Response): Promise<unknown> => response.json()

describe("machine routes on loopback", () => {
  it("serves the runner's accumulated machine stats and stops sampling on close", async () => {
    const { stats, advance, running } = sampler(
      [
        { idle: 0, total: 0 },
        { idle: 75, total: 100 }
      ],
      true,
      [{ usedPercent: 12 }, { usedPercent: 42 }]
    )
    const { baseUrl, close } = await serve(folder(), stats)
    try {
      await advance(3_000)
      const response = await fetch(`${baseUrl}/v1/machine/stats`)
      expect(response.status).toBe(200)
      const sample = decode(MachineStats)(await json(response))
      expect(sample.cpu.history).toEqual([{ at: "2026-10-20T12:00:03.000Z", usedPercent: 25 }])
      expect(sample.gpu?.usedPercent).toBe(42)
      expect(sample.disk).toEqual({ usedBytes: 200, totalBytes: 500 })
      expect(running()).toBe(true)
    } finally {
      await close()
    }
    expect(running()).toBe(false)
  })

  it("reports unavailable machine stats when the runner has no sampler", async () => {
    const { baseUrl, close } = await serve(folder())
    onTestFinished(close)

    const response = await fetch(`${baseUrl}/v1/machine/stats`)
    expect(response.status).toBe(501)
    expect(await json(response)).toEqual({ error: "Machine stats unavailable" })
  })

  it("serves the apps' file and git views for a folder", async () => {
    const root = folder()
    writeFileSync(join(root, "notes.txt"), "hello")
    const { baseUrl, close } = await serve(root)
    onTestFinished(close)

    const file = await fetch(`${baseUrl}/v1/fs/file?path=notes.txt&sessionId=chat`)
    expect(await file.text()).toBe("hello")
    const listing = await fetch(`${baseUrl}/v1/fs/list?path=${encodeURIComponent(root)}`)
    expect(await json(listing)).toMatchObject({ path: root })
    const missing = await fetch(
      `${baseUrl}/v1/fs/list?path=${encodeURIComponent(join(root, "gone"))}`
    )
    expect(missing.status).toBe(404)
    expect(await json(missing)).toMatchObject({ code: "not_found" })
    const review = await fetch(
      `${baseUrl}/v1/fs/git/diff?path=${encodeURIComponent(root)}&mode=uncommitted`
    )
    expect(review.status).toBe(422)
    expect((await fetch(`${baseUrl}/v1/nowhere`)).status).toBe(404)
  })

  it("starts a terminal, streams it over a socket, and reads its screen", async () => {
    const root = folder()
    const { baseUrl, shells, close } = await serve(root)
    onTestFinished(close)

    const created = await fetch(`${baseUrl}/v1/terminals`, {
      method: "POST",
      body: JSON.stringify({ sessionId: "chat", cwd: root, cols: 80, rows: 24 })
    })
    expect(created.status).toBe(201)
    const body = await json(created)
    const terminalId =
      typeof body === "object" && body !== null ? Reflect.get(body, "terminalId") : undefined
    if (typeof terminalId !== "string") throw new Error("no terminal id")

    const socket = new WebSocket(
      `${baseUrl.replace("http", "ws")}/v1/terminals/${terminalId}/socket`
    )
    await once(socket, "open")
    shells[0]?.onOutput("ready> ")
    await once(socket, "message")
    socket.close()

    const screen = await fetch(`${baseUrl}/v1/terminals/${terminalId}/screen`)
    expect(await json(screen)).toMatchObject({ format: "text" })
    expect((await fetch(`${baseUrl}/v1/terminals/${terminalId}/screen?format=png`)).status).toBe(
      400
    )
    expect((await fetch(`${baseUrl}/v1/terminals/nobody/screen`)).status).toBe(404)
    const closed = await fetch(`${baseUrl}/v1/terminals/session/chat`, { method: "DELETE" })
    expect(await json(closed)).toEqual({ closed: true })

    const refused = new WebSocket(`${baseUrl.replace("http", "ws")}/v1/elsewhere`)
    await once(refused, "error")
  })
})
