import { REALTIME_INTERNAL_PREFIX } from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import { forwardUnmatchedToCloud } from "./cloud-forward.js"
import { connectRoutes } from "./connect.js"
import type { RealtimeBindings } from "./env.js"
import { githubPush } from "./github-push.js"
import { hostedMcpForward } from "./hosted-mcp-forward.js"
import { inboxIngress } from "./inbox-ingress.js"
import { internalAccounts } from "./internal-accounts.js"
import { internalArchives } from "./internal-archives.js"
import { requireCloud } from "./internal-auth.js"
import { internalInboxes } from "./internal-inboxes.js"
import { linearPush } from "./linear-push.js"
import { relayAuthorize } from "./relay-authorize.js"
import { sentryPush } from "./sentry-push.js"

export { RealtimeDirectory } from "./directory.js"
export type { CloudFetcher, RealtimeBindings } from "./env.js"
export { REALTIME_PATHS, isRealtimePath } from "./paths.js"
export { AuthRateLimiter } from "./retired-classes.js"
export { UserHub } from "./user-hub.js"

const health = (env: RealtimeBindings) => ({
  ok: true,
  service: "realtime",
  version: env.CF_VERSION_METADATA?.id ?? null
})

const internal = new Hono<{ Bindings: RealtimeBindings }>()
internal.use("*", requireCloud)
internal.route("/", internalArchives)
internal.route("/", internalAccounts)
internal.route("/", internalInboxes)

const app = new Hono<{ Bindings: RealtimeBindings }>()
export const realtimeApp = app
app.route("/", connectRoutes)
app.route("/", relayAuthorize)
app.route("/", inboxIngress)
app.route("/", githubPush)
app.route("/", linearPush)
app.route("/", sentryPush)
app.route("/", hostedMcpForward)
app.route(REALTIME_INTERNAL_PREFIX, internal)
app.get("/health", (c) => c.json(health(c.env)))
app.get("/internal/health", (c) => c.json(health(c.env), 200, { "cache-control": "no-store" }))
app.notFound(forwardUnmatchedToCloud)

export const realtimeWorker = {
  fetch: (request: Request, env: RealtimeBindings, ctx?: ExecutionContext) =>
    app.fetch(request, env, ctx),
  scheduled: async () => undefined
} satisfies ExportedHandler<RealtimeBindings>

export default realtimeWorker
