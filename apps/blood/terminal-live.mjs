import { isUtf8 } from "node:buffer"
import { randomUUID } from "node:crypto"

import { terminalStream } from "./terminal-stream.mjs"

const route = "@terminal-live"
const maxStreams = 8
const idleTimeout = 45000
const checkInterval = 1500
const failed = { route, ok: false }
const fields = ["action", "tab", "visit", "serial", "key", "cols", "rows", "focused", "input"]

function positive(n) {
  return Number.isSafeInteger(n) && n > 0
}

function parse(line) {
  if (!line.startsWith(route + ":") || Buffer.byteLength(line) > 352 * 1024) return undefined
  const value = JSON.parse(line.slice(route.length + 1))
  if (
    !value ||
    Object.keys(value).length !== fields.length ||
    !fields.every((key) => Object.hasOwn(value, key))
  )
    return undefined
  const { action, tab, visit, serial, key, cols, rows, focused, input } = value
  if (
    !["open", "poll", "reply", "batch", "clear", "close"].includes(action) ||
    typeof tab !== "string" ||
    !/^terminal:[a-zA-Z0-9_-]{1,128}$/.test(tab) ||
    !positive(visit) ||
    !positive(serial) ||
    typeof key !== "string" ||
    key.length > 64 ||
    (action === "open") !== (key === "") ||
    !positive(cols) ||
    !positive(rows) ||
    rows > 1024 ||
    cols > 2048 ||
    typeof focused !== "boolean" ||
    typeof input !== "string" ||
    (action === "clear" && (!focused || input !== "")) ||
    (input !== "" && (["open", "close"].includes(action) || !focused)) ||
    (input === "" && ["reply", "batch"].includes(action))
  )
    return undefined
  const bytes = Buffer.from(input, "base64")
  const batch = action === "batch"
  if (
    batch !== bytes.length > 32768 ||
    bytes.length > 262156 ||
    !isUtf8(bytes) ||
    bytes.toString("base64") !== input
  )
    return undefined
  return { action, tab, visit, serial, key, cols, rows, focused, bytes }
}

async function transmit(stream, bytes, claim) {
  let offset = 0
  while (offset < bytes.length) {
    let end = Math.min(bytes.length, offset + 32768)
    while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
    const status = await stream.send(bytes.subarray(offset, end), claim)
    if (status !== "sent") return offset === 0 ? status : "unconfirmed"
    offset = end
  }
  return "sent"
}

function encode(frames) {
  const size = frames.reduce((sum, frame) => sum + 5 + frame.data.length, 0)
  const data = Buffer.alloc(size)
  let offset = 0
  for (const frame of frames) {
    let code = 1
    if (frame.kind === "reset") code = 2
    else if (frame.kind === "replay") code = 3
    data[offset] = code
    data.writeUInt32BE(frame.data.length, offset + 1)
    offset += 5
    offset += frame.data.copy(data, offset)
  }
  return data.toString("base64")
}

function result(session, status, data = "", more = false) {
  const { visit, serial, key } = session
  return {
    route,
    ok: ["ready", "closed", "exited"].includes(status),
    console: { visit, serial, key, status, data, more }
  }
}

export function liveTerminal(connection, owners, verify, attach, onVisit) {
  const sessions = new Map()
  let foreground
  let busy = false
  let lastVisit = 0

  function end(session) {
    if (sessions.get(session.tab) !== session) return
    sessions.delete(session.tab)
    if (foreground === session) foreground = undefined
    clearTimeout(session.expiry)
    session.stream.close()
  }

  function closeAll() {
    for (const session of sessions.values()) end(session)
  }

  connection.signal.addEventListener("abort", closeAll, { once: true })

  function checkOwner(tab, owner) {
    connection.signal.throwIfAborted()
    if (owners.get(tab) !== owner) throw new Error("Terminal changed")
  }

  function checkSession(session) {
    checkOwner(session.tab, session.owner)
    if (sessions.get(session.tab) !== session) throw new Error("Terminal closed")
  }

  async function current(session) {
    checkSession(session)
    await verify(session.tab, session.owner)
    checkSession(session)
  }

  async function start({ tab, visit, serial }) {
    const owner = owners.get(tab)
    const replaced = sessions.get(tab)
    if (!owner || visit <= lastVisit) return undefined
    if (!replaced && sessions.size >= maxStreams) return undefined
    lastVisit = visit
    if (replaced) end(replaced)

    await verify(tab, owner)
    checkOwner(tab, owner)
    const target = await attach(owner)
    await verify(tab, owner)
    checkOwner(tab, owner)

    const session = { tab, owner, key: randomUUID(), visit, serial, checked: 0 }
    session.stream = terminalStream(connection, target, () => current(session))
    sessions.set(tab, session)
    return session
  }

  function hide(session) {
    session.stream.focus(false)
    if (foreground === session) foreground = undefined
  }

  async function verifyForeground(previous) {
    try {
      await current(previous)
    } catch {
      end(previous)
    }
  }

  async function configure(session, { action, cols, rows, focused }) {
    const opening = action === "open"
    const resized = session.cols !== cols || session.rows !== rows
    const gainingFocus = focused && foreground !== session
    const hiding = !focused && (opening || foreground === session)
    if (!resized && !gainingFocus && !hiding) return

    if (!opening) await current(session)
    if (gainingFocus && foreground && streamReady(session)) await verifyForeground(foreground)
    checkSession(session)
    if (!streamReady(session)) return

    if (gainingFocus && foreground) hide(foreground)
    if (hiding) hide(session)
    if (resized) session.stream.resize(cols, rows)
    if (gainingFocus) {
      session.stream.focus(true)
      foreground = session
    }
    Object.assign(session, { cols, rows })
  }

  async function drain(session) {
    const { frames, status, more } = session.stream.drain()
    if (status !== "ready" && status !== "exited") {
      end(session)
      return result(session, "failed")
    }
    const now = performance.now()
    if (frames.length || now - session.checked >= checkInterval) {
      await current(session)
      session.checked = now
    }
    const done = status === "exited" && !more
    if (done) end(session)
    return result(session, done ? "exited" : "ready", encode(frames), more)
  }

  async function update(session, message) {
    const { action, bytes, serial } = message
    session.serial = serial
    if (action === "close") {
      end(session)
      return result(session, "closed")
    }

    checkSession(session)
    clearTimeout(session.expiry)
    session.expiry = setTimeout(end, idleTimeout, session).unref()
    await configure(session, message)
    if (bytes.length || action === "clear") {
      let status
      if (action === "clear") status = await session.stream.clear()
      else status = await transmit(session.stream, bytes, action !== "reply")
      if (status !== "sent") {
        end(session)
        return result(session, status)
      }
    }
    return drain(session)
  }

  return async (line) => {
    if (busy || connection.signal.aborted) return failed
    let message
    try {
      message = parse(line)
    } catch {
      return failed
    }
    if (!message) return failed

    busy = true
    let session
    try {
      if (message.action === "open") {
        session = await start(message)
        if (!session) return failed
        await session.stream.connect()
      } else {
        session = sessions.get(message.tab)
        if (!matches(session, message)) return failed
      }
      onVisit?.(message)
      return await update(session, message)
    } catch {
      if (session) end(session)
      return result(message, message.bytes.length ? "unconfirmed" : "changed")
    } finally {
      busy = false
    }
  }
}

function streamReady(session) {
  return session.stream.drain(0).status === "ready"
}

function matches(session, message) {
  return (
    session?.key === message.key &&
    session.visit === message.visit &&
    session.serial + 1 === message.serial
  )
}
