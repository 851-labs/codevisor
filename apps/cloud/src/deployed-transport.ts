import type { RealtimeTransport } from "@codevisor/cloud-realtime"

export interface RolloutWait {
  readonly attempts: number
  readonly delayMs: number
}

export const untilDeployed = (
  transport: RealtimeTransport,
  wait: RolloutWait = { attempts: 60, delayMs: 2_000 }
): RealtimeTransport => {
  return async (request) => {
    for (let attempt = 1; ; attempt += 1) {
      const response = await transport(request.clone())
      if (response.status !== notDeployedYet || attempt >= wait.attempts) return response

      await response.body?.cancel()
      await new Promise((resolve) => setTimeout(resolve, wait.delayMs))
    }
  }
}

const notDeployedYet = 404
