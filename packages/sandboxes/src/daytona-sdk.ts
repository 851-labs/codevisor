import { daytonaCloudClient } from "./daytona-cloud.js"
import { DAYTONA_DEFAULT_API_URL } from "./daytona-fields.js"
import { v0Limits } from "./daytona-limits.js"
import { connectV0, type DaytonaV0 } from "./daytona-v0.js"
import type { DaytonaClient, DaytonaCredentials } from "./daytona.js"
import { ownerFilter } from "./tags.js"

export const daytonaSdkClient = (credentials: DaytonaCredentials): DaytonaClient => {
  const v0 = connectV0(credentials)
  if (credentials.apiUrl === DAYTONA_DEFAULT_API_URL) return daytonaCloudClient(credentials, v0)
  return selfHostedClient(credentials, v0)
}

const selfHostedClient = (credentials: DaytonaCredentials, v0: DaytonaV0): DaytonaClient => {
  return {
    ...v0,
    create: (request, onLog) => {
      const { source } = request
      if (source.kind === "snapshot" || source.kind === "base") throw new Error(needsCloud)
      return v0.create({ ...request, source }, onLog)
    },
    keepAlive: () => Promise.resolve(undefined),
    access: () => Promise.resolve("self-hosted"),
    verify: async () => {
      await v0.list(ownerFilter("codevisor-verify"))
      return v0.email()
    },
    sandboxLimits: () => v0Limits(credentials)
  }
}

const needsCloud = "Self-hosted Daytona can’t start an image from Daytona Cloud."
