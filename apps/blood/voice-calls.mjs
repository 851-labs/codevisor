import { randomUUID } from "node:crypto"

import { verifyBot } from "./bot-roster.mjs"
import { validId } from "./records.mjs"
import { voiceEnabled } from "./settings-developer.mjs"

const maxSdpBytes = 128 * 1024
const callId = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i

export function voiceCalls({ bots, get, post, end }) {
  let line
  let closed = false

  async function start(request) {
    if (closed) return failure("failed")
    if (line) return failure("busy")

    const attempt = { kind: "starting" }
    line = attempt
    attempt.task = connect(attempt, request)
    return attempt.task
  }

  async function connect(attempt, request) {
    try {
      const { bot, scope, sdp } = request ?? {}
      if (!validSdp(sdp)) return failure("failed")
      const target = selectedHome(bots, bot, scope)
      if (!target) return failure("bot")

      if (!(await voiceEnabled(get))) return failure("disabled")
      if (closed) return failure("failed")
      const settings = await get("voice/settings")
      if (settings?.hasApiKey === false) return failure("key")
      if (closed || settings?.hasApiKey !== true) return failure("failed")

      const before = await readTarget(bots, target)
      if (closed || request.signal?.aborted) return failure("failed")
      if (!current(bots, target, before)) return failure("bot")

      const sessionId = target.owner.session
      attempt.kind = "posting"
      const response = await post({ sessionId, sdp })
      const id = ownedCallId(response, sessionId)
      if (!id) return failure("failed")
      attempt.kind = "confirming"
      attempt.id = id

      const answer = response.sdp
      if (closed || request.signal?.aborted || !validSdp(answer)) return failure("failed")
      const after = await readTarget(bots, target)
      if (closed || request.signal?.aborted) return failure("failed")
      if (!current(bots, target, after)) return failure("bot")

      const key = randomUUID()
      line = { kind: "active", id, key }
      return { ok: true, key, sdp: answer }
    } catch {
      return failure("failed")
    } finally {
      if (line === attempt) await discard(attempt)
    }
  }

  function discard(attempt) {
    if (attempt.kind === "confirming") return disconnect(attempt.id)
    line = attempt.kind === "posting" ? { kind: "uncertain" } : undefined
    return undefined
  }

  async function hangup(request) {
    if (closed || !line?.key || request?.key !== line.key) return { ok: false }
    return disconnect(line.id, line.key)
  }

  function disconnect(id, key) {
    const ending = { kind: "ending" }
    line = ending
    ending.task = finish(id, key)
    return ending.task
  }

  async function finish(id, key) {
    try {
      await end(id)
      line = undefined
      return { ok: true }
    } catch {
      line = { kind: "uncertain", id, key }
      return { ok: false }
    }
  }

  async function close() {
    closed = true
    if (line?.kind === "active" || line?.kind === "confirming") await disconnect(line.id)
    else if (line?.kind === "posting" || line?.kind === "ending") await line.task
  }

  return { start, hangup, close }
}

function failure(reason) {
  return { ok: false, reason }
}

function selectedHome(bots, id, scope) {
  if (!validId(id) || !validId(scope)) return undefined
  const home = bots.idleHome(id)
  if (!home || home.page || home.expected?.id !== id) return undefined
  if (home.expected.state !== "active") return undefined
  return { home, scope, owner: { ...home.expected } }
}

async function readTarget(bots, { home, owner, scope }) {
  try {
    return await bots.editTarget(owner.id, scope, home)
  } catch {
    return undefined
  }
}

function current(bots, { home, owner }, target) {
  try {
    const selected = bots.idleHome(owner.id)
    if (!target || !selected || selected.page || home.page) return false
    if (
      selected !== home &&
      (!home.archive || selected.archive !== home.archive || selected.expected !== home.expected)
    )
      return false
    if (home.archive && home.archive.name !== target.bot?.name) return false
    verifyBot(owner, selected.expected)
    verifyBot(owner, target.expected)
    const { bot } = target
    return (
      bot?.id === owner.id &&
      bot.serverId === owner.server &&
      bot.projectId === owner.project &&
      bot.workspaceId === owner.workspace &&
      bot.sessionId === owner.session &&
      bot.createdAt === owner.botCreated &&
      bot.isArchived === false &&
      !bot.archivedAt
    )
  } catch {
    return false
  }
}

function ownedCallId(answer, sessionId) {
  if (answer?.sessionId !== sessionId) return undefined
  const { id } = answer
  return typeof id === "string" && callId.test(id) ? id : undefined
}

export function voiceMutation(method, path, body) {
  if (
    method === "POST" &&
    path === "voice/calls" &&
    validId(body?.sessionId) &&
    validSdp(body.sdp) &&
    Object.keys(body).length === 2
  )
    return { status: 201 }
  const id = path.slice("voice/calls/".length)
  if (
    method === "DELETE" &&
    path.startsWith("voice/calls/") &&
    callId.test(id) &&
    body === undefined
  )
    return { status: 204, payload: {} }
  throw new Error("Invalid voice request")
}

function validSdp(value) {
  if (typeof value !== "string" || value.length > maxSdpBytes) return false
  if (Buffer.byteLength(value) > maxSdpBytes || !/^v=0\r?\n/.test(value)) return false
  if (/(?![\t\r\n])[\p{Cc}\p{Cs}]/u.test(value)) return false
  const lines = value.split(/\r?\n/)
  if (lines.at(-1) === "") lines.pop()
  return (
    lines.every((line) => /^[a-z]=.+$/u.test(line)) &&
    lines.some((line) => /^m=audio[ \t]+[1-9]\d*[ \t]+\S+[ \t]+\S+/.test(line))
  )
}
