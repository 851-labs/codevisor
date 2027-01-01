import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  DaytonaNotFoundError,
  Image,
  RootOnlyClientV0 as Daytona,
  type Sandbox
} from "@daytona/sdk/v0"

import type { DaytonaResources } from "./daytona-fields.js"
import { builtInWindowsSnapshot } from "./daytona-windows.js"
import type {
  DaytonaCreateRequest,
  DaytonaCredentials,
  DaytonaSandboxInfo,
  DaytonaV0Source
} from "./daytona.js"
import { SandboxProviderError, type ExecRequest, type ExecResult } from "./provider.js"
import { uploadedWindowsCommand, windowsPayload } from "./windows-exec.js"

const createTimeoutSeconds = 15 * 60
const startTimeoutSeconds = 10 * 60
const pollIntervalMs = 1000
const pollGraceMs = 60 * 1000

export const connectV0 = (credentials: DaytonaCredentials) => {
  const daytona = new Daytona(credentials)
  const lookup = async (sandboxId: string): Promise<Sandbox | undefined> => {
    try {
      return await daytona.get(sandboxId)
    } catch (cause) {
      if (cause instanceof DaytonaNotFoundError) return undefined
      throw cause
    }
  }
  return {
    create: async (request: DaytonaCreateRequest<DaytonaV0Source>, onLog: (line: string) => void) =>
      sandboxInfo(await createSandbox(daytona, request, onLog)),
    upload: async (sandboxId: string, path: string, content: string) => {
      const sandbox = await daytona.get(sandboxId)
      await sandbox.fs.uploadFile(Buffer.from(content), path)
    },
    run: async (sandboxId: string, command: string, timeoutMs: number) =>
      runInSession(await daytona.get(sandboxId), command, timeoutMs),
    runWindows: async (id: string, request: ExecRequest, timeoutMs: number) =>
      runWindows(await daytona.get(id), request, timeoutMs),
    info: async (sandboxId: string) => {
      const sandbox = await lookup(sandboxId)
      return sandbox === undefined ? undefined : sandboxInfo(sandbox)
    },
    size: async (sandboxId: string): Promise<DaytonaResources> => {
      const { cpu, memory, disk } = await daytona.get(sandboxId)
      return { cpu, memory, disk }
    },
    start: async (sandboxId: string) => {
      const sandbox = await daytona.get(sandboxId)
      if (sandbox.state !== "started") await sandbox.start(startTimeoutSeconds)
    },
    stop: async (sandboxId: string) => {
      const sandbox = await daytona.get(sandboxId)
      if (sandbox.sandboxClass === "windows") return sandbox.pause(startTimeoutSeconds)
      await daytona.stop(sandbox)
    },
    archive: async (sandboxId: string) => {
      await (await daytona.get(sandboxId)).archive()
    },
    remove: async (sandboxId: string) => {
      await (await lookup(sandboxId))?.delete()
    },
    list: async (labels: Record<string, string>) => {
      const sandboxes: DaytonaSandboxInfo[] = []
      for await (const sandbox of daytona.list({ labels })) sandboxes.push(sandboxInfo(sandbox))
      return sandboxes
    },
    snapshotSize: async (name: string): Promise<DaytonaResources | undefined> => {
      const { cpu, mem, disk } = await daytona.snapshot.get(name)
      return { cpu, memory: mem, disk }
    },
    email: () => userEmail(credentials)
  }
}

export type DaytonaV0 = ReturnType<typeof connectV0>

const createSandbox = async (
  daytona: Daytona,
  request: DaytonaCreateRequest<DaytonaV0Source>,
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
  if (source.kind === "v0-snapshot") {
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
