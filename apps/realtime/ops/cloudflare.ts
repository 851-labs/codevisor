import { z } from "zod"

import type { DnsRecord, Edge, Target } from "./model.js"

export interface CloudflareAccess {
  readonly token: string
  readonly accountId: string
  readonly apiBase?: string
  readonly fetch?: typeof fetch
}

export const cloudflareEdge = (access: CloudflareAccess, target: Target): Edge => {
  const api = cloudflareApi(access)
  const zone = memo(async () => {
    const zones = await api.get(`/zones?name=${target.zone}`, z.array(Identified))
    if (zones[0] === undefined) throw new Error(`No Cloudflare zone ${target.zone}`)
    return zones[0].id
  })
  return {
    customDomainService: async (host = target.host) => {
      const attached = await api.get(
        `/accounts/${access.accountId}/workers/domains?hostname=${host}`,
        z.array(WorkerDomain)
      )
      return attached.find((domain) => domain.hostname === host)?.service
    },
    attachedDomains: async () =>
      (
        await api.get(
          `/accounts/${access.accountId}/workers/domains?service=${target.script}`,
          z.array(WorkerDomain)
        )
      ).filter((domain) => domain.service === target.script),
    detachDomain: async (id) => api.delete(`/accounts/${access.accountId}/workers/domains/${id}`),
    hostRecords: async (host = target.host) =>
      api.get(`/zones/${await zone()}/dns_records?name=${host}`, z.array(Record))
  }
}

export class CloudflareError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

export type CloudflareApi = ReturnType<typeof cloudflareApi>

export const cloudflareApi = (access: Omit<CloudflareAccess, "accountId">) => {
  const call = async <T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown
  ): Promise<T> => {
    const response = await (access.fetch ?? fetch)(
      `${access.apiBase ?? "https://api.cloudflare.com/client/v4"}${path}`,
      {
        method,
        headers: {
          authorization: `Bearer ${access.token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" })
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      }
    )
    const where = `${method} ${path.split("?")[0]}`
    const text = await response.text()
    if (text.trim() === "") return emptyAnswer(response.status, where, schema)
    const parsed = Envelope.safeParse(jsonOf(text))
    if (!parsed.success) {
      throw new CloudflareError(
        response.status,
        `${where} answered ${response.status} with a body that isn't Cloudflare's JSON: ${text.slice(0, 200)}`
      )
    }
    const payload = parsed.data
    if (!response.ok || payload.success === false) {
      const reason = `${errorsOf(payload)}${permissionHint(response.status, path)}`
      throw new CloudflareError(response.status, `${where} failed (${response.status}): ${reason}`)
    }
    const result = schema.safeParse(payload.result)
    if (!result.success) {
      throw new CloudflareError(
        response.status,
        `${where} answered ${response.status} with a result in an unexpected shape`
      )
    }
    return result.data
  }
  return {
    get: <T>(path: string, schema: z.ZodType<T>) => call("GET", path, schema),
    post: <T>(path: string, schema: z.ZodType<T>, body: unknown) =>
      call("POST", path, schema, body),
    put: <T>(path: string, schema: z.ZodType<T>, body: unknown) => call("PUT", path, schema, body),
    patch: <T>(path: string, schema: z.ZodType<T>, body: unknown) =>
      call("PATCH", path, schema, body),
    delete: async (path: string) => void (await call("DELETE", path, z.unknown()))
  }
}

const emptyAnswer = <T>(status: number, where: string, schema: z.ZodType<T>): T => {
  if (status < 200 || status > 299) {
    throw new CloudflareError(status, `${where} failed (${status}) with an empty body`)
  }
  const result = schema.safeParse(undefined)
  if (!result.success) {
    throw new CloudflareError(
      status,
      `${where} succeeded (${status}) without the result the deploy needs`
    )
  }
  return result.data
}

const jsonOf = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

const Envelope = z.object({
  success: z.boolean().nullish(),
  result: z.unknown().optional(),
  errors: z.array(z.object({ code: z.number().optional(), message: z.string() })).nullish()
})

const errorsOf = (payload: z.infer<typeof Envelope>): string =>
  (payload.errors ?? []).map((error) => `${error.code ?? ""} ${error.message}`.trim()).join("; ")

const requiredPermissions: ReadonlyArray<readonly [RegExp, string]> = [
  [/\/dns_records/, "Zone → DNS (read)"],
  [/\/workers\/domains/, "Account → Workers Scripts"],
  [/\/dns_settings/, "Zone → DNS Settings"],
  [/\/rulesets/, "Zone → Transform Rules"],
  [/^\/zones\?/, "Zone → Zone (read)"]
]

const permissionHint = (status: number, path: string): string => {
  if (status !== 401 && status !== 403) return ""
  const needed = requiredPermissions.find(([pattern]) => pattern.test(path))?.[1]
  return needed === undefined ? "" : ` (the token needs ${needed})`
}

const Identified = z.object({ id: z.string() })
const WorkerDomain = z.object({ id: z.string(), service: z.string(), hostname: z.string() })

const Record = z
  .object({
    id: z.string(),
    type: z.string(),
    content: z.string(),
    proxied: z.boolean().default(false)
  })
  .transform((record): DnsRecord => record)

const memo = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let value: Promise<T> | undefined
  return () => (value ??= load())
}
