import { Daytona, type DaytonaV2Client } from "@daytona/sdk"
import {
  AuthenticationError,
  ForbiddenError,
  GoneError,
  NotFoundError,
  type Sandbox
} from "@daytona/sdk/v2"

import { accessFor, mayDelete, type DaytonaAccess } from "./daytona-access.js"
import { macMachineId, type DaytonaSandboxInfo } from "./daytona.js"
import type { ProviderProject } from "./provider.js"

export const bootWait = { timeoutSeconds: 15 * 60 }

export interface DaytonaKey {
  readonly access: DaytonaAccess
  readonly deletes: boolean
  readonly project?: ProviderProject
  readonly organization?: { readonly id: string; readonly name: string }
}

export const connectV2 = (apiKey: string) => {
  const withClient = async <T>(run: (client: DaytonaV2Client) => Promise<T>): Promise<T> => {
    await using daytona = new Daytona({ apiKey, events: { enabled: false } })
    return await run(daytona.v2)
  }
  const withBox = <T>(id: string, run: (box: Sandbox) => Promise<T>) =>
    withClient(async (client) => run(await client.get(id)))

  return {
    withClient,
    withBox,
    key: () => withClient(currentKey),
    info: (id: string) =>
      withClient(async (client) => {
        const box = await lookup(client, id)
        return box === undefined ? undefined : sandboxInfo(box)
      }),
    stop: (id: string) =>
      withBox(id, async (box) => {
        if (box.state !== "stopped") await box.stop(bootWait)
      }),
    remove: (id: string) =>
      withClient(async (client) => {
        await (await lookup(client, id))?.delete(bootWait)
      }),
    list: (labels: Record<string, string>) =>
      withClient(async (client) => {
        const matches: DaytonaSandboxInfo[] = []
        for await (const box of client.searchIter({ labels })) matches.push(sandboxInfo(box))
        return matches
      })
  }
}

export type DaytonaV2 = ReturnType<typeof connectV2>

const currentKey = async (client: DaytonaV2Client): Promise<DaytonaKey> => {
  try {
    const { projectId, projectPermissions, context } = await client.currentApiKey()
    return {
      access: accessFor(projectPermissions),
      deletes: mayDelete(projectPermissions),
      project: {
        id: `${context.orgId}/${projectId}`,
        name: `${context.projectName} (${context.orgName})`
      },
      organization: { id: context.orgId, name: context.orgName }
    }
  } catch (cause) {
    if (isRefused(cause)) return { access: "none", deletes: false }
    throw cause
  }
}

const isRefused = (cause: unknown): boolean =>
  cause instanceof AuthenticationError || cause instanceof ForbiddenError

const lookup = async (client: DaytonaV2Client, id: string): Promise<Sandbox | undefined> => {
  try {
    return await client.get(id)
  } catch (cause) {
    if (cause instanceof NotFoundError || cause instanceof GoneError) return undefined
    throw cause
  }
}

export const sandboxInfo = (box: Sandbox): DaytonaSandboxInfo => ({
  id: box.sandboxClass === "macos" ? macMachineId(box.id) : box.id,
  state: box.state,
  labels: box.labels ?? {}
})
