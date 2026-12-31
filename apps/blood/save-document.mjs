import { hash } from "node:crypto"
import { lstatSync } from "node:fs"
import { dirname } from "node:path"
import { isDeepStrictEqual } from "node:util"

import { checkoutIdentity } from "./delivery-rules.mjs"
import { documentReply, documentRequest } from "./documents.mjs"
import { validId } from "./records.mjs"
import { workspaceFileOwner } from "./workspaces.mjs"
import { readJson } from "./worktree-http.mjs"

const action = "@save-document"
const fields = ["route", "key", "version", "ticket", "text"]
const versionPattern = /^[a-f0-9]{64}$/
const bom = "\uFEFF"

function editable(text) {
  return (
    typeof text === "string" &&
    text.isWellFormed() &&
    !/[\r\0]/.test(text) &&
    !text.startsWith("%PDF-") &&
    Buffer.byteLength(text) <= 131072 &&
    text.split("\n", 2001).length <= 2000
  )
}

function valid(input) {
  return (
    input &&
    typeof input === "object" &&
    !Array.isArray(input) &&
    Object.keys(input).length === fields.length &&
    fields.every((key) => typeof input[key] === "string") &&
    (/^(?:file:[a-z0-9_-]{1,128}|preview:\d{1,4})$/i.test(input.route) ||
      /^@source:[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
        input.route
      )) &&
    /^document:\d{1,78}$/.test(input.key) &&
    validId(input.ticket) &&
    versionPattern.test(input.version) &&
    editable(input.text)
  )
}

function identifiers(input) {
  return { route: action, key: input.key, ticket: input.ticket }
}

export async function documentResponse(line, save) {
  const failure = { route: action, ok: false }
  try {
    if (!save || Buffer.byteLength(line) >= 1024 * 1024) return failure
    const request = JSON.parse(line.slice(action.length + 1))
    if (!valid(request)) return failure
    const receipt = await save(request)
    const expected = identifiers(request)
    if (!receipt || Object.entries(expected).some(([key, value]) => receipt[key] !== value))
      return failure
    if (
      receipt.ok === false &&
      ["unconfirmed", "rejected", "limit", "busy"].includes(receipt.reason)
    )
      return { ...expected, ok: false, reason: receipt.reason }
    if (
      typeof receipt.document_version !== "string" ||
      !versionPattern.test(receipt.document_version) ||
      typeof receipt.document_writable !== "boolean" ||
      typeof receipt.document_save !== "boolean"
    )
      return failure
    const reply = {
      ...expected,
      ok: receipt.ok,
      document_version: receipt.document_version,
      document_writable: receipt.document_writable,
      document_save: receipt.document_save
    }
    if (Array.isArray(receipt.links) && receipt.links.length <= 64) reply.links = receipt.links
    if (receipt.ok === true && receipt.document_version !== request.version) return reply
    if (receipt.ok === false && receipt.reason === "conflict" && editable(receipt.document))
      return { ...reply, reason: "conflict", document: receipt.document }
  } catch {}
  return failure
}

function location(node) {
  const endpoint = documentRequest(node)
  const checkout = checkoutIdentity(node.root)
  const parent = checkoutIdentity(dirname(node.path))
  const file = lstatSync(node.path, { bigint: true })
  if (!file.isFile() || file.nlink !== 1n) throw new Error("File moved")
  return { endpoint, checkout, parent, file: [file.dev, file.ino, file.birthtimeNs] }
}

function describe(node, value) {
  if (
    value?.path !== node.path ||
    typeof value.content !== "string" ||
    !value.content.isWellFormed() ||
    typeof value.writable !== "boolean" ||
    value.size !== Buffer.byteLength(value.content) ||
    value.version !== hash("sha256", value.content)
  )
    throw new Error("Inconsistent document")
  const text = documentReply(node, value).document
  const lineBreak = value.content.includes("\r\n") ? "\r\n" : "\n"
  const prefix = value.content.startsWith(bom) ? bom : ""
  const format = { lineBreak, prefix }
  const allowed =
    value.writable &&
    value.reason === null &&
    editable(text) &&
    encode(text, format) === value.content
  return { format, text, version: value.version, writable: value.writable, allowed }
}

function encode(text, format) {
  return format.prefix + text.replaceAll("\n", format.lineBreak)
}

function metadata(snapshot) {
  return {
    document_save: snapshot.allowed,
    document_writable: snapshot.writable,
    document_version: snapshot.version
  }
}

export function workspaceDocuments({ info, record, read, signal, verifyTab, links }) {
  return documentEdits({
    read,
    signal,
    links,
    locate: location,
    async inspect(node) {
      const owner = node.source ?? node
      workspaceFileOwner({ info, verifyTab }, await read("navigation"), owner, node.path)
    },
    submit: (endpoint, options) =>
      fetch("http://127.0.0.1:" + record.port + "/v1/" + endpoint, options)
  })
}

export function documentEdits({ read, signal, links, locate, inspect, submit }) {
  const opened = new Map()
  const active = new Set()

  function remember(node, key, snapshot, identity) {
    opened.delete(node.id)
    if (!snapshot.allowed) return
    opened.set(node.id, { node, key, version: snapshot.version, format: snapshot.format, identity })
    if (opened.size > 4096) opened.delete(opened.keys().next().value)
  }

  function observe(node, value, reply) {
    opened.delete(node.id)
    if (!reply.document_id || !reply.document_writable) return
    try {
      const snapshot = describe(node, value)
      if (!snapshot.allowed) return
      remember(structuredClone(node), reply.document_id, snapshot, locate(node))
      reply.document_save = true
    } catch {}
  }

  async function verify(entry) {
    const { node, identity } = entry
    await inspect(node)
    signal.throwIfAborted()
    const current = locate(node)
    if (
      !isDeepStrictEqual(current.checkout, identity.checkout) ||
      !isDeepStrictEqual(current.parent, identity.parent) ||
      current.endpoint !== identity.endpoint ||
      opened.get(node.id) !== entry
    )
      throw new Error("Checkout changed")
    return current
  }

  async function latest(entry) {
    const before = await verify(entry)
    const snapshot = describe(entry.node, await read(before.endpoint))
    const identity = await verify(entry)
    if (!isDeepStrictEqual(before.file, identity.file))
      throw new Error("File changed during inspection")
    return { identity, snapshot }
  }

  async function saveDocument(request) {
    if (!valid(request)) return { route: action, ok: false, reason: "rejected" }
    const { route, key, version, text } = request
    const response = identifiers(request)
    const failure = (reason) => ({ ...response, ok: false, reason })
    const entry = opened.get(route)
    if (!entry || entry.key !== key || entry.version !== version) return failure("rejected")
    if (active.has(key)) return failure("busy")
    if (!entry.format.prefix && text.startsWith(bom)) return failure("rejected")
    const content = encode(text, entry.format)
    if (Buffer.byteLength(content) > 131072) return failure("limit")
    const expected = hash("sha256", content)
    if (expected === version) return failure("rejected")
    active.add(key)
    let dispatched = false
    function advance({ snapshot, identity }) {
      for (const other of Array.from(opened.values())) {
        if (
          other.key === key &&
          other.version === version &&
          isDeepStrictEqual(other.identity, entry.identity)
        )
          remember(other.node, key, snapshot, identity)
      }
      const result = metadata(snapshot)
      const targets = links?.(entry.node, snapshot.text)
      if (targets) result.links = targets
      return result
    }
    function conflict(current) {
      if (current.snapshot.version === version) return failure("rejected")
      return { ...failure("conflict"), ...advance(current), document: current.snapshot.text }
    }
    try {
      const current = await latest(entry)
      if (
        !current.snapshot.allowed ||
        current.snapshot.version !== version ||
        !isDeepStrictEqual(current.identity.file, entry.identity.file)
      )
        return conflict(current)
      signal.throwIfAborted()
      dispatched = true
      const result = await submit(entry.identity.endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content, version }),
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)])
      })
      if (result.status !== 200) {
        await result.body?.cancel()
        if (result.status === 409) return conflict(await latest(entry))
        return failure(result.status >= 400 && result.status < 500 ? "rejected" : "unconfirmed")
      }
      const saved = describe(entry.node, await readJson(result, 1024 * 1024, true))
      if (saved.version !== expected || saved.text !== text) return failure("unconfirmed")
      const after = await latest(entry)
      if (after.snapshot.version !== expected || after.snapshot.text !== text)
        return failure("unconfirmed")
      return { ...response, ok: true, ...advance(after) }
    } catch {
      return failure(dispatched ? "unconfirmed" : "rejected")
    } finally {
      active.delete(key)
    }
  }
  return { observe, saveDocument, forget: (id) => opened.delete(id) }
}
