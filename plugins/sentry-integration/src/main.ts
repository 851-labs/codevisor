import { serveStdio } from "@codevisor/plugin-kit"
import { sentryHostsFrom } from "@codevisor/plugin-sentry/sentry-hosts"

import { createSentryIntegrationServer } from "./sentry-integration-server.js"

await serveStdio(
  createSentryIntegrationServer({ hosts: sentryHostsFrom(process.env) }),
  process.stdin,
  process.stdout
)
