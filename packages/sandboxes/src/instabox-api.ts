import { randomUUID } from "node:crypto"

import { CommandExitError, Sandbox } from "@insforge/instabox-sdk"
import { Schema } from "effect"

import type { InstaboxClient } from "./instabox.js"
import { SandboxProviderError, type ExecRequest, type ExecResult } from "./provider.js"

const apiUrl = "https://api.instabox.sh"
const requestTimeout = 45_000
const operationTimeout = 10 * 60 * 1000
const maxExecTimeout = 10 * 60 * 1000
const template = Schema.Struct({ id: Schema.String })
const machine = Schema.Struct({ state: Schema.String, template })
const account = Schema.Struct({
  org: Schema.Struct({ name: Schema.String, alwaysOnAllowed: Schema.optional(Schema.Boolean) }),
  allowedSpecs: Schema.Array(Schema.Struct({ vcpus: Schema.Number, memMiB: Schema.Number })),
  alwaysOnAllowed: Schema.optional(Schema.Boolean)
})
const lease = Schema.Struct({
  hours: Schema.Number,
  hourUSD: Schema.Number,
  minimumUSD: Schema.Number
})
const templates = Schema.Struct({
  templates: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      latest: Schema.optional(Schema.Boolean),
      minimumLease: Schema.optional(lease)
    })
  )
})
const operation = Schema.Struct({
  id: Schema.String,
  machineId: Schema.String,
  state: Schema.String,
  error: Schema.optional(Schema.NullOr(Schema.Struct({ message: Schema.String })))
})
type Operation = typeof operation.Type

export const instaboxClient = (apiKey: string): InstaboxClient => {
  const sdk = { apiKey, apiUrl }
  const get = async (path: string) => read(await send(apiKey, path))
  const change = async (path: string, body: object) =>
    decodeOperation(await read(await send(apiKey, path, body)))
  const wait = async (initial: Operation) => {
    const deadline = Date.now() + operationTimeout
    let current = initial
    while (current.state !== "succeeded") {
      if (current.state === "failed")
        throw failure(current.error?.message ?? "InstaBox operation failed.")
      if (Date.now() >= deadline) throw failure("Timed out waiting for InstaBox.")
      current = decodeOperation(await get(`operations/${encodeURIComponent(initial.id)}?wait=25s`))
    }
  }
  return {
    account: async () => {
      const me = Schema.decodeUnknownSync(account)(await get("me"))
      const sizes = me.allowedSpecs.filter((size) => size.memMiB === size.vcpus * 2048)
      return {
        identity: me.org.name,
        alwaysOn: me.org.alwaysOnAllowed ?? me.alwaysOnAllowed ?? false,
        sizes: sizes.map((size) => size.vcpus)
      }
    },
    lease: async () => {
      const catalog = Schema.decodeUnknownSync(templates)(await get("templates"))
      return catalog.templates.find((item) => item.id === "macos" && item.latest)?.minimumLease
    },
    snapshotTemplate: async (id) => {
      const snapshot = Schema.decodeUnknownSync(Schema.Struct({ template }))(
        await get(`snapshots/${encodeURIComponent(id)}`)
      )
      return snapshot.template.id
    },
    create: async (body) => {
      const started = await change("machines", body)
      return { providerMachineId: started.machineId, waitUntilReady: () => wait(started) }
    },
    info: async (id) => {
      const response = await send(apiKey, machinePath(id))
      if (response.status === 404) return undefined
      return Schema.decodeUnknownSync(machine)(await read(response))
    },
    exec: async (id, request) => run(await Sandbox.connect(id, { ...sdk, resume: false }), request),
    list: (metadata) => Sandbox.list({ ...sdk, metadata }),
    pause: async (id, shutdown) => {
      if (shutdown) return wait(await change(`${machinePath(id)}/stop`, { now: true }))
      await wait(await change(`${machinePath(id)}/suspend`, {}))
    },
    start: async (id, acceptLease) => {
      const body = acceptLease ? { acceptMinimumLease: true } : {}
      await wait(await change(`${machinePath(id)}/start`, body))
    },
    destroy: async (id) => {
      const response = await send(apiKey, `${machinePath(id)}?now=true`, undefined, id)
      if (response.status === 404) return
      await wait(decodeOperation(await read(response)))
    }
  }
}

const machinePath = (id: string) => `machines/${encodeURIComponent(id)}`
const decodeOperation = Schema.decodeUnknownSync(operation)
const failure = (message: string) => new SandboxProviderError("instabox", message)

const send = async (key: string, path: string, body?: object, deleteId?: string) => {
  const headers = new Headers({ "X-API-Key": key })
  const request: RequestInit = {
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(requestTimeout)
  }
  if (body !== undefined) {
    headers.set("Content-Type", "application/json")
    request.method = "POST"
    request.body = JSON.stringify(body)
  }
  if (deleteId !== undefined) {
    headers.set("X-Confirm-Delete", deleteId)
    request.method = "DELETE"
  }
  if (request.method) headers.set("Idempotency-Key", randomUUID())
  return fetch(`${apiUrl}/v1/${path}`, request)
}

const read = async (response: Response): Promise<unknown> => {
  const data: unknown = await response.json().catch(() => undefined)
  if (response.ok) return data
  const error = Schema.decodeUnknownOption(
    Schema.Struct({ error: Schema.Struct({ message: Schema.String, code: Schema.String }) })
  )(data)
  if (error._tag === "None") throw failure(`InstaBox request failed (HTTP ${response.status})`)
  const { code, message } = error.value.error
  if (code === "minimum_lease_required")
    throw failure(
      "Wake this Mac from Codevisor before deleting it. Saving its work requires a new lease."
    )
  throw failure(`${message} (${code})`)
}

const run = async (sandbox: Sandbox, request: ExecRequest): Promise<ExecResult> => {
  const timeoutMs = Math.min(maxExecTimeout, request.timeoutMs ?? maxExecTimeout)
  try {
    const { exitCode, stdout, stderr } = await sandbox.commands.run(request.script, {
      timeoutMs,
      ...(request.stdin === undefined ? {} : { stdin: request.stdin }),
      onStdout: (chunk) => request.onOutput?.("stdout", chunk),
      onStderr: (chunk) => request.onOutput?.("stderr", chunk)
    })
    return { exitCode, stdout, stderr }
  } catch (cause) {
    if (!(cause instanceof CommandExitError)) throw cause
    return { exitCode: cause.exitCode, stdout: cause.stdout, stderr: cause.stderr }
  }
}
