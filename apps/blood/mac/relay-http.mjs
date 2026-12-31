import {
  HTTP_CHANNEL_TYPE,
  MAX_REQUEST_BODY_BYTES,
  parseHttpRequestFrame,
  appendBodyChunk,
  chunkFrames,
  emptyBodyBuffer,
  concatBodyBuffer
} from "../../../packages/cloud-client/src/cloud-proxy.ts"
import { remoteFeedRoute } from "../remote-feed-route.mjs"
import { remoteRoute, uploadPath, downloadPath } from "../remote-routes.mjs"
import { remoteUpdateStatus } from "../remote-updates.mjs"
import { relayAttachment, relayEvents } from "./relay-attachment.mjs"

const maxResponse = 16 * 1024 * 1024
const invalid = () => new Error("Incomplete response from the remote machine.")
const requireValid = (value) => {
  if (!value) throw invalid()
}

function head(value) {
  const status = value?.status
  requireValid(value?.kind === "head" && Number.isInteger(status))
  requireValid((status >= 200 && status < 300) || (status >= 400 && status < 600))
  if (status !== 204 && status < 300) {
    const mime = value.headers?.["content-type"]
    requireValid(typeof mime === "string" && /^application\/json(?:\s*;|$)/i.test(mime))
  }
  return status
}

function receipt(body, status) {
  const bytes = concatBodyBuffer(body)
  if (status === 204) {
    requireValid(!bytes.length)
    return new Response(null, { status })
  }
  if (status < 300) new TextDecoder("utf8", { fatal: true }).decode(bytes)
  return new Response(bytes, { status, headers: { "content-type": "application/json" } })
}

export function relayRequest(
  opener,
  target,
  path,
  {
    method = "GET",
    signal,
    body: content,
    upload,
    download,
    remoteFolders,
    restoreFrom,
    remoteFeed,
    updateControl
  } = {},
  timeout,
  buffered = () => 0
) {
  if (updateControl !== undefined) {
    requireValid(
      updateControl === true &&
        !target.origin &&
        remoteFeed === undefined &&
        !remoteFolders &&
        restoreFrom === undefined &&
        download === undefined &&
        upload === undefined &&
        remoteUpdateStatus(method, path, content)
    )
  } else if (remoteFeed) {
    requireValid(
      remoteFeed === true &&
        !target.origin &&
        !remoteFolders &&
        restoreFrom === undefined &&
        download === undefined &&
        upload === undefined &&
        remoteFeedRoute(path, method)
    )
  } else requireValid(remoteRoute(path, method, target.origin, remoteFolders === true, restoreFrom))
  signal?.throwIfAborted()
  if (restoreFrom !== undefined) {
    requireValid(download === undefined && content === undefined && upload === undefined)
    return relayEvents(opener, target, path, signal)
  }
  if (downloadPath(path) || download !== undefined) {
    return relayAttachment(opener, target, path, {
      method,
      signal,
      body: content,
      upload,
      download
    })
  }
  const headers = { accept: "application/json" }
  if (uploadPath(path)) {
    requireValid(method === "POST" && typeof content?.[Symbol.asyncIterator] === "function")
    requireValid(
      Number.isSafeInteger(upload?.sizeBytes) &&
        upload.sizeBytes >= 0 &&
        upload.sizeBytes <= MAX_REQUEST_BODY_BYTES
    )
    requireValid(
      typeof upload.mimeType === "string" && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(upload.mimeType)
    )
    headers["content-type"] = upload.mimeType
  } else if (content !== undefined || upload !== undefined) {
    requireValid(upload === undefined)
    requireValid(method !== "GET" && method !== "DELETE" && typeof content === "string")
    requireValid(Buffer.byteLength(content) <= 1024 * 1024 && content.length > 0)
    headers["content-type"] = "application/json"
  }
  return new Promise((resolve, reject) => {
    const channel = opener.open(target, HTTP_CHANNEL_TYPE, { method, path: "/v1/" + path, headers })
    const body = emptyBodyBuffer()
    let status
    let done = false
    const timer = setTimeout(cancel, timeout)
    function cancel() {
      finish()
    }
    function finish(value) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal?.removeEventListener("abort", cancel)
      channel.onData = null
      channel.onEnded = null
      try {
        channel.close()
      } catch {
        reject(invalid())
        return
      }
      if (value === undefined) reject(invalid())
      else resolve(value)
    }
    channel.onEnded = cancel
    channel.onData = (value) => {
      try {
        if (!status) {
          status = head(value)
          return
        }
        const frame = parseHttpRequestFrame(value)
        if (frame?.kind === "chunk") {
          requireValid(
            frame.data.length > 0 &&
              body.chunks.length < 32768 &&
              appendBodyChunk(body, frame.data, maxResponse)
          )
        } else {
          requireValid(frame?.kind === "end")
          finish(receipt(body, status))
        }
      } catch {
        cancel()
      }
    }
    signal?.addEventListener("abort", cancel, { once: true })
    async function sendBody() {
      if (upload) {
        let remaining = upload.sizeBytes
        for await (const chunk of content) {
          requireValid(
            !done && chunk instanceof Uint8Array && chunk.length > 0 && chunk.length <= remaining
          )
          for (const frame of chunkFrames(chunk)) {
            while (buffered() > 512 * 1024) {
              requireValid(!done)
              await new Promise((wake) => setTimeout(wake, 10))
            }
            requireValid(!done)
            channel.send(frame)
          }
          remaining -= chunk.length
        }
        requireValid(!done && remaining === 0)
      } else if (content) {
        for (const frame of chunkFrames(Buffer.from(content))) channel.send(frame)
      }
      channel.send({ kind: "end" })
    }
    sendBody().catch(cancel)
  })
}
