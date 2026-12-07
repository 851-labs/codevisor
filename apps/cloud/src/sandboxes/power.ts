import type { Sandbox } from "@codevisor/api"
import { sandboxLifecycle, startServerScript } from "@codevisor/sandboxes/core"

import { messageOf, SandboxFailure } from "./errors.js"
import {
  connectFor,
  isoNow,
  recordWriter,
  SANDBOX_OWNER_TAG,
  type ManagerDeps
} from "./manager-deps.js"

const ONLINE_TIMEOUT_MS = 3 * 60 * 1000
const ONLINE_POLL_MS = 2000

export const stopSandbox = async (deps: ManagerDeps, sandbox: Sandbox): Promise<Sandbox> => {
  const providerMachineId = runningId(sandbox)
  const { provider } = await connectFor(deps, sandbox)
  const stopped = await sandboxLifecycle(provider).stop(providerMachineId)
  const { expiresAt: _expired, ...rest } = sandbox
  const paused: Sandbox = {
    ...rest,
    providerMachineId: stopped.providerMachineId,
    power: "paused",
    ...(stopped.snapshot === undefined ? {} : { pausedSnapshot: stopped.snapshot })
  }
  await deps.records.put(paused)
  await deps.log(sandbox.id, [`Paused ${sandbox.name}`])
  return paused
}

export const startSandbox = async (deps: ManagerDeps, sandbox: Sandbox): Promise<Sandbox> => {
  if (sandbox.power === undefined) return sandbox
  const providerMachineId = runningId(sandbox)
  const record = recordWriter(deps, sandbox)
  await record.update({ power: "waking" })
  try {
    const { provider, options } = await connectFor(deps, sandbox)
    const awake = await sandboxLifecycle(provider).start(
      {
        providerMachineId,
        ...(sandbox.pausedSnapshot === undefined ? {} : { snapshot: sandbox.pausedSnapshot })
      },
      { name: sandbox.name, tags: { owner: SANDBOX_OWNER_TAG, machine: sandbox.id } },
      options
    )
    const started = await provider.exec(awake.providerMachineId, {
      script: startServerScript(deps.bootstrap.serverEnvironment)
    })
    if (started.exitCode !== 0) throw new Error(`Codevisor didn't start: ${started.stderr.trim()}`)
    await waitUntilOnline(deps, sandbox)
    const { power: _power, pausedSnapshot: _snapshot, expiresAt: _expired, ...rest } = sandbox
    await deps.log(sandbox.id, [`Woke ${sandbox.name}`])
    return await record.replace({
      ...rest,
      providerMachineId: awake.providerMachineId,
      lastActiveAt: isoNow(deps),
      ...(awake.expiresAt === undefined ? {} : { expiresAt: awake.expiresAt })
    })
  } catch (cause) {
    await deps.log(sandbox.id, [`Waking ${sandbox.name} failed: ${messageOf(cause)}`])
    await record.replace({ ...sandbox, power: "paused" })
    throw new SandboxFailure(502, `${sandbox.name} didn't wake: ${messageOf(cause)}`)
  }
}

const waitUntilOnline = async (deps: ManagerDeps, sandbox: Sandbox): Promise<void> => {
  const { clock } = deps.services.runtime
  const deadline = clock.now() + ONLINE_TIMEOUT_MS
  while (clock.now() < deadline) {
    const presences = await deps.account.presences()
    if (presences.some((presence) => presence.deviceId === sandbox.deviceId && presence.online))
      return
    await clock.sleep(ONLINE_POLL_MS)
  }
  throw new Error("it started but didn't come back online on your account")
}

const runningId = (sandbox: Sandbox): string => {
  if (sandbox.providerMachineId === undefined || sandbox.state !== "ready") {
    throw new SandboxFailure(409, `${sandbox.name} isn't set up yet`)
  }
  return sandbox.providerMachineId
}
