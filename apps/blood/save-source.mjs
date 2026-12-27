import { lstatSync } from "node:fs"
import { basename, join, parse, sep } from "node:path"

import { textFile } from "./documents.mjs"
import { copyRequest, prepareCopy } from "./save-copy.mjs"

const route = "@save-source"
const fields = ["key", "path", "text"]
const documentKey = /^document:[0-9]+$/
const requestLimit = 1024 * 1024
const maxTextBytes = 128 * 1024
const maxTextLines = 2000
const othersMayWrite = 0o022n
const sticky = 0o1000n
const directoryPolicy = { verifyAncestors, verifyFolder }

export async function saveSource(line) {
  const failure = { route, ok: false }
  try {
    const request = copyRequest(line, route, fields, requestLimit)
    if (!request) return failure
    if (!documentKey.test(request.key)) return failure
    if (!visibleTextFile(request.path)) return failure

    const bytes = sourceBytes(request.text)
    if (!bytes) return failure

    const publish = prepareCopy(request.path, directoryPolicy)
    if (!publish) return failure
    await publish(bytes)
    return { route, ok: true, key: request.key }
  } catch {
    return failure
  }
}

function visibleTextFile(path) {
  return textFile(basename(path)) && !path.split(sep).some((part) => part.startsWith("."))
}

function sourceBytes(text) {
  const valid = typeof text === "string" && text.isWellFormed() && !text.includes("\0")
  if (!valid) return undefined

  const source = text.replace(/\r\n?/g, "\n")
  if (Buffer.byteLength(source) > maxTextBytes) return undefined
  if (source.split("\n", maxTextLines + 1).length > maxTextLines) return undefined
  return Buffer.from(source)
}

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
