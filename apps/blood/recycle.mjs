import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const headers = join(dirname(process.execPath), "../include/node")
export const canRecycle =
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  existsSync(join(headers, "node_api.h"))
let bridge

export async function recycle(items) {
  if (!canRecycle) return false
  if (!bridge) {
    const { compileAddon } = await import("./mac/build-reader.mjs")
    const scratch = mkdtempSync(join(tmpdir(), "blood-recycle-"))
    try {
      const addon = join(scratch, "BloodImaging.node")
      compileAddon(addon, headers)
      bridge = createRequire(import.meta.url)(addon)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  return bridge.recycle(Buffer.from(JSON.stringify(items)))
}
