import { describe, expect, it } from "vitest"

import { cloudflareEdge } from "../../ops/cloudflare.js"
import { PRODUCTION } from "../../ops/model.js"

const edgeAnswering = (answer: (path: string) => Response) =>
  cloudflareEdge(
    {
      token: "token",
      accountId: "acct",
      fetch: async (input) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname.replace(
          "/client/v4",
          ""
        )
        if (path === "/zones")
          return Response.json({ success: true, errors: null, result: [{ id: "zone" }] })
        return answer(path)
      }
    },
    PRODUCTION
  )

describe("reading Cloudflare", () => {
  it("reads Cloudflare's null errors on success", async () => {
    const edge = edgeAnswering(() =>
      Response.json({
        success: true,
        errors: null,
        messages: null,
        result: [{ id: "d", service: "codevisor-cloud", hostname: "cloud.codevisor.dev" }]
      })
    )
    expect(await edge.customDomainService()).toBe("codevisor-cloud")
  })

  it("fails clearly on an empty success it needs a result from, or on an error page", async () => {
    expect(
      await edgeAnswering(() => new Response(null, { status: 204 }))
        .customDomainService()
        .catch((cause: unknown) => String(cause))
    ).toContain("succeeded (204) without the result the deploy needs")
    expect(
      await edgeAnswering(() => new Response("<html>1016</html>", { status: 530 }))
        .hostRecords()
        .catch((cause: unknown) => String(cause))
    ).toContain("answered 530 with a body that isn't Cloudflare's JSON: <html>1016</html>")
  })

  it("names the permission a refusal needs", async () => {
    const edge = edgeAnswering(() =>
      Response.json(
        {
          success: false,
          errors: [{ code: 10000, message: "Authentication error" }],
          result: null
        },
        { status: 403 }
      )
    )
    await expect(edge.hostRecords()).rejects.toThrow(
      "GET /zones/zone/dns_records failed (403): 10000 Authentication error (the token needs Zone → DNS (read))"
    )
  })
})
