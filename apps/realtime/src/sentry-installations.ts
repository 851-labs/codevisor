import type { SentryInstallation } from "@codevisor/cloud-realtime"

import { directory, sentryOrganization } from "./directory.js"
import type { RealtimeBindings } from "./env.js"

type DirectoryEnv = Pick<RealtimeBindings, "REALTIME_DIRECTORY">

export const recordSentryInstallation = async (
  env: DirectoryEnv,
  installation: SentryInstallation
): Promise<void> => {
  await directory(env)
    .sentryInstallation(installation.uuid)
    .assign({ organizationId: installation.organizationId })
}

export const forgetSentryInstallation = async (env: DirectoryEnv, uuid: string): Promise<void> => {
  await directory(env).sentryInstallation(uuid).clear()
}

export const sentryInstallationOrganization = (
  env: DirectoryEnv,
  uuid: string
): Promise<string | undefined> => sentryOrganization(directory(env), uuid)
