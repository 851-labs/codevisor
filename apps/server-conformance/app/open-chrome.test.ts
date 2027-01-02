import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, test } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { freePort, homeWithTmp, ready, serve } from "./served.js"

const openThat = (home: string, does: string) =>
  writeFileSync(join(home, "bin/open"), `#!/bin/sh\necho "$@" > "${home}/opened"\n${does}\n`, {
    mode: 0o755
  })

test.skipIf(process.platform !== "darwin")(
  "opens the Chrome that is there, and says why when it doesn't open",
  async () => {
    const home = homeWithTmp()
    putCodexIn(home)
    mkdirSync(join(home, "Applications/Google Chrome.app"), { recursive: true })
    const served = serve(home, ["--preferred-port", String(await freePort())], {
      PATH: `${join(home, "bin")}:/usr/bin:/bin`,
      SHELL: join(home, "bin/shell")
    })
    const url = await ready(home, served)
    const openStore = async () => {
      const answer = await fetch(`${url}/v1/browser-use/extension/web-store`, { method: "POST" })
      return { status: answer.status, said: await answer.text() }
    }

    openThat(home, "exit 0")
    expect(await openStore()).toMatchObject({ status: 200 })
    expect(readFileSync(join(home, "opened"), "utf8")).toMatch(
      /^-a \/.*Applications\/Google Chrome\.app https:\/\//
    )

    openThat(home, 'echo "Unable to find application" >&2; exit 1')
    const { status, said } = await openStore()
    expect(status).toBeGreaterThanOrEqual(400)
    expect(said).toContain("Google Chrome didn’t open: Unable to find application")
  },
  60_000
)
