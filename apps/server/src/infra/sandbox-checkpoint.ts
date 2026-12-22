import type { CloudSandboxClient } from "./cloud-sandbox-client.js"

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
