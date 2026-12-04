import { randomUUID } from "node:crypto"

import { Option, Schema } from "effect"

import type { RunnerTransport } from "./protocol.js"

const VOLATILE_TYPES: ReadonlySet<unknown> = new Set(["event", "ack", "processes"])
const ACK_EVERY = 64
const ACK_DELAY_MS = 50
const DEFAULT_LIMIT_BYTES = 64 * 1024 * 1024

const Hello = Schema.Struct({
  type: Schema.Literal("hello"),
  channel: Schema.String,
  received: Schema.Number
})
const Welcome = Schema.Struct({
  type: Schema.Literal("welcome"),
  channel: Schema.String,
  received: Schema.Number,
  resumed: Schema.Boolean
})
const Received = Schema.Struct({ type: Schema.Literal("received"), count: Schema.Number })
const decodeHello = Schema.decodeUnknownOption(Hello)
const decodeWelcome = Schema.decodeUnknownOption(Welcome)
const decodeReceived = Schema.decodeUnknownOption(Received)

export interface ChannelOptions {
  readonly limitBytes?: number
}

interface Channel {
  readonly id: string
  readonly transport: RunnerTransport
  readonly received: () => number
  readonly attach: (
    raw: RunnerTransport,
    peerReceived: number,
    resumed: boolean
  ) => (message: unknown) => void
  readonly onDetached: (listener: () => void) => void
  readonly ended: () => boolean
  readonly end: () => void
}

const makeChannel = (id: string, options: ChannelOptions): Channel => {
  const limitBytes = options.limitBytes ?? DEFAULT_LIMIT_BYTES
  const listeners: Array<(message: unknown) => void> = []
  const closeListeners: Array<() => void> = []
  const detachedListeners: Array<() => void> = []
  const resumedListeners: Array<() => void> = []
  const unacked: Array<{ readonly message: object; readonly bytes: number }> = []
  let unackedBytes = 0
  let acked = 0
  let received = 0
  let receivedAcked = 0
  let ackTimer: ReturnType<typeof setTimeout> | undefined
  let raw: RunnerTransport | undefined
  let ended = false

  const trimThrough = (count: number): void => {
    const drop = Math.min(count - acked, unacked.length)
    if (drop <= 0) return

    for (const entry of unacked.splice(0, drop)) unackedBytes -= entry.bytes
    acked += drop
  }

  const sendAck = (): void => {
    clearTimeout(ackTimer)
    ackTimer = undefined
    if (raw === undefined || receivedAcked === received) return

    receivedAcked = received
    raw.send({ type: "received", count: received })
  }

  const scheduleAck = (): void => {
    if (received - receivedAcked >= ACK_EVERY) {
      sendAck()
      return
    }
    if (ackTimer !== undefined) return

    ackTimer = setTimeout(sendAck, ACK_DELAY_MS)
    ackTimer.unref()
  }

  const receive = (message: unknown): void => {
    const ack = Option.getOrUndefined(decodeReceived(message))
    if (ack !== undefined) {
      trimThrough(ack.count)
      return
    }
    if (!isVolatile(message)) {
      received += 1
      scheduleAck()
    }
    for (const listener of listeners) listener(message)
  }

  const end = (): void => {
    if (ended) return

    ended = true
    clearTimeout(ackTimer)
    unacked.length = 0
    const closing = raw
    raw = undefined
    closing?.close()
    for (const listener of closeListeners.splice(0)) listener()
  }

  return {
    id,
    received: () => received,
    attach: (next, peerReceived, resumed) => {
      raw = next
      trimThrough(peerReceived)
      receivedAcked = received
      next.onClose(() => {
        if (raw !== next) return

        raw = undefined
        for (const listener of detachedListeners) listener()
      })
      for (const { message } of unacked) next.send(message)
      if (resumed) for (const listener of resumedListeners) listener()
      return (message) => {
        if (raw === next) receive(message)
      }
    },
    onDetached: (listener) => {
      detachedListeners.push(listener)
    },
    ended: () => ended,
    end,
    transport: {
      send: (message) => {
        if (ended) return
        if (isVolatile(message)) {
          raw?.send(message)
          return
        }
        const bytes = approximateBytes(message)
        unacked.push({ message, bytes })
        unackedBytes += bytes
        if (unackedBytes > limitBytes) {
          end()
          return
        }
        raw?.send(message)
      },
      onMessage: (listener) => {
        listeners.push(listener)
      },
      onClose: (listener) => {
        if (ended) queueMicrotask(listener)
        else closeListeners.push(listener)
      },
      onResumed: (listener) => {
        resumedListeners.push(listener)
      },
      close: end
    }
  }
}

export interface ClientChannelOptions extends ChannelOptions {
  readonly connect: () => RunnerTransport
  readonly reconnect?: () => RunnerTransport
  readonly reconnectDelayMs?: number
}

export const openClientChannel = (options: ClientChannelOptions): RunnerTransport => {
  const channel = makeChannel(randomUUID(), options)
  const attachedRaws = new WeakSet<RunnerTransport>()
  let attempt: ReturnType<typeof setTimeout> | undefined

  const dial = (raw: RunnerTransport, resuming: boolean): void => {
    let handle = (message: unknown): void => {
      const welcome = Option.getOrUndefined(decodeWelcome(message))
      if (welcome === undefined || welcome.channel !== channel.id) {
        raw.close()
        return
      }
      if (resuming && !welcome.resumed) {
        raw.close()
        channel.end()
        return
      }
      attachedRaws.add(raw)
      handle = channel.attach(raw, welcome.received, resuming)
    }
    raw.onMessage((message) => handle(message))
    raw.send({ type: "hello", channel: channel.id, received: channel.received() })
  }

  const reconnectLater = (): void => {
    const reconnect = options.reconnect
    if (reconnect === undefined) {
      channel.end()
      return
    }
    clearTimeout(attempt)
    attempt = setTimeout(() => {
      if (channel.ended()) return
      try {
        const raw = reconnect()
        raw.onClose(() => {
          if (!channel.ended() && !attachedRaws.has(raw)) reconnectLater()
        })
        dial(raw, true)
      } catch {
        reconnectLater()
      }
    }, options.reconnectDelayMs ?? 1_000)
    attempt.unref()
  }

  channel.onDetached(reconnectLater)
  channel.transport.onClose(() => clearTimeout(attempt))

  const first = options.connect()
  first.onClose(() => {
    if (!channel.ended() && !attachedRaws.has(first)) channel.end()
  })
  dial(first, false)
  return channel.transport
}

export interface ChannelAcceptor {
  readonly accept: (raw: RunnerTransport) => void
  readonly end: () => void
}

export const acceptChannels = (
  serve: (transport: RunnerTransport) => void,
  options: ChannelOptions & { readonly onDetached?: () => void } = {}
): ChannelAcceptor => {
  let current: Channel | undefined

  return {
    accept: (raw) => {
      let handle = (message: unknown): void => {
        const hello = Option.getOrUndefined(decodeHello(message))
        if (hello === undefined) {
          raw.close()
          return
        }
        const resumed = current !== undefined && !current.ended() && current.id === hello.channel
        if (!resumed) {
          current?.end()
          current = makeChannel(hello.channel, options)
          if (options.onDetached !== undefined) current.onDetached(options.onDetached)
          serve(current.transport)
        }
        const channel = current
        if (channel === undefined) return
        raw.send({
          type: "welcome",
          channel: channel.id,
          received: channel.received(),
          resumed
        })
        handle = channel.attach(raw, resumed ? hello.received : 0, resumed)
      }
      raw.onMessage((message) => handle(message))
    },
    end: () => current?.end()
  }
}

const isVolatile = (message: unknown): boolean =>
  typeof message === "object" &&
  message !== null &&
  "type" in message &&
  VOLATILE_TYPES.has(message.type)

const approximateBytes = (value: unknown, depth = 0): number => {
  if (typeof value === "string") return value.length
  if (value instanceof Uint8Array) return value.byteLength
  if (typeof value !== "object" || value === null || depth > 8) return 8
  if (Array.isArray(value)) {
    return value.reduce<number>((total, item) => total + approximateBytes(item, depth + 1), 8)
  }
  let total = 8
  for (const [key, field] of Object.entries(value)) {
    total += key.length + approximateBytes(field, depth + 1)
  }
  return total
}
