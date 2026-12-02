import { invalidParamsError } from "@codevisor/plugin-kit"

import { rejectedSentrySignIn, sentryAccount } from "./sentry-account.js"
import {
  type Fetch,
  SentryApiError,
  sentryApi,
  type SentryApi,
  type SentryHosts,
  type SentryPerson
} from "./sentry-api.js"

export interface SentryAccountCheck {
  [key: string]: unknown
  identity?: string
  routeKeys?: Array<string>
}

export type SentryAccountReply = (api: SentryApi) => Promise<SentryAccountCheck>

export const checkSentryAccount = async (
  fetcher: Fetch,
  hosts: SentryHosts,
  meta: Record<string, unknown> | undefined,
  reply: SentryAccountReply = sentryIdentity
): Promise<SentryAccountCheck> => {
  const account = sentryAccount(meta)
  if (account === undefined) return {}

  return reply(sentryApi(fetcher, hosts, account.accessToken)).catch(rejectedAsInvalid)
}

export const sentryIdentity: SentryAccountReply = async (api) => ({
  identity: identityOf(await api.me())
})

export const identityOf = (me: SentryPerson): string => me.email || me.name

const rejectedAsInvalid = (error: unknown): never => {
  if (error instanceof SentryApiError && error.status === unauthorized)
    throw invalidParamsError(rejectedSentrySignIn)
  throw error
}

const unauthorized = 401
