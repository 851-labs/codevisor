import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

import { WebSocketServer, type WebSocket } from "ws"

import { routeFs } from "./fs-routes.js"
import { failureMessage, HttpFailure, writeJson } from "./http.js"
import { routeMachineStats } from "./machine-stats-route.js"
import type { MachineRouteServices } from "./services.js"
import { routeTerminals } from "./terminal-routes.js"
import { attachTerminalSocket } from "./terminal-socket.js"

export interface MachineSessionRoutes {
  readonly request: (
    request: IncomingMessage,
    response: ServerResponse,
    url: URL
  ) => Promise<boolean>
  readonly shellEvents?: (since: number, socket: WebSocket) => void
  readonly events: (sessionId: string, since: number, socket: WebSocket) => void
}

export interface ServedMachineRoutes {
  readonly baseUrl: string
  readonly close: () => Promise<void>
}

const portOf = (address: string | AddressInfo | null): number => {
  if (address === null || typeof address === "string") throw new Error("The routes aren't on TCP")
  return address.port
}

const numberParam = (url: URL, name: string): number => {
  const parsed = Number(url.searchParams.get(name) ?? "0")
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export const machineEventSocket = (
  sessions: MachineSessionRoutes | undefined,
  url: URL
): ((socket: WebSocket) => void) | undefined => {
  if (!sessions) return undefined
  const shell = sessions.shellEvents
  if (shell && url.pathname === "/v1/events/socket")
    return (socket) => shell(numberParam(url, "since"), socket)
  const chatId = /^\/v1\/sessions\/([a-f0-9-]+)\/events\/socket$/i.exec(url.pathname)?.[1]
  if (!chatId) return undefined
  return (socket) => sessions.events(chatId, numberParam(url, "since"), socket)
}

const terminalSocketId = (pathname: string): string | undefined => {
  const parts = pathname.split("/").filter(Boolean)
  return parts.length === 4 &&
    parts[0] === "v1" &&
    parts[1] === "terminals" &&
    parts[3] === "socket"
    ? decodeURIComponent(parts[2]!)
    : undefined
}

const answer = async (
  services: MachineRouteServices,
  sessions: MachineSessionRoutes | undefined,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1")
  try {
    if (await routeMachineStats(services, request, response, url)) return
    if (await routeFs(services, request, response, url)) return
    if (await routeTerminals(services.terminal, request, response, url)) return
    if (await sessions?.request(request, response, url)) return
    writeJson(response, 404, { error: `Not found: ${url.pathname}` })
  } catch (cause) {
    if (response.headersSent) {
      response.end()
      return
    }
    if (cause instanceof HttpFailure) {
      writeJson(response, cause.status, {
        error: cause.message,
        ...(cause.code === undefined ? {} : { code: cause.code })
      })
      return
    }
    writeJson(response, 500, { error: failureMessage(cause) })
  }
}

export const serveMachineRoutes = async (
  services: MachineRouteServices,
  sessions?: MachineSessionRoutes
): Promise<ServedMachineRoutes> => {
  const sockets = new WebSocketServer({ noServer: true })
  const server = createServer((request, response) => {
    void answer(services, sessions, request, response)
  })
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const terminalId = terminalSocketId(url.pathname)
    const stream = machineEventSocket(sessions, url)
    if (request.method !== "GET" || (terminalId === undefined && !stream)) {
      socket.destroy()
      return
    }
    sockets.handleUpgrade(request, socket, head, (webSocket) => {
      webSocket.on("error", () => undefined)
      if (terminalId === undefined) return stream?.(webSocket)
      void attachTerminalSocket(
        services.terminal,
        terminalId,
        {
          lastOutputSeq: numberParam(url, "lastOutputSeq"),
          protocol: numberParam(url, "protocol")
        },
        webSocket
      ).catch(() => webSocket.close())
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = portOf(server.address())
  return {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    close: () =>
      new Promise((resolve) => {
        services.machineStats?.stop()
        for (const client of sockets.clients) client.terminate()
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}
