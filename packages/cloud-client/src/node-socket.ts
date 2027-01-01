import { WebSocket } from "ws"

import type { CloudSocket } from "./machine-socket.js"

export const nodeSocketFactory = (url: string, headers: Record<string, string>): CloudSocket => {
  const socket = new WebSocket(url, { headers })
  let stream: import("node:net").Socket | undefined
  socket.on("upgrade", (response) => {
    stream = response.socket
  })
  const adapted: CloudSocket = {
    get bufferedAmount() {
      return socket.bufferedAmount
    },
    get bytesRead() {
      return stream?.bytesRead ?? 0
    },
    send: (data) => socket.send(data),
    close: (code, reason) => socket.close(code, reason),
    terminate: () => socket.terminate(),
    onopen: null,
    onmessage: null,
    onclose: null,
    onrejected: null
  }
  socket.on("open", () => adapted.onopen?.())
  socket.on("unexpected-response", (request, response) => {
    response.resume()
    request.destroy()
    adapted.onrejected?.(response.statusCode ?? 0)
  })
  socket.on("message", (data, isBinary) => {
    try {
      const bytes = rawBytes(data)
      adapted.onmessage?.(isBinary ? new Uint8Array(bytes) : bytes.toString())
    } catch {
      socket.close(1011, "message handler failed")
    }
  })
  socket.on("close", (code) => adapted.onclose?.(code))
  socket.on("error", () => undefined)
  return adapted
}

const rawBytes = (data: WebSocket.RawData): Buffer => {
  if (Array.isArray(data)) return Buffer.concat(data)
  if (data instanceof ArrayBuffer) return Buffer.from(data)
  return data
}
