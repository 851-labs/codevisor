import { Schema } from "effect"

import { SandboxProviderError } from "./provider.js"

const endpoint = "https://api.runpod.io/v2/"
const requestTimeoutMs = 40_000
const pod = Schema.Struct({
  id: Schema.NonEmptyString,
  status: Schema.String,
  stopAt: Schema.optional(Schema.NullOr(Schema.String)),
  env: Schema.optional(
    Schema.Struct({
      CODEVISOR_OWNER: Schema.optional(Schema.String),
      CODEVISOR_MACHINE: Schema.optional(Schema.String)
    })
  )
})
const pagination = Schema.optional(
  Schema.Struct({
    hasNextPage: Schema.Boolean,
    nextCursor: Schema.NullOr(Schema.String)
  })
)
const listed = Schema.Struct({ pods: Schema.Array(pod), pagination })
const gpu = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  memory: Schema.Number,
  manufacturer: Schema.String,
  secure: Schema.Boolean,
  price: Schema.Struct({ secure: Schema.Number }),
  maxCount: Schema.Struct({ secure: Schema.Number }),
  availability: Schema.String,
  dataCenters: Schema.optional(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        availability: Schema.String
      })
    )
  )
})
const catalog = Schema.Struct({ gpus: Schema.Array(gpu), pagination })
const executed = Schema.Struct({
  exitCode: Schema.NullOr(Schema.Number),
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
  truncated: Schema.Boolean
})

export type RunpodPod = typeof pod.Type
export type RunpodGpu = typeof gpu.Type
export type RunpodApi = ReturnType<typeof runpodApi>

export class RunpodError extends SandboxProviderError {
  constructor(
    message: string,
    readonly status?: number
  ) {
    super("runpod", message)
  }
}

export const runpodApi = (key: string) => {
  const request = async (path: string, method = "GET", body?: object) => {
    const response = await fetch(endpoint + path, {
      method,
      redirect: "error",
      signal: AbortSignal.timeout(requestTimeoutMs),
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    if (!response.ok) {
      if (
        response.status === 400 &&
        body &&
        "action" in body &&
        body.action === "start" &&
        hostFull(await readJson(response))
      ) {
        throw new RunpodError(
          "No GPU is available on this Pod’s host. Try again later.",
          response.status
        )
      }
      throw new RunpodError(errorMessage(response.status, path), response.status)
    }
    return response
  }
  const get = async (path: string) => readJson(await request(path))
  const command = async (id: string, argv: readonly string[], env?: Record<string, string>) => {
    const response = await request(podPath(id) + "/exec", "POST", {
      command: argv,
      env,
      timeoutSeconds: 25
    })
    const result = decode(executed, await readJson(response))
    if (result.timedOut || result.exitCode === null)
      throw new RunpodError("Runpod timed out running a command.")
    if (result.truncated) throw new RunpodError("Runpod truncated the command response.")
    if (result.exitCode !== 0)
      throw new RunpodError(
        "Runpod could not run the sandbox command. Check that the image includes GNU coreutils and sh."
      )
    return result
  }
  return {
    command,
    verify: async () => {
      decode(listed, await get("pods?limit=1"))
    },
    gpus: async (count: number) => {
      const path = "catalog/gpus?include=AVAILABILITY&product=POD&cloud=SECURE&count=" + count
      const result: RunpodGpu[] = []
      let cursor = ""
      do {
        const page = decode(catalog, await get(path + cursor))
        result.push(...page.gpus.filter((g) => g.secure && g.manufacturer === "NVIDIA"))
        cursor = nextPage(page.pagination)
      } while (cursor)
      return result
    },
    list: async () => {
      const result: RunpodPod[] = []
      let cursor = ""
      do {
        const page = decode(listed, await get("pods?limit=100" + cursor))
        result.push(...page.pods)
        cursor = nextPage(page.pagination)
      } while (cursor)
      return result
    },
    info: async (id: string) => {
      try {
        return decode(pod, await get(podPath(id)))
      } catch (cause) {
        if (isMissing(cause)) return undefined
        throw cause
      }
    },
    create: async (body: object) => {
      const response = await request("pods", "POST", body)
      return decode(Schema.Struct({ id: Schema.NonEmptyString }), await readJson(response)).id
    },
    action: async (id: string, action: "start" | "stop", stopAt?: string) => {
      await request(podPath(id) + "/action", "POST", { action, stopAt })
    },
    setStopAt: async (id: string, stopAt: string | null) => {
      await request(podPath(id), "PATCH", { stopAt })
    },
    destroy: async (id: string) => {
      try {
        await request(podPath(id), "DELETE")
      } catch (cause) {
        if (!isMissing(cause)) throw cause
      }
    }
  }
}

const readJson = async (response: Response): Promise<unknown> =>
  response.json().catch(() => undefined)

const decode = <S extends Schema.ConstraintDecoder<unknown>>(
  schema: S,
  value: unknown
): S["Type"] => {
  const result = Schema.decodeUnknownOption(schema)(value)
  if (result._tag === "None") throw new RunpodError("Unexpected response from Runpod.")
  return result.value
}

const nextPage = (page: typeof pagination.Type) => {
  if (!page?.hasNextPage) return ""
  if (!page.nextCursor) throw new RunpodError("Runpod did not return a page cursor.")
  return "&cursor=" + encodeURIComponent(page.nextCursor)
}

const podPath = (id: string) => "pods/" + encodeURIComponent(id)
const isMissing = (cause: unknown) => cause instanceof RunpodError && cause.status === 404

const hostFull = Schema.is(
  Schema.Struct({
    detail: Schema.Literal("There are not enough free GPUs on the host machine to start this pod.")
  })
)

const errorMessage = (status: number, path: string) => {
  if (status === 401) return "Check your Runpod API key."
  if (status === 402) return "Add credits to your Runpod account."
  if (status === 403)
    return "Allow Pods read and write, Catalog read and Terminal access in Runpod."
  if (status === 429) return "Runpod’s rate limit was reached. Try again shortly."
  if (status === 400 && path === "pods")
    return "Runpod couldn’t place this Pod. Check the GPU, data center and image."
  if (status === 400 && path.endsWith("/action"))
    return "Runpod couldn’t change the Pod state. Check GPU availability and Pod locks."
  if (status === 422) return "Runpod rejected the configuration. Check your profile and template."
  return "Runpod request failed (HTTP " + status + ")."
}
