import { webhooksExtension } from "@codevisor/plugin-kit"
import { identityOf, type SentryAccountReply } from "@codevisor/plugin-sentry/sentry-check"
import {
  createSentryServer,
  type SentryPlugin,
  type SentryServerOptions
} from "@codevisor/plugin-sentry/sentry-server"
import type { Server } from "@modelcontextprotocol/server"

import { sentryIngress, sentryIntegrationEventTypes } from "./sentry-integration-events.js"
import { sentryIntegrationSkill } from "./sentry-integration-skill.js"
import { registerSentryWebhooks } from "./sentry-webhooks.js"

export const routedSentryAccount: SentryAccountReply = async (api) => {
  const [me, organizations] = await Promise.all([api.me(), api.organizations()])
  return {
    identity: identityOf(me),
    routeKeys: organizations.map((organization) => organization.id)
  }
}

export const sentryIntegrationPlugin: SentryPlugin = {
  name: "sentry-integration",
  eventTypes: sentryIntegrationEventTypes,
  skill: sentryIntegrationSkill,
  extensions: { [webhooksExtension]: { ingress: [sentryIngress] } },
  accountReply: routedSentryAccount,
  register: registerSentryWebhooks
}

export const createSentryIntegrationServer = (options: SentryServerOptions = {}): Server =>
  createSentryServer(options, sentryIntegrationPlugin)
