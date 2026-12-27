import { copyRequest, prepareCopy } from "./save-copy.mjs"
import { checkedRaster } from "./staging.mjs"
import { fileType } from "./upload-rules.mjs"

const route = "@save-picture"
const requestLimit = 64 * 1024
const fields = ["key", "delivered", "path"]
const pictureKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/
const supported = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export async function savePicture(line, files, readChat) {
  const failure = { route, ok: false, key: "" }
  try {
    const request = parseRequest(line)
    if (!request) return failure
    failure.key = request.key

    const expectedMimeType = fileType(request.path)
    if (!supported.has(expectedMimeType)) return failure

    const publish = prepareCopy(request.path)
    if (!publish) return failure

    const bytes = await readOriginal(request, files, readChat)
    const { original, mimeType } = checkedRaster(bytes)
    if (mimeType !== expectedMimeType) return failure

    await publish(original)
    return { route, ok: true, key: request.key }
  } catch {
    return failure
  }
}

function parseRequest(line) {
  const request = copyRequest(line, route, fields, requestLimit)
  if (!request) return undefined
  if (!pictureKey.test(request.key)) return undefined
  if (typeof request.delivered !== "boolean") return undefined
  return request
}

function readOriginal({ delivered, key }, files, readChat) {
  if (delivered) return readChat(key)
  return files.original(key)
}
