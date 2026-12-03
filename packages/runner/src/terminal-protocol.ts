import {
  TerminalActivity,
  TerminalServerFrame,
  type TerminalClientFrame,
  type TerminalCreateRequest,
  type TerminalCreateResponse
} from "@codevisor/api"
import type { TerminalScreenFormat } from "@codevisor/terminal"
import { Schema } from "effect"

import type { Request } from "./protocol.js"

export const TERMINAL_METHODS = [
  "createTerminal",
  "connectTerminal",
  "disconnectTerminal",
  "handleClientFrame",
  "releaseClient",
  "closeTerminal",
  "closeTerminalForSession",
  "closeTerminalsForSessionPrefix",
  "readScreen",
  "registerExternalTerminal",
  "externalTerminalOutput",
  "externalTerminalExit",
  "removeExternalTerminal",
  "stopTerminals"
] as const

export type TerminalMethod = (typeof TERMINAL_METHODS)[number]

export const TERMINAL_CALLBACKS = [
  "terminalEnvironment",
  "desktopResumed",
  "externalProcess"
] as const

export interface TerminalRequest {
  readonly terminalId: string
}

export interface TerminalRequests extends Record<TerminalMethod, Request<unknown, unknown>> {
  readonly createTerminal: Request<
    { readonly request: TerminalCreateRequest; readonly envOverrides?: NodeJS.ProcessEnv },
    TerminalCreateResponse
  >
  readonly connectTerminal: Request<
    TerminalRequest & { readonly lastOutputSeq: number; readonly connection: number },
    void
  >
  readonly disconnectTerminal: Request<{ readonly connection: number }, void>
  readonly handleClientFrame: Request<
    TerminalRequest & { readonly frame: TerminalClientFrame },
    void
  >
  readonly releaseClient: Request<TerminalRequest & { readonly clientId: string }, void>
  readonly closeTerminal: Request<TerminalRequest, void>
  readonly closeTerminalForSession: Request<{ readonly sessionId: string }, boolean>
  readonly closeTerminalsForSessionPrefix: Request<{ readonly prefix: string }, number>
  readonly readScreen: Request<TerminalRequest & { readonly format: TerminalScreenFormat }, string>
  readonly registerExternalTerminal: Request<
    TerminalRequest & {
      readonly sessionId: string
      readonly normalizeNewlines: boolean
      readonly stoppable: boolean
    },
    void
  >
  readonly externalTerminalOutput: Request<TerminalRequest & { readonly data: string }, void>
  readonly externalTerminalExit: Request<TerminalRequest & { readonly exitCode?: number }, void>
  readonly removeExternalTerminal: Request<TerminalRequest, void>
  readonly stopTerminals: Request<object, void>
}

export const ExternalProcessCall = Schema.Union([
  Schema.Struct({
    terminalId: Schema.String,
    action: Schema.Literal("write"),
    data: Schema.String
  }),
  Schema.Struct({
    terminalId: Schema.String,
    action: Schema.Literal("resize"),
    cols: Schema.Number,
    rows: Schema.Number
  }),
  Schema.Struct({ terminalId: Schema.String, action: Schema.Literals(["kill", "stop"]) })
])
export type ExternalProcessCall = typeof ExternalProcessCall.Type

export const TerminalMessages = [
  Schema.Struct({
    type: Schema.Literal("terminalFrames"),
    connection: Schema.Number,
    frames: Schema.Array(TerminalServerFrame)
  }),
  Schema.Struct({
    type: Schema.Literal("terminalTitle"),
    sessionId: Schema.String,
    title: Schema.optionalKey(Schema.String),
    activity: Schema.optionalKey(TerminalActivity)
  }),
  Schema.Struct({
    type: Schema.Literal("terminalsRestoring"),
    completed: Schema.Number,
    total: Schema.Number
  })
] as const
