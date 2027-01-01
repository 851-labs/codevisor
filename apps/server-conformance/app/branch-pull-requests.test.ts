import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { decode, Worktree } from "@codevisor/api"
import { jsonRequest, start } from "@codevisor/server/src/test-support.js"
import { expect, it } from "vitest"

import { homeWithStandIns, setForTest } from "./stand-in-server.js"
import { windowsStandIn } from "./windows-stand-ins.js"

const BEFORE = "2001-01-01T00:00:00Z"
const AFTER = "2099-01-01T00:00:00Z"

const answerWith = (home: string, createdAt: string) => {
  const path = join(home, ".local/bin/gh")
  const pullRequest = { number: 9, title: "t", state: "OPEN", isDraft: false, url: "u", createdAt }
  if (process.platform === "win32") {
    const script = new URL("stand-ins/pull-request.mjs", import.meta.url)
    windowsStandIn(join(home, ".local/bin"), "gh", script, {
      STAND_IN_PULL_REQUEST: JSON.stringify(pullRequest)
    })
    return
  }
  writeFileSync(path, `#!/bin/sh\necho '${JSON.stringify(pullRequest)}'\n`)
  chmodSync(path, 0o755)
}

const openRepository = (home: string) => {
  const folder = join(home, "recipes")
  mkdirSync(folder)
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: folder })
  git("init", "--quiet")
  git("commit", "--quiet", "--allow-empty", "-m", "init")
  return folder
}

const openWorkspaces = async () => {
  const home = homeWithStandIns([])
  setForTest("CODEVISOR_WORKTREES_ROOT", join(home, "worktrees"))
  const { server } = await start()
  const send = (method: string, path: string, body: object) =>
    jsonRequest(server, path, { method, body: JSON.stringify(body) })
  await send("POST", "/v1/projects", { id: "recipes", folderPath: openRepository(home) })

  const pullRequestOf = async (name: string) => {
    const { body } = await send("POST", "/v1/projects/recipes/worktrees", { name })
    const tree = decode(Worktree)(body)
    await send("PUT", `/v1/workspaces/${name}`, {
      projectId: "recipes",
      name,
      hasCustomName: false,
      rootDirectory: tree.path
    })
    const answer = await jsonRequest(server, `/v1/workspaces/${name}/git?pullRequest=true`)
    return { branch: tree.branch, answer }
  }
  return { home, pullRequestOf }
}

it("shows a branch only the pull requests opened since its worktree was made", async () => {
  const { home, pullRequestOf } = await openWorkspaces()

  answerWith(home, BEFORE)
  const reused = await pullRequestOf("sushi")
  answerWith(home, AFTER)
  const fresh = await pullRequestOf("ramen")

  expect(reused.answer).toEqual({
    status: 200,
    body: { branch: reused.branch, pullRequest: null }
  })
  expect(fresh.answer).toEqual({
    status: 200,
    body: {
      branch: fresh.branch,
      pullRequest: {
        number: 9,
        title: "t",
        state: "open",
        isDraft: false,
        url: "u",
        checks: "none"
      }
    }
  })
})

it("keeps a missing pull request null on repeated reads of an empty repository", async () => {
  const home = homeWithStandIns([])
  const folder = join(home, "empty")
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", folder])
  const { server } = await start()
  await jsonRequest(server, "/v1/projects", {
    method: "POST",
    body: JSON.stringify({ id: "scratch", folderPath: folder })
  })
  await jsonRequest(server, "/v1/workspaces/empty", {
    method: "PUT",
    body: JSON.stringify({
      projectId: "scratch",
      name: "Empty",
      hasCustomName: false,
      rootDirectory: folder
    })
  })

  const path = "/v1/workspaces/empty/git"
  const read = () => jsonRequest(server, path + "?pullRequest=true")
  const expected = { status: 200, body: { branch: "main", pullRequest: null } }
  expect(await read()).toEqual(expected)
  expect(await read()).toEqual(expected)
  expect(await jsonRequest(server, path)).toEqual({ status: 200, body: { branch: "main" } })
})
