import { validId } from "./records.mjs"

function requireCurrent(value) {
  if (!value) throw new Error("The machine identity changed.")
}

export function matchMachine(local, target, remote) {
  requireCurrent(remote?.id === target.serverId && remote.id !== local.id)
  requireCurrent(validId(remote.machineId) && remote.machineId !== local.machineId)
  requireCurrent(
    remote.cloudDeviceId === target.deviceId && remote.cloudDeviceId !== local.cloudDeviceId
  )
  requireCurrent(remote.kind === "local" || remote.kind === "remote")
  requireCurrent(typeof remote.platform === "string")
  return remote
}

export async function remoteMachine(
  { info, keys, cloud, connect, signal, verifyLocal },
  target,
  action
) {
  async function verify() {
    signal.throwIfAborted()
    await verifyLocal()
    await keys.connected(target)
    signal.throwIfAborted()
  }
  await verify()
  const peer = await connect({ target, cloud, signal })
  try {
    const remote = matchMachine(info, target, await peer.get("info"))
    await verify()
    if (!action) return remote
    const result = await action({ remote, get: peer.get })
    const latest = matchMachine(info, target, await peer.get("info"))
    requireCurrent(latest.machineId === remote.machineId && latest.kind === remote.kind)
    await verify()
    return result
  } finally {
    peer.close()
  }
}
