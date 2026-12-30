import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const headers = join(dirname(process.execPath), "../include/node")
const canLoadBridge =
  process.platform === "darwin" &&
  process.arch === "arm64" &&
  existsSync(join(headers, "node_api.h"))

export const canRecycle = canLoadBridge
export const canImportFolders = process.platform === "linux" || canLoadBridge

let bridge

export async function recycle(items) {
  if (!canRecycle) return false
  const addon = await loadBridge()
  return addon.recycle(Buffer.from(JSON.stringify(items)))
}

export async function listImportFolder(fd) {
  if (!canLoadBridge) throw new Error("Native folder listing unavailable")
  const addon = await loadBridge()
  return addon.listImportFolder(fd)
}

async function loadBridge() {
  if (bridge) return bridge
  const { compileAddon } = await import("./mac/build-reader.mjs")
  bridge ??= buildBridge(compileAddon)
  return bridge
}

function buildBridge(compileAddon) {
  const scratch = mkdtempSync(join(tmpdir(), "blood-recycle-"))
  try {
    const addon = join(scratch, "BloodImaging.node")
    compileAddon(addon, headers)
    return createRequire(import.meta.url)(addon)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}
