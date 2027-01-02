import { existsSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"

import { expect, onTestFinished, test, vi } from "vitest"

import { patience, serve, stopServer, homeWithTmp, databaseIn, stateIn, ready } from "./served.js"

test.skipIf(process.platform === "win32")(
  "ends at once when somebody asks for it while it opens its data",
  async () => {
    const home = homeWithTmp()
    const first = serve(home)
    await stopServer(first, await ready(home, first), "SIGTERM")

    const other = new DatabaseSync(databaseIn(home))
    onTestFinished(() => other.close())
    other.exec("begin exclusive")
    const waiting = serve(home)
    await vi.waitFor(
      () =>
        expect(stateIn(home, "server-startup.json")).toMatchObject({
          pid: waiting.child.pid,
          stage: "openingDatabase"
        }),
      patience
    )
    waiting.child.kill("SIGTERM")
    expect(await waiting.exit).toBe(143)
    expect(existsSync(`${databaseIn(home)}.server-owner.json`)).toBe(false)

    other.exec("rollback")
    await ready(home, serve(home))
  }
)
