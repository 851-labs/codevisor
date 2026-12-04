import { describe, expect, it, vi } from "vitest"

import type { RunnerTransport } from "./protocol.js"
import { acceptChannels, openClientChannel } from "./resumable-channel.js"
import { memoryTransportPair } from "./test-support.js"

interface Network {
  readonly dial: () => RunnerTransport
  readonly drop: () => void
  readonly restartRunner: () => void
  readonly served: Array<RunnerTransport>
}

const network = (options: { readonly limitBytes?: number } = {}): Network => {
  const served: Array<RunnerTransport> = []
  const open: Array<RunnerTransport> = []
  let acceptor = acceptChannels((channel) => served.push(channel), options)
  return {
    served,
    dial: () => {
      const [client, runner] = memoryTransportPair()
      open.push(runner)
      acceptor.accept(runner)
      return client
    },
    drop: () => {
      for (const raw of open.splice(0)) raw.close()
    },
    restartRunner: () => {
      acceptor.end()
      for (const raw of open.splice(0)) raw.close()
      acceptor = acceptChannels((channel) => served.push(channel), options)
    }
  }
}

const received = (transport: RunnerTransport): Array<unknown> => {
  const messages: Array<unknown> = []
  transport.onMessage((message) => messages.push(message))
  return messages
}

const closed = (transport: RunnerTransport): { readonly value: boolean } => {
  const state = { value: false }
  transport.onClose(() => {
    state.value = true
  })
  return state
}

describe("a resumable runner connection", () => {
  it("carries messages sent while the connection was down once each, in order, after it resumes", async () => {
    const net = network()
    const client = openClientChannel({
      connect: net.dial,
      reconnect: net.dial,
      reconnectDelayMs: 1
    })
    const atClient = received(client)
    await vi.waitFor(() => expect(net.served).toHaveLength(1))
    const runner = net.served[0]
    if (runner === undefined) throw new Error("The runner wasn't served")
    const atRunner = received(runner)

    client.send({ type: "request", id: 1 })
    runner.send({ type: "response", id: 1 })
    await vi.waitFor(() => expect(atClient).toHaveLength(1))
    net.drop()
    client.send({ type: "request", id: 2 })
    runner.send({ type: "response", id: 2 })
    runner.send({ type: "response", id: 3 })

    await vi.waitFor(() => expect(atClient).toHaveLength(3))
    expect(atClient).toEqual([
      { type: "response", id: 1 },
      { type: "response", id: 2 },
      { type: "response", id: 3 }
    ])
    expect(atRunner).toEqual([
      { type: "request", id: 1 },
      { type: "request", id: 2 }
    ])
    expect(net.served).toHaveLength(1)
  })

  it("doesn't carry events across a drop, since the runner resends them from disk", async () => {
    const net = network()
    const client = openClientChannel({
      connect: net.dial,
      reconnect: net.dial,
      reconnectDelayMs: 1
    })
    const atClient = received(client)
    await vi.waitFor(() => expect(net.served).toHaveLength(1))
    const runner = net.served[0]
    if (runner === undefined) throw new Error("The runner wasn't served")
    const resumed = Promise.withResolvers<void>()
    runner.onResumed?.(resumed.resolve)

    net.drop()
    runner.send({ type: "event", seq: 1 })
    runner.send({ type: "response", id: 1 })
    await resumed.promise
    runner.send({ type: "event", seq: 1 })

    await vi.waitFor(() => expect(atClient).toHaveLength(2))
    expect(atClient).toEqual([
      { type: "response", id: 1 },
      { type: "event", seq: 1 }
    ])
  })

  it("ends when the runner it reconnects to has restarted", async () => {
    const net = network()
    const client = openClientChannel({
      connect: net.dial,
      reconnect: net.dial,
      reconnectDelayMs: 1
    })
    const clientClosed = closed(client)
    await vi.waitFor(() => expect(net.served).toHaveLength(1))
    const runnerClosed = closed(net.served[0] ?? client)

    net.restartRunner()

    await vi.waitFor(() => expect(clientClosed.value).toBe(true))
    expect(runnerClosed.value).toBe(true)
  })

  it("ends at once when the connection can't be reached again", async () => {
    const net = network()
    const client = openClientChannel({ connect: net.dial })
    const clientClosed = closed(client)
    await vi.waitFor(() => expect(net.served).toHaveLength(1))

    net.drop()

    await vi.waitFor(() => expect(clientClosed.value).toBe(true))
  })

  it("gives up on resuming once too much is waiting to be resent", async () => {
    const net = network({ limitBytes: 1024 })
    const client = openClientChannel({
      connect: net.dial,
      reconnect: net.dial,
      reconnectDelayMs: 1
    })
    await vi.waitFor(() => expect(net.served).toHaveLength(1))
    const runner = net.served[0]
    if (runner === undefined) throw new Error("The runner wasn't served")
    const runnerClosed = closed(runner)
    const clientClosed = closed(client)

    net.drop()
    runner.send({ type: "terminalFrames", data: "x".repeat(2048) })

    expect(runnerClosed.value).toBe(true)
    await vi.waitFor(() => expect(clientClosed.value).toBe(true))
  })
})
