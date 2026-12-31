import { hash } from "node:crypto"
import { posix } from "node:path"

import { validId } from "./records.mjs"

const host = Symbol("host")

export function remoteCheckouts(info, target, sandbox) {
  if (
    !validId(info.machineId) ||
    info.id !== target.serverId ||
    info.cloudDeviceId !== target.deviceId
  )
    throw new Error("Remote checkout owner changed")
  const key = Object.freeze({
    id: info.id,
    machine: info.machineId,
    device: target.deviceId,
    account: target.pin,
    fingerprint: target.fingerprint,
    ...(sandbox && { sandbox })
  })
  function bind(row) {
    if (row.serverId !== undefined && row.serverId !== info.id) throw new Error("Foreign checkout")
    row[host] = key
    return row
  }
  return { bind, info: bind({ ...info }) }
}

export function assignedSandbox(info) {
  return info?.[host]?.sandbox
}

export function relayProfile(info) {
  const bound = info?.[host]
  if (!bound || bound.id !== info.id || bound.machine !== info.machineId) return undefined
  return hash("sha256", JSON.stringify(bound))
}

export function remoteCheckout(path, owner) {
  const source = owner?.[host]
  if (!source) return undefined
  if (
    typeof path !== "string" ||
    path === "/" ||
    !path.startsWith("/") ||
    !path.isWellFormed() ||
    path !== posix.resolve(path) ||
    /[\p{Cc}]/u.test(path)
  )
    throw new Error("Unverified remote checkout")
  return Object.freeze({ [host]: source, path })
}
