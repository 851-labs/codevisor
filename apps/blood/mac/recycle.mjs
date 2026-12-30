import { imaging } from "./imaging.mjs"

export const canRecycle = true
export const canImportFolders = typeof imaging.listImportFolder === "function"

export function recycle(items) {
  return imaging.recycle(Buffer.from(JSON.stringify(items)))
}

export function listImportFolder(fd) {
  return imaging.listImportFolder(fd)
}
