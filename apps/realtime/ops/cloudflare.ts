import { z } from "zod"

import { PRODUCTION, type DnsRecord, type Edge, type Route, type Target } from "./model.js"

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
  const domains = `/accounts/${access.accountId}/workers/domains`
  const edge: Edge = {
    verify: async () => {
      const result = await api
        .get(`/accounts/${access.accountId}/tokens/verify`, TokenStatus)
        .catch(() => api.get("/user/tokens/verify", TokenStatus))
      if (result.status !== "active") throw new Error(`token status is ${result.status}`)
    },
    checkWrites: async () => {
      const probeName = `_codevisor-cutover-preflight.${target.zone}`
      const record = await api.post(`/zones/${await zone()}/dns_records`, Identified, {
        type: "TXT",
        name: probeName,
        content: "preflight",
        ttl: 60
      })
      await api.delete(`/zones/${await zone()}/dns_records/${record.id}`)
      const route = await api.post(`/zones/${await zone()}/workers/routes`, Identified, {
        pattern: `${target.host}/__codevisor-cutover-preflight*`,
        script: target.script
      })
      await api.delete(`/zones/${await zone()}/workers/routes/${route.id}`)
      await api.get(domains, z.unknown())
      await api.get(`/zones/${await zone()}/rulesets`, z.unknown())
    },
    sslMode: async () => (await api.get(`/zones/${await zone()}/settings/ssl`, Setting)).value,
    customDomainId: async () => {
      const attached = await api.get(`${domains}?hostname=${target.host}`, z.array(WorkerDomain))
      return attached.find((domain) => domain.service === target.script)?.id
    },
    attachCustomDomain: async () => {
      await api.put(
        `/accounts/${access.accountId}/workers/scripts/${target.script}/domains/records`,
        z.unknown(),
        {
          override_scope: true,
          override_existing_origin: true,
          override_existing_dns_record: true,
          origins: [{ hostname: target.host, zone_id: await zone() }]
        }
      )
    },
    detachCustomDomain: async (id) => api.delete(`${domains}/${id}`),
    hostRecords: async () =>
      api.get(`/zones/${await zone()}/dns_records?name=${target.host}`, z.array(Record)),
    createOriginRecord: async () => {
      await api.post(`/zones/${await zone()}/dns_records`, z.unknown(), {
        type: "CNAME",
        name: target.host,
        content: target.flyOrigin,
        proxied: true,
        ttl: 1
      })
    },
    deleteRecord: async (id) => api.delete(`/zones/${await zone()}/dns_records/${id}`),
    routes: async () => api.get(`/zones/${await zone()}/workers/routes`, z.array(WorkerRoute)),
    createRoute: async (pattern) => {
      await api.post(`/zones/${await zone()}/workers/routes`, z.unknown(), {
        pattern,
        script: target.script
      })
    },
    deleteRoute: async (id) => api.delete(`/zones/${await zone()}/workers/routes/${id}`),
    hasEdgeSecretRule: async () =>
      (await edgeRuleset(api, await zone(), target))?.rule !== undefined,
    setEdgeSecretRule: async (secret) => setEdgeRule(api, await zone(), target, secret),
    enableVisitorLocation: async () => {
      await api.patch(`/zones/${await zone()}/managed_headers`, z.unknown(), {
        managed_request_headers: [{ id: "add_visitor_location_headers", enabled: true }],
        managed_response_headers: []
      })
    },
    ensureDnsOnlyCname: async (name, content) => {
      const existing = await api.get(
        `/zones/${await zone()}/dns_records?name=${name}`,
        z.array(Record)
      )
      if (existing.some((record) => record.type === "CNAME" && record.content === content)) return
      for (const record of existing)
        await api.delete(`/zones/${await zone()}/dns_records/${record.id}`)
      await api.post(`/zones/${await zone()}/dns_records`, z.unknown(), {
        type: "CNAME",
        name,
        content,
        proxied: false,
        ttl: 60
      })
    }
  }
  return edge
}

export const edgeRuleRef = (target: Target): string => {
  if (target.host === PRODUCTION.host) return "codevisor_edge_secret"
  return `codevisor_edge_secret_${target.host.replaceAll(/[^a-z0-9]/g, "_")}`
}

const edgePhase = "http_request_late_transform"

const edgeRule = (target: Target, secret: string) => ({
  ref: edgeRuleRef(target),
  description: `Codevisor cloud: prove a request to ${target.host} came through this zone`,
  expression: `(http.host eq "${target.host}")`,
  action: "rewrite",
  action_parameters: { headers: { "x-codevisor-edge": { operation: "set", value: secret } } },
  enabled: true
})

const edgeRuleset = async (api: CloudflareApi, zone: string, target: Target) => {
  const ruleset = await api
    .get(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, Ruleset)
    .catch((cause: unknown) => {
      if (cause instanceof CloudflareError && cause.status === 404) return undefined
      throw cause
    })
  if (ruleset === undefined) return undefined
  return { id: ruleset.id, rule: ruleset.rules?.find((rule) => rule.ref === edgeRuleRef(target)) }
}

const setEdgeRule = async (
  api: CloudflareApi,
  zone: string,
  target: Target,
  secret: string
): Promise<void> => {
  const rule = edgeRule(target, secret)
  const existing = await edgeRuleset(api, zone, target)
  if (existing === undefined) {
    await api.put(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, z.unknown(), {
      rules: [rule]
    })
    return
  }
  if (existing.rule === undefined) {
    await api.post(`/zones/${zone}/rulesets/${existing.id}/rules`, z.unknown(), rule)
    return
  }
  await api.patch(
    `/zones/${zone}/rulesets/${existing.id}/rules/${existing.rule.id}`,
    z.unknown(),
    rule
  )
}

export class CloudflareError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message)
  }
}

type CloudflareApi = ReturnType<typeof cloudflareApi>

const cloudflareApi = (access: CloudflareAccess) => {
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
      `${where} succeeded (${status}) without the result the cutover needs`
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
  [/\/dns_records/, "Zone → DNS"],
  [/\/workers\/routes/, "Zone → Workers Routes"],
  [/\/workers\/domains/, "Account → Workers Scripts"],
  [/\/rulesets/, "Zone → Transform Rules"],
  [/\/managed_headers/, "Zone → Transform Rules (managed transforms)"],
  [/\/settings\//, "Zone → Zone Settings"],
  [/^\/zones\?/, "Zone → Zone (read)"]
]

const permissionHint = (status: number, path: string): string => {
  if (status !== 401 && status !== 403) return ""
  const needed = requiredPermissions.find(([pattern]) => pattern.test(path))?.[1]
  return needed === undefined ? "" : ` (the token needs ${needed})`
}

const Identified = z.object({ id: z.string() })
const TokenStatus = z.object({ status: z.string() })
const Setting = z.object({ value: z.string() })
const WorkerDomain = z.object({ id: z.string(), service: z.string() })

const Record = z
  .object({
    id: z.string(),
    type: z.string(),
    content: z.string(),
    proxied: z.boolean().default(false)
  })
  .transform((record): DnsRecord => record)

const WorkerRoute = z
  .object({ id: z.string(), pattern: z.string(), script: z.string().optional() })
  .transform((route): Route => ({ id: route.id, pattern: route.pattern, script: route.script }))

const Ruleset = z.object({
  id: z.string(),
  rules: z.array(z.object({ id: z.string(), ref: z.string().optional() })).optional()
})

const memo = <T>(load: () => Promise<T>): (() => Promise<T>) => {
  let value: Promise<T> | undefined
  return () => (value ??= load())
}
