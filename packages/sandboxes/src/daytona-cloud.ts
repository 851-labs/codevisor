import { setTimeout } from "node:timers/promises"

import { DaytonaError as V0Error } from "@daytona/sdk/v0"
import { DaytonaError as V2Error } from "@daytona/sdk/v2"

import { cannotDelete, noV2Access } from "./daytona-access.js"
import { v0Limits, v2Limits } from "./daytona-limits.js"
import { daytonaLinux, isMissingImage, type DaytonaLinux, type Sleep } from "./daytona-linux.js"
import { daytonaMac } from "./daytona-mac.js"
import { daytonaMoving } from "./daytona-moving.js"
import type { DaytonaV0 } from "./daytona-v0.js"
import { connectV2, type DaytonaV2 } from "./daytona-v2.js"
import type {
  DaytonaClient,
  DaytonaCreated,
  DaytonaCreateRequest,
  DaytonaCredentials,
  DaytonaSandboxLimits,
  DaytonaSnapshotSource
} from "./daytona.js"
import { ownerFilter } from "./tags.js"

export const daytonaCloudClient = (
  credentials: DaytonaCredentials,
  v0: DaytonaV0,
  sleep: Sleep = setTimeout
): DaytonaClient => {
  const v2 = connectV2(credentials.apiKey)
  const linux = { ...v2, ...daytonaLinux(v2, sleep, credentials.target) }
  const homeOf = (id: string) => (id.startsWith("sbx_") ? linux : v0)

  return {
    mac: daytonaMac(v2, credentials.target),
    moving: daytonaMoving(credentials.apiKey, v0),
    create: (request, onLog) => {
      const { source } = request
      if (source.kind === "windows" || source.kind === "v0-snapshot")
        return v0.create({ ...request, source }, onLog)
      if (source.kind === "snapshot")
        return createFromSnapshot(linux, v0, { ...request, source }, onLog)
      return linux.create({ ...request, source }, onLog)
    },
    upload: (id, path, content) => homeOf(id).upload(id, path, content),
    run: (id, command, timeoutMs) => homeOf(id).run(id, command, timeoutMs),
    runWindows: v0.runWindows,
    info: (id) => homeOf(id).info(id),
    start: (id) => homeOf(id).start(id),
    stop: (id) => homeOf(id).stop(id),
    remove: (id) => homeOf(id).remove(id),
    keepAlive: async (id, untilMs) => {
      if (homeOf(id) === linux) return linux.keepAlive(id, untilMs)
      return undefined
    },
    list: async (labels) => {
      const [current, older] = await Promise.all([
        unlessRefused(v2.list(labels)),
        unlessRefused(v0.list(labels))
      ])
      if (current === undefined && older === undefined) throw new Error(noV2Access)
      return [...(current ?? []), ...(older ?? [])]
    },
    access: async () => (await v2.key()).access,
    snapshotSize: (name) => v0.snapshotSize(name).catch(() => undefined),
    verify: async () => {
      const { access, deletes, organization } = await v2.key()
      if (access === "none" && !(await unlessRefused(v0.list(ownerFilter("codevisor-verify")))))
        throw new Error(noV2Access)
      if (access !== "none" && !deletes) throw new Error(cannotDelete)
      return (await v0.email().catch(() => undefined)) ?? organization?.name
    },
    project: async () => (await v2.key()).project,
    sandboxLimits: () => cloudLimits(credentials, v2)
  }
}

const createFromSnapshot = async (
  linux: DaytonaLinux,
  v0: DaytonaV0,
  request: DaytonaCreateRequest<DaytonaSnapshotSource>,
  onLog: (line: string) => void
): Promise<DaytonaCreated> => {
  const { snapshot } = request.source
  try {
    return await linux.create(request, onLog)
  } catch (cause) {
    if (!isMissingImage(cause)) throw cause
  }

  const onlyOnV0 = await v0.snapshotSize(snapshot).catch(() => undefined)
  if (!onlyOnV0) throw new Error(`Your Daytona project has no image named ${snapshot}.`)
  const source = { kind: "v0-snapshot" as const, snapshot }
  return { ...(await v0.create({ ...request, source }, onLog)), note: onlyOnV0Note(snapshot) }
}

const onlyOnV0Note = (snapshot: string) =>
  `Daytona hasn’t copied the snapshot ${snapshot} to v2 yet, so this sandbox runs on v0. Create an image with this name on Daytona v2 before v0 shuts down.`

const refusals: ReadonlySet<number | undefined> = new Set([401, 403, 404, 410])

const unlessRefused = async <T>(answer: Promise<T>): Promise<T | undefined> => {
  try {
    return await answer
  } catch (cause) {
    if (isRefusal(cause)) return undefined
    throw cause
  }
}

const isRefusal = (cause: unknown): boolean =>
  (cause instanceof V0Error || cause instanceof V2Error) && refusals.has(cause.statusCode)

const cloudLimits = async (
  credentials: DaytonaCredentials,
  v2: DaytonaV2
): Promise<ReadonlyArray<DaytonaSandboxLimits>> => {
  const [linux, v0] = await Promise.all([
    linuxLimits(credentials, v2).catch(() => undefined),
    v0Limits(credentials).catch(() => [])
  ])
  if (linux === undefined) return v0
  return [linux, ...v0.filter((limits) => limits.sandboxClass === "windows")]
}

const linuxLimits = async ({ apiKey }: DaytonaCredentials, v2: DaytonaV2) => {
  const { organization } = await v2.key()
  if (organization === undefined) return undefined
  return v2Limits(apiKey, organization.id)
}
