import { mkdirSync } from "node:fs"
import { dirname, join } from "node:path"

import { git, tempDir } from "@codevisor/server/src/routes/project-setup-test-support.js"
import { expect } from "vitest"

import type { Machine } from "./stand-in-fleet.js"

export const publishedRepo = async (): Promise<string> => {
  const seed = join(tempDir("codevisor-fork-seed-"), "widget")
  mkdirSync(seed)
  await git(["init", "-b", "main"], seed)
  await git(["commit", "--allow-empty", "-m", "init"], seed)
  const bare = join(tempDir("codevisor-fork-origin-"), "widget.git")
  await git(["clone", "--bare", seed, bare], seed)
  return `file://${bare}`
}

export const checkedOutProject = async (machine: Machine, repoUrl: string): Promise<void> => {
  const folder = join(tempDir("codevisor-fork-home-"), "widget")
  await git(["clone", repoUrl, folder], dirname(folder))
  const response = await machine.post("/v1/projects", {
    folderPath: folder,
    id: "widget",
    name: "widget"
  })
  expect(response.status).toBe(201)
}
