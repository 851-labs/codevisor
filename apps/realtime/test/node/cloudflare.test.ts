import { describe, expect, it } from "vitest"

import { cloudflareEdge } from "../../ops/cloudflare.js"
import { PRODUCTION, type Target } from "../../ops/model.js"

interface Call {
  readonly method: string
  readonly path: string
  readonly body: unknown
}

const fakeCloudflare = (answers: Record<string, unknown>, target: Target = PRODUCTION) => {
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
    if (answers[key] === empty) return new Response(null, { status: 204 })
    if (answers[key] === emptyOk) return new Response("", { status: 200 })
    if (answers[key] === errorPage) {
      return new Response("<html>error 1016</html>", {
        status: 530,
        headers: { "content-type": "text/html" }
      })
    }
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
  const edge = cloudflareEdge({ token: "token", accountId: "acct", fetch }, target)
  return { edge, calls: () => calls.filter((call) => !call.path.startsWith("/zones?name=")) }
}

const urlOf = (input: RequestInfo | URL): string => {
  if (input instanceof URL) return input.href
  if (input instanceof Request) return input.url
  return input
}

const empty = Symbol("204 with no body")
const emptyOk = Symbol("200 with no body")
const errorPage = Symbol("an HTML error page")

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
        path: "/accounts/acct/workers/scripts/codevisor-cloud/domains/records",
        body: {
          override_scope: true,
          override_existing_origin: true,
          override_existing_dns_record: true,
          origins: [{ hostname: "cloud.codevisor.dev", zone_id: "zone" }]
        }
      }
    ])
  })

  it("takes Cloudflare's 204 with no body as success, as the domain detach answers", async () => {
    const { edge } = fakeCloudflare({
      ...zone,
      "DELETE /accounts/acct/workers/domains/domain-1": empty,
      "DELETE /zones/zone/workers/routes/route-1": emptyOk
    })

    await expect(edge.detachCustomDomain("domain-1")).resolves.toBeUndefined()
    await expect(edge.deleteRoute("route-1")).resolves.toBeUndefined()
  })

  it("fails clearly when a call it needs a result from answers without one, or with an error page", async () => {
    const { edge } = fakeCloudflare({
      ...zone,
      "GET /accounts/acct/workers/domains?hostname=cloud.codevisor.dev": emptyOk,
      "GET /zones/zone/dns_records?name=cloud.codevisor.dev": errorPage
    })

    await expect(edge.customDomainId()).rejects.toThrow(
      "GET /accounts/acct/workers/domains succeeded (200) without the result the cutover needs"
    )
    await expect(edge.hostRecords()).rejects.toThrow(
      "GET /zones/zone/dns_records answered 530 with a body that isn't Cloudflare's JSON: <html>error 1016</html>"
    )
  })

  it("aims every call at the configured target, with its own edge rule", async () => {
    const target = {
      ...PRODUCTION,
      host: "cutover-test.codevisor.dev",
      script: "codevisor-cutover-rehearsal",
      flyApp: "codevisor-cutover-rehearsal",
      flyOrigin: "codevisor-cutover-rehearsal.fly.dev"
    }
    const { edge, calls } = fakeCloudflare(
      { ...zone, [`GET ${entrypoint}`]: { id: "ruleset", rules: [] } },
      target
    )

    await edge.createOriginRecord()
    await edge.attachCustomDomain()
    await edge.setEdgeSecretRule("s")

    expect(calls()).toMatchObject([
      {
        body: { name: "cutover-test.codevisor.dev", content: "codevisor-cutover-rehearsal.fly.dev" }
      },
      {
        path: "/accounts/acct/workers/scripts/codevisor-cutover-rehearsal/domains/records",
        body: { origins: [{ hostname: "cutover-test.codevisor.dev" }] }
      },
      { method: "GET" },
      {
        method: "POST",
        body: {
          ref: "codevisor_edge_secret_cutover_test_codevisor_dev",
          expression: '(http.host eq "cutover-test.codevisor.dev")'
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
