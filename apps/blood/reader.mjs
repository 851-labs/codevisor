import { isUtf8 } from "node:buffer"
import { spawn } from "node:child_process"
import { on, once } from "node:events"
import { finished } from "node:stream"

import { modeReply } from "./agent-modes.mjs"
import { fieldId, parameterText } from "./capability-fields.mjs"
import { imageByteLimit } from "./image-input.mjs"
import { peerReply } from "./machine-reader.mjs"
import {
  copyResponse,
  originalResponse,
  pictureResponse,
  workspaceResponse
} from "./picture-wire.mjs"
import { planReply } from "./plan-review.mjs"
import { maxPromptBytes } from "./prompt-input.mjs"
import { queueCards } from "./queue-files.mjs"
import { openRoute } from "./reader-routes.mjs"
import { validId } from "./records.mjs"
import { documentResponse } from "./save-document.mjs"
import { savePicture } from "./save-picture.mjs"
import { saveSource } from "./save-source.mjs"
import { selection } from "./staging.mjs"
import { treeCommand } from "./tree-commands.mjs"
import { videoResponse } from "./video-wire.mjs"

export { botJumpRoute, activityRoute } from "./reader-routes.mjs"

const maxLineBytes = 2 ** 20
const maxPromptLineBytes = 64 * 1024
const maxDismissLineBytes = 1024
const imageCommand = "@stage-png"
const lineFeed = 10
const carriageReturn = 13
const disconnected = Symbol("disconnected")
const disconnectCodes = new Set(["EPIPE", "ECONNRESET", "ERR_STREAM_PREMATURE_CLOSE"])
const changeCallbacks = {
  "@call": "call",
  "@relative": "relative",
  "@selection": "selection",
  "@defaults": "defaults",
  "@draft": "draft",
  "@toggle": "toggle",
  "@pin": "pin",
  "@section": "section",
  "@project-star": "star",
  "@rename": "rename",
  "@attention": "attention",
  "@bot-read": "botRead",
  "@archive": "archive",
  "@favorite": "favorite"
}

export async function submission(line, submit) {
  const failed = { route: "@send", ok: false }
  if (!submit || !line.startsWith("@send:") || Buffer.byteLength(line) > maxPromptLineBytes)
    return failed
  try {
    const request = JSON.parse(line.slice(6))
    const validSession = validId(request?.session) || botSession(request?.session)
    if (!validSession || !validId(request.ticket) || typeof request.retry !== "boolean")
      return failed
    const delivery = await submit(request)
    if (delivery === "queued" || delivery === "steered")
      return {
        route: "@send",
        ok: true,
        ticket: request.ticket,
        delivery: "accepted",
        delivered: delivery
      }
    if (!["accepted", "unknown", "blocked", "pending"].includes(delivery)) return failed
    return { route: "@send", ok: true, ticket: request.ticket, delivery }
  } catch {
    return failed
  }
}

export async function opening(line, start) {
  const failed = { route: "@launch", ok: false }
  if (!start || !line.startsWith("@launch:") || Buffer.byteLength(line) > maxPromptLineBytes)
    return failed
  try {
    const request = JSON.parse(line.slice(8))
    if (!validId(request?.ticket) || typeof request.retry !== "boolean") return failed
    return await start(request)
  } catch {
    return failed
  }
}

export async function runReader(program, cwd, input, open, callbacks) {
  const { offline, close } = callbacks
  const child = spawn(program, [offline ? "--snapshot" : "--reader"], {
    cwd,
    stdio: ["pipe", "pipe", "inherit"]
  })
  const done = once(child, "close").then(async (result) => {
    await close?.()
    return result
  })
  child.stdin.on("error", (error) => {
    if (error.code !== "EPIPE") console.error("Unable to deliver worktree data")
  })

  const reading = serveReader(input, open, callbacks, child.stdout, child.stdin)
  const [[code]] = await Promise.all([done, reading])
  process.exitCode = code ?? 1
}

export async function serveReader(input, open, callbacks, incoming, outgoing) {
  const session = readerStreams(incoming, outgoing)
  try {
    await session.write(input + "\n")

    for await (const route of requests(session.chunks)) {
      const parts = await session.reply(route, open, callbacks)
      if (!parts) {
        await session.end()
        return
      }

      for (const part of parts) await session.write(part)
    }
  } catch (error) {
    if (error !== disconnected) throw error
  } finally {
    await session.detach()
  }
}

function botSession(route) {
  return typeof route === "string" && route.startsWith("bot:") && validId(route.slice(4))
}

function readerStreams(incoming, outgoing) {
  const controller = new AbortController()
  const chunks = on(incoming, "data", { close: ["end", "close"], highWaterMark: 1 })
  const detachInput = watch(incoming, { writable: false }, (error) => {
    if (error) stop(inputFailure(error))
    else if (incoming.readableAborted) stop(inputFailure(incoming.errored))
  })
  const detachOutput = watch(outgoing, { readable: false }, () => stop(disconnected))
  if (!incoming.readable) void chunks.return()
  else if (incoming.isPaused()) incoming.resume()

  function stop(reason) {
    controller.abort(reason)
    void chunks.return()
  }

  function wait(start, cancel) {
    if (incoming.readableAborted) stop(inputFailure(incoming.errored))
    if (!outgoing.writable) stop(disconnected)
    controller.signal.throwIfAborted()
    return interruptible(controller.signal, start, cancel)
  }

  function reply(route, open, callbacks) {
    return wait((resolve, reject) => responseParts(route, open, callbacks).then(resolve, reject))
  }

  function write(bytes) {
    return wait((resolve, reject) => {
      outgoing.write(bytes, (error) => {
        if (error) reject(disconnected)
        else resolve()
      })
    }, cancelWrite)
  }

  function cancelWrite() {
    if (outgoing.writableLength > 0) outgoing.destroy()
  }

  function end() {
    return wait((resolve) => outgoing.end(resolve))
  }

  async function detach() {
    await chunks.return()
    if (incoming.readable) incoming.pause()
    await Promise.all([detachInput(), detachOutput()])
  }

  return { chunks, reply, write, end, detach }
}

function watch(stream, options, complete) {
  const settled = Promise.withResolvers()
  const cleanup = finished(stream, options, (error) => {
    settled.resolve()
    complete(error)
  })

  return async () => {
    if (stream.errored) await settled.promise
    cleanup()
  }
}

async function interruptible(signal, start, cancel) {
  let abort
  const result = new Promise((resolve, reject) => {
    abort = () => {
      reject(signal.reason)
      cancel?.()
    }
    signal.addEventListener("abort", abort, { once: true })
    start(resolve, reject)
  })

  try {
    const value = await result
    signal.throwIfAborted()
    return value
  } finally {
    signal.removeEventListener("abort", abort)
  }
}

function inputFailure(error) {
  if (!error || disconnectCodes.has(error.code)) return disconnected
  return error
}

async function* requestBytes(chunks) {
  try {
    for await (const [chunk] of chunks) {
      if (typeof chunk === "string") yield Buffer.from(chunk)
      else yield chunk
    }
  } catch (error) {
    throw inputFailure(error)
  }
}

async function* requests(chunks) {
  const buffer = Buffer.allocUnsafe(maxLineBytes + 1)
  let length = 0
  let image
  for await (const bytes of requestBytes(chunks)) {
    let start = 0
    while (start < bytes.length) {
      if (image) {
        const count = Math.min(image.length - length, bytes.length - start)
        image.set(bytes.subarray(start, start + count), length)
        length += count
        start += count
        if (length === image.length) {
          yield image
          image = undefined
          length = 0
        }
        continue
      }
      const newline = bytes.indexOf(lineFeed, start)
      const end = newline === -1 ? bytes.length : newline
      const size = length + end - start
      if (size > buffer.length) {
        yield null
        return
      }

      buffer.set(bytes.subarray(start, end), length)
      length = size
      const trailingCR = buffer[length - 1] === carriageReturn
      const body = buffer.subarray(0, trailingCR ? length - 1 : length)
      if (body.length > maxLineBytes) {
        yield null
        return
      }
      if (newline === -1) break

      if (body.includes(carriageReturn) || !isUtf8(body)) {
        yield null
        return
      }
      const header = body.toString()
      if (header.startsWith(imageCommand)) {
        const match = /^@stage-png:([1-9][0-9]{0,7})$/.exec(header)
        if (trailingCR || !match || Number(match[1]) > imageByteLimit) {
          yield null
          return
        }
        image = Buffer.allocUnsafe(Number(match[1]))
      } else yield header
      length = 0
      start = newline + 1
    }
  }
  if (image || buffer.toString("utf8", 0, Math.min(length, imageCommand.length)) === imageCommand)
    yield null
}

async function responseParts(route, open, callbacks) {
  if (!route) return undefined
  if (Buffer.isBuffer(route)) {
    const files = callbacks.offline ? undefined : callbacks.files
    return jsonReply(await selection(route, files), { route: "@stage", ok: false })
  }
  const separator = route.indexOf(":")
  const key = separator < 0 ? "" : route.slice(0, separator)
  if (key === "@preferences") return changeReply(route, key, callbacks.preferences)
  if (callbacks.offline) return undefined
  if (key === "@peer") return peerReply(route, callbacks.peer, responseParts)

  const { files, picture, thumbnail, original, workspaceOriginal } = callbacks
  const failure = { route: key, ok: false }
  if (
    treeCommand(route) ||
    ["@settings-panel", "@terminal-input", "@terminal-live", "@feed"].includes(key)
  ) {
    try {
      const reply = await open(route)
      if (key === "@copy-files" && reply?.route === key && Buffer.byteLength(route) <= 65536)
        return jsonReply({ ...reply, route }, failure)
      if (reply?.route === key) return jsonReply(reply, failure)
    } catch {}
    return jsonReply(failure, failure)
  }
  if (key === "@save-document")
    return jsonReply(await documentResponse(route, callbacks.saveDocument), failure)
  if (key === "@save-source") return jsonReply(await saveSource(route), failure)
  if (key === "@chat-file") return changeReply(route, key, callbacks.chatFile)
  if (key === "@save-picture" || key === "@save-workspace-picture")
    return jsonReply(await savePicture(route, files, original, workspaceOriginal), failure)
  if (key === "@workspace-picture") return workspaceResponse(route, open)
  if (key === "@workspace-original") return originalResponse(route, workspaceOriginal)
  if (key === "@media-video") return videoResponse(route, callbacks.video)
  if (key === "@picture") return pictureResponse(route, files, picture, thumbnail)
  if (key === "@copy-picture") return copyResponse(route, files, original, workspaceOriginal)
  if (key === "@stage") return jsonReply(await selection(route, files), failure)
  if (key === "@markup") {
    const blocked = { route: "@stage", ok: false }
    try {
      if (files && callbacks.markup) {
        const asset = await callbacks.markup(route.slice(8), files)
        if (asset) return jsonReply({ route: "@stage", ok: true, asset }, blocked)
      }
    } catch {}
    return jsonReply(blocked, blocked)
  }

  if (["@fork", "@stop", "@config", "@goal", "@retry"].includes(key)) {
    const apply = callbacks[key.slice(1)]
    return jsonReply(await sessionActionReply(route, key, apply), failure)
  }
  if (key === "@plan") return jsonReply(await planReply(route, callbacks.plan), failure)
  if (key === "@mode") return jsonReply(await modeReply(route, callbacks.mode), failure)
  if (key === "@queue") return jsonReply(await queueReply(route, callbacks.queue), failure)
  if (key === "@answer") return jsonReply(await answerQuestion(route, callbacks.answer), failure)
  if (key === "@send") return jsonReply(await submission(route, callbacks.submit), failure)
  if (key === "@launch") return jsonReply(await opening(route, callbacks.start), failure)
  if (key === "@bot-dismiss")
    return jsonReply(await dismissBotReply(route, failure, callbacks.dismissBot), failure)
  if (key === "@bot-form") return formReply(route, key, callbacks.botForm)
  if (key === "@add-project") return formReply(route, key, callbacks.addProject)
  if (Object.hasOwn(changeCallbacks, key))
    return changeReply(route, key, callbacks[changeCallbacks[key]])

  if (!openRoute(route)) return undefined
  const reply = await Promise.resolve(open(route)).catch(() => ({ route, ok: false, lines: [] }))
  return jsonReply(reply, { route, ok: false })
}
async function dismissBotReply(line, failure, dismiss) {
  const { route } = failure
  if (!dismiss || Buffer.byteLength(line) > maxDismissLineBytes) return failure
  try {
    const payload = line.slice(route.length + 1)
    const request = JSON.parse(payload)
    const { session, scope, ticket } = request
    if (!botSession(session) || !validId(scope) || !validId(ticket)) return failure
    const exactFields = Object.keys(request).length === 3 && payload.split(",").length === 3
    if (!exactFields) return failure

    if ((await dismiss(session, ticket, scope)) === true) return { route, ticket, ok: true }
  } catch {}
  return failure
}

async function sessionActionReply(line, key, apply) {
  const failure = { route: key, ok: false }
  const config = key === "@config"
  const goal = key === "@goal"
  const limit = { "@fork": 1024, "@stop": 1024, "@retry": 1024, "@config": 4096, "@goal": 24576 }[
    key
  ]
  if (!apply || Buffer.byteLength(line) > limit) return failure
  try {
    const request = JSON.parse(line.slice(key.length + 1))
    if (
      goal &&
      (!["pause", "resume", "edit", "clear", "create"].includes(request?.action) ||
        typeof request.objective !== "string")
    )
      return failure
    if (config && (!fieldId(request?.field) || !parameterText(request?.value))) return failure
    if (
      !validId(request?.ticket) ||
      !validId(request.session) ||
      Object.keys(request).length !== (config || goal ? 4 : 2)
    )
      return failure
    const response = await apply(request)
    if (response?.route !== key) return failure
    if (response.ok === true && response.ticket === request.ticket) {
      const result = { route: key, ok: true, ticket: request.ticket }
      if (key === "@fork")
        return { ...result, workspace: response.workspace, before: response.before }
      return result
    }
    if (goal && response.ok === false && ["invalid", "unsupported"].includes(response.reason))
      return { ...failure, reason: response.reason }
    const reasons = config ? ["changed", "unknown", "rejected"] : ["changed", "unconfirmed"]
    if (response.ok === false && reasons.includes(response.reason))
      return { ...failure, reason: response.reason }
  } catch {}
  return failure
}

async function queueReply(line, apply) {
  const failure = { route: "@queue", ok: false }
  if (!apply || Buffer.byteLength(line) > maxPromptLineBytes) return failure
  try {
    const request = JSON.parse(line.slice(7))
    if (!validId(request?.ticket) || !validId(request.session)) return failure
    const result = await apply(request)
    if (result?.route !== "@queue") return failure
    if (
      result.ok === false &&
      ["changed", "rejected", "busy", "unconfirmed", "upload"].includes(result.reason)
    )
      return { ...failure, reason: result.reason }
    if (result.ok !== true || result.ticket !== request.ticket) return failure
    const reply = { route: "@queue", ok: true, ticket: result.ticket }
    if (request.action === "open") {
      if (
        typeof result.queue_text !== "string" ||
        Buffer.byteLength(result.queue_text) > maxPromptBytes
      )
        return failure
      reply.queue_text = result.queue_text
      if (result.queue_files !== undefined) {
        reply.queue_files = queueCards(result.queue_files)
        if (result.queue_owned === true) reply.queue_owned = true
      }
    }
    if (request.action === "edit") {
      if (!validId(result.queue_version)) return failure
      reply.queue_version = result.queue_version
      if (result.queue_owned === true) reply.queue_owned = true
    }
    if (request.action === "now") {
      if (!["queued", "steered", "sent"].includes(result.delivered)) return failure
      reply.delivered = result.delivered
    }
    return reply
  } catch {
    return failure
  }
}

async function answerQuestion(line, answer) {
  const route = "@answer"
  const failure = { route, ok: false, reason: "rejected" }
  const payload = line.slice(route.length + 1)
  if (!answer || Buffer.byteLength(payload) > 32 * 1024) return failure
  let input
  try {
    input = JSON.parse(payload)
  } catch {
    return failure
  }
  try {
    const result = await answer(input)
    if (result?.route === route && result.ok === true) return { route, ok: true }
    if (result?.ok === false && ["gone", "rejected"].includes(result.reason))
      return { ...failure, reason: result.reason }
  } catch {}
  return { ...failure, reason: "uncertain" }
}

async function changeReply(route, key, change) {
  const failure = { route: key, ok: false }
  return jsonReply((await change?.(route)) ?? failure, failure)
}

async function formReply(route, key, form) {
  const failure = { route: key, ok: false, reason: "unconfirmed" }
  const reply = await form?.(route)
  return jsonReply(reply || failure, failure)
}

function jsonReply(reply, fallback) {
  const line = JSON.stringify(reply) + "\n"
  if (Buffer.byteLength(line) >= maxLineBytes) return [JSON.stringify(fallback) + "\n"]
  return [line]
}
