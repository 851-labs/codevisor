import type { Sandbox } from "@codevisor/api"

import { messageOf, SandboxFailure } from "./errors.js"
import { connectFor, type ManagerDeps } from "./manager-deps.js"
import { startSandbox } from "./power.js"
import { field, sandboxReach } from "./sandbox-reach.js"

export const SANDBOX_ARCHIVE_PATH = "/v1/sandbox-archive"

export interface ArchiveRecipient {
  readonly deviceId: string
  readonly publicKey: string
}

interface SavedSandbox {
  readonly sandbox: Sandbox
  readonly answer: unknown
}

export const destroySandbox = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if (sandbox.state === "archived") {
    await forgetArchived(deps, sandbox)
    return
  }
  if (sandbox.deviceId === undefined || sandbox.state === "failed") {
    await discardUnplaced(deps, sandbox)
    return
  }
  await deps.records.put({ ...sandbox, state: "destroying" })
  const saved = await failingWith(
    deps,
    sandbox,
    "couldn't save its chats and work, so nothing was destroyed",
    () => saveFirst(deps, sandbox)
  )
  const archived = await failingWith(
    deps,
    saved.sandbox,
    "its chats and work are saved, but destroying it failed",
    () => destroySaved(deps, saved)
  )
  await deps.records.put(archived)
}

const failingWith = async <A>(
  deps: ManagerDeps,
  sandbox: Sandbox,
  what: string,
  work: () => Promise<A>
): Promise<A> => {
  try {
    return await work()
  } catch (cause) {
    const reason = `${sandbox.name}: ${what}: ${messageOf(cause)}`
    await deps.log(sandbox.id, [reason])
    await deps.records.put({ ...sandbox, error: reason })
    throw new SandboxFailure(409, reason)
  }
}

const saveFirst = async (deps: ManagerDeps, sandbox: Sandbox): Promise<SavedSandbox> => {
  let running = sandbox
  if (sandbox.power !== undefined) {
    running = await startSandbox(deps, sandbox)
    await deps.records.put({ ...running, state: "destroying" })
  }
  const providerMachineId = running.providerMachineId
  if (providerMachineId === undefined) throw new Error("the provider no longer has it")
  const recipients = await recipientsFor(deps, running)
  if (recipients.length === 0) {
    throw new Error("none of your machines can receive them; add a machine to your account first")
  }
  const { provider } = await connectFor(deps, running)
  await deps.services.store.removeArchive(deps.userId, running.id)
  const answer = await sandboxReach(provider, providerMachineId).request(
    "POST",
    SANDBOX_ARCHIVE_PATH,
    {
      sandboxId: running.id,
      name: running.name,
      provider: running.provider,
      ...(running.workspaceId === undefined ? {} : { workspaceId: running.workspaceId }),
      ...(running.remoteProjectId === undefined
        ? {}
        : { remoteProjectId: running.remoteProjectId }),
      recipients
    }
  )
  const stored = await deps.services.store.archive(deps.userId, running.id)
  if (stored === undefined) throw new Error("the sandbox's package never reached Codevisor Cloud")
  await deps.log(running.id, [
    `Saved chats and work, sealed to your machines (${stored.bytes} bytes)`
  ])
  return { sandbox: running, answer }
}

const destroySaved = async (deps: ManagerDeps, saved: SavedSandbox): Promise<Sandbox> => {
  const running = saved.sandbox
  const providerMachineId = running.providerMachineId
  if (providerMachineId === undefined) throw new Error("the provider no longer has it")
  const { provider } = await connectFor(deps, running)
  await provider.destroy(providerMachineId)
  if (running.deviceId !== undefined) await deps.account.remove(running.deviceId)
  await deps.log(running.id, [`Destroyed ${running.name}`])
  const {
    providerMachineId: _gone,
    deviceId: _device,
    machineId: _machine,
    power: _power,
    pausedSnapshot: _snapshot,
    expiresAt: _expires,
    error: _error,
    ...rest
  } = running
  const hasSavedChats = field(saved.answer, "chats") !== 0
  const hasSavedWork = field(saved.answer, "work") === true
  if (running.workspaceId === undefined || (!hasSavedChats && !hasSavedWork)) {
    await deps.services.store.removeArchive(deps.userId, running.id)
  }
  return { ...rest, state: "archived", hasSavedChats, hasSavedWork }
}

const recipientsFor = async (
  deps: ManagerDeps,
  sandbox: Sandbox
): Promise<ReadonlyArray<ArchiveRecipient>> =>
  (await deps.account.presences())
    .filter(
      (presence) => presence.ephemeral === undefined && presence.deviceId !== sandbox.deviceId
    )
    .map((presence) => ({ deviceId: presence.deviceId, publicKey: presence.publicKey }))

const forgetArchived = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if ((await deps.services.store.archive(deps.userId, sandbox.id)) !== undefined) {
    throw new SandboxFailure(
      409,
      `${sandbox.name}'s chats and work haven't reached one of your machines yet, so it's kept until they do`
    )
  }
  await deps.records.remove(sandbox.id)
}

const discardUnplaced = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  if (sandbox.providerMachineId !== undefined) {
    const { provider } = await connectFor(deps, sandbox)
    await provider.destroy(sandbox.providerMachineId)
  }
  if (sandbox.deviceId !== undefined) await deps.account.remove(sandbox.deviceId)
  await deps.records.remove(sandbox.id)
}
