import { GATEWAY_CHANNEL_TYPE, type RelayFrameHeader } from "@codevisor/api"
import { generateDeviceKeyPair, openChannel, sealJson } from "@codevisor/cloud-crypto"
import { describe, expect, it } from "vitest"

import { ChannelReceiver } from "./channel-receiver.js"
import type { IncomingChannel } from "./incoming-channel.js"
import { makePeerKeyPinStore } from "./peer-pins.js"

const APP_DEVICE = "connected-agent:grant-1"

const machineKeys = generateDeviceKeyPair()
const appKeys = generateDeviceKeyPair()

const setUp = () => {
  const opened: IncomingChannel[] = []
  const sent: Array<{ readonly peerId: string; readonly frame: RelayFrameHeader }> = []
  const pins = makePeerKeyPinStore({ initial: { [APP_DEVICE]: "an-older-key" } })
  const receiver = new ChannelReceiver({
    secretKey: machineKeys.secretKey,
    channelHandlers: {
      [GATEWAY_CHANNEL_TYPE]: (channel) => opened.push(channel),
      http: (channel) => opened.push(channel)
    },
    peerKeyPins: pins,
    sendEnvelope: (peerId, frame) => sent.push({ peerId, frame }),
    ready: () => true
  })
  const openFromApp = (channelId: string, channelType: string) => {
    const channel = openChannel(appKeys.secretKey, machineKeys.publicKey)
    receiver.handleRelay(
      "peer-1",
      { t: "open", channelId, seq: 0, ephemeralKey: channel.ephemeralPublicKey },
      sealJson(channel.cipher, channelId, "opener-to-responder", 0, { channelType }),
      appKeys.publicKey,
      APP_DEVICE,
      "connected-agent"
    )
  }
  return { opened, sent, pins, openFromApp }
}

describe("channels from a connected agent", () => {
  it("open only the gateway", () => {
    const { opened, sent, openFromApp } = setUp()

    openFromApp("c-1", "http")
    openFromApp("c-2", GATEWAY_CHANNEL_TYPE)

    expect(sent).toEqual([
      { peerId: "peer-1", frame: { t: "close", channelId: "c-1", seq: 0, reason: "rejected" } }
    ])
    expect(opened.map((channel) => channel.channelType)).toEqual([GATEWAY_CHANNEL_TYPE])
    expect(opened[0]?.peer).toEqual({
      publicKey: appKeys.publicKey,
      deviceId: APP_DEVICE,
      kind: "connected-agent"
    })
  })

  it("are not pinned to a key, since each connection brings its own", () => {
    const { opened, pins, openFromApp } = setUp()

    openFromApp("c-1", GATEWAY_CHANNEL_TYPE)

    expect(opened).toHaveLength(1)
    expect(pins.get(APP_DEVICE)).toBe("an-older-key")
  })
})
