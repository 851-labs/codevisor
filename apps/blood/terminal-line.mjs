import { randomUUID } from "node:crypto"

import { validId } from "./records.mjs"

const keys = new Map([
  ["Up", "\u001b[A"],
  ["Down", "\u001b[B"],
  ["Left", "\u001b[D"],
  ["Right", "\u001b[C"],
  ["Tab", "\t"],
  ["Esc", "\u001b"],
  ["Space", " "],
  ["Backspace", "\u007f"],
  ["Ctrl-C", "\u0003"],
  ["Ctrl-D", "\u0004"],
  ["Return", "\r"]
])

export function parseTerminalInput(route) {
  if (Buffer.byteLength(route) > 8192) return undefined
  const input = JSON.parse(route.slice("@terminal-input:".length))
  if (!validId(input?.ticket) || Object.keys(input).length !== 2) return undefined
  if (Object.hasOwn(input, "key")) {
    const data = keys.get(input.key)
    return data ? { ticket: input.ticket, keys: true, data } : undefined
  }
  const { text } = input
  if (
    typeof text !== "string" ||
    !text.trim() ||
    Buffer.byteLength(text) > 4096 ||
    !text.isWellFormed()
  )
    return undefined
  if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(text)) return undefined
  return { ticket: input.ticket, keys: false, data: text + "\r" }
}

export function sendTerminalInput({ port, signal, terminal }, runtime, input, verify) {
  const { terminalId, nextOutputSeq } = runtime
  if (
    !validId(terminalId) ||
    !Number.isSafeInteger(nextOutputSeq) ||
    nextOutputSeq < 1 ||
    (terminal !== undefined
      ? typeof terminal !== "function" || port !== undefined
      : !Number.isSafeInteger(port) || port < 1 || port > 65535)
  )
    throw new Error("Invalid terminal")
  const lifetime = AbortSignal.any([signal, AbortSignal.timeout(7000)])
  lifetime.throwIfAborted()
  const path =
    "/v1/terminals/" + terminalId + "/socket?protocol=2&lastOutputSeq=" + (nextOutputSeq - 1)
  const url = terminal ? path : "ws://127.0.0.1:" + port + path
  const socket = terminal ? terminal(url) : new WebSocket(url)
  socket.binaryType = "arraybuffer"
  return new Promise((resolve) => {
    let state = "opening"
    function finish(status) {
      if (state === "done") return
      state = "done"
      lifetime.removeEventListener("abort", failed)
      resolve(status)
      socket.close()
    }
    function failed() {
      finish(state === "sent" ? "uncertain" : "changed")
    }
    async function deliver() {
      await verify()
      if (state !== "checking" || lifetime.aborted || socket.readyState !== 1 || socket.url !== url)
        return failed()
      state = "sent"
      socket.send(
        JSON.stringify({
          type: "input",
          clientId: randomUUID(),
          clientSeq: 1,
          claim: false,
          data: input
        })
      )
    }
    socket.addEventListener("error", failed)
    socket.addEventListener("close", failed)
    lifetime.addEventListener("abort", failed, { once: true })
    socket.addEventListener("message", ({ data }) => {
      if (state === "done") return
      if (typeof data !== "string") {
        if (
          state === "sent" &&
          data instanceof ArrayBuffer &&
          data.byteLength >= 9 &&
          [1, 2].includes(new Uint8Array(data)[0])
        )
          return
        return failed()
      }
      if (data.length > 1024) return failed()
      let frame
      try {
        frame = JSON.parse(data)
      } catch {
        return failed()
      }
      if (frame?.seq !== 0) return failed()
      if (state === "opening" && frame.type === "ready" && frame.protocol === 2) {
        state = "ready"
        return
      }
      if (
        state === "ready" &&
        frame.type === "size" &&
        [frame.cols, frame.rows].every((n) => Number.isSafeInteger(n) && n > 0)
      ) {
        state = "checking"
        void deliver().catch(failed)
        return
      }
      if (state === "sent" && frame.type === "ack" && frame.clientSeq === 1) return finish("sent")
      failed()
    })
  })
}
