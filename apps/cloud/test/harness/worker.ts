import { publicKeysOf } from "@codevisor/cloud-realtime"
import {
  isRealtimePath,
  RealtimeDirectory,
  realtimeWorker,
  UserHub,
  type RealtimeBindings
} from "@codevisor/realtime"

import { cloudApp } from "../../src/app.js"
import type { CloudBindings } from "../../src/env.js"
import { withRequestScope } from "./request-scope.js"

export { RealtimeDirectory, UserHub }

export type CombinedBindings = CloudBindings &
  Omit<RealtimeBindings, "CLOUD"> & {
    readonly CLOUD_DATABASE_URL: string
  }

const worker = {
  fetch: (request: Request, bindings: CombinedBindings, ctx?: ExecutionContext) => {
    const services = combinedServices(bindings, ctx)
    if (isRealtimePath(new URL(request.url).pathname)) return services.realtime(request)

    return services.cloud(request)
  }
} satisfies ExportedHandler<CombinedBindings>

export default worker

interface CombinedServices {
  readonly realtime: (request: Request) => Promise<Response>
  readonly cloud: (request: Request) => Promise<Response>
}

const combinedServices = (
  bindings: CombinedBindings,
  ctx: ExecutionContext | undefined
): CombinedServices => {
  const cloud = (request: Request) =>
    withRequestScope(bindings, bindings.CLOUD_DATABASE_URL, realtime, ctx, async (env, scoped) =>
      cloudApp.fetch(request, env, scoped)
    )
  const publicKeys = realtimePublicKeys(bindings)
  const realtimeEnv: RealtimeBindings = {
    ...bindings,
    ...(publicKeys === undefined ? {} : { REALTIME_PUBLIC_KEYS: publicKeys }),
    CLOUD: { fetch: cloud }
  }
  const realtime = async (request: Request) => realtimeWorker.fetch(request, realtimeEnv, ctx)
  return { realtime, cloud }
}

const realtimePublicKeys = (bindings: CombinedBindings): string | undefined => {
  if (bindings.REALTIME_PUBLIC_KEYS) return bindings.REALTIME_PUBLIC_KEYS
  if (bindings.REALTIME_SIGNING_KEY) return publicKeysOf(bindings.REALTIME_SIGNING_KEY)
  return undefined
}
