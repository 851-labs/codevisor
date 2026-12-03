import type { HarnessAccountContext } from "@codevisor/agent-runtime"
import { Schema } from "effect"

import {
  CallbackParams,
  type ClientMessage,
  type RunnerCallback,
  type RunnerMessage
} from "./protocol.js"
import type { RunnerRefs } from "./runner-refs.js"

export interface CallbackOptions {
  readonly launchEnvironment: (
    env: NodeJS.ProcessEnv
  ) => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
}

type Reply = Extract<ClientMessage, { type: "reply" }>

export const answerCallback = async (
  refs: RunnerRefs,
  options: CallbackOptions,
  call: Extract<RunnerMessage, { type: "call" }>
): Promise<Reply> => {
  try {
    const result = await callbackResult(refs, options, call)
    return { type: "reply", id: call.id, result }
  } catch (cause) {
    return {
      type: "reply",
      id: call.id,
      error: cause instanceof Error ? cause.message : String(cause)
    }
  }
}

const callbackResult = (
  refs: RunnerRefs,
  options: CallbackOptions,
  { method, params }: Extract<RunnerMessage, { type: "call" }>
): Promise<unknown> => callbackHandlers[method](refs, options, params)

type CallbackHandler = (
  refs: RunnerRefs,
  options: CallbackOptions,
  params: unknown
) => Promise<unknown>

const callbackHandlers: { readonly [C in RunnerCallback]: CallbackHandler } = {
  beforeTurn: async (refs, _options, params) => {
    await heldAccount(refs, decodeBeforeTurn(params).account).beforeTurn?.()
  },
  oauthToken: (refs, _options, params) => {
    const { account, rejectedAccessToken } = decodeOAuthToken(params)
    const oauth = heldAccount(refs, account).oauth
    if (oauth === undefined) throw new Error("That harness account doesn't sign in with OAuth")

    return oauth.token(rejectedAccessToken)
  },
  launchEnvironment: async (_refs, options, params) =>
    options.launchEnvironment(decodeLaunchEnvironment(params).env)
}

const heldAccount = (refs: RunnerRefs, ref: number): HarnessAccountContext => {
  const account = refs.account(ref)
  if (account === undefined) throw new Error("That harness account is no longer in use")

  return account
}

const decodeBeforeTurn = Schema.decodeUnknownSync(CallbackParams.beforeTurn)
const decodeOAuthToken = Schema.decodeUnknownSync(CallbackParams.oauthToken)
const decodeLaunchEnvironment = Schema.decodeUnknownSync(CallbackParams.launchEnvironment)
