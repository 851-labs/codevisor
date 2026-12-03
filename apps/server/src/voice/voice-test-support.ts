import type {
  LiveApi,
  LiveConnection,
  LiveEvent,
  LiveSessionAnswer,
  LiveSessionConfig,
  LiveSessionRequest
} from "./live-api.js"

export interface FakeLiveConnection extends LiveConnection {
  readonly sent: Array<LiveEvent>
  readonly emit: (event: LiveEvent) => void
  readonly isClosed: () => boolean
}

export const makeFakeLiveConnection = (
  listenedTo: () => void = () => undefined
): FakeLiveConnection => {
  const sent: Array<LiveEvent> = []
  const eventListeners: Array<(event: LiveEvent) => void> = []
  const closeListeners: Array<() => void> = []
  let closed = false

  return {
    sent,
    send: (event) => {
      sent.push(event)
    },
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
    }
  }
}

const nextAnswer = (): ((request: LiveSessionRequest) => LiveSessionAnswer) => {
  let count = 0
  return () => {
    count += 1
    return { sessionId: `live_${count}`, sdp: `answer-${count}` }
  }
}

export const heard = (delta: string): LiveEvent => ({
  type: "session.input_transcript.delta",
  delta
})

export const handedOff = (id: string): LiveEvent => ({
  type: "session.delegation.created",
  delegation: { id, type: "delegation", target: "client" }
})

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
