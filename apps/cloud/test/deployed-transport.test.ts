import { describe, expect, it } from "vitest"

import { untilDeployed } from "../src/deployed-transport.js"

describe("untilDeployed", () => {
  it("retries the same request while the previous Worker version still answers 404", async () => {
    const bodies: string[] = []
    const statuses = [404, 404, 200]
    const transport = untilDeployed(
      async (request) => {
        bodies.push(await request.text())
        return new Response(null, { status: statuses.shift() ?? 500 })
      },
      { attempts: 5, delayMs: 0 }
    )

    const response = await transport(
      new Request("https://realtime.test/import", { method: "POST", body: "{}" })
    )

    expect(response.status).toBe(200)
    expect(bodies).toEqual(["{}", "{}", "{}"])
  })

  it("gives up with the 404 after the last attempt and passes other failures straight through", async () => {
    const notFound = untilDeployed(async () => new Response(null, { status: 404 }), {
      attempts: 3,
      delayMs: 0
    })
    const failing = untilDeployed(async () => new Response(null, { status: 500 }), {
      attempts: 3,
      delayMs: 0
    })

    expect((await notFound(new Request("https://realtime.test/a"))).status).toBe(404)
    expect((await failing(new Request("https://realtime.test/a"))).status).toBe(500)
  })
})
