import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { PushedProjectBranch, SavedProjectWork, type Sandbox } from "@codevisor/api"
import { sandboxRemote, type SandboxRemote, type SandboxProvider } from "@codevisor/sandboxes"
import { Schema } from "effect"

import { isRecord } from "../unknown-values.js"
import { forgetBroughtBackChats, keptChatsOf, type KeptChats } from "./sandbox-saved-chats.js"
import type { SandboxSetupProgress } from "./sandbox-setup-log.js"
import type { SandboxDeps } from "./sandboxes.js"

export interface SavedWorkStore {
  readonly put: (workspaceId: string, work: SavedProjectWork) => Promise<void>
  readonly get: (workspaceId: string) => Promise<SavedProjectWork | undefined>
  readonly remove: (workspaceId: string) => Promise<void>
}

export type KeptWork = Pick<Sandbox, "hasSavedWork" | "workLost"> & KeptChats

const decodeWork = Schema.decodeUnknownSync(SavedProjectWork)
const decodeBranch = Schema.decodeUnknownSync(PushedProjectBranch)

export const makeSavedWorkStore = (dataDir: string): SavedWorkStore => {
  const folder = join(dataDir, "sandbox-saved-work")
  const fileOf = (workspaceId: string): string => join(folder, `${workspaceId.toLowerCase()}.json`)
  return {
    put: async (workspaceId, work) => {
      await mkdir(folder, { recursive: true })
      await writeFile(fileOf(workspaceId), JSON.stringify(work), { mode: 0o600 })
    },
    get: async (workspaceId) => {
      const raw = await readFile(fileOf(workspaceId), "utf8").catch(() => undefined)
      return raw === undefined ? undefined : decodeWork(JSON.parse(raw))
    },
    remove: (workspaceId) => rm(fileOf(workspaceId), { force: true })
  }
}

type ArchivedMachine = Sandbox & { readonly providerMachineId: string }

export const keepBranch = async (
  deps: SandboxDeps,
  provider: SandboxProvider,
  machine: ArchivedMachine,
  workspaceId: string
): Promise<KeptWork> => {
  try {
    const remote = sandboxRemote(provider, machine)
    const path = projectPath(machine.remoteProjectId, "pushed-branch")
    const { branch } = decodeBranch(await remote.request("GET", path))
    if (branch === undefined) return {}
    await deps.savedWork.put(workspaceId, { branch })
    return { hasSavedWork: true }
  } catch (cause) {
    deps.log(
      `Sandbox ${machine.name} (${machine.id}): couldn't read which branch it was on: ${messageOf(cause)}`
    )
    return {}
  }
}

export const keptWorkOf = (machine: Sandbox): KeptWork => ({
  ...(machine.hasSavedWork === true ? { hasSavedWork: true } : {}),
  ...(machine.workLost === undefined ? {} : { workLost: machine.workLost }),
  ...keptChatsOf(machine)
})

export interface WorkDestination {
  readonly remote: SandboxRemote
  readonly setup: SandboxSetupProgress
  readonly remoteProjectId: string
}

export const bringBackWork = async (
  deps: SandboxDeps,
  machine: Sandbox,
  { remote, setup, remoteProjectId }: WorkDestination
): Promise<void> => {
  if (machine.restoresWorkspace !== true || machine.workspaceId === undefined) return
  if (machine.hasSavedWork !== true) {
    setup.log(startsFresh)
    if (machine.workLost !== undefined) setup.log(machine.workLost)
    return
  }
  const work = await deps.savedWork.get(machine.workspaceId)
  if (work === undefined) {
    throw new Error(
      `The work ${machine.name} had before it was archived isn't on this Mac. Restore it from the Mac that archived it.`
    )
  }
  const answer = await remote.request("PUT", projectPath(remoteProjectId, "saved-work"), work)
  setup.log(broughtBack(work, answer))
}

export const forgetBroughtBackWork = async (deps: SandboxDeps, machine: Sandbox): Promise<void> => {
  if (machine.restoresWorkspace !== true || machine.workspaceId === undefined) return

  await deps.savedWork.remove(machine.workspaceId)
  await forgetBroughtBackChats(deps, machine)
}

const startsFresh =
  "It starts on a new branch. Codevisor keeps a sandbox's chats, not its project files."

const broughtBack = (work: SavedProjectWork, answer: unknown): string => {
  if ("bundle" in work)
    return `Brought back ${work.branch ?? "its detached checkout"} with its unpushed work`
  if (isRecord(answer) && answer["restored"] === false)
    return `${work.branch} is no longer on the remote, so it starts on a new branch`
  return `Checked out ${work.branch}`
}

const projectPath = (
  remoteProjectId: string | undefined,
  resource: "pushed-branch" | "saved-work"
): string => {
  if (remoteProjectId === undefined) throw new Error("the sandbox didn't say where its project is")
  return `/v1/projects/${remoteProjectId}/${resource}`
}

const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause)
