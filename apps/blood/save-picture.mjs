import { pictureKey } from "./picture-wire.mjs"
import { copyRequest, prepareCopy } from "./save-copy.mjs"
import { checkedRaster } from "./staging.mjs"
import { fileType } from "./upload-rules.mjs"

const workspaceRoute = "@save-workspace-picture"
const requestLimit = 64 * 1024
const supported = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"])

export async function savePicture(line, files, readChat, workspaceOriginal) {
  const workspace = typeof line === "string" && line.startsWith(workspaceRoute + ":")
  const route = workspace ? workspaceRoute : "@save-picture"
  const failure = { route, ok: false, key: "" }
  try {
    const fields = workspace ? ["key", "path"] : ["key", "delivered", "path"]
    const request = copyRequest(line, route, fields, requestLimit)
    if (!request || !pictureKey.test(request.key)) return failure
    if (!workspace && typeof request.delivered !== "boolean") return failure
    failure.key = request.key

    const expectedMimeType = fileType(request.path)
    if (!supported.has(expectedMimeType) || (workspace && expectedMimeType === "image/gif"))
      return failure

    const publish = prepareCopy(request.path)
    if (!publish) return failure

    const bytes = await (workspace
      ? workspaceOriginal(request.key)
      : readOriginal(request, files, readChat))
    const { original, mimeType } = checkedRaster(bytes)
    if (mimeType !== expectedMimeType) return failure

    await publish(original)
    return { route, ok: true, key: request.key }
  } catch {
    return failure
  }
}

function readOriginal({ delivered, key }, files, readChat) {
  if (delivered) return readChat(key)
  return files.original(key)
}
