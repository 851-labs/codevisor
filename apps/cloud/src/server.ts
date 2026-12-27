import { connectPool } from "@codevisor/cloud-db"
import { serve, type Http2Bindings, type HttpBindings } from "@hono/node-server"

import { cloudApp } from "./app.js"
import type { CloudEnv } from "./env.js"
import { archiveObjects } from "./node/archive-objects.js"
import { backgroundWork } from "./node/background.js"
import type { NodeServerConfig } from "./node/config.js"
import { withTrustedEdgeHeaders } from "./node/edge-headers.js"
import { startSchedule } from "./node/schedule.js"
import { postgresRateLimitStorage } from "./postgres-rate-limit.js"
import { cloudRealtimeSigner, realtimeClient } from "./realtime.js"
import { nodeSandboxRuntime } from "./sandboxes/node-runtime.js"

export interface RunningCloud {
  readonly url: string
  readonly stop: () => Promise<void>
}

export const startCloudServer = async (config: NodeServerConfig): Promise<RunningCloud> => {
  const database = connectPool(config.databaseUrl, { max: config.poolMax })
  const background = backgroundWork()
  const env = nodeCloudEnv(config, database.db, background.context.waitUntil)
  const schedule = config.scheduledWork ? startSchedule(env) : undefined
  const server = serve({
    port: config.port,
    hostname: config.hostname,
    fetch: (request: Request, node: NodeBindings) =>
      cloudApp.fetch(trusted(config, request, node), env, background.context)
  })
  await new Promise<void>((resolve) => server.once("listening", resolve))
  return {
    url: `http://${config.hostname}:${listeningPort(server.address(), config.port)}`,
    stop: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await schedule?.stop()
      await background.settled()
      await database.close()
    }
  }
}

const nodeCloudEnv = (
  config: NodeServerConfig,
  db: CloudEnv["DB"],
  detach: (work: Promise<unknown>) => void
): CloudEnv => {
  const realtimeSigner = cloudRealtimeSigner(config.bindings)
  return {
    ...config.bindings,
    DB: db,
    realtimeSigner,
    realtime: realtimeClient(config.bindings, realtimeSigner, (request) => fetch(request)),
    rateLimitStorage: postgresRateLimitStorage(db),
    sandboxRuntime: {
      ...nodeSandboxRuntime(detach),
      archiveObjects: archiveObjects(config, realtimeSigner)
    }
  }
}

type NodeBindings = HttpBindings | Http2Bindings

const trusted = (config: NodeServerConfig, request: Request, node: NodeBindings): Request =>
  withTrustedEdgeHeaders(request, config.edgeTrust, {
    socket: node.incoming.socket.remoteAddress,
    onFly: config.onFly
  })

const listeningPort = (
  address: ReturnType<ReturnType<typeof serve>["address"]>,
  fallback: number
) => (typeof address === "object" && address !== null ? address.port : fallback)
