import { canLoadBridge, loadBridge } from "./dev-imaging.mjs"

export const canRecycle = canLoadBridge
export const canImportFolders = process.platform === "linux" || canLoadBridge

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
