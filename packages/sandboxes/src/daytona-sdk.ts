import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  DaytonaError,
  DaytonaNotFoundError,
  Image,
  RootOnlyClientV0 as Daytona,
  type Sandbox
} from "@daytona/sdk/v0"
import { DaytonaError as V2Error } from "@daytona/sdk/v2"

import { daytonaMacClient } from "./daytona-mac.js"
import { builtInWindowsSnapshot } from "./daytona-windows.js"
import { DAYTONA_DEFAULT_API_URL } from "./daytona.js"
import type {
  DaytonaClient,
  DaytonaCreateRequest,
  DaytonaCredentials,
  DaytonaSandboxInfo,
  DaytonaSandboxLimits
} from "./daytona.js"
import { SandboxProviderError, type ExecRequest, type ExecResult } from "./provider.js"
import { uploadedWindowsCommand, windowsPayload } from "./windows-exec.js"

const createTimeoutSeconds = 15 * 60
const startTimeoutSeconds = 10 * 60
const pollIntervalMs = 1000
const pollGraceMs = 60 * 1000

export const daytonaSdkClient = (credentials: DaytonaCredentials): DaytonaClient => {
  const daytona = new Daytona(credentials)
  const cloud = credentials.apiUrl === DAYTONA_DEFAULT_API_URL
  const macs = cloud ? daytonaMacClient(credentials) : undefined
  const lookup = async (sandboxId: string): Promise<Sandbox | undefined> => {
    try {
      return await daytona.get(sandboxId)
    } catch (cause) {
      if (cause instanceof DaytonaNotFoundError) return undefined
      throw cause
    }
  }
  return {
    ...(macs === undefined ? {} : { mac: macs.mac }),
    create: async (request, onLog) => sandboxInfo(await createSandbox(daytona, request, onLog)),
    upload: async (sandboxId, path, content) => {
      const sandbox = await daytona.get(sandboxId)
      await sandbox.fs.uploadFile(Buffer.from(content), path)
    },
    run: async (sandboxId, command, timeoutMs) =>
      runInSession(await daytona.get(sandboxId), command, timeoutMs),
    runWindows: async (id, request, timeoutMs) =>
      runWindows(await daytona.get(id), request, timeoutMs),
    info: async (sandboxId) => {
      const sandbox = await lookup(sandboxId)
      return sandbox === undefined ? undefined : sandboxInfo(sandbox)
    },
    start: async (sandboxId) => {
      const sandbox = await daytona.get(sandboxId)
      if (sandbox.state !== "started") await sandbox.start(startTimeoutSeconds)
    },
    stop: async (sandboxId) => {
      const sandbox = await daytona.get(sandboxId)
      if (sandbox.sandboxClass === "windows") return sandbox.pause(startTimeoutSeconds)
      await daytona.stop(sandbox)
    },
    remove: async (sandboxId) => {
      await (await lookup(sandboxId))?.delete()
    },
    list: async (labels) => {
      const standard = listV0(daytona, labels)
      if (!macs) return standard
      const [regular, desktops] = await Promise.all([
        authorized(standard),
        authorized(macs.list(labels))
      ])
      if (regular === undefined && desktops === undefined) {
        throw new Error("Check your Daytona API key and its sandbox permissions.")
      }
      return [...(regular ?? []), ...(desktops ?? [])]
    },
    email: () => userEmail(credentials),
    sandboxLimits: () => sandboxLimits(credentials)
  }
}

const authorized = async (list: Promise<DaytonaSandboxInfo[]>) => {
  try {
    return await list
  } catch (cause) {
    const denied = cause instanceof DaytonaError || cause instanceof V2Error
    if (denied && (cause.statusCode === 401 || cause.statusCode === 403)) return undefined
    throw cause
  }
}

const listV0 = async (daytona: Daytona, labels: Record<string, string>) => {
  const sandboxes: DaytonaSandboxInfo[] = []
  for await (const sandbox of daytona.list({ labels })) sandboxes.push(sandboxInfo(sandbox))
  return sandboxes
}

const createSandbox = async (
  daytona: Daytona,
  request: DaytonaCreateRequest,
  onLog: (line: string) => void
): Promise<Sandbox> => {
  const lifecycle = {
    labels: request.labels,
    autoStopInterval: request.autoStopMinutes
  }
  const { source } = request
  if (source.kind === "windows") {
    if (!builtInWindowsSnapshot(source.snapshot)) {
      const snapshot = await daytona.snapshot.get(source.snapshot)
      if (snapshot.sandboxClass !== "windows")
        throw new SandboxProviderError("daytona", "Choose a Daytona Windows snapshot.")
    }
    return daytona.create(
      { ...lifecycle, snapshot: source.snapshot, autoPauseInterval: 0 },
      { timeout: createTimeoutSeconds }
    )
  }
  if (source.kind === "snapshot") {
    return daytona.create(
      { ...lifecycle, snapshot: source.snapshot },
      { timeout: createTimeoutSeconds }
    )
  }
  return daytona.create(
    {
      ...lifecycle,
      image: Image.base(source.image).runCommands(...source.setupCommands),
      resources: { ...source.resources }
    },
    { timeout: createTimeoutSeconds, onSnapshotCreateLogs: onLog }
  )
}

const runWindows = async (
  sandbox: Sandbox,
  request: ExecRequest,
  timeoutMs: number
): Promise<ExecResult> => {
  if (sandbox.sandboxClass !== "windows")
    throw new SandboxProviderError("daytona", "Choose a Windows sandbox for PowerShell.")
  const home = await sandbox.getUserHomeDir()
  if (!home)
    throw new SandboxProviderError("daytona", "Daytona did not report a Windows home folder.")
  const name = "codevisor-" + randomUUID() + ".tmp"
  const path = home + "/" + name
  const command =
    'cmd.exe /d /s /c "' +
    uploadedWindowsCommand(path) +
    ' >"%USERPROFILE%\\' +
    name +
    '.out" 2>"%USERPROFILE%\\' +
    name +
    '.err""'
  try {
    await sandbox.fs.uploadFile(Buffer.from(windowsPayload(request)), path)
    return await runInSession(sandbox, command, timeoutMs, async () => {
      const [out, err] = await Promise.all([
        sandbox.fs.downloadFile(path + ".out"),
        sandbox.fs.downloadFile(path + ".err")
      ])
      return { stdout: out.toString("utf8"), stderr: err.toString("utf8") }
    })
  } finally {
    await Promise.all(
      ["", ".out", ".err"].map((suffix) =>
        sandbox.fs.deleteFile(path + suffix).catch(() => undefined)
      )
    )
  }
}

const runInSession = async (
  sandbox: Sandbox,
  command: string,
  timeoutMs: number,
  readOutput?: () => Promise<Pick<ExecResult, "stdout" | "stderr">>
): Promise<ExecResult> => {
  const sessionId = `codevisor-${randomUUID()}`
  await sandbox.process.createSession(sessionId)
  try {
    const { cmdId } = await sandbox.process.executeSessionCommand(sessionId, {
      command,
      runAsync: true
    })
    const exitCode = await exitCodeOf(
      sandbox,
      sessionId,
      cmdId,
      Date.now() + timeoutMs + pollGraceMs
    )
    if (readOutput) return { exitCode, ...(await readOutput()) }
    const logs = await sandbox.process.getSessionCommandLogs(sessionId, cmdId)
    return { exitCode, stdout: logs.stdout ?? "", stderr: logs.stderr ?? "" }
  } finally {
    await sandbox.process.deleteSession(sessionId).catch(() => undefined)
  }
}

const exitCodeOf = async (
  sandbox: Sandbox,
  sessionId: string,
  cmdId: string,
  deadline: number
): Promise<number> => {
  while (Date.now() < deadline) {
    const { exitCode } = await sandbox.process.getSessionCommand(sessionId, cmdId)
    if (exitCode !== undefined && exitCode !== null) return exitCode
    await sleep(pollIntervalMs)
  }
  throw new Error(`The command on Daytona sandbox ${sandbox.id} did not finish in time`)
}

const sandboxInfo = (sandbox: Sandbox): DaytonaSandboxInfo => ({
  id: sandbox.id,
  labels: sandbox.labels,
  ...(sandbox.state === undefined ? {} : { state: sandbox.state })
})

const userEmail = async (credentials: DaytonaCredentials): Promise<string | undefined> => {
  const response = await fetch(`${credentials.apiUrl}/users/me`, {
    headers: { authorization: `Bearer ${credentials.apiKey}` }
  })
  if (!response.ok) return undefined

  const body: unknown = await response.json()
  const email = typeof body === "object" && body !== null ? Reflect.get(body, "email") : undefined
  return typeof email === "string" ? email : undefined
}

const sandboxLimits = async (
  credentials: DaytonaCredentials
): Promise<ReadonlyArray<DaytonaSandboxLimits>> => {
  const key = await apiJson(credentials, "/api-keys/current")
  const organizationId = fieldOf(key, "organizationId")
  if (typeof organizationId !== "string")
    throw new Error("Daytona didn't name this key's organization")

  const usage = await apiJson(
    credentials,
    `/organizations/${encodeURIComponent(organizationId)}/usage`
  )
  const regions = fieldOf(usage, "regionUsage")
  return (Array.isArray(regions) ? regions : []).flatMap(regionLimits)
}

const regionLimits = (region: unknown): ReadonlyArray<DaytonaSandboxLimits> => {
  const regionId = fieldOf(region, "regionId")
  const sandboxClass = fieldOf(region, "sandboxClass") ?? "container"
  if (typeof regionId !== "string") return []
  if (sandboxClass !== "windows" && sandboxClass !== "container") return []

  return [
    {
      regionId,
      sandboxClass,
      ...limitOf("maxCpu", fieldOf(region, "maxCpuPerSandbox")),
      ...limitOf("maxMemoryGiB", fieldOf(region, "maxMemoryPerSandbox")),
      ...limitOf("maxDiskGiB", fieldOf(region, "maxDiskPerSandbox"))
    }
  ]
}

const limitOf = (key: keyof DaytonaSandboxLimits, limit: unknown): Partial<DaytonaSandboxLimits> =>
  typeof limit === "number" && limit > 0 ? { [key]: limit } : {}

const apiJson = async (credentials: DaytonaCredentials, path: string): Promise<unknown> => {
  const response = await fetch(`${credentials.apiUrl}${path}`, {
    headers: { authorization: `Bearer ${credentials.apiKey}` }
  })
  if (!response.ok) throw new Error(`Daytona answered ${path} with ${response.status}`)
  return response.json()
}

const fieldOf = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined
