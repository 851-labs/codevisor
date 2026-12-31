import { hash } from "node:crypto"

import { validId } from "./records.mjs"

export function browserProfile(info) {
  if (
    info?.kind !== "local" ||
    !validId(info.id) ||
    !validId(info.machineId) ||
    (info.cloudDeviceId != null && !validId(info.cloudDeviceId))
  )
    return undefined
  return hash(
    "sha256",
    JSON.stringify(["browser", info.id, info.machineId, info.cloudDeviceId ?? null])
  )
}
