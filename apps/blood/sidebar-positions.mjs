import { isUuid } from "../../packages/db/src/ids.ts"

const frontier = 0xffffffffffff

export function isWorkspacePosition(position) {
  return (
    typeof position === "string" &&
    position.length <= 1024 &&
    /^[0-9a-f]{12,}[1-9a-f]$/.test(position)
  )
}

function digits(id) {
  if (isUuid(id)) return "8" + id.toLowerCase().replaceAll("-", "") + "8"
  return "9" + Buffer.from(id).toString("hex") + "8"
}

export function initialWorkspacePosition(time, id) {
  const epoch = Math.max(0, Math.min(Math.trunc(time), frontier - 1))
  return (frontier - epoch).toString(16).padStart(12, "0") + digits(id)
}

export function workspacePositionBetween(lower, upper, id) {
  if (lower !== undefined && !isWorkspacePosition(lower)) return undefined
  if (upper !== undefined && !isWorkspacePosition(upper)) return undefined
  if (lower && upper && lower >= upper) return undefined
  const start = lower ?? upper?.slice(0, 12) ?? "ffffffffffff"
  let prefix = ""
  for (let index = 0; index < 980; index++) {
    const low = Number.parseInt(start[index] ?? "0", 16)
    const high = upper?.[index] ? Number.parseInt(upper[index], 16) : 16
    if (high - low > 1) {
      const middle = Math.floor((low + high) / 2).toString(16)
      return prefix + middle + digits(id)
    }
    prefix += low.toString(16)
    if (low < high) upper = undefined
  }
  return undefined
}
