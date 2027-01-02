import { WebSocket } from "ws"

import { rawDataBytes } from "../infra/ws-raw-data.js"
import { HttpFailure } from "../server-context.js"
import { field, isRecord, stringField } from "../unknown-values.js"

export type LiveEvent = Readonly<Record<string, unknown>>

export interface LiveMessage {
  readonly type: "message"
  readonly role: "developer" | "user" | "assistant"
  readonly content: ReadonlyArray<{
    readonly type: "input_text" | "output_text"
    readonly text: string
  }>
}

export interface LiveSessionConfig {
  readonly model: string
  readonly instructions: string
  readonly input: ReadonlyArray<LiveMessage>
  readonly audio: { readonly output: { readonly voice: string } }
  readonly delegation?: LiveDelegation
}

export interface LiveDelegation {
  readonly type: "responses"
  readonly responses: {
    readonly model: string
    readonly instructions: string
    readonly tools: ReadonlyArray<LiveFunctionTool>
    readonly tool_choice: "auto"
    readonly parallel_tool_calls: false
  }
}

export interface LiveFunctionTool {
  readonly type: "function"
  readonly name: string
  readonly description: string
  readonly parameters: Readonly<Record<string, unknown>>
  readonly strict: true
}

export interface LiveSessionRequest {
  readonly apiKey: string
  readonly session: LiveSessionConfig
  readonly sdp: string
}

export interface LiveSessionAnswer {
  readonly sessionId: string
  readonly sdp: string
}

export interface LiveConnection {
  readonly send: (event: LiveEvent) => void
  readonly onEvent: (listener: (event: LiveEvent) => void) => void
  readonly onClose: (listener: () => void) => void
  readonly close: () => void
}

export interface LiveApi {
  readonly createSession: (request: LiveSessionRequest) => Promise<LiveSessionAnswer>
  readonly attach: (apiKey: string, sessionId: string) => Promise<LiveConnection>
  readonly open: (apiKey: string, session: LiveSessionConfig) => Promise<LiveConnection>
  readonly transcribe: (apiKey: string) => Promise<LiveConnection>
}

const OPENAI_HTTP = "https://api.openai.com/v1/live/sessions"
const OPENAI_SOCKET = "wss://api.openai.com/v1/live/sessions"
const OPENAI_TRANSCRIPTION = "wss://api.openai.com/v1/realtime?intent=transcription"

export const openAiLiveApi: LiveApi = {
  createSession: async ({ apiKey, session, sdp }) => {
    const response = await fetch(OPENAI_HTTP, {
      method: "POST",
      headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ session, transport: { type: "webrtc", sdp } })
    })
    const body: unknown = await response.json().catch(() => undefined)
    if (!response.ok) throw refusal(response.status, body)

    return sessionAnswer(body)
  },
  attach: (apiKey, sessionId) =>
    opened(
      new WebSocket(`${OPENAI_SOCKET}/${encodeURIComponent(sessionId)}/attach`, {
        headers: { authorization: `Bearer ${apiKey}` }
      })
    ),
  open: async (apiKey, session) => {
    const socket = new WebSocket(OPENAI_SOCKET, { headers: { authorization: `Bearer ${apiKey}` } })
    return started(await opened(socket), session)
  },
  transcribe: (apiKey) =>
    opened(new WebSocket(OPENAI_TRANSCRIPTION, { headers: { authorization: `Bearer ${apiKey}` } }))
}

const started = (connection: LiveConnection, session: LiveSessionConfig): Promise<LiveConnection> =>
  new Promise((resolve, reject) => {
    connection.onEvent((event) => {
      if (event["type"] === "session.started") resolve(connection)
      if (event["type"] === "error") reject(refusal(502, event))
    })
    connection.onClose(() =>
      reject(new HttpFailure(502, "OpenAI closed the session before it began"))
    )
    connection.send({ type: "session.start", session })
  })

const sessionAnswer = (body: unknown): LiveSessionAnswer => {
  const sessionId = stringField(field(body, "session"), "id")
  const sdp = stringField(field(body, "transport"), "sdp")
  if (sessionId === undefined || sdp === undefined) {
    throw new HttpFailure(502, "OpenAI started the call without an answer the app can use")
  }
  return { sessionId, sdp }
}

const refusal = (status: number, body: unknown): HttpFailure => {
  const detail = stringField(field(body, "error"), "message") ?? `status ${status}`
  if (status === 401) return new HttpFailure(409, `OpenAI didn't accept the API key: ${detail}`)
  return new HttpFailure(502, `OpenAI couldn't start the session: ${detail}`)
}

const opened = (socket: WebSocket): Promise<LiveConnection> =>
  new Promise((resolve, reject) => {
    socket.once("open", () => resolve(connectionOver(socket)))
    socket.once("error", (cause) =>
      reject(new HttpFailure(502, `Couldn't reach OpenAI's voice service: ${cause.message}`))
    )
  })

const connectionOver = (socket: WebSocket): LiveConnection => {
  socket.on("error", () => socket.close())
  return {
    send: (event) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(event))
    },
    onEvent: (listener) => {
      socket.on("message", (data) => {
        const event = parsedEvent(rawDataBytes(data).toString("utf8"))
        if (event !== undefined) listener(event)
      })
    },
    onClose: (listener) => {
      socket.once("close", listener)
    },
    close: () => socket.close()
  }
}

const parsedEvent = (text: string): LiveEvent | undefined => {
  try {
    const value: unknown = JSON.parse(text)
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}
