import { REALTIME_INTERNAL_PREFIX } from "@codevisor/cloud-realtime"
import { Hono } from "hono"

import { forwardUnmatchedToCloud } from "./cloud-forward.js"
import { connectRoutes } from "./connect.js"
import type { RealtimeBindings } from "./env.js"
import { inboxIngress } from "./inbox-ingress.js"
import { internalAccounts } from "./internal-accounts.js"
import { requireCloud } from "./internal-auth.js"
import { internalInboxes } from "./internal-inboxes.js"
import { linearPush } from "./linear-push.js"
import { relayAuthorize } from "./relay-authorize.js"
import { sentryPush } from "./sentry-push.js"

export { RealtimeDirectory } from "./directory.js"
export type { CloudFetcher, RealtimeBindings } from "./env.js"
export { REALTIME_PATHS, isRealtimePath } from "./paths.js"
export { UserHub } from "./user-hub.js"

const internal = new Hono<{ Bindings: RealtimeBindings }>()
internal.use("*", requireCloud)
internal.route("/", internalAccounts)
internal.route("/", internalInboxes)

const app = new Hono<{ Bindings: RealtimeBindings }>()
app.route("/", connectRoutes)
app.route("/", relayAuthorize)
app.route("/", inboxIngress)
app.route("/", linearPush)
app.route("/", sentryPush)
app.route(REALTIME_INTERNAL_PREFIX, internal)
app.get("/health", (c) => c.json({ ok: true }))
app.notFound(forwardUnmatchedToCloud)

export const realtimeWorker = {
  fetch: (request: Request, env: RealtimeBindings, ctx?: ExecutionContext) =>
    app.fetch(request, env, ctx)
} satisfies ExportedHandler<RealtimeBindings>

export default realtimeWorker
