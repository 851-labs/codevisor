import {
  CLOUD_PROTOCOL_VERSION,
  CONNECTED_AGENTS_FEATURE,
  MACHINE_PEERS_FEATURE,
  isRecord
} from "@codevisor/api"
import { sealJson } from "@codevisor/cloud-crypto"
import { describe, expect, it, vi } from "vitest"

import { CloudMachineConnection, reconnectDelayMs, REVOKED_RECHECK_MS } from "./index.js"
import {
  FakeSocket,
  machineKeys,
  credentials,
  harness,
  activeTimeout,
  connect,
  openEcho
} from "./machine-connection-test-support.js"

describe("connection lifecycle", () => {
  it("connects, greets, and reaches connected", () => {
    const h = harness()
    connect(h)
    expect(h.urls).toEqual(["wss://cloud.example/connect"])
    expect(h.headers[0]).toEqual({ "x-api-key": "api-key" })
    expect(h.sockets[0]!.sent[0]).toEqual({
      t: "hello",
      protocol: CLOUD_PROTOCOL_VERSION,
      device: {
        deviceId: "machine-1",
        kind: "machine",
        name: "vps",
        os: "linux",
        appVersion: "1.0.0",
        publicKey: machineKeys.publicKey
      },
      features: [MACHINE_PEERS_FEATURE, CONNECTED_AGENTS_FEATURE]
    })
    expect(h.states).toEqual(["connecting", "connected"])
    expect(h.connection.state).toBe("connected")
    h.connection.start()
    expect(h.sockets).toHaveLength(1)
  })

  it("omits optional device fields", () => {
    const h = harness({ device: { name: "bare" } })
    connect(h)
    const hello = h.sockets[0]!.hello()
    expect(hello.device.os).toBeUndefined()
    expect(hello.device.icon).toBeUndefined()
    expect(hello.device.appVersion).toBeUndefined()
  })

  it("reports the machine's guessed icon in its hello", () => {
    const h = harness({ device: { name: "studio", icon: "macstudio" } })
    connect(h)
    expect(h.sockets[0]!.hello().device.icon).toBe("macstudio")
  })

  it("reconnects with jittered backoff and resets attempts on welcome", () => {
    const h = harness()
    connect(h)
    h.sockets[0]!.onclose?.(1006)
    expect(h.connection.state).toBe("reconnecting")
    expect(h.reconnects[0]!.delayMs).toBe(250)
    h.reconnects[0]!.callback()
    h.sockets[1]!.onclose?.(1006)
    expect(h.reconnects[1]!.delayMs).toBe(500)
    h.reconnects[1]!.callback()
    const socket = h.sockets[2]!
    socket.onopen?.()
    socket.receive({ t: "welcome", protocol: CLOUD_PROTOCOL_VERSION, connectionId: "c" })
    expect(h.connection.state).toBe("connected")
    socket.onclose?.(1006)
    expect(h.reconnects[2]!.delayMs).toBe(250)
  })

  it("reconnects when a half-open socket misses its heartbeat pong", () => {
    const h = harness()
    const socket = connect(h)
    openEcho(socket, "peer-1", "ch-1")
    const channelCloses: string[] = []
    h.channels[0]!.onClosed = (reason) => channelCloses.push(reason)
    activeTimeout(h, 30_000).run()
    expect(socket.sent.at(-1)).toEqual({ t: "ping" })

    activeTimeout(h, 10_000).run()
    expect(socket.terminated).toBe(true)
    expect(channelCloses).toEqual(["peer-gone"])
    expect(h.disconnects).toEqual([{ kind: "heartbeat-timeout" }])
    expect(h.connection.state).toBe("reconnecting")
    expect(h.reconnects).toHaveLength(1)
    expect(h.reconnects[0]!.delayMs).toBe(250)

    h.reconnects[0]!.callback()
    expect(h.sockets).toHaveLength(2)
  })

  it("lets queued replies run after a stall across a heartbeat deadline", () => {
    vi.useFakeTimers()
    try {
      const h = harness()
      const socket = connect(h)
      activeTimeout(h, 30_000).run()
      vi.advanceTimersByTime(11_500)
      activeTimeout(h, 10_000).run()
      socket.receive({ t: "pong" })
      expect(h.connection.state).toBe("connected")
      activeTimeout(h, 30_000).run()
      activeTimeout(h, 10_000).run()
      expect(socket.terminated).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it("allows a ping behind a large transfer to drain, but bounds a stuck queue", () => {
    const h = harness()
    const socket = connect(h)
    socket.bufferedAmount = 16 * 1024 * 1024
    activeTimeout(h, 30_000).run()
    activeTimeout(h, 10_000).run()
    expect(socket.terminated).toBe(false)
    socket.bufferedAmount = 0
    socket.receive({ t: "pong" })
    expect(h.connection.state).toBe("connected")

    socket.bufferedAmount = 1024
    activeTimeout(h, 30_000).run()
    activeTimeout(h, 10_000).run()
    activeTimeout(h, 10_000).run()
    expect(socket.terminated).toBe(true)
  })

  it("keeps a healthy socket alive while pongs arrive", () => {
    const h = harness()
    const socket = connect(h)
    activeTimeout(h, 30_000).run()
    const firstDeadline = activeTimeout(h, 10_000)
    socket.receive({ t: "pong" })

    expect(firstDeadline.cancelled).toBe(true)
    expect(socket.terminated).toBe(false)
    expect(h.reconnects).toHaveLength(0)
    activeTimeout(h, 30_000).run()
    expect(socket.sent.filter((frame) => frame.t === "ping")).toHaveLength(2)
  })

  it("ignores hub frames it cannot decode and keeps serving", () => {
    const h = harness()
    const socket = connect(h)
    activeTimeout(h, 30_000).run()
    const deadline = activeTimeout(h, 10_000)
    socket.onmessage?.(JSON.stringify({ t: "future-frame" }))
    socket.onmessage?.(JSON.stringify({ t: "error", code: "future-code", message: "?" }))
    socket.onmessage?.("{")

    expect(h.connection.state).toBe("connected")
    expect(socket.terminated).toBe(false)
    expect(h.disconnects).toEqual([])
    socket.receive({ t: "pong" })
    expect(deadline.cancelled).toBe(true)
  })

  it("closes only the channel whose handler throws, not the connection", () => {
    const h = harness({
      handlers: {
        echo: (channel) => {
          const fail = isRecord(channel.params) ? channel.params.fail : undefined
          if (fail === "after-close") channel.close("unsupported")
          if (fail !== undefined) throw new Error("bad params")
          h.channels.push(channel)
        }
      }
    })
    const socket = connect(h)
    openEcho(socket, "peer-1", "ch-bad", { fail: "open" })
    expect(socket.lastClose()).toMatchObject({ channelId: "ch-bad", seq: 0, reason: "rejected" })
    openEcho(socket, "peer-1", "ch-closed", { fail: "after-close" })
    expect(socket.closeFrames().filter((frame) => frame.channelId === "ch-closed")).toEqual([
      expect.objectContaining({ reason: "unsupported" })
    ])

    const { opened } = openEcho(socket, "peer-1", "ch-1")
    openEcho(socket, "peer-1", "ch-2")
    const closes: string[] = []
    h.channels[0]!.onClosed = (reason) => closes.push(reason)
    h.channels[0]!.onData = () => {
      throw new Error("handler bug")
    }
    socket.receiveRelay(
      { peerId: "peer-1", frame: { t: "data", channelId: "ch-1", seq: 1 } },
      sealJson(opened.cipher, "ch-1", "opener-to-responder", 1, { input: "x" })
    )
    expect(closes).toEqual(["rejected"])
    expect(socket.lastClose()).toMatchObject({ channelId: "ch-1", reason: "rejected" })
    expect(h.connection.state).toBe("connected")
    h.channels[1]!.send({ still: "alive" })
    expect(socket.relayFrames().at(-1)).toMatchObject({ t: "data", channelId: "ch-2" })
  })

  it("reconnects when a socket never completes the welcome handshake", () => {
    const h = harness()
    h.connection.start()
    const socket = h.sockets[0]!
    socket.onopen?.()
    activeTimeout(h, 15_000).run()

    expect(socket.terminated).toBe(true)
    expect(h.disconnects).toEqual([{ kind: "welcome-timeout" }])
    expect(h.connection.state).toBe("reconnecting")
    expect(h.reconnects[0]!.delayMs).toBe(250)
  })

  it("reconnects when hello or heartbeat sends fail", () => {
    const hello = harness()
    hello.connection.start()
    hello.sockets[0]!.sendError = new Error("hello failed")
    hello.sockets[0]!.onopen?.()
    expect(hello.sockets[0]!.terminated).toBe(true)
    expect(hello.disconnects).toEqual([{ kind: "send-failed", phase: "hello" }])
    expect(hello.connection.state).toBe("reconnecting")

    const heartbeat = harness()
    const socket = connect(heartbeat)
    socket.sendError = new Error("heartbeat failed")
    activeTimeout(heartbeat, 30_000).run()
    expect(socket.terminated).toBe(true)
    expect(heartbeat.disconnects).toEqual([{ kind: "send-failed", phase: "heartbeat" }])
    expect(heartbeat.connection.state).toBe("reconnecting")
  })

  it("falls back to a graceful close when immediate termination is unavailable", () => {
    const h = harness()
    h.connection.start()
    const socket = h.sockets[0]!
    Reflect.set(socket, "terminate", undefined)
    activeTimeout(h, 15_000).run()

    expect(socket.closed).toEqual({ code: 4001, reason: "welcome-timeout" })
    expect(h.connection.state).toBe("reconnecting")
  })

  it("ignores stale socket and queued liveness callbacks", () => {
    const h = harness()
    h.connection.start()
    const first = h.sockets[0]!
    const staleWelcome = activeTimeout(h, 15_000)
    first.onclose?.(1006)

    first.onopen?.()
    first.receive({ t: "pong" })
    staleWelcome.invoke()
    expect(h.reconnects).toHaveLength(1)

    h.reconnects[0]!.callback()
    const second = h.sockets[1]!
    second.onopen?.()
    second.receive({ t: "welcome", protocol: CLOUD_PROTOCOL_VERSION, connectionId: "next" })
    const staleHeartbeat = activeTimeout(h, 30_000)
    second.onclose?.(1006)
    staleHeartbeat.invoke()
    expect(h.reconnects).toHaveLength(2)
  })

  it("does not arm a pong deadline after send synchronously closes the socket", () => {
    const h = harness()
    const socket = connect(h)
    socket.onSend = (frame) => {
      if (frame.t === "ping") socket.onclose?.(1006)
    }
    activeTimeout(h, 30_000).run()

    expect(h.reconnects).toHaveLength(1)
    expect(
      h.timeouts.some(
        (timeout) => timeout.delayMs === 10_000 && !timeout.cancelled && !timeout.fired
      )
    ).toBe(false)
  })

  it("re-checks a revoked credential slowly, and gives up only on an old protocol", () => {
    const revoked = harness()
    connect(revoked)
    revoked.sockets[0]!.onclose?.(4201)
    expect(revoked.connection.state).toBe("revoked")
    expect(revoked.reconnects.map((entry) => entry.delayMs)).toEqual([REVOKED_RECHECK_MS])

    const outdated = harness()
    connect(outdated)
    outdated.sockets[0]!.onclose?.(4200)
    expect(outdated.connection.state).toBe("unsupported-protocol")
    expect(outdated.reconnects).toHaveLength(0)
  })

  it("offers a refused credential again and recovers when the hub accepts it", () => {
    for (const status of [401, 403]) {
      const h = harness()
      h.connection.start()
      h.sockets[0]!.onrejected?.(status)
      expect(h.connection.state).toBe("revoked")
      expect(h.disconnects).toEqual([{ kind: "upgrade-rejected", status }])
      h.sockets[0]!.onclose?.(1006)
      expect(h.reconnects.map((entry) => entry.delayMs)).toEqual([REVOKED_RECHECK_MS])

      const statesBefore = [...h.states]
      h.reconnects[0]!.callback()
      expect(h.connection.state).toBe("revoked")
      h.sockets[1]!.onrejected?.(status)
      expect(h.connection.state).toBe("revoked")
      expect(h.reconnects.map((entry) => entry.delayMs)).toEqual([
        REVOKED_RECHECK_MS,
        REVOKED_RECHECK_MS
      ])
      expect(h.states).toEqual(statesBefore)

      h.reconnects[1]!.callback()
      h.sockets[2]!.onopen?.()
      h.sockets[2]!.receive({
        t: "welcome",
        protocol: CLOUD_PROTOCOL_VERSION,
        connectionId: "conn-m"
      })
      expect(h.connection.state).toBe("connected")
    }
  })

  it("stops re-checking once stopped", () => {
    const h = harness()
    h.connection.start()
    h.sockets[0]!.onrejected?.(401)
    h.connection.stop()
    h.reconnects[0]!.callback()
    expect(h.sockets).toHaveLength(1)
    expect(h.connection.state).toBe("stopped")
  })

  it("keeps retrying after other upgrade failures", () => {
    const h = harness()
    h.connection.start()
    h.sockets[0]!.onrejected?.(503)
    expect(h.connection.state).toBe("reconnecting")
    expect(h.reconnects).toHaveLength(1)
    h.reconnects[0]!.callback()
    h.sockets[1]!.onrejected?.(429)
    expect(h.reconnects).toHaveLength(2)
    h.sockets[0]!.onrejected?.(401)
    expect(h.connection.state).toBe("reconnecting")
  })

  it("stops cleanly and ignores the resulting close event", () => {
    const h = harness()
    const socket = connect(h)
    openEcho(socket, "peer-1", "ch-1")
    const closes: string[] = []
    h.channels[0]!.onClosed = (reason) => closes.push(reason)
    h.connection.stop()
    expect(socket.closed?.code).toBe(1000)
    expect(h.connection.state).toBe("stopped")
    expect(closes).toEqual(["peer-gone"])
    expect(h.timeouts.every((timeout) => timeout.cancelled || timeout.fired)).toBe(true)
    socket.onclose?.(1000)
    expect(h.reconnects).toHaveLength(0)
    h.connection.stop()
  })

  it("does not reconnect when stopped before the backoff fires", () => {
    const h = harness()
    connect(h)
    h.sockets[0]!.onclose?.(1006)
    expect(h.reconnects).toHaveLength(1)
    h.connection.stop()
    h.reconnects[0]!.callback()
    expect(h.sockets).toHaveLength(1)
  })

  it("ignores stale backoff after the connection is stopped and restarted", () => {
    const h = harness()
    connect(h)
    h.sockets[0]!.onclose?.(1006)
    const staleReconnect = h.reconnects[0]!.callback

    h.connection.stop()
    h.connection.start()
    expect(h.sockets).toHaveLength(2)
    staleReconnect()
    expect(h.sockets).toHaveLength(2)
  })

  it("ignores close events from superseded sockets and stray frames", () => {
    const h = harness()
    const first = connect(h)
    first.onclose?.(1006)
    h.reconnects[0]!.callback()
    const second = h.sockets[1]!
    first.onclose?.(1006)
    expect(h.reconnects).toHaveLength(1)
    second.onopen?.()
    second.receive({ t: "welcome", protocol: CLOUD_PROTOCOL_VERSION, connectionId: "c" })
    second.receive({ t: "pong" })
    second.receive({ t: "error", code: "rate-limited", message: "slow down" })
    second.receiveRelay({
      peerId: "peer-x",
      frame: { t: "credit", channelId: "nope", seq: 0, bytes: 1 }
    })
    second.onmessage?.(new Uint8Array([0, 0]))
    second.receiveRelay({ frame: { t: "data", channelId: "x", seq: 0 } })
    expect(h.connection.state).toBe("connected")
  })
})

describe("defaults", () => {
  it("falls back to real timers and Math.random for reconnects", () => {
    vi.useFakeTimers()
    const random = vi.spyOn(Math, "random").mockReturnValue(1)
    try {
      const sockets: FakeSocket[] = []
      const connection = new CloudMachineConnection({
        credentials,
        device: { name: "defaults" },
        socketFactory: () => {
          const socket = new FakeSocket()
          sockets.push(socket)
          return socket
        },
        channelHandlers: {}
      })
      connection.start()
      sockets[0]!.onclose?.(1006)
      vi.advanceTimersByTime(501)
      expect(sockets).toHaveLength(2)
      connection.stop()
    } finally {
      random.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe("reconnectDelayMs", () => {
  it("grows exponentially with full jitter and caps", () => {
    expect(reconnectDelayMs(0, () => 1)).toBe(500)
    expect(reconnectDelayMs(3, () => 0.5)).toBe(2000)
    expect(reconnectDelayMs(20, () => 1)).toBe(30_000)
    expect(reconnectDelayMs(2, () => 0)).toBe(0)
    expect(reconnectDelayMs(1, () => 0.25, 1000, 1500)).toBe(375)
  })
})

describe("the realtime address", () => {
  it("connects to the realtime address it's given, and reconnects to it after a drop", () => {
    const h = harness({ realtimeUrl: () => "https://realtime.example" })

    h.connection.start()
    h.sockets[0]!.onclose?.(1006)
    h.reconnects[0]!.callback()

    expect(h.urls).toEqual(["wss://realtime.example/connect", "wss://realtime.example/connect"])
  })

  it("connects to the server when no realtime address is given", () => {
    const h = harness()
    h.connection.start()
    expect(h.urls).toEqual(["wss://cloud.example/connect"])
  })
})
