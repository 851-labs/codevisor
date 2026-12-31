import { hash } from "node:crypto"
import { posix } from "node:path"

import { checkedRaster, decodePicture } from "./staging.mjs"
import { fileType } from "./upload-rules.mjs"
import { imageFile, readExactly } from "./workspace-image.mjs"

const documentLimit = 4 * 1024 * 1024
const limit = 32 * 1024 * 1024

function ensure(ok) {
  if (!ok) throw new Error("Remote image unavailable.")
}

async function receive(response, { name, size, version, mime }) {
  const reader = response.body?.getReader()
  try {
    const headers = response.headers
    ensure(reader && response.status === 200 && !response.redirected)
    ensure(
      !headers.has("content-range") &&
        !headers.has("content-encoding") &&
        !headers.has("transfer-encoding")
    )
    ensure(headers.get("content-type") === mime && headers.get("content-length") === String(size))
    ensure(
      headers.get("content-disposition") === "inline; filename*=UTF-8''" + encodeURIComponent(name)
    )
    if (size > documentLimit) {
      const mtime = Number(version.slice(version.indexOf(":") + 1))
      ensure(mtime > 0 && Number.isFinite(mtime) && version === size + ":" + mtime)
      const tag = size.toString(16) + "-" + Math.round(mtime * 1000).toString(16)
      ensure(headers.get("etag") === '"' + tag + '"')
    }
    const data = await readExactly(reader, size)
    ensure(checkedRaster(data).mimeType === mime)
    const digest = hash("sha256", data)
    if (size <= documentLimit) ensure(version === digest)
    return { data, digest }
  } catch (error) {
    await reader?.cancel().catch(() => {})
    throw error
  } finally {
    reader?.releaseLock()
  }
}

export async function remoteImage(ref, { transport, locate, inspect, retain }) {
  const name = posix.basename(ref.path)
  ensure(imageFile(name) && retain)
  const mime = fileType(name)
  const path = "fs/file?" + new URLSearchParams({ path: ref.path })
  let revision
  let expected
  async function verify() {
    await transport.ready()
    await inspect(ref)
    const meta = await transport.get(locate(ref).endpoint)
    ensure(meta?.path === ref.path && typeof meta.version === "string" && meta.content === null)
    ensure(Number.isSafeInteger(meta.size) && meta.size > 0 && meta.size <= limit)
    ensure(meta.writable === false)
    if (revision) ensure(revision.version === meta.version && revision.size === meta.size)
    else revision = { name, mime, version: meta.version, size: meta.size }
    locate(ref)
  }

  async function original() {
    await verify()
    const response = await transport.image(path, revision.size)
    const { data, digest } = await receive(response, revision)
    if (expected) ensure(expected === digest)
    else expected = digest
    await verify()
    return data
  }

  const picture = await decodePicture(await original())
  await inspect(ref)
  locate(ref)
  return { ...picture, exportKey: retain(ref.id, original) }
}
