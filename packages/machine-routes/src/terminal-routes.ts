import type { IncomingMessage, ServerResponse } from "node:http"

import { TerminalCreateRequest } from "@codevisor/api"
import type { TerminalManagerService } from "@codevisor/terminal"

import { HttpFailure, readSchema, run, writeJson } from "./http.js"

export interface TerminalStartGuard {
  readonly before: (payload: TerminalCreateRequest) => Promise<void>
  readonly after: (payload: TerminalCreateRequest, terminalId: string) => Promise<void>
}

const terminalPath = (pathname: string, suffix: string): string | undefined => {
  const parts = pathname.split("/").filter(Boolean)
  if (parts.length !== 4 || parts[0] !== "v1" || parts[1] !== "terminals") return undefined
  if (suffix === "screen" && parts[3] === "screen") return decodeURIComponent(parts[2]!)
  if (suffix === "session" && parts[2] === "session") return decodeURIComponent(parts[3]!)
  return undefined
}

export const routeTerminals = async (
  terminal: TerminalManagerService,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  guard?: TerminalStartGuard
): Promise<boolean> => {
  if (request.method === "POST" && url.pathname === "/v1/terminals") {
    const payload = await readSchema(request, TerminalCreateRequest)
    await guard?.before(payload)
    const created = await run(terminal.createTerminal(payload))
    await guard?.after(payload, created.terminalId)
    writeJson(response, 201, created)
    return true
  }

  const sessionId = terminalPath(url.pathname, "session")
  if (sessionId !== undefined && request.method === "DELETE") {
    const closed = await run(terminal.closeTerminalForSession(sessionId))
    writeJson(response, closed ? 200 : 404, { closed })
    return true
  }

  const screenTerminalId = terminalPath(url.pathname, "screen")
  if (screenTerminalId !== undefined && request.method === "GET") {
    const format = url.searchParams.get("format") ?? "text"
    if (format !== "text" && format !== "vt") {
      throw new HttpFailure(400, "format must be text or vt")
    }
    const screen = await run(terminal.readScreen(screenTerminalId, format)).catch(() => {
      throw new HttpFailure(404, `Terminal not found: ${screenTerminalId}`)
    })
    writeJson(response, 200, { format, screen })
    return true
  }

  return false
}
