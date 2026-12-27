import type { Sandbox } from "@codevisor/api"
import type { ProviderMachineState } from "@codevisor/sandboxes"

import { teardownMachine } from "./sandbox-account.js"
import { remoteAgent } from "./sandbox-agent-watch.js"
import { leavePlaceholder, type RetiredWorkspace } from "./sandbox-placeholder.js"
import {
  powerPlanFor,
  settleStopped,
  startSandboxServer,
  tendRunning,
  wakeMachine,
  type PowerPlan,
  type SandboxPowerState
} from "./sandbox-power.js"
import { connectionOf } from "./sandbox-profile-record.js"
import { keepChats } from "./sandbox-saved-chats.js"
import { keepBranch } from "./sandbox-saved-work.js"
import { isoNow, remoteWorkspace } from "./sandbox-workspace.js"
import type { SandboxDeps } from "./sandboxes.js"

export const SANDBOX_RESTORE_LABEL = "codevisor-sandbox-restore"

export type PlacedMachine = Sandbox & {
  readonly providerMachineId: string
  readonly machineId: string
}

interface Ending {
  readonly reason: string
  readonly archived?: RetiredWorkspace
}

const unopenedWorkspaceGraceMs = 60 * 60 * 1000

export const isPlaced = (machine: Sandbox): machine is PlacedMachine =>
  machine.state === "ready" &&
  machine.providerMachineId !== undefined &&
  machine.machineId !== undefined

export const watchOne = async (
  deps: SandboxDeps,
  machine: PlacedMachine,
  power: SandboxPowerState
): Promise<void> => {
  const provider = await deps.connections.connect(connectionOf(machine))
  const plan = await powerPlanFor(deps, provider, machine)
  if (plan !== undefined && machine.power !== undefined) {
    await watchAsleep(deps, plan, machine, power)
    return
  }
  const { state } = await provider.status(machine.providerMachineId)
  if (state === "stopped" && plan !== undefined) {
    await settleStopped(deps, plan, machine, power)
    return
  }
  if (state === "stopped" && provider.resume !== undefined) {
    deps.log(`Resuming sandbox ${machine.name} (${machine.id})`)
    await provider.resume(machine.providerMachineId)
    power.pendingStarts.add(machine.id)
  }
  if (state === "gone") power.pendingStarts.delete(machine.id)
  if (power.pendingStarts.has(machine.id)) {
    try {
      await startSandboxServer(deps, provider, machine.providerMachineId, machine.platform)
      power.pendingStarts.delete(machine.id)
    } catch (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause)
      deps.log(`Starting Codevisor on ${machine.name} failed: ${reason}`)
    }
    return
  }
  const ending = await endingOf(deps, machine, state)
  if (ending === undefined && plan !== undefined) await tendLatest(deps, plan, machine, power)
  if (ending === undefined) return

  deps.log(`Destroying sandbox ${machine.name} (${machine.id}): ${ending.reason}`)
  if (ending.archived === undefined) await teardownRecord(deps, machine)
  else await retireArchived(deps, machine, ending.archived)
}

export const teardownRecord = async (deps: SandboxDeps, machine: Sandbox): Promise<void> => {
  await deps.records.put({ ...machine, state: "destroying" })
  await teardownMachine(deps, await deps.connections.connect(connectionOf(machine)), machine)
  await deps.records.remove(machine.id)
}

const retireArchived = async (
  deps: SandboxDeps,
  machine: PlacedMachine,
  workspace: RetiredWorkspace
): Promise<void> => {
  const provider = await deps.connections.connect(connectionOf(machine))
  const kept = {
    ...(await keepBranch(deps, provider, machine, workspace.workspaceId)),
    ...(await keepChats(deps, machine, workspace.workspaceId))
  }
  if (kept.chatsLost) {
    await deps.records.put({ ...machine, backupError: kept.chatsLost })
    return
  }
  const { backupError: _previous, ...saved } = machine
  await deps.records.put({ ...saved, state: "destroying" })
  await teardownMachine(deps, provider, saved)
  await leavePlaceholder(deps, saved, { ...workspace, kept })
}

const tendLatest = async (
  deps: SandboxDeps,
  plan: PowerPlan,
  machine: PlacedMachine,
  power: SandboxPowerState
): Promise<void> => {
  const latest = (await deps.records.get(machine.id)) ?? machine
  if (isPlaced(latest)) await tendRunning(deps, plan, latest, power)
}

const watchAsleep = async (
  deps: SandboxDeps,
  plan: PowerPlan,
  machine: PlacedMachine,
  power: SandboxPowerState
): Promise<void> => {
  const wanted = power.wakeRequests.delete(machine.id)
  if (machine.power === "waking" || wanted) await wakeMachine(deps, plan, machine)
}

const endingOf = async (
  deps: SandboxDeps,
  machine: PlacedMachine,
  providerState: ProviderMachineState
): Promise<Ending | undefined> => {
  if (providerState === "gone" || providerState === "stopped") {
    return { reason: `its ${machine.provider} machine ended` }
  }
  if (machine.workspaceId === undefined && machine.agentId !== undefined) {
    return agentEnding(deps, machine, machine.agentId)
  }
  const workspace = await remoteWorkspace(deps, machine).catch(() => undefined)
  if (workspace?.state === "active") await noteWorkspaceOpened(deps, machine)
  if (workspace?.state === "archived") {
    return {
      reason: "its workspace was archived",
      archived: { workspaceId: workspace.id, name: workspace.name ?? machine.name }
    }
  }
  if (workspace?.state !== "missing") return undefined

  const reason = missingWorkspaceReason(deps, machine)
  return reason === undefined ? undefined : { reason }
}

const agentEnding = async (
  deps: SandboxDeps,
  machine: PlacedMachine,
  agentId: string
): Promise<Ending | undefined> => {
  const agent = await remoteAgent(deps, machine, agentId)
  if (agent.state === "archived") return { reason: "its agent was archived" }
  if (agent.state === "missing") return { reason: "its agent is gone" }
  if (agent.state === "active" && agent.workspaceId !== undefined) {
    await deps.records.put({ ...machine, workspaceId: agent.workspaceId })
  }
  return undefined
}

const noteWorkspaceOpened = async (deps: SandboxDeps, machine: PlacedMachine): Promise<void> => {
  if (machine.workspaceOpenedAt !== undefined) return

  await deps.records.put({ ...machine, workspaceOpenedAt: isoNow(deps) })
}

const missingWorkspaceReason = (deps: SandboxDeps, machine: PlacedMachine): string | undefined => {
  if (machine.workspaceOpenedAt !== undefined) return "its workspace is gone"
  if (deps.clock.now() - Date.parse(machine.createdAt) < unopenedWorkspaceGraceMs) return undefined
  return "nobody opened its workspace"
}
