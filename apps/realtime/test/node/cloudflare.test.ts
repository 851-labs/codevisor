import { describe, expect, it } from "vitest"

import { cloudflareEdge } from "../../ops/cloudflare.js"

interface Call {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

const fakeCloudflare = (answers: Record<string, unknown>) => {
  const calls: Call[] = []
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(urlOf(input))
    const path = `${url.pathname.replace("/client/v4", "")}${url.search}`
    const method = init?.method ?? "GET"
    calls.push({
      method,
      path,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined
    })
    const key = `${method} ${path}`
    if (key in answers && answers[key] === 404) {
      return Response.json({ success: false, errors: [{ message: "not found" }] }, { status: 404 })
    }
    if (key in answers && answers[key] === 403) {
      return Response.json(
        {
          success: false,
          errors: [{ code: 10000, message: "Authentication error" }],
          messages: [],
          result: null
        },
        { status: 403 }
      )
    }
    return Response.json({
      success: true,
      errors: null,
      messages: null,
      result: answers[key] ?? { id: "new" }
    })
  }
  const edge = cloudflareEdge({ token: "token", accountId: "acct", fetch })
  return { edge, calls: () => calls.filter((call) => !call.path.startsWith("/zones?name=")) }
}

const urlOf = (input: RequestInfo | URL): string => {
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return input
}

const zone = { "GET /zones?name=codevisor.dev": [{ id: "zone" }] }
const entrypoint = "/zones/zone/rulesets/phases/http_request_late_transform/entrypoint"

describe("Cloudflare edge", () => {
  it("points the host at Fly through the proxy and back at the Worker's custom domain", async () => {
    const { edge, calls } = fakeCloudflare(zone)

    await edge.detachCustomDomain("domain-1")
    await edge.createOriginRecord()
    await edge.attachCustomDomain()

    expect(calls()).toEqual([
      { method: "DELETE", path: "/accounts/acct/workers/domains/domain-1", body: undefined },
      {
        method: "POST",
        path: "/zones/zone/dns_records",
        body: {
          type: "CNAME",
          name: "cloud.codevisor.dev",
          content: "codevisor-cloud.fly.dev",
          proxied: true,
          ttl: 1
        }
      },
      {
        method: "PUT",
        path: "/accounts/acct/workers/domains",
        body: {
          hostname: "cloud.codevisor.dev",
          service: "codevisor-cloud",
          environment: "production",
          zone_id: "zone"
        }
      }
    ])
  })

  it("adds the edge secret rule without replacing the zone's other header rules", async () => {
    const created = fakeCloudflare({ ...zone, [`GET ${entrypoint}`]: 404 })
    await created.edge.setEdgeSecretRule("s1")
    expect(created.calls().at(-1)).toMatchObject({ method: "PUT", path: entrypoint })

    const added = fakeCloudflare({
      ...zone,
      [`GET ${entrypoint}`]: { id: "ruleset", rules: [{ id: "other", ref: "someone_elses_rule" }] }
    })
    await added.edge.setEdgeSecretRule("s2")
    expect(added.calls().at(-1)).toMatchObject({
      method: "POST",
      path: "/zones/zone/rulesets/ruleset/rules",
      body: {
        ref: "codevisor_edge_secret",
        expression: '(http.host eq "cloud.codevisor.dev")',
        action_parameters: { headers: { "x-codevisor-edge": { operation: "set", value: "s2" } } }
      }
    })

    const updated = fakeCloudflare({
      ...zone,
      [`GET ${entrypoint}`]: {
        id: "ruleset",
        rules: [{ id: "mine", ref: "codevisor_edge_secret" }]
      }
    })
    await updated.edge.setEdgeSecretRule("s3")
    expect(updated.calls().at(-1)).toMatchObject({
      method: "PATCH",
      path: "/zones/zone/rulesets/ruleset/rules/mine"
    })
  })

  it("recognizes the Worker's custom domain only when it belongs to this Worker", async () => {
    const mine = fakeCloudflare({
      ...zone,
      "GET /accounts/acct/workers/domains?hostname=cloud.codevisor.dev": [
        { id: "other", service: "some-other-worker" },
        { id: "ours", service: "codevisor-cloud" }
      ]
    })
    expect(await mine.edge.customDomainId()).toBe("ours")
  })

  it("reads Cloudflare's null errors on success and names the permission a refusal needs", async () => {
    const refused = fakeCloudflare({
      ...zone,
      "GET /accounts/acct/workers/domains?hostname=cloud.codevisor.dev": [
        { id: "ours", service: "codevisor-cloud" }
      ],
      "GET /zones/zone/dns_records?name=cloud.codevisor.dev": 403
    })

    expect(await refused.edge.customDomainId()).toBe("ours")
    await expect(refused.edge.hostRecords()).rejects.toThrow(
      "GET /zones/zone/dns_records failed (403): 10000 Authentication error (the token needs Zone → DNS)"
    )
  })
})
