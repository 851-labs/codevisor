import { basename, sep } from "node:path"

import { textFile } from "./documents.mjs"
import { copyRequest, prepareCopy } from "./save-copy.mjs"
import { directoryPolicy } from "./save-directory.mjs"

const route = "@save-source"
const fields = ["key", "path", "text"]
const documentKey = /^document:[0-9]+$/
const requestLimit = 1024 * 1024
const maxTextBytes = 128 * 1024
const maxTextLines = 2000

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
