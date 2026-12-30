import { imaging } from "./imaging.mjs"

export const canRecycle = true

export function recycle(items) {
  return imaging.recycle(Buffer.from(JSON.stringify(items)))
}
