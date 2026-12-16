import { randomUUID } from "node:crypto"

import { Daytona, type DaytonaV2Client } from "@daytona/sdk"
import { DISABLED, GoneError, NotFoundError, type Sandbox } from "@daytona/sdk/v2"

import { shellQuote } from "./bootstrap.js"
import {
  macMachineId,
  type DaytonaCredentials,
  type DaytonaMacClient,
  type DaytonaMacRequest,
  type DaytonaSandboxInfo
} from "./daytona.js"
import { SandboxProviderError, type ExecRequest, type ExecResult } from "./provider.js"

const bootTimeoutSeconds = 15 * 60
const runningTimeoutSeconds = 60 * 60
const millisecondsPerSecond = 1000
const lifecycleWait = { timeoutSeconds: bootTimeoutSeconds }

export const daytonaMacClient = ({ apiKey, target }: DaytonaCredentials) => {
  const withClient = async <T>(run: (client: DaytonaV2Client) => Promise<T>): Promise<T> => {
    await using daytona = new Daytona({ apiKey, events: { enabled: false } })
    return await run(daytona.v2)
  }

  const withMac = <T>(id: string, run: (sandbox: Sandbox) => Promise<T>) =>
    withClient(async (client) => run(await client.get(id)))

  const mac: DaytonaMacClient = {
    create: async (request) => {
      const id = await withClient((client) => createMac(client, request, target))
      return { providerMachineId: id, waitUntilReady: () => withMac(id, waitForBoot) }
    },
    exec: (id, request, timeoutMs) => withMac(id, (box) => execute(box, request, timeoutMs)),
    info: (id) =>
      withClient(async (client) => {
        const sandbox = await lookup(client, id)
        if (sandbox === undefined) return undefined
        return sandboxInfo(sandbox)
      }),
    stop: (id) =>
      withMac(id, async (box) => {
        if (box.state !== "stopped") await box.stop(lifecycleWait)
      }),
    start: (id, reason) => withMac(id, (box) => startMac(box, reason)),
    remove: (id) =>
      withClient(async (client) => {
        await (await lookup(client, id))?.delete(lifecycleWait)
      }),
    keepAlive: (id, untilMs) =>
      withMac(id, async (box) => {
        const timeoutSeconds = Math.max(
          1,
          Math.ceil((untilMs - Date.now()) / millisecondsPerSecond)
        )
        const policy = await box.updateLifecyclePolicy({ timeoutSeconds })
        return policy.timeoutAt
      })
  }
  const list = (labels: Record<string, string>) =>
    withClient(async (client) => {
      const matches: DaytonaSandboxInfo[] = []
      for await (const box of client.searchIter({ labels, sandboxClass: "macos" })) {
        matches.push(sandboxInfo(box))
      }
      return matches
    })
  return { mac, list }
}

const createMac = async (
  client: DaytonaV2Client,
  { image, ...options }: DaytonaMacRequest,
  region?: string
): Promise<string> => {
  const sandbox = await client.createMacos(image, {
    ...options,
    ...(region === undefined ? {} : { region }),
    persistent: true,
    lifecyclePolicy: {
      timeoutSeconds: runningTimeoutSeconds,
      onTimeout: "stop",
      idleExpirySeconds: DISABLED
    },
    waitSeconds: 0,
    createTimeoutSeconds: bootTimeoutSeconds
  })
  return sandbox.id
}

const waitForBoot = async (box: Sandbox) => {
  await box.wait({ until: "started", ...lifecycleWait })
}

const startMac = async (box: Sandbox, reason?: "user" | "cleanup") => {
  if (box.state === "started") return
  if (box.state === "paused") return box.resume(lifecycleWait)
  if (reason === "cleanup") {
    throw new SandboxProviderError(
      "daytona",
      "Wake this Mac before deleting it. Starting it to save your work could buy a Mac reservation."
    )
  }
  await box.start(lifecycleWait)
}

const lookup = async (client: DaytonaV2Client, id: string): Promise<Sandbox | undefined> => {
  try {
    return await client.get(id)
  } catch (cause) {
    if (cause instanceof NotFoundError || cause instanceof GoneError) return undefined
    throw cause
  }
}

const sandboxInfo = (box: Sandbox): DaytonaSandboxInfo => ({
  id: macMachineId(box.id),
  state: box.state,
  labels: box.labels ?? {}
})

const execute = async (
  box: Sandbox,
  request: ExecRequest,
  timeoutMs: number
): Promise<ExecResult> => {
  const executionTimeoutSeconds = Math.max(1, Math.ceil(timeoutMs / millisecondsPerSecond))
  const path = `/tmp/codevisor-stdin-${randomUUID()}`
  let script = request.script
  try {
    if (request.stdin !== undefined) {
      await box.fs.writeText(path, request.stdin, { atomic: true })
      script = `exec <${shellQuote(path)} && rm -f ${shellQuote(path)} || exit 1\n${script}`
    }
    const result = await box.exec({ argv: ["/bin/sh", "-c", script] }, { executionTimeoutSeconds })
    return { exitCode: result.exitCode ?? -1, stdout: result.stdout, stderr: result.stderr }
  } catch (cause) {
    if (request.stdin !== undefined) await box.fs.remove(path).catch(() => undefined)
    throw cause
  }
}
