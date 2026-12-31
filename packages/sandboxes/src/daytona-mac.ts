import { randomUUID } from "node:crypto"

import type { DaytonaV2Client } from "@daytona/sdk"
import { DISABLED, type Sandbox } from "@daytona/sdk/v2"

import { shellQuote } from "./bootstrap.js"
import { bootWait, type DaytonaV2 } from "./daytona-v2.js"
import type { DaytonaMacClient, DaytonaMacRequest } from "./daytona.js"
import { SandboxProviderError, type ExecRequest, type ExecResult } from "./provider.js"

const runningTimeoutSeconds = 60 * 60
const millisecondsPerSecond = 1000

export const daytonaMac = (v2: DaytonaV2, region?: string): DaytonaMacClient => ({
  create: async (request) => {
    const id = await v2.withClient((client) => createMac(client, request, region))
    return { providerMachineId: id, waitUntilReady: () => v2.withBox(id, waitForBoot) }
  },
  exec: (id, request, timeoutMs) => v2.withBox(id, (box) => execute(box, request, timeoutMs)),
  info: v2.info,
  stop: v2.stop,
  start: (id, reason) => v2.withBox(id, (box) => startMac(box, reason)),
  remove: v2.remove,
  keepAlive: (id, untilMs) =>
    v2.withBox(id, async (box) => {
      const timeoutSeconds = Math.max(1, Math.ceil((untilMs - Date.now()) / millisecondsPerSecond))
      const policy = await box.updateLifecyclePolicy({ timeoutSeconds })
      return policy.timeoutAt
    })
})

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
    createTimeoutSeconds: bootWait.timeoutSeconds
  })
  return sandbox.id
}

const waitForBoot = async (box: Sandbox) => {
  await box.wait({ until: "started", ...bootWait })
}

const startMac = async (box: Sandbox, reason?: "user" | "cleanup") => {
  if (box.state === "started") return
  if (box.state === "paused") return box.resume(bootWait)
  if (reason === "cleanup") {
    throw new SandboxProviderError(
      "daytona",
      "Wake this Mac before deleting it. Starting it to save your work could buy a Mac reservation."
    )
  }
  await box.start(bootWait)
}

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
