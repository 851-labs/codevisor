import type { HubSockets } from "./hub-sockets.js"

export const CLOSE_SUPERSEDED = 4003

export const supersedeStale = (
  net: HubSockets,
  candidates: ReadonlyArray<WebSocket>,
  replacement: WebSocket,
  reason: string
): void => {
  for (const stale of candidates) {
    if (stale === replacement) continue
    net.deactivate(stale)
    if (stale.readyState !== WebSocket.CLOSED) stale.close(CLOSE_SUPERSEDED, reason)
  }
}
