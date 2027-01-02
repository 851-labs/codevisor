import { field } from "../unknown-values.js"
import type {
  LiveApi,
  LiveConnection,
  LiveEvent,
  LiveSessionAnswer,
  LiveSessionConfig,
  LiveSessionRequest
} from "./live-api.js"
import { MESSAGE_BOT_TOOL } from "./voice-session.js"

export interface FakeLiveConnection extends LiveConnection {
  readonly sent: Array<LiveEvent>
  readonly emit: (event: LiveEvent) => void
  readonly isClosed: () => boolean
  readonly whenSent: (type: string) => Promise<void>
}

export const makeFakeLiveConnection = (
  listenedTo: () => void = () => undefined
): FakeLiveConnection => {
  const sent: Array<LiveEvent> = []
  const eventListeners: Array<(event: LiveEvent) => void> = []
  const closeListeners: Array<() => void> = []
  const awaited = new Map<string, Array<() => void>>()
  let closed = false

  return {
    sent,
    send: (event) => {
      sent.push(event)
      for (const resume of awaited.get(String(event["type"])) ?? []) resume()
      awaited.delete(String(event["type"]))
    },
    whenSent: (type) =>
      new Promise((resume) => {
        awaited.set(type, [...(awaited.get(type) ?? []), resume])
      }),
    onEvent: (listener) => {
      eventListeners.push(listener)
      listenedTo()
    },
    onClose: (listener) => {
      closeListeners.push(listener)
    },
    close: () => {
      if (closed) return

      closed = true
      for (const listener of closeListeners) listener()
    },
    emit: (event) => {
      for (const listener of eventListeners) listener(event)
    },
    isClosed: () => closed
  }
}

export interface FakeLiveApi extends LiveApi {
  readonly sessions: Array<LiveSessionRequest>
  readonly opened: Array<LiveSessionConfig>
  readonly connections: Array<FakeLiveConnection>
  readonly inUse: (index: number) => Promise<FakeLiveConnection>
}

export const makeFakeLiveApi = (
  answer: (request: LiveSessionRequest) => LiveSessionAnswer = nextAnswer()
): FakeLiveApi => {
  const sessions: Array<LiveSessionRequest> = []
  const connections: Array<FakeLiveConnection> = []
  const opened: Array<LiveSessionConfig> = []
  const used = new Set<FakeLiveConnection>()
  const waiting: Array<() => void> = []
  const connect = (): Promise<FakeLiveConnection> => {
    const connection = makeFakeLiveConnection(() => {
      used.add(connection)
      for (const resume of waiting.splice(0)) resume()
    })
    connections.push(connection)
    return Promise.resolve(connection)
  }
  const inUse = async (index: number): Promise<FakeLiveConnection> => {
    while (true) {
      const connection = connections[index]
      if (connection !== undefined && used.has(connection)) return connection

      await new Promise<void>((resume) => waiting.push(resume))
    }
  }

  return {
    sessions,
    connections,
    opened,
    inUse,
    createSession: (request) => {
      sessions.push(request)
      return Promise.resolve(answer(request))
    },
    attach: connect,
    open: (_apiKey, session) => {
      opened.push(session)
      return connect()
    },
    transcribe: connect
  }
}

const nextAnswer = (): ((request: LiveSessionRequest) => LiveSessionAnswer) => {
  let count = 0
  return () => {
    count += 1
    return { sessionId: `live_${count}`, sdp: `answer-${count}` }
  }
}

export const toolCalled = (
  callId: string,
  input: unknown,
  name: string = MESSAGE_BOT_TOOL
): LiveEvent => ({
  type: "response.event",
  delegation_id: "item_1",
  event: {
    type: "response.output_item.done",
    item: { type: "function_call", call_id: callId, name, arguments: JSON.stringify(input) }
  }
})

export const toolOutputs = (
  connection: FakeLiveConnection
): ReadonlyArray<readonly [unknown, unknown]> =>
  connection.sent
    .filter((event) => event["type"] === "response.item.create")
    .map((event) => field(event, "item"))
    .map((item) => [field(item, "call_id"), JSON.parse(String(field(item, "output")))])

export const spoken = (
  connection: FakeLiveConnection
): ReadonlyArray<readonly [unknown, unknown]> =>
  connection.sent
    .filter((event) => event["type"] === "session.commentary.append")
    .map((event) => [event["delegation_id"], event["content"]])

export const said = (delta: string): LiveEvent => ({
  type: "session.output_transcript.delta",
  delta
})

export const sounded = (samples: ReadonlyArray<number>): LiveEvent => ({
  type: "session.output_audio.delta",
  delta: Buffer.from(Int16Array.from(samples).buffer).toString("base64")
})
