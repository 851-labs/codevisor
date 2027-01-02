import type { CloudSandboxClient } from "./cloud-sandbox-client.js"

const TELL_AGAIN_MS = [2_000, 10_000, 60_000]

export const workspaceDeletedTeller =
  (cloud: Pick<CloudSandboxClient, "request">, sleep: (ms: number) => Promise<void>) =>
  async (workspaceId: string): Promise<void> => {
    for (const wait of [...TELL_AGAIN_MS, undefined]) {
      try {
        await cloud.request("POST", "/api/machine/sandbox-workspace-deleted", { workspaceId })
        return
      } catch (cause) {
        if (wait === undefined)
          console.error("Could not tell Codevisor Cloud that this sandbox is done", cause)
        else await sleep(wait)
      }
    }
  }

export const scheduleCheckpoints = (cloud: Pick<CloudSandboxClient, "request">) => {
  let pending = false
  let running = false
  const save = async () => {
    running = true
    while (pending) {
      pending = false
      try {
        await cloud.request("POST", "/api/machine/sandbox-checkpoint")
      } catch (cause) {
        console.error("Could not checkpoint this sandbox", cause)
      }
    }
    running = false
  }
  return () => {
    pending = true
    if (!running) void save()
  }
}
