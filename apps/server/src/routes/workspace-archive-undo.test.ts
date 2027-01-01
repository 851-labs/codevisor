import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Worktree, decode } from "@codevisor/api"
import { expect, it, vi } from "vitest"

import { jsonRequest, start, tempDirs, waitFor } from "../test-support.js"

it("keeps a worktree with its unsaved work when its workspace is brought back right after archiving", async () => {
  const root = mkdtempSync(join(tmpdir(), "codevisor-archive-undo-"))
  tempDirs.push(root)
  vi.stubEnv("CODEVISOR_WORKTREES_ROOT", root)
  const { server } = await start()
  const folderPath = join(root, "repo")
  mkdirSync(folderPath)
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], {
      cwd: folderPath,
      stdio: "ignore"
    })
  git("init")
  git("commit", "--allow-empty", "-m", "init")
  const send = (method: string, path: string, body: object) =>
    jsonRequest(server, path, { method, body: JSON.stringify(body) })
  await send("POST", "/v1/projects", { folderPath, id: "repo" })
  const { path } = decode(Worktree)(
    (await send("POST", "/v1/projects/repo/worktrees", { name: "sushi" })).body
  )
  writeFileSync(join(path, "notes.txt"), "unsaved")
  const workspace = "/v1/workspaces/7e3a0000-0000-4000-8000-000000000002"
  await send("PUT", workspace, {
    projectId: "repo",
    name: "Work",
    hasCustomName: false,
    rootDirectory: path
  })

  const answers = await Promise.all([
    send("PATCH", workspace, { isArchived: true }),
    send("PATCH", workspace, { isArchived: false })
  ])
  expect(answers.map(({ status }) => status)).toEqual([200, 200])
  await send("PATCH", workspace, { isArchived: false })

  await waitFor(() => existsSync(join(path, "notes.txt")))
  await new Promise((resolve) => setTimeout(resolve, 500))
  expect(readFileSync(join(path, "notes.txt"), "utf8")).toBe("unsaved")
})
