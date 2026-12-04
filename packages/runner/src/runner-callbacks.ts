import { Schema } from "effect"

import { makePendingCalls } from "./pending-calls.js"
import {
  LaunchEnvironment,
  OAuthToken,
  type ClientMessage,
  type RunnerCallback,
  type RunnerCallbacks,
  type RunnerMessage
} from "./protocol.js"
import type { ExternalProcessCall } from "./terminal-protocol.js"

export interface Outbox {
  readonly send: (message: RunnerMessage) => void
  readonly isOpen: () => boolean
  readonly close: () => void
}

export interface Callbacks {
  readonly beforeTurn: (account: number) => Promise<void>
  readonly oauthToken: (account: number, rejectedAccessToken?: string) => Promise<OAuthToken>
  readonly launchEnvironment: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>
  readonly terminalEnvironment: (env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv>
  readonly desktopResumed: () => Promise<void>
  readonly externalProcess: (call: ExternalProcessCall) => Promise<void>
  readonly reply: (message: Extract<ClientMessage, { type: "reply" }>) => void
  readonly failAll: () => void
}

export const makeCallbacks = (outbox: Outbox): Callbacks => {
  const pending = makePendingCalls<RunnerCallback>()

  const call = async <C extends RunnerCallback>(
    method: C,
    params: RunnerCallbacks[C]["params"]
  ): Promise<unknown> => {
    if (!outbox.isOpen()) throw disconnected()

    const { id, settled } = pending.start(method)
    outbox.send({ type: "call", id, method, params })
    return settled
  }

  return {
    beforeTurn: async (account) => {
      await call("beforeTurn", { account })
    },
    oauthToken: async (account, rejectedAccessToken) =>
      decodeOAuthToken(
        await call("oauthToken", {
          account,
          ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken })
        })
      ),
    launchEnvironment: async (env) =>
      decodeLaunchEnvironment(await call("launchEnvironment", { env })),
    terminalEnvironment: async (env) =>
      decodeLaunchEnvironment(await call("terminalEnvironment", { env })),
    desktopResumed: async () => {
      await call("desktopResumed", {})
    },
    externalProcess: async (externalCall) => {
      await call("externalProcess", externalCall)
    },
    reply: ({ id, result, error }) => {
      if (error === undefined) pending.resolve(id, result)
      else pending.reject(id, new Error(error))
    },
    failAll: () => pending.rejectAll(disconnected)
  }
}

const decodeOAuthToken = Schema.decodeUnknownSync(OAuthToken)
const decodeLaunchEnvironment = Schema.decodeUnknownSync(LaunchEnvironment)

const disconnected = (): Error => new Error("The Codevisor server disconnected from the runner")
