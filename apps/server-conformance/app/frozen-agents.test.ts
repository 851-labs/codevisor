import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { shaped } from "./reading.js"
import { freePort, homeWithTmp, patience, ready, serve, stopServer } from "./served.js"

const CHAT = "00000000-0000-4000-8000-00000000000a"
const LONGEST_STOP_MS = 13_000
const LONGEST_PAUSE_MS = 6_000
const beds = {
  ask: "item/tool/requestUserInput",
  params: {
    itemId: "$turn-ask",
    questions: [
      {
        id: "bed",
        header: "Beds",
        question: "Which bed first?",
        options: [
          { label: "The sunny one", description: "Warm" },
          { label: "The shady one", description: "Cool" }
        ]
      }
    ]
  }
}

interface Chat {
  readonly status: string
  readonly pendingQuestion?: { readonly questionId: string }
}

interface Transcript {
  readonly items: ReadonlyArray<{ readonly isGenerating?: boolean }>
}

const homeWithCodex = () => {
  const home = homeWithTmp()
  putCodexIn(home)
  mkdirSync(join(home, "project"))
  const script = join(home, "bin/codex.json")
  const known = JSON.parse(readFileSync(script, "utf8"))
  known.turns.plant = [beds]
  writeFileSync(script, JSON.stringify(known))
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
  const chat = async () => shaped<Chat>(await ask(`/v1/sessions/${CHAT}`))
  const transcript = async () =>
    JSON.stringify(shaped<Transcript>(await ask(`/v1/sessions/${CHAT}/transcript`)).items)
  const say = (text: string) => ask(`/v1/sessions/${CHAT}/prompt`, { text })
  const begin = async () => {
    await ask("/v1/harnesses/auth/refresh", {})
    await ask("/v1/projects", { id: "project", folderPath: join(home, "project") })
    await ask("/v1/sessions", { id: CHAT, projectId: "project", harnessId: "codex" })
  }
  return { ask, begin, chat, say, transcript, stop: () => stopServer(served, url, "SIGTERM") }
}

const isThere = (pid: number) => {
  try {
    return process.kill(pid, 0)
  } catch {
    return false
  }
}

const freezeCodex = (home: string) => {
  const notes = readFileSync(join(home, "codex.log.playing"), "utf8").trim().split("\n")
  const { pid } = shaped<{ readonly pid: number }>(JSON.parse(notes.at(-1) ?? "{}"))
  process.kill(pid, "SIGSTOP")
  onTestFinished(() => {
    if (isThere(pid)) process.kill(pid, "SIGKILL")
  })
  return () => isThere(pid)
}

test.skipIf(process.platform === "win32")(
  "Stop ends an agent that hangs, and the next message starts it again",
  async () => {
    const home = homeWithCodex()
    const { ask, begin, say, transcript } = await open(home)
    await begin()
    await say("long")
    await vi.waitFor(async () => expect(await transcript()).toContain("Still working"), patience)
    const isCodexThere = freezeCodex(home)

    const since = Date.now()
    await ask(`/v1/sessions/${CHAT}/cancel`, {})
    expect(Date.now() - since).toBeLessThan(LONGEST_STOP_MS)
    await vi.waitFor(() => expect(isCodexThere()).toBe(false), patience)
    expect(await transcript()).not.toContain("stopDetail")

    await say("hello")
    await vi.waitFor(async () => expect(await transcript()).toContain("It is done."), patience)
  },
  60_000
)

test.skipIf(process.platform === "win32")(
  "an open question survives an update while its agent hangs",
  async () => {
    const home = homeWithCodex()
    const before = await open(home)
    await before.begin()
    await before.say("plant")
    await vi.waitFor(
      async () => expect(await before.chat()).toHaveProperty("pendingQuestion"),
      patience
    )
    const { pendingQuestion } = await before.chat()
    const isCodexThere = freezeCodex(home)

    const since = Date.now()
    await before.ask("/v1/restart/drain", {})
    await vi.waitFor(
      async () => expect(await before.ask("/v1/restart/drain")).toMatchObject({ state: "drained" }),
      patience
    )
    expect(Date.now() - since).toBeLessThan(LONGEST_PAUSE_MS)
    await before.stop()
    expect(isCodexThere()).toBe(false)

    const after = await open(home)
    expect((await after.chat()).pendingQuestion).toEqual(pendingQuestion)
    await after.ask(`/v1/sessions/${CHAT}/questions/${pendingQuestion?.questionId}/answer`, {
      outcome: "answered",
      answers: { bed: { answers: ["The sunny one"] } }
    })
    await vi.waitFor(
      async () => expect(await after.transcript()).toContain("Heard about it."),
      patience
    )
    expect(readFileSync(join(home, "codex.log"), "utf8")).toContain("The sunny one")
    expect(await after.chat()).not.toHaveProperty("pendingQuestion")
  },
  60_000
)
