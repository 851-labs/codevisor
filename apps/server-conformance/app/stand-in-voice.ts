import { createServer } from "node:http"

import { expect, onTestFinished, vi } from "vitest"
import { type WebSocket, WebSocketServer } from "ws"

import { parsed, portOf } from "./reading.js"
import { PATIENCE } from "./tool-machine.js"

export type LiveEvent = Readonly<Record<string, unknown>>

export interface StandInLine {
  readonly path: string
  readonly key: string | undefined
  readonly heard: ReadonlyArray<LiveEvent>
  readonly say: (event: LiveEvent) => void
  readonly isOpen: () => boolean
  readonly until: (type: string) => Promise<LiveEvent>
}

export interface StandInVoice {
  readonly address: string
  readonly calls: ReadonlyArray<{ readonly key: string | undefined; readonly body: LiveEvent }>
  readonly line: (at: number) => Promise<StandInLine>
  readonly refuse: (status: number, message: string) => void
}

const PLACE = "/v1/live/sessions"

export const openVoice = async (): Promise<StandInVoice> => {
  const calls: Array<{ key: string | undefined; body: LiveEvent }> = []
  const lines: Array<StandInLine> = []
  let refusal: { status: number; message: string } | undefined
  const server = createServer((request, response) => {
    let text = ""
    request.on("data", (chunk) => (text += chunk))
    request.on("end", () => {
      calls.push({ key: request.headers.authorization, body: parsed<LiveEvent>(text) })
      const body =
        refusal === undefined
          ? {
              session: { id: `live ${calls.length}` },
              transport: { sdp: `answer-${calls.length}` }
            }
          : { error: { message: refusal.message } }
      response
        .writeHead(refusal?.status ?? 200, { "content-type": "application/json" })
        .end(JSON.stringify(body))
    })
  })
  const sockets = new WebSocketServer({ server })
  sockets.on("connection", (socket, request) =>
    lines.push(lineOver(socket, request.url ?? "", request.headers.authorization))
  )
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    for (const socket of sockets.clients) socket.terminate()
    server.closeAllConnections()
    server.close()
  })
  return {
    address: `http://127.0.0.1:${portOf(server)}${PLACE}`,
    calls,
    line: (at) =>
      vi.waitFor(() => {
        const line = lines[at]
        if (line === undefined) throw new Error(`Line ${at} was never opened`)
        return line
      }, PATIENCE),
    refuse: (status, message) => (refusal = { status, message })
  }
}

const lineOver = (socket: WebSocket, path: string, key: string | undefined): StandInLine => {
  const heard: Array<LiveEvent> = []
  socket.on("message", (data: Buffer) => heard.push(parsed<LiveEvent>(data.toString())))
  return {
    path,
    key,
    heard,
    say: (event) => socket.send(JSON.stringify(event)),
    isOpen: () => socket.readyState === socket.OPEN,
    until: (type) =>
      vi.waitFor(() => {
        const found = heard.findLast((event) => event["type"] === type)
        expect(found, type).toBeDefined()
        return found!
      }, PATIENCE)
  }
}
