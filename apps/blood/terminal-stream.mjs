import { isUtf8 } from "node:buffer"
import { randomUUID } from "node:crypto"

import { validId } from "./records.mjs"

const deadline = 7000
const pingInterval = 5000
const maxInput = 32768
const maxPendingBytes = 256 * 1024
const maxPendingFrames = 1024
const maxOutputBytes = 8 * 1024 * 1024
const maxOutputFrames = 8192
const headerBytes = 9
const maxControlLength = 1024

export function terminalStream(
  { port, signal, terminal },
  { terminalId, nextOutputSeq = 0 },
  verify
) {
  const url = endpoint(port, terminalId, terminal)
  if (!Number.isSafeInteger(nextOutputSeq) || nextOutputSeq < 0) throw new Error("Invalid terminal")
  if (!(signal instanceof AbortSignal) || typeof verify !== "function")
    throw new Error("Invalid terminal")
  const output = outputQueue(nextOutputSeq)
  const clientId = randomUUID()
  const pending = new Map()
  const queue = []
  let clientSeq = 0
  let pendingBytes = 0
  let state = "idle"
  let connection
  let socket
  let timer
  let ping
  let exit
  let size
  let focused
  let shuttingDown = false

  async function connect() {
    if (connection) return connection.promise
    if (state === "ready") return undefined
    if (state !== "idle") throw new Error("Terminal unavailable")

    connection = Promise.withResolvers()
    const { promise } = connection
    state = "opening"
    try {
      if (signal.aborted) close()
      else open()
    } catch {
      fail()
    }
    return promise
  }

  function open() {
    timer = setTimeout(fail, deadline)
    signal.addEventListener("abort", close, { once: true })
    socket = terminal ? terminal(url) : new WebSocket(url)
    socket.binaryType = "arraybuffer"
    socket.addEventListener("message", receive)
    socket.addEventListener("close", close)
    socket.addEventListener("error", fail)
  }

  function connecting() {
    return ["idle", "opening", "sizing", "checking"].includes(state)
  }

  function connected() {
    return !signal.aborted && socket.readyState === 1 && socket.url === url
  }

  function acceptsOutput() {
    return state === "checking" || state === "ready"
  }

  function receive({ data }) {
    if (!connected()) return fail()
    try {
      if (typeof data !== "string") {
        if (exit || !acceptsOutput()) return fail()
        output.append(data)
        return
      }
      if (data.length > maxControlLength) return fail()
      control(JSON.parse(data))
    } catch {
      fail()
    }
  }

  function control(frame) {
    if (exit && (!shuttingDown || !["ack", "pong"].includes(frame.type))) return fail()
    if (frame.type === "exit") return receiveExit(frame)
    if (frame.seq !== 0) return fail()
    if (state === "opening") {
      if (frame.type !== "ready" || frame.protocol !== 2) return fail()
      state = "sizing"
      return
    }
    if (frame.type === "size") return receiveSize(frame)
    if (state !== "ready") return fail()
    if (frame.type === "ack") return acknowledge(frame.clientSeq)
    if (frame.type === "pong" && ping !== undefined && frame.t === ping) return schedulePing()
    fail()
  }

  function receiveExit(frame) {
    if (!acceptsOutput() || !output.validExit(frame)) return fail()
    exit = frame
    if (state === "ready" && !shuttingDown) stop("exited")
  }

  function receiveSize({ cols, rows }) {
    if (!positive(cols) || !positive(rows)) return fail()
    if (state !== "sizing") return
    state = "checking"
    void accept().catch(fail)
  }

  async function accept() {
    await verify()
    if (state !== "checking" || !connected()) return fail()
    state = "ready"
    connection.resolve()
    connection = undefined
    if (exit) return stop("exited")

    schedulePing()
    if (size && focused !== false) enqueue(size)
    if (focused !== undefined) enqueue({ type: focused ? "focus" : "hide" })
  }

  function schedulePing() {
    clearTimeout(timer)
    ping = undefined
    timer = setTimeout(() => {
      if (!writable()) return fail()
      ping = performance.now()
      timer = setTimeout(fail, deadline)
      transmit({ type: "ping", t: ping })
    }, pingInterval)
  }

  function writable() {
    return state === "ready" && connected() && (socket.bufferedAmount ?? 0) <= maxPendingBytes
  }

  function transmit(frame) {
    try {
      socket.send(JSON.stringify(frame))
    } catch {
      fail()
    }
  }

  async function send(bytes, claim = true) {
    if (state !== "ready" || shuttingDown || !Buffer.isBuffer(bytes)) return "changed"
    if (!positive(bytes.length) || bytes.length > maxInput || !isUtf8(bytes)) return "changed"
    const result = Promise.withResolvers()
    const frame = { type: "input", data: bytes.toString("utf8") }
    if (!claim) frame.claim = false
    enqueue(frame, bytes.length, result.resolve)
    return result.promise
  }

  async function command(type) {
    if (state !== "ready" || shuttingDown || !focused) return "changed"
    const result = Promise.withResolvers()
    enqueue({ type }, 0, result.resolve)
    return result.promise
  }

  function resize(cols, rows) {
    if (!positive(cols) || !positive(rows)) return
    size = { type: "resize", cols, rows }
    if (state === "ready" && focused !== false) enqueue(size)
  }

  function focus(active) {
    if (typeof active !== "boolean") return
    const restore = active && focused === false && size
    focused = active
    if (state !== "ready") return
    if (restore) enqueue(size)
    enqueue({ type: active ? "focus" : "hide" })
  }

  function enqueue(frame, bytes = 0, resolve) {
    const full =
      pending.size + queue.length >= maxPendingFrames || pendingBytes + bytes > maxPendingBytes
    if (state !== "ready" || full) {
      resolve?.("changed")
      return fail()
    }
    pendingBytes += bytes
    queue.push({ frame, bytes, resolve, timeout: setTimeout(fail, deadline) })
    if (queue.length === 1) void dispatch().catch(fail)
  }

  async function dispatch() {
    while (queue.length) {
      const item = queue[0]
      if (item.resolve) await verify()
      if (shuttingDown || (item.frame.type !== "input" && item.resolve && !focused)) return fail()
      if (!writable()) return fail()
      queue.shift()
      clientSeq++
      if (item.frame.type === "close") shuttingDown = true
      pending.set(clientSeq, item)
      transmit({ ...item.frame, clientId, clientSeq })
    }
  }

  function acknowledge(seq) {
    const item = pending.get(seq)
    if (!item) return fail()
    pending.delete(seq)
    pendingBytes -= item.bytes
    clearTimeout(item.timeout)
    item.resolve?.("sent")
    if (item.frame.type === "close") stop("closed")
  }

  function drain(maxBytes = 131072) {
    if (connecting()) return { frames: [], status: "connecting", more: false }
    const batch = output.take(maxBytes)
    if (state === "exited" && exit.exitCode !== undefined) batch.exitCode = exit.exitCode
    return { ...batch, status: state }
  }

  function close() {
    stop("closed")
  }

  function fail() {
    stop("failed")
  }

  function stop(status) {
    if (!connecting() && state !== "ready") return
    if (connecting()) output.clear()
    state = status
    clearTimeout(timer)
    signal.removeEventListener("abort", close)
    connection?.reject(new Error("Terminal unavailable"))
    connection = undefined
    settleWrites()
    if (!socket) return
    socket.removeEventListener("message", receive)
    socket.removeEventListener("close", close)
    socket.removeEventListener("error", fail)
    socket.close()
  }

  function settleWrites() {
    for (const item of queue) {
      clearTimeout(item.timeout)
      item.resolve?.("changed")
    }
    queue.length = 0
    for (const item of pending.values()) {
      clearTimeout(item.timeout)
      item.resolve?.("unconfirmed")
    }
    pending.clear()
    pendingBytes = 0
  }

  return {
    connect,
    send,
    clear: () => command("clear"),
    terminate: () => command("close"),
    resize,
    focus,
    drain,
    close
  }
}

function positive(value) {
  return Number.isSafeInteger(value) && value > 0
}

function endpoint(port, id, terminal) {
  if (!validId(id)) throw new Error("Invalid terminal")
  const path = "/v1/terminals/" + id + "/socket?protocol=2&lastOutputSeq=0"
  if (typeof terminal === "function" && port === undefined) return path
  if (terminal !== undefined || !positive(port) || port > 65535) throw new Error("Invalid terminal")
  return new URL(path, "ws://127.0.0.1:" + port).href
}

function outputQueue(nextOutputSeq) {
  const queue = []
  let bytes = 0
  let last = 0
  let reset = false

  function append(data) {
    if (!(data instanceof ArrayBuffer) || data.byteLength < headerBytes)
      throw new Error("Invalid terminal frame")
    const view = new DataView(data)
    const type = view.getUint8(0)
    const seq = Number(view.getBigUint64(1))
    if (![1, 2].includes(type) || !positive(seq) || seq <= last)
      throw new Error("Invalid terminal sequence")
    const length = data.byteLength - headerBytes
    if (queue.length >= maxOutputFrames || bytes + length > maxOutputBytes)
      throw new Error("Terminal output overflow")

    last = seq
    reset = type === 2
    let kind = seq < nextOutputSeq ? "replay" : "output"
    if (reset) kind = "reset"
    bytes += length
    queue.push({ kind, data: Buffer.from(data, headerBytes) })
  }

  function validExit({ seq, exitCode }) {
    if (exitCode !== undefined && !Number.isSafeInteger(exitCode)) return false
    return positive(seq) && (seq === last + 1 || (reset && seq === last))
  }

  function take(limit) {
    const frames = []
    let remaining = positive(limit) ? limit : 0
    while (queue.length && remaining > 0) {
      const frame = queue[0]
      const count = Math.min(remaining, frame.data.length)
      bytes -= count
      remaining -= count
      if (count === frame.data.length) {
        frames.push(queue.shift())
        continue
      }
      frames.push({ kind: frame.kind, data: frame.data.subarray(0, count) })
      frame.data = frame.data.subarray(count)
      if (frame.kind === "reset") frame.kind = "replay"
    }
    return { frames, more: queue.length > 0 }
  }

  function clear() {
    queue.length = 0
    bytes = 0
  }

  return { append, validExit, take, clear }
}
