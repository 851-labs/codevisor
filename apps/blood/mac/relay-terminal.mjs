import {
  MAX_CHUNK_BYTES,
  WS_CHANNEL_TYPE,
  encodeWsFrames,
  parseWsFrame
} from "../../../packages/cloud-client/src/cloud-proxy.ts"

const maximum = 8 * 1024 * 1024 + 9
const terminalPath =
  /^\/v1\/terminals\/[A-Za-z0-9_-]{1,128}\/socket\?protocol=2&lastOutputSeq=(?:0|[1-9][0-9]{0,15})$/

function check(ok) {
  if (!ok) throw new Error("Remote terminal unavailable.")
}

function output() {
  const pieces = []
  let total = 0
  return (value) => {
    if (value?.kind === "text") {
      const frame = parseWsFrame(value)
      check(!pieces.length && frame && frame.data.length <= 1024)
      return frame.data
    }
    check(
      typeof value?.data === "string" && value.data.length <= Math.ceil((MAX_CHUNK_BYTES * 4) / 3)
    )
    const more = value.kind === "part"
    check(more || value.kind === (pieces.length ? "binary-end" : "binary"))
    const part = parseWsFrame({ kind: "binary", data: value.data })?.data
    check(part && part.byteLength > 0 && part.byteLength <= MAX_CHUNK_BYTES)
    const bytes = Buffer.from(part.buffer, part.byteOffset, part.byteLength)
    check(bytes.toString("base64url") === value.data)
    total += bytes.length
    check(total <= maximum && pieces.length < 64)
    pieces.push(bytes)
    if (more) return undefined
    const frame = new Uint8Array(total)
    let offset = 0
    for (const piece of pieces) {
      frame.set(piece, offset)
      offset += piece.length
    }
    pieces.length = 0
    total = 0
    return frame.buffer
  }
}

export function relayTerminal(opener, target, path, buffered) {
  check(
    typeof path === "string" &&
      terminalPath.test(path) &&
      Number.isSafeInteger(Number(path.slice(path.lastIndexOf("=") + 1)))
  )
  const channel = opener.open(target, WS_CHANNEL_TYPE, { path })
  const socket = new EventTarget()
  const receive = output()
  let active = true
  let timer

  function finish(event) {
    if (!active) return
    active = false
    clearTimeout(timer)
    channel.onData = null
    channel.onEnded = null
    try {
      channel.close()
    } catch {}
    socket.dispatchEvent(new Event(event))
  }

  channel.onEnded = () => finish("close")
  channel.onData = (value) => {
    try {
      const data = receive(value)
      if (data === undefined) {
        timer ??= setTimeout(() => finish("error"), 7000)
        timer.unref()
        return
      }
      clearTimeout(timer)
      timer = undefined
      socket.dispatchEvent(new MessageEvent("message", { data }))
    } catch {
      finish("error")
    }
  }

  return Object.defineProperties(socket, {
    url: { value: path },
    readyState: { get: () => (active ? 1 : 3) },
    bufferedAmount: { get: buffered },
    close: { value: () => finish("close") },
    send: {
      value(text) {
        check(
          active &&
            typeof text === "string" &&
            text.length > 0 &&
            Buffer.byteLength(text) <= MAX_CHUNK_BYTES
        )
        const frames = encodeWsFrames(text)
        check(frames.length === 1 && frames[0].kind === "text")
        channel.send(frames[0])
      }
    }
  })
}
