import { z } from "zod"

import { CUTOVER, type DnsRecord, type Edge, type Route } from "./model.js"

export interface CloudflareAccess {
  readonly token: string
  readonly accountId: string
  readonly apiBase?: string
  readonly fetch?: typeof fetch
}

export const cloudflareEdge = (access: CloudflareAccess): Edge => {
  const api = cloudflareApi(access)
  const zone = memo(async () => {
    const zones = await api.get(`/zones?name=${CUTOVER.zone}`, z.array(Identified))
    if (zones[0] === undefined) throw new Error(`No Cloudflare zone ${CUTOVER.zone}`)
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
      const probeName = `_codevisor-cutover-preflight.${CUTOVER.zone}`
      const record = await api.post(`/zones/${await zone()}/dns_records`, Identified, {
        type: "TXT",
        name: probeName,
        content: "preflight",
        ttl: 60
      })
      await api.delete(`/zones/${await zone()}/dns_records/${record.id}`)
      const route = await api.post(`/zones/${await zone()}/workers/routes`, Identified, {
        pattern: `${CUTOVER.host}/__codevisor-cutover-preflight*`,
        script: CUTOVER.script
      })
      await api.delete(`/zones/${await zone()}/workers/routes/${route.id}`)
      await api.get(domains, z.unknown())
      await api.get(`/zones/${await zone()}/rulesets`, z.unknown())
    },
    sslMode: async () => (await api.get(`/zones/${await zone()}/settings/ssl`, Setting)).value,
    customDomainId: async () => {
      const attached = await api.get(`${domains}?hostname=${CUTOVER.host}`, z.array(WorkerDomain))
      return attached.find((domain) => domain.service === CUTOVER.script)?.id
    },
    attachCustomDomain: async () => {
      await api.put(domains, z.unknown(), {
        hostname: CUTOVER.host,
        service: CUTOVER.script,
        environment: "production",
        zone_id: await zone()
      })
    },
    detachCustomDomain: async (id) => api.delete(`${domains}/${id}`),
    hostRecords: async () =>
      api.get(`/zones/${await zone()}/dns_records?name=${CUTOVER.host}`, z.array(Record)),
    createOriginRecord: async () => {
      await api.post(`/zones/${await zone()}/dns_records`, z.unknown(), {
        type: "CNAME",
        name: CUTOVER.host,
        content: CUTOVER.flyOrigin,
        proxied: true,
        ttl: 1
      })
    },
    deleteRecord: async (id) => api.delete(`/zones/${await zone()}/dns_records/${id}`),
    routes: async () => api.get(`/zones/${await zone()}/workers/routes`, z.array(WorkerRoute)),
    createRoute: async (pattern) => {
      await api.post(`/zones/${await zone()}/workers/routes`, z.unknown(), {
        pattern,
        script: CUTOVER.script
      })
    },
    deleteRoute: async (id) => api.delete(`/zones/${await zone()}/workers/routes/${id}`),
    hasEdgeSecretRule: async () => (await edgeRuleset(api, await zone()))?.rule !== undefined,
    setEdgeSecretRule: async (secret) => setEdgeRule(api, await zone(), secret),
    enableVisitorLocation: async () => {
      await api.patch(`/zones/${await zone()}/managed_headers`, z.unknown(), {
        managed_request_headers: [{ id: "add_visitor_location_headers", enabled: true }],
        managed_response_headers: []
      })
    },
    ensureDnsOnlyCname: async (name, target) => {
      const existing = await api.get(
        `/zones/${await zone()}/dns_records?name=${name}`,
        z.array(Record)
      )
      if (existing.some((record) => record.type === "CNAME" && record.content === target)) return
      for (const record of existing)
        await api.delete(`/zones/${await zone()}/dns_records/${record.id}`)
      await api.post(`/zones/${await zone()}/dns_records`, z.unknown(), {
        type: "CNAME",
        name,
        content: target,
        proxied: false,
        ttl: 60
      })
    }
  }
  return edge
}

export const EDGE_RULE_REF = "codevisor_edge_secret"

const edgePhase = "http_request_late_transform"

const edgeRule = (secret: string) => ({
  ref: EDGE_RULE_REF,
  description: "Codevisor cloud: prove a request came through this zone",
  expression: `(http.host eq "${CUTOVER.host}")`,
  action: "rewrite",
  action_parameters: { headers: { "x-codevisor-edge": { operation: "set", value: secret } } },
  enabled: true
})

const edgeRuleset = async (api: CloudflareApi, zone: string) => {
  const ruleset = await api
    .get(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, Ruleset)
    .catch((cause: unknown) => {
      if (cause instanceof CloudflareError && cause.status === 404) return undefined
      throw cause
    })
  if (ruleset === undefined) return undefined
  return { id: ruleset.id, rule: ruleset.rules?.find((rule) => rule.ref === EDGE_RULE_REF) }
}

const setEdgeRule = async (api: CloudflareApi, zone: string, secret: string): Promise<void> => {
  const existing = await edgeRuleset(api, zone)
  if (existing === undefined) {
    await api.put(`/zones/${zone}/rulesets/phases/${edgePhase}/entrypoint`, z.unknown(), {
      rules: [edgeRule(secret)]
    })
    return
  }
  if (existing.rule === undefined) {
    await api.post(`/zones/${zone}/rulesets/${existing.id}/rules`, z.unknown(), edgeRule(secret))
    return
  }
  await api.patch(
    `/zones/${zone}/rulesets/${existing.id}/rules/${existing.rule.id}`,
    z.unknown(),
    edgeRule(secret)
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
    const parsed = Envelope.safeParse(await response.json().catch(() => undefined))
    if (!parsed.success) {
      throw new CloudflareError(
        response.status,
        `${method} ${path.split("?")[0]} answered ${response.status} with an unexpected body`
      )
    }
    const payload = parsed.data
    if (!response.ok || payload.success === false) {
      const reason = `${errorsOf(payload)}${permissionHint(response.status, path)}`
      throw new CloudflareError(
        response.status,
        `${method} ${path.split("?")[0]} failed (${response.status}): ${reason}`
      )
    }
    return schema.parse(payload.result)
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
