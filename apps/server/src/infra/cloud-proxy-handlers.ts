import { FLEET_CALLER_HEADER } from "@codevisor/api"
import {
  gatewayChannelHandler,
  type ChannelHandler,
  type ChannelPeer,
  type GatewayExchange
} from "@codevisor/cloud-client"

import { withTicket, type TicketBook } from "./fleet-tickets.js"

export const gatewayLoopbackHandler = (
  localBaseUrl: string,
  log: (line: string) => void,
  callers: TicketBook<ChannelPeer> | undefined
): ChannelHandler => gatewayChannelHandler(gatewayLoopback(localBaseUrl, callers), log)

export const gatewayLoopback =
  (localBaseUrl: string, callers: TicketBook<ChannelPeer> | undefined) =>
  async (request: string, signal: AbortSignal, peer: ChannelPeer): Promise<GatewayExchange> => {
    const post = async (headers: Record<string, string>) => {
      const response = await fetch(`${localBaseUrl}/v1/gateway/invoke`, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: request,
        signal
      })
      return { status: response.status, body: await response.text() }
    }
    if (callers === undefined) return post({})
    return withTicket(callers, peer, (ticket) => post({ [FLEET_CALLER_HEADER]: ticket }))
  }
