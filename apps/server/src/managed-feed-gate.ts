import { setTimeout as sleep } from "node:timers/promises"

import { FEED_FEATURE_FLAG } from "@codevisor/api"
import type { CodevisorDatabaseService } from "@codevisor/db"
import type { FeedGate } from "@codevisor/mcp/gateway-core"

import { enabledFeatureFlags } from "./infra/feature-flags.js"
import { swallowError } from "./server-context.js"

const FLAG_MAX_AGE_MS = 30_000
const CLOUD_WAIT_MS = 2_000

export const managedFeedGate = (
  db: CodevisorDatabaseService,
  refresh: () => Promise<void>
): FeedGate => {
  let checkedAt = performance.now()

  const recheck = async (): Promise<void> => {
    if (performance.now() - checkedAt < FLAG_MAX_AGE_MS) return

    checkedAt = performance.now()
    const longEnough = sleep(CLOUD_WAIT_MS, undefined, { ref: false })
    await Promise.race([refresh().catch(swallowError), longEnough])
  }

  return {
    enabled: async () => {
      await recheck()
      return (await enabledFeatureFlags(db)).has(FEED_FEATURE_FLAG)
    }
  }
}
