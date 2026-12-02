import { type WebhookParams, webhookRequest } from "@codevisor/plugin-kit"
import { requireSentryAccount, type SentryAccount } from "@codevisor/plugin-sentry/sentry-account"
import type { SentryFeeds } from "@codevisor/plugin-sentry/sentry-feeds"
import type { Server } from "@modelcontextprotocol/server"

import { sentryIngress } from "./sentry-integration-events.js"
import { sentryPingOf } from "./sentry-ping.js"
import { webhookOccurrences } from "./sentry-webhook-occurrences.js"

export interface WebhookOutcome {
  [key: string]: unknown
  accepted: number
  status: number
}

export const registerSentryWebhooks = (server: Server, feeds: SentryFeeds): void => {
  server.setRequestHandler(webhookRequest.method, webhookRequest, (params, ctx) =>
    receive(feeds, params, requireSentryAccount(ctx.mcpReq._meta))
  )
}

const receive = async (
  feeds: SentryFeeds,
  params: WebhookParams,
  account: SentryAccount
): Promise<WebhookOutcome> => {
  if (params.ingress !== sentryIngress.name) return outcome(0, notFound)

  const ping = sentryPingOf(params.request.body)
  if (ping === undefined) return outcome(0, badRequest)

  return feeds
    .deliver(account, ping.organizationId, (api, view) => webhookOccurrences(ping, api, view))
    .then(
      (accepted) => outcome(accepted, ok),
      () => outcome(0, upstreamFailed)
    )
}

const ok = 200
const badRequest = 400
const notFound = 404
const upstreamFailed = 502

const outcome = (accepted: number, status: number): WebhookOutcome => ({ accepted, status })
