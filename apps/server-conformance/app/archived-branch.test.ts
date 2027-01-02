import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { expect, test, vi } from "vitest"

import { putCodexIn } from "../compare/stand-in-codex.mjs"
import { shaped } from "./reading.js"
import { freePort, homeWithTmp, patience, ready, serve } from "./served.js"

const WORKSPACE = "00000000-0000-4000-8000-00000000000b"

interface Workspace {
  readonly id: string
  readonly isArchived: boolean
  readonly git?: { readonly branch: string | null }
}

const gitThatWaits = (home: string) => `#!/bin/sh
case " $* " in
  *" symbolic-ref "*)
    if [ -e "${home}/hold" ]; then
      touch "${home}/asked"
      while [ -e "${home}/hold" ]; do sleep 0.1; done
      /usr/bin/git "$@"
      status=$?
      touch "${home}/answered"
      exit $status
    fi;;
esac
exec /usr/bin/git "$@"
`

const open = async () => {
  const home = homeWithTmp()
  putCodexIn(home)
  writeFileSync(join(home, "bin/git"), gitThatWaits(home), { mode: 0o755 })
  const project = join(home, "project")
  mkdirSync(project)
  const git = (...words: ReadonlyArray<string>) =>
    execFileSync(
      "/usr/bin/git",
      ["-c", "user.name=T", "-c", "user.email=t@example.invalid", ...words],
      {
        cwd: project,
        env: { HOME: home, PATH: "/usr/bin:/bin" }
      }
    )
  git("init", "-q", "-b", "main")
  git("commit", "-q", "--allow-empty", "-m", "Start")
  const served = serve(home, ["--preferred-port", String(await freePort())], {
    PATH: `${join(home, "bin")}:/usr/bin:/bin`,
    SHELL: join(home, "bin/shell")
  })
  const url = await ready(home, served)
  const ask = async (method: string, path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`${url}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return response.json()
  }
  const workspace = async () =>
    shaped<ReadonlyArray<Workspace>>(await ask("GET", "/v1/workspaces?includeArchived=true")).find(
      ({ id }) => id === WORKSPACE
    )
  return { ask, home, project, workspace }
}

test.skipIf(process.platform === "win32")(
  "an archived workspace keeps its branch, also when git was looking at it meanwhile",
  async () => {
    const { ask, home, project, workspace } = await open()
    await ask("POST", "/v1/projects", { id: "project", folderPath: project })
    const { path } = shaped<{ readonly path: string }>(
      await ask("POST", "/v1/projects/project/worktrees", { name: "kept" })
    )
    await ask("PUT", `/v1/workspaces/${WORKSPACE}`, {
      projectId: "project",
      name: "Kept",
      hasCustomName: false,
      rootDirectory: path
    })
    const known = { branch: "codevisor/kept" }
    await vi.waitFor(async () => expect(await workspace()).toMatchObject({ git: known }), patience)

    writeFileSync(join(home, "hold"), "")
    await ask("PATCH", `/v1/workspaces/${WORKSPACE}`, { name: "Looked at" })
    await vi.waitFor(() => expect(existsSync(join(home, "asked"))).toBe(true), patience)
    await ask("POST", `/v1/workspaces/${WORKSPACE}/archive`, {})
    await vi.waitFor(() => expect(existsSync(path)).toBe(false), patience)
    rmSync(join(home, "hold"))
    await vi.waitFor(() => expect(existsSync(join(home, "answered"))).toBe(true), patience)
    await sleep(500)

    expect(await workspace()).toMatchObject({ isArchived: true, git: known })
  },
  60_000
)
