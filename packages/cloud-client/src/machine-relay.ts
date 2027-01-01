import { parseHubToAppRelayHeader, parseHubToMachineRelayHeader } from "@codevisor/api"

import type { ChannelReceiver } from "./channel-receiver.js"
import { decodeRelayBatch } from "./hub-frames.js"
import type { MachinePeers } from "./machine-peers.js"
import type { RelayTraffic } from "./relay-traffic.js"

export const receiveMachineBatch = (
  data: Uint8Array,
  receiver: ChannelReceiver,
  peers: MachinePeers,
  traffic: RelayTraffic | undefined
): void => {
  const envelopes = decodeRelayBatch(data)
  if (envelopes === undefined) return

  let offset = data.byteOffset
  for (const envelope of envelopes) {
    const end = envelope.payload.byteOffset + envelope.payload.byteLength
    const bytes = end - offset
    offset = end
    const header = parseHubToMachineRelayHeader(envelope.header)
    if (header !== undefined) {
      const closing =
        traffic !== undefined && header.frame.t === "close"
          ? receiver.source(header.peerId, header.frame.channelId)
          : undefined
      receiver.handleRelay(
        header.peerId,
        header.frame,
        envelope.payload,
        header.peerPublicKey,
        header.peerDeviceId,
        header.peerKind
      )
      if (traffic !== undefined) {
        const sender = closing ?? receiver.source(header.peerId, header.frame.channelId)
        const device = header.peerDeviceId ?? sender?.device ?? header.peerKind ?? "unknown"
        traffic.record(device, `${sender?.kind ?? "peer"}.${header.frame.t}`, bytes)
      }
      continue
    }

    const answer = parseHubToAppRelayHeader(envelope.header)
    if (answer === undefined) continue

    traffic?.record(
      answer.machineId,
      `${peers.operation(answer.machineId, answer.frame.channelId)}-reply.${answer.frame.t}`,
      bytes
    )
    peers.handleRelay(answer.machineId, answer.frame, envelope.payload)
  }
}
