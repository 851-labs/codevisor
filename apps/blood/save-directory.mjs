import { lstatSync } from "node:fs"
import { join, parse, sep } from "node:path"

const othersMayWrite = 0o022n
const sticky = 0o1000n
export const directoryPolicy = { verifyAncestors, verifyFolder }

function verifyAncestors(folder) {
  let parent = parse(folder).root
  const parts = folder.slice(parent.length).split(sep)
  for (const part of parts) {
    const entry = lstatSync(parent, { bigint: true })
    if (!trustedAncestor(entry)) throw new Error("Untrusted save path")
    parent = join(parent, part)
  }
}

function trustedAncestor(entry) {
  if (!entry.isDirectory()) return false
  if (process.platform === "win32") return true
  const trustedOwner = entry.uid === 0n || entry.uid === BigInt(process.geteuid())
  if (!trustedOwner) return false
  return (entry.mode & othersMayWrite) === 0n || (entry.mode & sticky) !== 0n
}

function verifyFolder(info) {
  if (process.platform === "win32") return
  const trusted = info.uid === BigInt(process.geteuid()) && (info.mode & othersMayWrite) === 0n
  if (!trusted) throw new Error("Untrusted save directory")
}
