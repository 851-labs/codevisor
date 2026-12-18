import { once } from "node:events"
import type { AddressInfo } from "node:net"

import { makeTerminalManager, type TerminalManagerService } from "@codevisor/terminal"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished } from "vitest"
import { WebSocket, WebSocketServer } from "ws"

import {
  attachTerminalSocket,
  BINARY_OUTPUT,
  BINARY_OUTPUT_RESET,
  coalesceDelayMs,
  encodeBinaryOutput,
  TerminalSocketSender,
  type TerminalSocketLike
} from "./terminal-socket.js"

const listeningPort = (server: { address(): string | AddressInfo | null }): number => {
  const address = server.address()
  if (address === null || typeof address === "string") throw new Error("not listening on TCP")
  return address.port
}

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined

class FakeSocket implements TerminalSocketLike {
  bufferedAmount = 0
  readonly sent: Array<string | Uint8Array> = []
  readonly callbacks: Array<() => void> = []
  send(data: string | Uint8Array, callback?: () => void): void {
    this.sent.push(data)
    if (callback !== undefined) this.callbacks.push(callback)
  }
}

const manualTimers = () => {
  const immediates: Array<() => void> = []
  const timeouts: Array<{ run: () => void; ms: number }> = []
  return {
    immediates,
    timeouts,
    timers: {
      immediate: (run: () => void) => immediates.push(run),
      timeout: (run: () => void, ms: number) => timeouts.push({ run, ms })
    }
  }
}

const textFrame = (data: string | Uint8Array | undefined): unknown => {
  if (typeof data !== "string") throw new Error("Expected a text frame")
  return JSON.parse(data)
}

const binaryFrame = (data: string | Uint8Array | undefined): Uint8Array => {
  if (!(data instanceof Uint8Array)) throw new Error("Expected a binary frame")
  return data
}

const decodeBinary = (frame: Uint8Array) => {
  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength)
  return {
    kind: view.getUint8(0),
    seq: Number(view.getBigUint64(1)),
    data: new TextDecoder().decode(frame.subarray(9))
  }
}

describe("terminal socket sender", () => {
  it("batches adjacent output and flushes it ahead of control frames", () => {
    const socket = new FakeSocket()
    const { immediates, timers } = manualTimers()
    const sender = new TerminalSocketSender(socket, {
      binary: false,
      lastOutputSeq: 0,
      resync: () => undefined,
      timers
    })
    sender.sink({ type: "output", seq: 1, data: "a" })
    sender.sink({ type: "output", seq: 2, data: "b" })
    expect(immediates).toHaveLength(1)
    immediates[0]!()
    sender.sink({ type: "output", seq: 3, data: "c" })
    sender.sink({ type: "exit", seq: 4, exitCode: 0 })
    immediates[1]!()
    expect(socket.sent.map(textFrame)).toEqual([
      { type: "output", seq: 2, data: "ab" },
      { type: "output", seq: 3, data: "c" },
      { type: "exit", seq: 4, exitCode: 0 }
    ])
    expect(sender.lastSentSeq).toBe(4)
  })

  it("encodes output as binary frames for protocol 2 and sends resets alone", () => {
    const socket = new FakeSocket()
    const sender = new TerminalSocketSender(socket, {
      binary: true,
      lastOutputSeq: 0,
      resync: () => undefined,
      timers: manualTimers().timers
    })
    sender.sink({ type: "output", seq: 9, data: "\u001bcscreen é", reset: true })
    sender.sink({ type: "error", seq: 0, message: "nope" })
    expect(decodeBinary(binaryFrame(socket.sent[0]))).toEqual({
      kind: BINARY_OUTPUT_RESET,
      seq: 9,
      data: "\u001bcscreen é"
    })
    expect(textFrame(socket.sent[1])).toEqual({ type: "error", seq: 0, message: "nope" })
    expect(decodeBinary(encodeBinaryOutput(2 ** 40, "x", false))).toEqual({
      kind: BINARY_OUTPUT,
      seq: 2 ** 40,
      data: "x"
    })
  })

  it("drops output for a backed-up socket and resyncs it once drained", () => {
    const socket = new FakeSocket()
    const { immediates, timers } = manualTimers()
    const resyncs: Array<number> = []
    const sender = new TerminalSocketSender(socket, {
      binary: false,
      lastOutputSeq: 5,
      resync: (seq) => resyncs.push(seq),
      highWater: 100,
      lowWater: 10,
      timers
    })
    sender.sink({ type: "output", seq: 6, data: "fits" })
    socket.bufferedAmount = 500
    immediates[0]!()
    sender.sink({ type: "output", seq: 7, data: "dropped" })
    sender.sink({ type: "exit", seq: 8 })
    expect(socket.sent).toHaveLength(1)
    socket.bufferedAmount = 50
    socket.callbacks[0]!()
    expect(resyncs).toEqual([])
    socket.bufferedAmount = 0
    socket.callbacks[0]!()
    expect(resyncs).toEqual([6])
    socket.callbacks[0]!()
    expect(resyncs).toEqual([6])
  })

  it("announces the PTY size only when it changes", () => {
    const socket = new FakeSocket()
    const sender = new TerminalSocketSender(socket, {
      binary: false,
      lastOutputSeq: 0,
      resync: () => undefined,
      timers: manualTimers().timers
    })
    sender.sink({ type: "size", seq: 0, cols: 80, rows: 24 })
    sender.sink({ type: "size", seq: 0, cols: 80, rows: 24 })
    sender.sink({ type: "size", seq: 0, cols: 100, rows: 24 })
    expect(socket.sent.map(textFrame)).toEqual([
      { type: "size", seq: 0, cols: 80, rows: 24 },
      { type: "size", seq: 0, cols: 100, rows: 24 }
    ])
  })

  it("delays output only on slow links", () => {
    expect(coalesceDelayMs(5)).toBe(0)
    expect(coalesceDelayMs(20)).toBe(0)
    expect(coalesceDelayMs(21)).toBe(11)
    expect(coalesceDelayMs(300)).toBe(40)
    const socket = new FakeSocket()
    const { timeouts, timers } = manualTimers()
    const sender = new TerminalSocketSender(socket, {
      binary: false,
      lastOutputSeq: 0,
      resync: () => undefined,
      timers
    })
    sender.setRoundTrip(100)
    sender.sink({ type: "output", seq: 1, data: "slow" })
    expect(timeouts.map((timeout) => timeout.ms)).toEqual([40])
    timeouts[0]!.run()
    expect(socket.sent).toHaveLength(1)
  })
})

const observeClientClosure = (client: WebSocket): (() => Promise<void>) => {
  const closed = Promise.withResolvers<void>()
  const errors: Array<Error> = []
  const onError = (error: Error): void => {
    errors.push(error)
  }
  if (client.readyState === WebSocket.CLOSED) closed.resolve()
  else {
    client.on("error", onError)
    client.once("close", () => {
      client.off("error", onError)
      closed.resolve()
    })
  }
  return async () => {
    await closed.promise
    if (errors.length > 0) throw new AggregateError(errors, "Terminal socket client failed")
  }
}

const connect = async (
  attach: (socket: WebSocket) => Promise<void>
): Promise<{
  client: WebSocket
  messages: Array<unknown>
  sizes: Array<unknown>
  serverClosed: Promise<void>
  received: (n: number) => Promise<void>
}> => {
  const server = new WebSocketServer({ port: 0 })
  let client: WebSocket | undefined
  let clientClosed: (() => Promise<void>) | undefined
  let attachmentStarted = false
  const attached = Promise.withResolvers<PromiseSettledResult<void>>()
  const serverClosed = Promise.withResolvers<void>()
  onTestFinished(async () => {
    const errors: Array<unknown> = []
    try {
      if (attachmentStarted) {
        const result = await attached.promise
        if (result.status === "rejected") errors.push(result.reason)
      }
    } finally {
      client?.terminate()
      for (const socket of server.clients) socket.terminate()
      const results = await Promise.allSettled([
        clientClosed?.(),
        new Promise<void>((resolve, reject) => {
          server.close((error) => (error === undefined ? resolve() : reject(error)))
        })
      ])
      for (const result of results) {
        if (result.status === "rejected") errors.push(result.reason)
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, "Terminal socket fixture cleanup failed")
  })
  server.once("connection", (socket) => {
    socket.once("close", () => serverClosed.resolve())
    attachmentStarted = true
    try {
      attach(socket).then(
        () => attached.resolve({ status: "fulfilled", value: undefined }),
        (reason: unknown) => attached.resolve({ status: "rejected", reason })
      )
    } catch (reason) {
      attached.resolve({ status: "rejected", reason })
    }
  })
  await once(server, "listening")
  const port = listeningPort(server)
  client = new WebSocket(`ws://127.0.0.1:${port}`)
  clientClosed = observeClientClosure(client)
  const messages: Array<unknown> = []
  const sizes: Array<unknown> = []
  const waiters: Array<{ count: number; resolve: () => void }> = []
  client.on("message", (data: Buffer, isBinary) => {
    const message: unknown = isBinary
      ? decodeBinary(new Uint8Array(data))
      : JSON.parse(data.toString())
    if (field(message, "type") === "size") {
      sizes.push(message)
      return
    }
    messages.push(message)
    for (const waiter of waiters.filter((candidate) => messages.length >= candidate.count)) {
      waiter.resolve()
    }
  })
  await once(client, "open")
  return {
    client,
    messages,
    sizes,
    serverClosed: serverClosed.promise,
    received: (count) =>
      messages.length >= count
        ? Promise.resolve()
        : new Promise<void>((resolve) => waiters.push({ count, resolve }))
  }
}

const phoneResize = (clientSeq: number) =>
  JSON.stringify({ type: "resize", clientId: "phone", clientSeq, cols: 40, rows: 10 })

describe("terminal socket", () => {
  it("keeps the first input when it arrives before the runner finishes subscribing", async () => {
    const manager = makeTerminalManager()
    const writes: string[] = []
    const handle = manager.registerExternalTerminal(
      { sessionId: "socket-early" },
      { write: (data) => writes.push(data), resize: () => undefined, kill: () => undefined }
    )
    const early = Promise.withResolvers<void>()
    const slow: TerminalManagerService = {
      ...manager,
      connectTerminal: (...args) =>
        Effect.flatMap(
          Effect.promise(() => early.promise),
          () => manager.connectTerminal(...args)
        )
    }
    const subscribed = Promise.withResolvers<void>()
    const { client, received } = await connect(async (socket) => {
      socket.once("message", () => early.resolve())
      await attachTerminalSocket(slow, handle.terminalId, { lastOutputSeq: 0, protocol: 1 }, socket)
      subscribed.resolve()
    })
    client.send(JSON.stringify({ type: "input", clientId: "desktop", clientSeq: 1, data: "pwd\r" }))
    await subscribed.promise
    client.send(JSON.stringify({ type: "ping", t: 1 }))
    await received(1)
    expect(writes).toEqual(["pwd\r"])
  })

  it("streams binary output, answers pings, and reports bad frames", async () => {
    const manager = makeTerminalManager()
    const handle = manager.registerExternalTerminal(
      { sessionId: "socket-1" },
      {
        write: () => undefined,
        resize: () => undefined,
        kill: () => undefined
      }
    )
    handle.output("history")
    const { client, messages, sizes, received } = await connect((socket) =>
      attachTerminalSocket(manager, handle.terminalId, { lastOutputSeq: 0, protocol: 2 }, socket)
    )
    await received(2)
    client.send(JSON.stringify({ type: "ping", t: 42, srtt: 120 }))
    await received(3)
    handle.output("live")
    await received(4)
    client.send("{")
    client.send("null")
    client.send(JSON.stringify({ type: "ping" }))
    client.send(JSON.stringify({ type: "input" }))
    client.send(JSON.stringify({ type: "ping", t: 7 }))
    await received(9)
    expect(messages.slice(0, 4)).toEqual([
      { type: "ready", seq: 0, protocol: 2 },
      { kind: BINARY_OUTPUT, seq: 1, data: "history" },
      { type: "pong", seq: 0, t: 42 },
      { kind: BINARY_OUTPUT, seq: 2, data: "live" }
    ])
    expect(messages.slice(4).map((message) => field(message, "type"))).toEqual([
      "error",
      "error",
      "error",
      "error",
      "pong"
    ])
    expect(sizes).toEqual([{ type: "size", seq: 0, cols: 80, rows: 24 }])
  })

  it("rejects unknown terminals and resyncs a client that fell behind", async () => {
    const manager = makeTerminalManager()
    const missing = await connect((socket) =>
      attachTerminalSocket(manager, "missing", { lastOutputSeq: 0, protocol: 1 }, socket)
    )
    await missing.received(1)
    expect(missing.messages[0]).toMatchObject({ type: "error" })

    const handle = manager.registerExternalTerminal(
      { sessionId: "socket-2" },
      {
        write: () => undefined,
        resize: () => undefined,
        kill: () => undefined
      }
    )
    const resynced = Promise.withResolvers<void>()
    const observed: TerminalManagerService = {
      ...manager,
      connectTerminal: (terminalId, lastOutputSeq, sink) =>
        Effect.map(manager.connectTerminal(terminalId, lastOutputSeq, sink), (disconnect) => {
          if (lastOutputSeq === 1) resynced.resolve()
          return disconnect
        })
    }
    const { messages, received } = await connect((socket) =>
      attachTerminalSocket(
        observed,
        handle.terminalId,
        { lastOutputSeq: 0, protocol: 1, flowControl: { highWater: -1, lowWater: Infinity } },
        socket
      )
    )
    handle.output("one")
    await received(1)
    await resynced.promise
    handle.output("two")
    await received(2)
    expect(messages).toEqual([
      { type: "output", seq: 1, data: "one" },
      { type: "output", seq: 2, data: "two" }
    ])
  })

  it("releases a client's size only once its last socket closes", async () => {
    const manager = makeTerminalManager()
    const released: Array<[string, string]> = []
    const done = Promise.withResolvers<void>()
    const spy = {
      ...manager,
      releaseClient: (terminalId: string, clientId: string) => {
        released.push([terminalId, clientId])
        done.resolve()
      }
    }
    const handle = manager.registerExternalTerminal(
      { sessionId: "socket-3" },
      {
        write: () => undefined,
        resize: () => undefined,
        kill: () => undefined
      }
    )
    const attach = (socket: WebSocket) =>
      attachTerminalSocket(spy, handle.terminalId, { lastOutputSeq: 0, protocol: 2 }, socket)
    const old = await connect(attach)
    old.client.send(phoneResize(1))
    old.client.send(JSON.stringify({ type: "hide", clientId: "phone", clientSeq: 2 }))
    const current = await connect(attach)
    current.client.send(phoneResize(3))
    await Promise.all([old.received(3), current.received(2)])
    expect(old.messages[0]).toEqual({ type: "ready", seq: 0, protocol: 2 })
    expect(old.messages.slice(1)).toHaveLength(2)
    expect(old.messages.slice(1)).toEqual(
      expect.arrayContaining([
        { type: "ack", seq: 0, clientSeq: 1 },
        { type: "ack", seq: 0, clientSeq: 2 }
      ])
    )
    expect(current.messages).toEqual([
      { type: "ready", seq: 0, protocol: 2 },
      { type: "ack", seq: 0, clientSeq: 3 }
    ])
    old.client.close()
    await old.serverClosed
    expect(released).toEqual([])
    current.client.close()
    await Promise.all([current.serverClosed, done.promise])
    expect(released).toEqual([[handle.terminalId, "phone"]])
  })

  it("drops the client's socket when its terminal's connection is lost, as a server restart would", async () => {
    const manager = makeTerminalManager()
    const handle = manager.registerExternalTerminal(
      { sessionId: "socket-4" },
      { write: () => undefined, resize: () => undefined, kill: () => undefined }
    )
    let loseConnection: (() => void) | undefined
    const losing: TerminalManagerService = {
      ...manager,
      connectTerminal: (terminalId, lastOutputSeq, sink, lost) => {
        loseConnection = lost
        return manager.connectTerminal(terminalId, lastOutputSeq, sink)
      }
    }
    const { client, received } = await connect((socket) =>
      attachTerminalSocket(losing, handle.terminalId, { lastOutputSeq: 0, protocol: 2 }, socket)
    )
    await received(1)
    const closed = once(client, "close")

    loseConnection?.()

    const [code] = await closed
    expect(code).toBe(1006)
  })
})
