import { request } from "node:http"
import { resolve as resolvePath } from "node:path/posix"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"

import { feedLikePath } from "../feed-actions.mjs"
import { settingsPutPath } from "../settings-transport.mjs"
import { sidebarRecords } from "../sidebar-replica.mjs"

const generalMethods = new Set(["GET", "POST", "DELETE", "PATCH"])
const headerNames = new Set(["accept", "content-type", "content-length"])

export async function fetch(input, options = {}) {
  const url = new URL(input)
  const { method = "GET", headers = {}, body, signal, redirect } = options
  const exact = "http://127.0.0.1:" + (url.port || "80") + "/v1/"
  const local =
    (input instanceof URL || (typeof input === "string" && input.startsWith(exact))) &&
    url.port !== "0" &&
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1" &&
    !url.username &&
    !url.password &&
    !url.hash &&
    url.pathname.startsWith("/v1/") &&
    !url.pathname.includes("//")
  const allowedMethod =
    generalMethods.has(method) || (method === "PUT" && canonicalPutTarget(input, url, exact, body))
  const supported = local && allowedMethod && redirect === "error" && signal instanceof AbortSignal
  if (!supported) throw new Error("Unsupported local request")
  if (Object.keys(headers).some((key) => !headerNames.has(key.toLowerCase())))
    throw new Error("Unsupported local header")
  signal.throwIfAborted()
  const req = request({
    hostname: "127.0.0.1",
    port: Number(url.port || "80"),
    agent: false,
    method,
    headers,
    signal,
    path: url.pathname + url.search,
    maxHeaderSize: 16384
  })
  const response = new Promise((resolve, reject) => {
    req.on("error", reject)
    req.on("upgrade", (_, socket) => {
      socket.destroy()
      reject(new Error("Unexpected local protocol"))
    })
    req.once("response", (reply) => {
      try {
        const status = reply.statusCode
        if (status >= 300 && status < 400) throw new Error("Unexpected local redirect")
        const returned = new Headers()
        for (let i = 0; i < reply.rawHeaders.length; i += 2)
          returned.append(reply.rawHeaders[i], reply.rawHeaders[i + 1])
        const empty = status === 204 || status === 205
        if (empty) reply.resume()
        const stream = empty
          ? null
          : Readable.toWeb(reply, {
              strategy: { highWaterMark: 65536, size: (chunk) => chunk.byteLength }
            })
        resolve(new Response(stream, { status, headers: returned }))
      } catch (error) {
        reply.destroy()
        reject(error)
      }
    })
  })

  if (body == null || typeof body === "string" || Buffer.isBuffer(body)) req.end(body)
  else {
    const sending = pipeline(body, req, { signal })
    const [reply] = await Promise.all([response, sending])
    return reply
  }
  return response
}

function sidebarMerge(route, body) {
  if (route !== "sync/client-preferences" && route !== "sync/workspace-sections") return false
  if (typeof body !== "string" || Buffer.byteLength(body) > 900012) return false
  try {
    const doc = JSON.parse(body)
    if (Object.keys(doc).length !== 1 || !Array.isArray(doc.entries) || !doc.entries.length)
      return false
    const namespace = route.slice(5)
    const validated = sidebarRecords({ namespace, entries: doc.entries }, namespace)
    return validated.entries.length === doc.entries.length
  } catch {
    return false
  }
}

function canonicalPutTarget(input, url, prefix, body) {
  const route = url.pathname.slice("/v1/".length)
  const pane =
    /^workspaces\/[a-zA-Z0-9_-]{1,128}\/panes\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
  if (
    input === prefix + route &&
    (route === "sync/bot-sections" ||
      feedLikePath(route, body) ||
      sidebarMerge(route, body) ||
      settingsPutPath(route) ||
      pane.test(route))
  )
    return true
  const path = url.searchParams.get("path")
  if (
    !path?.startsWith("/") ||
    path === "/" ||
    /[\\\p{Cc}]/u.test(path) ||
    resolvePath(path) !== path
  )
    return false
  if (input === prefix + "fs/document?" + new URLSearchParams({ path })) return true

  return (
    !/[\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(path) &&
    !path.split("/").some((part) => part.toLowerCase() === ".git") &&
    input === prefix + "fs/file?" + new URLSearchParams({ path, conflict: "keepBoth" })
  )
}

const socketPath =
  /^ws:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/v1\/terminals\/[A-Za-z0-9_-]{1,128}\/socket\?protocol=2&lastOutputSeq=(0|[1-9]\d{0,15})$/

export function terminalEndpoint(url) {
  const exact = typeof url === "string" && socketPath.exec(url)
  if (
    !exact ||
    Number(exact[1]) > 65535 ||
    !Number.isSafeInteger(Number(exact[2])) ||
    new URL(url).href !== url
  )
    throw new Error("Unsupported terminal endpoint")
  return url
}
