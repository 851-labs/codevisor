import { isUtf8 } from "node:buffer"
import { randomUUID } from "node:crypto"

import { terminalStream } from "./terminal-stream.mjs"

const route = "@terminal-live"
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
    !["open", "poll", "reply", "batch", "close"].includes(action) ||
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

export function liveTerminal(connection, owners, verify, attach) {
  let active
  let busy = false
  let lastVisit = 0

  function end() {
    if (!active) return
    clearTimeout(active.expiry)
    active.stream.close()
    active = undefined
  }

  connection.signal.addEventListener("abort", end, { once: true })

  async function start(message) {
    const { tab, visit, serial, cols, rows, focused } = message
    const owner = owners.get(tab)
    if (!owner || visit <= lastVisit) return failed
    lastVisit = visit
    end()
    await verify(tab, owner)
    const target = await attach(owner)
    await verify(tab, owner)
    connection.signal.throwIfAborted()
    const key = randomUUID()
    const current = async () => {
      if (owners.get(tab) !== owner || active?.key !== key) throw new Error("Terminal changed")
      await verify(tab, owner)
      if (active?.key !== key) throw new Error("Terminal closed")
    }
    const stream = terminalStream(connection, target, current)
    active = { tab, key, visit, serial, stream, current, cols, rows, focused, checked: 0 }
    stream.resize(cols, rows)
    stream.focus(focused)
    await stream.connect()
    active.expiry = setTimeout(end, 45000).unref()
    return drain(active)
  }

  async function drain(session) {
    const { frames, status, more } = session.stream.drain()
    if (status !== "ready" && status !== "exited") {
      end()
      return result(session, "failed")
    }
    const now = performance.now()
    if (frames.length || now - session.checked >= 1500) {
      await session.current()
      session.checked = now
    }
    const done = status === "exited" && !more
    if (done) end()
    return result(session, done ? "exited" : "ready", encode(frames), more)
  }

  async function update(session, message) {
    const { action, bytes, serial, cols, rows, focused } = message
    session.serial = serial
    if (action === "close") {
      end()
      return result(session, "closed")
    }
    session.expiry.refresh()
    const resized = session.cols !== cols || session.rows !== rows
    const changed = session.focused !== focused
    if (resized || changed) {
      await session.current()
      if (changed && !focused) session.stream.focus(false)
      if (resized) session.stream.resize(cols, rows)
      if (changed && focused) session.stream.focus(true)
      Object.assign(session, { cols, rows, focused })
    }
    if (bytes.length) {
      const status = await transmit(session.stream, bytes, action !== "reply")
      if (status !== "sent") {
        end()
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
    try {
      if (message.action === "open") return await start(message)
      if (
        !active ||
        active.key !== message.key ||
        active.visit !== message.visit ||
        active.tab !== message.tab ||
        message.serial !== active.serial + 1
      )
        return failed
      return await update(active, message)
    } catch {
      end()
      return result(message, message.bytes.length ? "unconfirmed" : "changed")
    } finally {
      busy = false
    }
  }
}
