import { readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { expect, onTestFinished, test } from "vitest"

import { answering, binary, codevisor, homeOfServer, homeWithTmp } from "./command-line.js"
import { freePort } from "./served.js"

const failed = (at: string, message: string) => ({
  status: 200,
  body: { updateAvailable: true, lastApply: { state: "failed", at, message } }
})

test("starts the server of an installed app with the app's own starter", async () => {
  const home = homeWithTmp()
  const starter = join(home, "starter")
  const asked = join(home, "asked")
  const words = `serve --auth token --db "$HOME/.codevisor/data/codevisor-server.sqlite"`
  writeFileSync(
    starter,
    `#!/bin/sh\necho "$* \${CODEVISOR_APP_STARTER:-none}" >"${asked}"\nexec "${binary}" ${words}\n`,
    { mode: 0o755 }
  )
  const env = { CODEVISOR_APP_STARTER: starter }
  const port = await freePort()
  onTestFinished(async () => void (await codevisor(["stop"], { home })))

  const started = await codevisor(["start", "--port", String(port)], { home, env })

  expect(started).toMatchObject({
    code: 0,
    out: expect.stringContaining(`Codevisor server is running on port ${port} (pid `),
    err: ""
  })
  expect(readFileSync(asked, "utf8")).toBe("--server none\n")
  expect((await codevisor(["stop"], { home })).out).toBe("Codevisor server stopped\n")
})

test("has stopped a server that somebody else started only once it is gone", async () => {
  const home = homeWithTmp()
  const started = await codevisor(["start", "--port", String(await freePort())], { home })
  expect(started).toMatchObject({ code: 0 })
  const pidFile = join(home, ".codevisor/data/server.pid")
  const pid = Number(readFileSync(pidFile, "utf8"))
  rmSync(pidFile)

  const stopped = await codevisor(["stop"], { home })

  expect(stopped).toMatchObject({ code: 0, out: "Codevisor server stopped\n" })
  expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
})

test("says why an update failed", async () => {
  const answers = {
    "GET /v1/update?refresh=1": failed("2026-01-01T00:00:00.000Z", "An older one"),
    "POST /v1/update/apply": { status: 202, body: { accepted: true } },
    "GET /v1/update": failed("2026-01-02T00:00:00.000Z", "Codevisor isn't open on this computer")
  }
  const { port } = await answering(answers)

  const updated = await codevisor(["update"], { home: await homeOfServer(port) })

  expect(updated).toMatchObject({ code: 1, err: "Codevisor isn't open on this computer\n" })
})
