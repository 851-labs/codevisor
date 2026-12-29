import { startRunnerRequest, type SandboxProvider } from "@codevisor/sandboxes/core"

import type { ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

export const canRecover = (sandbox: StoredSandbox, deviceId: string) =>
  sandbox.runner !== undefined &&
  sandbox.workspaceId !== undefined &&
  sandbox.deviceId === deviceId &&
  sandbox.state === "ready" &&
  !sandbox.power &&
  !sandbox.setupOwner &&
  !sandbox.destroyWaitsForDevice &&
  !sandbox.cancelled

export const ensureRunner = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  provider: SandboxProvider
) => {
  const { deviceId, providerMachineId } = sandbox
  if (!deviceId || !providerMachineId || !canRecover(sandbox, deviceId)) return
  const machines = await deps.account.presences("connected")
  if (machines.some((machine) => machine.deviceId === deviceId && machine.online)) return
  await repairRunner(deps, sandbox, provider)
}

export const repairRunner = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  provider: SandboxProvider
) => {
  const { deviceId, providerMachineId: machineId } = sandbox
  if (!machineId || !deviceId) return
  const current = await deps.records.existing(sandbox.id)
  if (current.providerMachineId !== machineId || !canRecover(current, deviceId)) return
  const result = await provider.exec(
    machineId,
    startRunnerRequest(deps.bootstrap.serverEnvironment)
  )
  if (result.exitCode !== 0) throw new Error("Could not start the sandbox runner supervisor")
  if (result.stdout.trim() === "stopped") {
    await deps.log(sandbox.id, ["Restarting the stopped runner on its existing machine"])
  }
}
