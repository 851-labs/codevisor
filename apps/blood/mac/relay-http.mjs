import {
  HTTP_CHANNEL_TYPE,
  parseHttpRequestFrame,
  appendBodyChunk,
  chunkFrames,
  emptyBodyBuffer,
  concatBodyBuffer
} from "../../../packages/cloud-client/src/cloud-proxy.ts"
import { remoteRoute } from "../remote-routes.mjs"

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
  { method = "GET", signal, body: content } = {},
  timeout
) {
  requireValid(remoteRoute(path, method))
  signal?.throwIfAborted()
  const headers = { accept: "application/json" }
  if (content !== undefined) {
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
    try {
      if (content) for (const frame of chunkFrames(Buffer.from(content))) channel.send(frame)
      channel.send({ kind: "end" })
    } catch {
      cancel()
    }
  })
}
