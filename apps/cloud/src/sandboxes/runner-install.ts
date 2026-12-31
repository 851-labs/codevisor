import { updateRunnerRequest } from "@codevisor/sandboxes/core"

import { connectFor, type ManagerDeps } from "./manager-deps.js"
import type { StoredSandbox } from "./records.js"

type Outcome = { state: "failed" | "draining"; message: string } | { state: "installed" }

const failure = (message: string): Outcome => ({ state: "failed", message })

const resultOf = (exitCode: number, stderr: string): Outcome => {
  if (exitCode === 0) return { state: "installed" }
  if (exitCode === 75) return failure("This runner is busy. Try again when its chats finish.")
  if (exitCode === 76)
    return { state: "draining", message: "Waiting for the runner’s existing update…" }
  if (exitCode === 77) return failure("The downloaded runner doesn’t support in-place updates.")
  if (exitCode === 124)
    return failure("The runner installer timed out. Check the sandbox and try again.")
  if (/no space left|ENOSPC/i.test(stderr))
    return failure("Free disk space on the sandbox and try again.")
  if (/curl:|download/i.test(stderr))
    return failure("The sandbox couldn’t download the runner release.")
  if (/failed to connect|timed out during/.test(stderr))
    return failure("The new runner couldn’t connect to Codevisor Cloud.")
  if (/permission denied/i.test(stderr))
    return failure("The sandbox denied permission to install the runner.")
  if (exitCode === 78) return failure("Couldn’t download, verify or unpack the runner release.")
  return failure(`The runner installer stopped with exit code ${exitCode}. Check the sandbox logs.`)
}

export const installRunner = async (
  deps: ManagerDeps,
  sandbox: StoredSandbox,
  machineId: string,
  deviceId: string,
  release: Parameters<typeof updateRunnerRequest>[0]
): Promise<Outcome> => {
  try {
    const { provider } = await connectFor(deps, sandbox)
    const online = (await deps.account.presences("connected")).some(
      (item) => item.deviceId === deviceId && item.online
    )
    if (!online || (await provider.status(machineId)).state !== "running")
      return failure("The runner is offline. Reconnect the sandbox and try again.")
    const { live } = await deps.services.store.runnerActivity(deps.userId, deviceId)
    const request = updateRunnerRequest(release, deviceId, !live, deps.bootstrap.serverEnvironment)
    try {
      const result = await provider.exec(machineId, request)
      return resultOf(result.exitCode, result.stderr)
    } catch {
      return {
        state: "draining",
        message: "Lost contact with the installer. Checking the runner version…"
      }
    }
  } catch {
    return failure("Couldn’t check the sandbox before installing. Check the provider connection.")
  }
}
