import {
  HTTP_CHANNEL_TYPE,
  MAX_CHUNK_BYTES,
  parseHttpRequestFrame
} from "../../../packages/cloud-client/src/cloud-proxy.ts"
import { previewByteLimit } from "../image-input.mjs"
import { downloadPath } from "../remote-routes.mjs"

const unavailable = () => new Error("Remote attachment unavailable.")
const maximum = 500 * 1024 * 1024
const windowSize = 16 * 1024 * 1024

function requireValid(value) {
  if (!value) throw unavailable()
}

function responseHeaders(head, size) {
  requireValid(head?.kind === "head" && head.status === 200)
  const input = head.headers
  requireValid(input && typeof input === "object" && !Array.isArray(input))
  for (const key of Object.keys(input)) {
    const value = input[key]
    requireValid(
      key.toLowerCase() === key &&
        typeof value === "string" &&
        !/[\r\n]/.test(value) &&
        !["content-range", "content-encoding", "transfer-encoding"].includes(key)
    )
  }
  requireValid(!Object.hasOwn(input, "content-length") || input["content-length"] === String(size))
  const type = input["content-type"]
  requireValid(typeof type === "string" && type.length > 0 && type.length <= 256)
  const headers = new Headers({ "content-type": type, "content-length": String(size) })
  if (Object.hasOwn(input, "etag")) {
    requireValid(input.etag.length <= 512)
    headers.set("etag", input.etag)
  }
  if (Object.hasOwn(input, "content-disposition")) {
    requireValid(input["content-disposition"].length <= 4096)
    headers.set("content-disposition", input["content-disposition"])
  }
  return headers
}

export async function relayAttachment(
  opener,
  target,
  path,
  { method, signal, download, body: content, upload }
) {
  requireValid(
    method === "GET" && downloadPath(path) && content === undefined && upload === undefined
  )
  const preview = download === "preview"
  if (preview) requireValid(/^files\/[a-z0-9_-]{1,128}$/i.test(path))
  else requireValid(Number.isSafeInteger(download) && download >= 0 && download <= maximum)
  return streamResponse(opener, target, path, signal, { preview, download })
}

export function relayEvents(opener, target, path, signal) {
  requireValid(!target.origin && /^events\?since=(?:0|[1-9]\d{0,15})$/.test(path))
  return streamResponse(opener, target, path, signal, { events: true, download: 1024 * 1024 })
}

function streamResponse(opener, target, path, signal, { preview, download, events }) {
  signal.throwIfAborted()
  const channel = opener.open(target, HTTP_CHANNEL_TYPE, {
    method: "GET",
    path: "/v1/" + path + (preview ? "?preview=1" : ""),
    headers: { accept: events ? "text/event-stream" : "*/*" }
  })
  const poster = preview ? new Uint8Array(previewByteLimit) : undefined
  let previewHead
  let remaining = preview ? previewByteLimit : download
  let done = false
  let stream
  let timer
  const { promise, resolve, reject } = Promise.withResolvers()

  function finish(success) {
    if (done) return
    done = true
    clearTimeout(timer)
    signal.removeEventListener("abort", cancel)
    channel.onData = null
    channel.onEnded = null
    try {
      channel.close()
    } catch {
      success = false
    }
    if (success && preview) {
      try {
        const size = previewByteLimit - remaining
        const headers = responseHeaders(previewHead, size)
        requireValid(
          size > 0 &&
            headers.get("content-type") === "image/png" &&
            !headers.has("content-disposition")
        )
        resolve(new Response(poster.subarray(0, size), { headers }))
      } catch {
        reject(unavailable())
      }
    } else if (success) stream.close()
    else {
      const error = unavailable()
      stream?.error(error)
      reject(error)
    }
  }
  function cancel() {
    finish(false)
  }
  function arm() {
    clearTimeout(timer)
    timer = setTimeout(cancel, 30000)
    timer.unref()
  }
  signal.addEventListener("abort", cancel, { once: true })
  channel.onEnded = cancel
  channel.onData = (value) => {
    if (done) return
    try {
      arm()
      if (!stream && !previewHead) {
        if (preview) {
          requireValid(value?.kind === "head" && value.status === 200)
          previewHead = value
          return
        }
        let headers
        if (events) {
          requireValid(value?.kind === "head" && value.status === 200)
          headers = new Headers(value.headers)
          requireValid(!headers.has("content-range") && !headers.has("content-encoding"))
          requireValid(headers.get("content-type")?.toLowerCase().startsWith("text/event-stream"))
        } else headers = responseHeaders(value, download)
        const body = new ReadableStream(
          {
            start(controller) {
              stream = controller
            },
            cancel
          },
          new ByteLengthQueuingStrategy({ highWaterMark: windowSize })
        )
        resolve(new Response(body, { headers }))
        return
      }
      const frame = parseHttpRequestFrame(value)
      if (frame?.kind === "chunk") {
        const bytes = frame.data
        requireValid(
          bytes.length > 0 && bytes.length <= MAX_CHUNK_BYTES && bytes.length <= remaining
        )
        if (preview) poster.set(bytes, previewByteLimit - remaining)
        else {
          requireValid(stream.desiredSize >= bytes.length)
          stream.enqueue(bytes)
        }
        remaining -= bytes.length
      } else {
        requireValid(frame?.kind === "end" && (preview || events || remaining === 0))
        finish(true)
      }
    } catch {
      cancel()
    }
  }
  arm()
  try {
    channel.send({ kind: "end" })
  } catch {
    cancel()
  }
  return promise
}
