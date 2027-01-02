import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { expect, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { freePort, homeWithTmp, patience, ready, serve, stopServer } from "./served.js"

const CHATS = Array.from({ length: 7 }, (_, at) => `00000000-0000-4000-8000-00000000000${at}`)
const LONGEST_MS = 7_000
const LONGEST_PAUSE_MS = 7_000
const homeWithCodex = () => {
  const home = homeWithTmp()
  putCodexIn(home)
  mkdirSync(join(home, "project"))
  return home
}

const open = async (home: string) => {
  const served = serve(home, ["--preferred-port", String(await freePort())], {
    PATH: `${join(home, "bin")}:/usr/bin:/bin`,
    SHELL: join(home, "bin/shell")
  })
  const url = await ready(home, served)
  const ask = async (path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      headers: { "content-type": "application/json" }
    })
    if (!response.ok) throw new Error(`${path}: ${await response.text()}`)
    return response.json()
  }
  const areAll = async (words: string) => {
    const pages = await Promise.all(CHATS.map((id) => ask(`/v1/sessions/${id}/transcript`)))
    for (const page of pages) expect(JSON.stringify(page)).toContain(words)
  }
  const openChats = async () => {
    await ask("/v1/harnesses/auth/refresh", {})
    await ask("/v1/projects", { id: "project", folderPath: join(home, "project") })
    for (const id of CHATS) {
      await ask("/v1/sessions", { id, projectId: "project", harnessId: "codex" })
    }
  }
  const sayToAll = () =>
    Promise.all(CHATS.map((id) => ask(`/v1/sessions/${id}/prompt`, { text: "long" })))
  const pause = async () => {
    const since = Date.now()
    await ask("/v1/restart/drain", {})
    const isDrained = async () =>
      expect(await ask("/v1/restart/drain")).toMatchObject({ state: "drained" })
    await vi.waitFor(isDrained, { interval: 50, timeout: 30_000 })
    return Date.now() - since
  }
  const stop = () => stopServer(served, url, "SIGTERM")
  return { areAll, openChats, pause, sayToAll, stop }
}

test.skipIf(process.platform === "win32")(
  "seven chats go on soon after an update, without one fixed moment for each",
  async () => {
    const home = homeWithCodex()
    const before = await open(home)
    await before.openChats()
    await before.sayToAll()
    await vi.waitFor(() => before.areAll("Still working"), patience)
    await before.pause()
    await before.stop()

    const after = await open(home)
    const since = Date.now()
    await vi.waitFor(() => after.areAll("Heard about it."), { interval: 50, timeout: 30_000 })
    expect(Date.now() - since).toBeLessThan(LONGEST_MS)
  },
  90_000
)

test.skipIf(process.platform === "win32").each([0, 100, 200])(
  "a pause %i ms after seven prompts stops the turns that are only beginning",
  async (delay) => {
    const { openChats, pause, sayToAll } = await open(homeWithCodex())
    await openChats()
    await sayToAll()
    await sleep(delay)
    expect(await pause()).toBeLessThan(LONGEST_PAUSE_MS)
  },
  60_000
)
