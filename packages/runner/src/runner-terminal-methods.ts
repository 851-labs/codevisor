import type { TerminalError, TerminalManager } from "@codevisor/terminal"
import { Effect } from "effect"

import type { ExternalTerminals, TerminalConnections } from "./runner-terminal-host.js"
import type { TerminalMethod, TerminalRequests } from "./terminal-protocol.js"

export interface TerminalMethodContext {
  readonly terminals: TerminalManager
  readonly connections: TerminalConnections
  readonly externals: ExternalTerminals
  readonly saveTerminals: () => void
}

type TerminalHandler<M extends TerminalMethod> = (
  context: TerminalMethodContext,
  params: TerminalRequests[M]["params"]
) => Effect.Effect<TerminalRequests[M]["result"], TerminalError>

export const terminalMethods: { readonly [M in TerminalMethod]: TerminalHandler<M> } = {
  createTerminal: ({ terminals }, { request, envOverrides }) =>
    terminals.createTerminal(request, envOverrides),
  connectTerminal: ({ connections }, { terminalId, lastOutputSeq, connection }) =>
    connections.connect(terminalId, lastOutputSeq, connection),
  disconnectTerminal: ({ connections }, { connection }) =>
    Effect.sync(() => connections.disconnect(connection)),
  handleClientFrame: ({ terminals }, { terminalId, frame }) =>
    terminals.handleClientFrame(terminalId, frame),
  releaseClient: ({ terminals }, { terminalId, clientId }) =>
    Effect.sync(() => terminals.releaseClient(terminalId, clientId)),
  closeTerminal: ({ terminals }, { terminalId }) => terminals.closeTerminal(terminalId),
  closeTerminalForSession: ({ terminals }, { sessionId }) =>
    terminals.closeTerminalForSession(sessionId),
  closeTerminalsForSessionPrefix: ({ terminals }, { prefix }) =>
    terminals.closeTerminalsForSessionPrefix(prefix),
  readScreen: ({ terminals }, { terminalId, format }) => terminals.readScreen(terminalId, format),
  registerExternalTerminal: ({ externals }, registration) =>
    Effect.sync(() => externals.register(registration)),
  externalTerminalOutput: ({ externals }, { terminalId, data }) =>
    Effect.sync(() => externals.handle(terminalId)?.output(data)),
  externalTerminalExit: ({ externals }, { terminalId, exitCode }) =>
    Effect.sync(() => externals.handle(terminalId)?.exit(exitCode)),
  removeExternalTerminal: ({ externals }, { terminalId }) =>
    Effect.sync(() => externals.remove(terminalId)),
  saveTerminals: ({ saveTerminals }) => Effect.sync(saveTerminals)
}
