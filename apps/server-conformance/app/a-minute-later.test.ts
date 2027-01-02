import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { expect, it } from "vitest"

import { shaped } from "./reading.js"
import { homeWithStandIns } from "./stand-in-server.js"

const KEPT_MS = 60_000

const countingPullRequests = (home: string) => {
  const calls = join(home, "calls")
  const pullRequest = { number: 8, title: "t", state: "OPEN", isDraft: false, url: "u" }
  writeFileSync(
    join(home, ".local/bin/gh"),
    `#!/bin/sh\necho call >> '${calls}'\necho '${JSON.stringify(pullRequest)}'\n`,
    { mode: 0o755 }
  )
  return () => readFileSync(calls, "utf8").trim().split("\n").length
}

it.skipIf(process.platform === "win32")(
  "asks for a pull request again, and finds the remote a folder got later",
  async () => {
    const home = homeWithStandIns([])
    const asked = countingPullRequests(home)
    const folder = join(home, "recipes")
    mkdirSync(folder)
    const { server } = await start()
    const pullRequest = () =>
      jsonRequest(server, `/v1/fs/git/pull-request?path=${encodeURIComponent(folder)}`)
    const repository = async () => {
      const { body } = await jsonRequest(server, "/v1/projects")
      return shaped<ReadonlyArray<{ readonly repoKey?: string }>>(body)[0]?.repoKey
    }
    await jsonRequest(server, "/v1/projects", {
      method: "POST",
      body: JSON.stringify({ id: "recipes", folderPath: folder })
    })
    expect(await repository()).toBeUndefined()
    execFileSync("git", ["init", "--quiet", "-b", "feature/stale"], { cwd: folder })
    execFileSync("git", ["remote", "add", "origin", "https://github.com/acme/recipes.git"], {
      cwd: folder
    })

    await pullRequest()
    await pullRequest()
    expect(asked()).toBe(1)
    await sleep(KEPT_MS + 1_000)

    expect(await repository()).toBe("github.com/acme/recipes")
    await pullRequest()
    expect(asked()).toBe(2)
  },
  KEPT_MS + 30_000
)
