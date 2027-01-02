import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"

import { expect, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { freePort, homeWithTmp, patience, ready, serve } from "./served.js"

const CHAT = "00000000-0000-4000-8000-00000000000a"

const commandsSaying = (words: string): ReadonlyArray<string> =>
  execFileSync("/bin/ps", ["-axo", "command"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.includes(words))

test.runIf(process.platform === "darwin")(
  "keeps the Mac awake while an agent works, and no longer",
  async () => {
    const home = homeWithTmp()
    putCodexIn(home)
    mkdirSync(join(home, "project"))
    const served = serve(home, ["--preferred-port", String(await freePort())], {
      PATH: `${join(home, "bin")}:/usr/bin:/bin`,
      SHELL: join(home, "bin/shell")
    })
    const url = await ready(home, served)
    const send = async (path: string, body: object = {}) => {
      const response = await fetch(`${url}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
      })
      expect({ path, ok: response.ok }).toEqual({ path, ok: true })
    }
    const holding = () => commandsSaying(`caffeinate -i -w ${served.child.pid}`)

    await send("/v1/harnesses/auth/refresh")
    await send("/v1/projects", { id: "project", folderPath: join(home, "project") })
    await send("/v1/sessions", { id: CHAT, projectId: "project", harnessId: "codex" })
    expect(holding()).toEqual([])
    await send(`/v1/sessions/${CHAT}/prompt`, { text: "long" })
    await vi.waitFor(() => expect(holding()).toHaveLength(1), patience)
    await send(`/v1/sessions/${CHAT}/cancel`)
    await vi.waitFor(() => expect(holding()).toEqual([]), patience)
  },
  40_000
)
