import type { DaytonaAccess } from "./daytona-access.js"
import type { DaytonaResources } from "./daytona-fields.js"
import type { DaytonaClient, DaytonaSandboxInfo, DaytonaSandboxLimits } from "./daytona.js"
import type { ExecResult } from "./provider.js"

export const spec = { name: "box", tags: { owner: "device-a", machine: "m1" } }
export const ok: ExecResult = { exitCode: 0, stdout: "ok", stderr: "" }
export const tagged = { "codevisor-owner": "device-a", "codevisor-machine": "m1" }

export const linuxRequest = { labels: tagged, idempotencyKey: "m1", autoStopMinutes: 0 }

export interface FakeAccount {
  readonly access?: DaytonaAccess
  readonly snapshots?: Readonly<Record<string, DaytonaResources>>
  readonly identity?: string
  readonly limits?: ReadonlyArray<DaytonaSandboxLimits>
}

export const fakeDaytona = (
  sandboxes: DaytonaSandboxInfo[] = [],
  { access = "images", snapshots = {}, identity, limits = [] }: FakeAccount = {}
) => {
  const calls: unknown[] = []
  const client: DaytonaClient = {
    runWindows: (id, request, timeoutMs) => {
      calls.push({ windows: id, request, timeoutMs })
      return Promise.resolve(ok)
    },
    create: (request, onLog) => {
      calls.push({ create: request })
      onLog("Building image")
      return Promise.resolve({ id: "sb-1", state: "started", labels: request.labels })
    },
    upload: (sandboxId, path, content) => {
      calls.push({ upload: sandboxId, path, content })
      return Promise.resolve()
    },
    run: (sandboxId, command, timeoutMs) => {
      calls.push({ run: sandboxId, command, timeoutMs })
      return Promise.resolve(ok)
    },
    info: (sandboxId) => Promise.resolve(sandboxes.find((sandbox) => sandbox.id === sandboxId)),
    start: (sandboxId) => {
      calls.push({ start: sandboxId })
      return Promise.resolve()
    },
    stop: (sandboxId) => {
      calls.push({ stop: sandboxId })
      return Promise.resolve()
    },
    remove: (sandboxId) => {
      calls.push({ remove: sandboxId })
      return Promise.resolve()
    },
    list: (labels) => {
      calls.push({ list: labels })
      return Promise.resolve(sandboxes)
    },
    keepAlive: () => Promise.resolve(undefined),
    access: () => Promise.resolve(access),
    snapshotSize: (name) => Promise.resolve(snapshots[name]),
    verify: () => Promise.resolve(identity),
    sandboxLimits: () => Promise.resolve(limits)
  }
  return { client, calls }
}
