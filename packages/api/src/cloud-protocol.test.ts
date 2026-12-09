import { describe, expect, it } from "vitest"

import {
  CLOUD_PROTOCOL_VERSION,
  decodeAppToHub,
  decodeHubToApp,
  decodeHubToMachine,
  decodeMachineToHub,
  decodeRelayEnvelopes,
  encodeCloudFrame,
  encodeRelayEnvelopes,
  parseAppRelayHeader,
  parseHubToAppRelayHeader,
  parseHubToMachineRelayHeader,
  parseMachineOutboundRelayHeader,
  parseRelayFrameHeader,
  type AppToHub,
  type CloudDeviceInfo,
  type CloudMachinePresence,
  type HubToApp,
  type HubToMachine,
  type MachineToHub,
  type RelayFrameHeader
} from "./cloud-protocol.js"

const appDevice: CloudDeviceInfo = {
  deviceId: "app-1",
  kind: "app",
  name: "Dylan's MacBook",
  os: "macOS",
  appVersion: "1.2.3",
  publicKey: "app-pub"
}

const machinePresence: CloudMachinePresence = {
  deviceId: "m-1",
  name: "dev-vps",
  os: "linux",
  publicKey: "machine-pub",
  online: true,
  lastSeenAt: "2026-08-07T00:00:00.000Z"
}

describe("control frames (JSON text)", () => {
  it("round-trips every app→hub frame", () => {
    const frames: AppToHub[] = [
      { t: "hello", protocol: CLOUD_PROTOCOL_VERSION, device: appDevice },
      { t: "ping" }
    ]
    for (const frame of frames) {
      expect(decodeAppToHub(encodeCloudFrame(frame))).toEqual(frame)
    }
  })

  it("round-trips every hub→app frame", () => {
    const frames: HubToApp[] = [
      {
        t: "welcome",
        protocol: CLOUD_PROTOCOL_VERSION,
        connectionId: "conn-1",
        machines: [machinePresence, { ...machinePresence, deviceId: "m-2", online: false }]
      },
      { t: "presence", machine: machinePresence },
      { t: "machine-reset", machineId: "m-1" },
      { t: "error", code: "machine-offline", message: "gone", machineId: "m-1", channelId: "ch-1" },
      { t: "error", code: "unsupported-protocol", message: "too old" },
      { t: "pong" }
    ]
    for (const frame of frames) {
      expect(decodeHubToApp(encodeCloudFrame(frame))).toEqual(frame)
    }
  })

  it("round-trips every machine-plane frame", () => {
    const toHub: MachineToHub[] = [
      {
        t: "hello",
        protocol: CLOUD_PROTOCOL_VERSION,
        device: { deviceId: "m-1", kind: "machine", name: "dev-vps", publicKey: "machine-pub" }
      },
      { t: "ping" },
      { t: "inbox-ack", itemIds: ["item-1"] }
    ]
    for (const frame of toHub) {
      expect(decodeMachineToHub(encodeCloudFrame(frame))).toEqual(frame)
    }
    const fromHub: HubToMachine[] = [
      { t: "welcome", protocol: CLOUD_PROTOCOL_VERSION, connectionId: "conn-2" },
      { t: "peer-gone", peerId: "conn-1" },
      { t: "error", code: "invalid-frame", message: "bad json" },
      { t: "pong" },
      {
        t: "inbox-item",
        itemId: "item-1",
        kind: "webhook",
        sender: "sender-pub",
        ephemeralKey: "ephemeral-pub",
        sealed: "sealed"
      }
    ]
    for (const frame of fromHub) {
      expect(decodeHubToMachine(encodeCloudFrame(frame))).toEqual(frame)
    }
  })

  it("rejects malformed control frames", () => {
    expect(() => decodeAppToHub("{}")).toThrow()
    expect(() => decodeHubToApp('{"t":"nope"}')).toThrow()
    expect(() => decodeMachineToHub('{"t":"hello","protocol":"1"}')).toThrow()
    expect(() => decodeHubToMachine("not json")).toThrow()
  })

  it("exports the cloud protocol version", () => {
    expect(CLOUD_PROTOCOL_VERSION).toBe(2)
  })
})

describe("relay envelopes (binary)", () => {
  const frames: RelayFrameHeader[] = [
    { t: "open", channelId: "ch-1", seq: 0, ephemeralKey: "eph" },
    { t: "data", channelId: "ch-1", seq: 1 },
    { t: "credit", channelId: "ch-1", seq: 2, bytes: 65536 },
    { t: "close", channelId: "ch-1", seq: 3, reason: "done" }
  ]

  it("round-trips a batch of envelopes with zero-copy payloads", () => {
    const payloads = [
      new Uint8Array([1, 2, 3]),
      new Uint8Array(256).fill(7),
      new Uint8Array(0),
      new Uint8Array(0)
    ]
    const message = encodeRelayEnvelopes(
      frames.map((frame, index) => ({
        header: { machineId: "m-1", frame },
        payload: payloads[index]!
      }))
    )
    const decoded = decodeRelayEnvelopes(message)
    expect(decoded).toHaveLength(4)
    for (const [index, envelope] of decoded.entries()) {
      expect(envelope.header).toEqual({ machineId: "m-1", frame: frames[index] })
      expect(new Uint8Array(envelope.payload)).toEqual(payloads[index])
    }
  })

  it("decodes payload views at the right offsets within one message", () => {
    const message = encodeRelayEnvelopes([
      { header: { peerId: "p", frame: frames[1] }, payload: new Uint8Array([9, 9]) },
      { header: { peerId: "p", frame: frames[1] }, payload: new Uint8Array([8]) }
    ])
    const [first, second] = decodeRelayEnvelopes(message)
    expect([...first!.payload]).toEqual([9, 9])
    expect([...second!.payload]).toEqual([8])
  })

  it("rejects malformed messages", () => {
    expect(() => decodeRelayEnvelopes(new Uint8Array(0))).toThrow()
    expect(() => decodeRelayEnvelopes(new Uint8Array([0, 0]))).toThrow()
    expect(() => decodeRelayEnvelopes(new Uint8Array([0, 0, 0, 99, 123]))).toThrow()
    const good = encodeRelayEnvelopes([
      { header: { machineId: "m", frame: frames[1] }, payload: new Uint8Array([1, 2, 3, 4]) }
    ])
    expect(() => decodeRelayEnvelopes(good.subarray(0, good.byteLength - 2))).toThrow()
    const bad = new Uint8Array([0, 0, 0, 2, 123, 123, 0, 0, 0, 0])
    expect(() => decodeRelayEnvelopes(bad)).toThrow()
  })

  it("validates frame headers and preserves additive fields", () => {
    for (const frame of frames) {
      expect(parseRelayFrameHeader(frame)).toBe(frame)
    }
    const extended = { t: "data", channelId: "ch", seq: 0, future: true }
    expect(parseRelayFrameHeader(extended)).toBe(extended)

    expect(parseRelayFrameHeader(undefined)).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "data", channelId: "ch" })).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "data", channelId: "ch", seq: -1 })).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "data", channelId: "ch", seq: 0.5 })).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "open", channelId: "ch", seq: 0 })).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "credit", channelId: "ch", seq: 0 })).toBeUndefined()
    expect(
      parseRelayFrameHeader({ t: "credit", channelId: "ch", seq: 0, bytes: 0 })
    ).toBeUndefined()
    expect(
      parseRelayFrameHeader({ t: "close", channelId: "ch", seq: 0, reason: "because" })
    ).toBeUndefined()
    expect(parseRelayFrameHeader({ t: "nope", channelId: "ch", seq: 0 })).toBeUndefined()
  })

  it("validates addressed headers per direction", () => {
    const frame = frames[1]!
    expect(parseAppRelayHeader({ machineId: "m-1", frame })).toEqual({ machineId: "m-1", frame })
    expect(parseAppRelayHeader({ peerId: "p", frame })).toBeUndefined()
    expect(parseAppRelayHeader("nope")).toBeUndefined()
    expect(parseAppRelayHeader({ machineId: "m-1", frame: { t: "data" } })).toBeUndefined()

    const open = frames[0]!
    expect(
      parseHubToMachineRelayHeader({
        peerId: "conn-1",
        peerPublicKey: "pk",
        peerDeviceId: "app-1",
        frame: open
      })
    ).toEqual({ peerId: "conn-1", peerPublicKey: "pk", peerDeviceId: "app-1", frame: open })
    expect(parseHubToMachineRelayHeader({ peerId: "conn-1", frame })).toEqual({
      peerId: "conn-1",
      frame
    })
    expect(
      parseHubToMachineRelayHeader({ peerId: "conn-1", peerPublicKey: 7, frame })
    ).toBeUndefined()
    expect(
      parseHubToMachineRelayHeader({ peerId: "conn-1", peerDeviceId: 7, frame })
    ).toBeUndefined()
    expect(parseHubToMachineRelayHeader({ machineId: "m-1", frame })).toBeUndefined()
    expect(parseHubToMachineRelayHeader({ peerId: "conn-1", peerKind: "machine", frame })).toEqual({
      peerId: "conn-1",
      peerKind: "machine",
      frame
    })
    expect(
      parseHubToMachineRelayHeader({ peerId: "conn-1", peerKind: "connected-agent", frame })
    ).toEqual({ peerId: "conn-1", peerKind: "connected-agent", frame })
    expect(
      parseHubToMachineRelayHeader({ peerId: "conn-1", peerKind: "robot", frame })
    ).toBeUndefined()
  })

  it("tells a machine's answers apart from the channels it opens", () => {
    const frame = frames[1]!
    expect(parseHubToAppRelayHeader({ machineId: "m-2", frame })).toEqual({
      machineId: "m-2",
      frame
    })
    expect(parseHubToAppRelayHeader({ peerId: "conn-1", frame })).toBeUndefined()
    expect(parseMachineOutboundRelayHeader({ peerId: "conn-1", frame })).toEqual({
      direction: "answer",
      peerId: "conn-1",
      frame
    })
    expect(parseMachineOutboundRelayHeader({ machineId: "m-2", frame })).toEqual({
      direction: "open",
      machineId: "m-2",
      frame
    })
    expect(parseMachineOutboundRelayHeader({ frame })).toBeUndefined()
    for (const address of [{ peerId: "conn-1" }, { machineId: "m-2" }]) {
      expect(parseMachineOutboundRelayHeader({ ...address, frame: { t: "data" } })).toBeUndefined()
    }
  })

  it("derives a machine header's direction from its address, never from the wire", () => {
    const frame = frames[1]!
    expect(
      parseMachineOutboundRelayHeader({ machineId: "m-2", direction: "answer", frame })
    ).toEqual({ direction: "open", machineId: "m-2", frame })
    expect(parseMachineOutboundRelayHeader({ peerId: "conn-1", direction: "open", frame })).toEqual(
      { direction: "answer", peerId: "conn-1", frame }
    )
  })
})
