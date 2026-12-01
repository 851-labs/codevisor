import { publicKeysOf } from "@codevisor/cloud-realtime"
import {
  isRealtimePath,
  RealtimeDirectory,
  realtimeWorker,
  UserHub,
  type RealtimeBindings
} from "@codevisor/realtime"

import { cloudApp } from "./app.js"
import { AuthRateLimiter, authRateLimitStorage } from "./auth-rate-limiter.js"
import type { CloudBindings } from "./env.js"
import { SECRET_TRANSFER_PATH, transferSecrets } from "./ops/secret-transfer.js"
import { notifyPluginReports } from "./plugin-reports.js"
import { withRequestScope, type RequestServices } from "./request-scope.js"

export { AuthRateLimiter, RealtimeDirectory, UserHub }

export type CombinedBindings = CloudBindings &
  Omit<RealtimeBindings, "CLOUD"> & {
    readonly HYPERDRIVE: Hyperdrive
    readonly AUTH_RATE_LIMITER: DurableObjectNamespace<AuthRateLimiter>
  }

const worker = {
  fetch: (request: Request, bindings: CombinedBindings, ctx?: ExecutionContext) => {
    const services = combinedServices(bindings, ctx)
    const { pathname } = new URL(request.url)
    if (pathname === SECRET_TRANSFER_PATH) {
      return transferSecrets(request, bindings, realtimePublicKeys(bindings))
    }
    if (isRealtimePath(pathname)) return services.realtime(request)

    return services.cloud(request)
  },
  scheduled: (
    _controller: ScheduledController,
    bindings: CombinedBindings,
    ctx: ExecutionContext
  ) => {
    const services = combinedServices(bindings, ctx)
    ctx.waitUntil(
      withRequestScope(bindings, services.request, ctx, (env) => notifyPluginReports(env))
    )
  }
} satisfies ExportedHandler<CombinedBindings>

export default worker

interface CombinedServices {
  readonly request: RequestServices
  readonly realtime: (request: Request) => Promise<Response>
  readonly cloud: (request: Request) => Promise<Response>
}

const combinedServices = (
  bindings: CombinedBindings,
  ctx: ExecutionContext | undefined
): CombinedServices => {
  const cloud = (request: Request) =>
    withRequestScope(bindings, services.request, ctx, async (env, scoped) =>
      cloudApp.fetch(request, env, scoped)
    )
  const publicKeys = realtimePublicKeys(bindings)
  const realtimeEnv: RealtimeBindings = {
    ...bindings,
    ...(publicKeys === undefined ? {} : { REALTIME_PUBLIC_KEYS: publicKeys }),
    CLOUD: { fetch: cloud }
  }
  const realtime = async (request: Request) => realtimeWorker.fetch(request, realtimeEnv, ctx)
  const services: CombinedServices = {
    request: {
      connectionString: bindings.HYPERDRIVE.connectionString,
      realtime,
      rateLimitStorage: authRateLimitStorage(bindings)
    },
    realtime,
    cloud
  }
  return services
}

const realtimePublicKeys = (bindings: CombinedBindings): string | undefined => {
  if (bindings.REALTIME_PUBLIC_KEYS) return bindings.REALTIME_PUBLIC_KEYS
  if (bindings.REALTIME_SIGNING_KEY) return publicKeysOf(bindings.REALTIME_SIGNING_KEY)
  return undefined
}
