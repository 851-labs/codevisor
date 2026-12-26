import { HttpFailure } from "@codevisor/machine-routes"
import { gitCurrentBranch, runGit } from "@codevisor/worktrees"

import { checkAgentWorktrees } from "./agent-checkout.js"
import type { UploadClientOptions } from "./chat-upload-client.js"
import type { ManagedProject } from "./standalone-config.js"

const CHECK_INTERVAL_MS = 10_000
const FINAL_DELAY_MS = 500
const MAX_RETRY_MS = 60_000
const MAX_IDLE_RETRIES = 3
const REQUEST_TIMEOUT_MS = 120_000

type SyncState =
  | { kind: "idle" }
  | { kind: "scheduled"; timer: ReturnType<typeof setTimeout> }
  | { kind: "saving"; checkAgain: boolean }
  | { kind: "closed" }

interface BranchSyncOptions {
  readonly currentBranch: () => Promise<string | undefined>
  readonly save: (branch: string) => Promise<void>
  readonly log: (message: string) => void
}

export const branchSync = ({ currentBranch, save, log }: BranchSyncOptions) => {
  let state: SyncState = { kind: "idle" }
  let active = false
  let saved: string | undefined
  let failures = 0

  const schedule = (delay: number) => {
    if (state.kind === "closed" || state.kind === "saving") return
    if (state.kind === "scheduled") clearTimeout(state.timer)
    state = { kind: "scheduled", timer: setTimeout(() => void check(), delay) }
  }

  const check = async () => {
    state = { kind: "saving", checkAgain: false }
    try {
      const current = await currentBranch()
      if (current && current !== saved && !closed()) {
        await save(current)
        saved = current
      }
      failures = 0
    } catch (cause) {
      failures++
      log(
        `Could not sync the workspace branch: ${cause instanceof Error ? cause.message : String(cause)}`
      )
    }
    reschedule()
  }

  const closed = () => state.kind === "closed"

  const reschedule = () => {
    if (state.kind !== "saving") return
    const { checkAgain } = state
    state = { kind: "idle" }
    if (checkAgain) schedule(FINAL_DELAY_MS)
    else if (failures > 0 && (active || failures <= MAX_IDLE_RETRIES))
      schedule(Math.min(MAX_RETRY_MS, CHECK_INTERVAL_MS * 2 ** (failures - 1)))
    else if (active) schedule(CHECK_INTERVAL_MS)
  }

  return {
    activity: (running: boolean) => {
      active = running
      if (active) {
        if (state.kind === "idle") schedule(CHECK_INTERVAL_MS)
        return
      }
      if (state.kind === "saving") state.checkAgain = true
      else schedule(FINAL_DELAY_MS)
    },
    close: () => {
      if (state.kind === "scheduled") clearTimeout(state.timer)
      state = { kind: "closed" }
    }
  }
}

export const pushedBranch = async (folder: string) => {
  const branch = await gitCurrentBranch(folder, process.env)
  if (!branch) return undefined
  const upstream = await runGit(
    "workspace-upstream",
    ["for-each-ref", "--format=%(upstream)", "--count=1", "refs/heads/" + branch],
    folder
  )
  const origin = "refs/remotes/origin/"
  const ref = upstream.startsWith(origin) ? upstream : origin + branch
  const present = await runGit(
    "workspace-branch",
    ["for-each-ref", "--format=%(refname)", "--count=1", ref],
    folder
  )
  if (present === ref) return ref.slice(origin.length)
  return undefined
}

export const archiveBranch = async (folder: string, hasOrigin: boolean) => {
  const git = (...args: string[]) => runGit("workspace-archive", args, folder)
  await checkAgentWorktrees(folder)
  const changed = await git("status", "--porcelain", "--untracked-files=normal")
  if (changed || (await git("stash", "list", "-1")))
    throw new HttpFailure(409, "Please commit and push your changes before archiving this sandbox.")
  if (!hasOrigin) {
    const commits = await git("rev-list", "--all", "--count")
    if (commits === "1" && !(await git("ls-tree", "--name-only", "HEAD"))) return undefined
  } else if (!(await git("rev-list", "-1", "HEAD", "--branches", "--not", "--remotes=origin"))) {
    return pushedBranch(folder)
  }
  throw new HttpFailure(409, "Please push your local commits before archiving this sandbox.")
}

type BranchCloud = Pick<UploadClientOptions, "api" | "apiKey" | "fetch">

export const rememberBranch = async (
  project: ManagedProject,
  cloud: BranchCloud,
  branch: string
) => {
  const path = "/api/machine/sandboxes/" + encodeURIComponent(project.sandboxId) + "/branch"
  const response = await (cloud.fetch ?? fetch)(cloud.api() + path, {
    method: "PUT",
    headers: { "x-api-key": cloud.apiKey, "content-type": "application/json" },
    body: JSON.stringify({ branch }),
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  })
  if (!response.ok)
    throw new HttpFailure(
      response.status,
      "Cloud refused the branch update (" + String(response.status) + ")"
    )
}

export const syncProjectBranch = (
  project: ManagedProject,
  cloud: BranchCloud,
  log: (line: string) => void
) =>
  branchSync({
    currentBranch: () => pushedBranch(project.folderPath),
    save: (branch) => rememberBranch(project, cloud, branch),
    log
  })
