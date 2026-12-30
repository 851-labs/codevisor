import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const headers = join(dirname(process.execPath), "../include/node")
export const canLoadBridge =
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  existsSync(join(headers, "node_api.h"))

let bridge

export async function loadBridge() {
  if (bridge) return bridge
  const { compileAddon } = await import("./mac/build-reader.mjs")
  bridge ??= buildBridge(compileAddon)
  return bridge
}

function buildBridge(compileAddon) {
  const scratch = mkdtempSync(join(tmpdir(), "blood-imaging-"))
  try {
    const addon = join(scratch, "BloodImaging.node")
    compileAddon(addon, headers)
    return createRequire(import.meta.url)(addon)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
