import type { DaytonaV2Client } from "@daytona/sdk"
import {
  BadRequestError,
  ConflictError,
  DISABLED,
  ImageBuilder,
  ImageNotFoundError,
  type LifecyclePolicyOptions,
  type Resources,
  type Sandbox,
  type SandboxState
} from "@daytona/sdk/v2"

import type { DaytonaResources } from "./daytona-fields.js"
import { bootWait, sandboxInfo, type DaytonaV2 } from "./daytona-v2.js"
import type { DaytonaCreateRequest, DaytonaCreated, DaytonaV2Source } from "./daytona.js"
import { SandboxProviderError, type ExecResult } from "./provider.js"

const baseImage = "daytona-base"
const longestRunSeconds = 24 * 60 * 60
const killGraceSeconds = 60
const buildTimeoutSeconds = 15 * 60
const copyPollMs = 2000
const copyPolls = 300
const smallestReservedDiskMib = 10 * 1024
const mibPerGib = 1024
const vcpusPerCore = 2
const millisecondsPerSecond = 1000

export type Sleep = (ms: number) => Promise<unknown>

export const daytonaLinux = (v2: DaytonaV2, sleep: Sleep, region?: string) => ({
  create: async (
    request: DaytonaCreateRequest<DaytonaV2Source>,
    onLog: (line: string) => void
  ): Promise<DaytonaCreated> => {
    const box = await v2.withClient(async (client) => {
      const image = await imageFor(client, request.source, onLog)
      return onceCopied(sleep, () => createBox(client, image, request, region))
    })
    return { ...sandboxInfo(box), waitUntilReady: () => v2.withBox(box.id, waitForStart) }
  },
  upload: (id: string, path: string, content: string) =>
    v2.withBox(id, (box) => box.fs.writeText(path, content, { atomic: true })),
  run: (id: string, command: string, timeoutMs: number) =>
    v2.withBox(id, (box) => runCommand(box, command, timeoutMs)),
  start: (id: string) => v2.withBox(id, startBox),
  keepAlive: (id: string, untilMs: number) =>
    v2.withBox(id, async (box) => {
      const { timeoutAt } = await allowLongestRun(box)
      const stopsAt = timeoutAt === undefined ? untilMs : Date.parse(timeoutAt)
      return new Date(Math.min(untilMs, stopsAt)).toISOString()
    })
})

export type DaytonaLinux = ReturnType<typeof daytonaLinux>

export const isMissingImage = (cause: unknown): boolean => cause instanceof ImageNotFoundError

const imageFor = async (
  client: DaytonaV2Client,
  source: DaytonaV2Source,
  onLog: (line: string) => void
): Promise<string> => {
  if (source.kind === "base") return baseImage
  if (source.kind === "snapshot") return source.snapshot

  const builder = ImageBuilder.fromRegistry(source.image).runCommands(...source.setupCommands)
  const { id } = await client.images.build(builder)
  await client.images
    .followBuildLogs(id, { onLogs: onLog, timeoutSeconds: buildTimeoutSeconds })
    .catch(() => undefined)
  const image = await client.images.get(id, {
    wait: "ready",
    timeoutSeconds: buildTimeoutSeconds
  })
  if (image.status !== "ready")
    throw new SandboxProviderError(
      "daytona",
      `Daytona couldn’t build the image from ${source.image}: ${image.error ?? image.status}`
    )
  return id
}

const onceCopied = async <T>(sleep: Sleep, create: () => Promise<T>): Promise<T> => {
  for (let poll = 0; poll < copyPolls; poll += 1) {
    try {
      return await create()
    } catch (cause) {
      if (!isStillCopying(cause)) throw cause
    }
    await sleep(copyPollMs)
  }
  return create()
}

const isStillCopying = (cause: unknown): boolean =>
  cause instanceof ConflictError &&
  cause.code === "REGION_UNAVAILABLE" &&
  cause.message.includes("is uploading")

const createBox = (
  client: DaytonaV2Client,
  image: string,
  request: DaytonaCreateRequest<DaytonaV2Source>,
  region?: string
): Promise<Sandbox> =>
  withLongestRun((timeoutSeconds) =>
    client.create(image, {
      labels: request.labels,
      resources: resourcesFor(request.source.resources),
      persistent: true,
      lifecyclePolicy: keepingDisk(timeoutSeconds),
      idempotencyKey: `${request.idempotencyKey}-${timeoutSeconds}`,
      createTimeoutSeconds: bootWait.timeoutSeconds,
      waitSeconds: 0,
      ...(region === undefined ? {} : { region })
    })
  )

const keepingDisk = (timeoutSeconds: number): LifecyclePolicyOptions => ({
  timeoutSeconds,
  onTimeout: "stop",
  idleExpirySeconds: DISABLED,
  wakeOnRequest: false
})

const resourcesFor = ({ cpu, memory, disk }: DaytonaResources): Resources => {
  const cores = cpu / vcpusPerCore
  const memoryMib = memory * mibPerGib
  const diskMib = disk * mibPerGib
  return {
    cpu: cores,
    cpuMax: cores,
    memoryMib,
    memoryMaxMib: memoryMib,
    diskMaxMib: diskMib,
    ...(diskMib < smallestReservedDiskMib ? {} : { diskMib })
  }
}

const allowLongestRun = (box: Sandbox) =>
  withLongestRun((timeoutSeconds) => box.updateLifecyclePolicy(keepingDisk(timeoutSeconds)))

const withLongestRun = async <T>(apply: (timeoutSeconds: number) => Promise<T>): Promise<T> => {
  try {
    return await apply(longestRunSeconds)
  } catch (cause) {
    const cap = timeoutCapIn(cause)
    if (cap === undefined) throw cause
    return apply(cap)
  }
}

const timeoutCapIn = (cause: unknown): number | undefined => {
  if (!(cause instanceof BadRequestError)) return undefined
  const cap = /timeout_seconds \(\d+\) exceeds .*\((\d+)\)/.exec(cause.message)?.[1]
  return cap === undefined ? undefined : Number(cap)
}

const waitForStart = async (box: Sandbox): Promise<void> => {
  await box.wait({ until: "started", ...bootWait })
}

const startBox = async (box: Sandbox): Promise<void> => {
  await allowLongestRun(box)
  const state = await settledState(box)
  if (state === "started") return
  if (state === "paused") return box.resume(bootWait)
  await box.start(bootWait)
}

const settling: ReadonlySet<SandboxState> = new Set([
  "queued",
  "creating",
  "starting",
  "stopping",
  "pausing"
])

const settledState = async (box: Sandbox): Promise<SandboxState> => {
  if (settling.has(box.state))
    await box.wait({ until: ["started", "stopped", "paused"], ...bootWait })
  return box.state
}

const runCommand = async (
  box: Sandbox,
  command: string,
  timeoutMs: number
): Promise<ExecResult> => {
  const executionTimeoutSeconds = Math.ceil(timeoutMs / millisecondsPerSecond) + killGraceSeconds
  const result = await box.exec(
    { argv: ["/bin/sh", "-c", command] },
    { user: "root", executionTimeoutSeconds }
  )
  return { exitCode: result.exitCode ?? -1, stdout: result.stdout, stderr: result.stderr }
}
