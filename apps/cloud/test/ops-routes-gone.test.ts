import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { BASE } from "./cloud-test-support.js"

describe("one-time secret transfer", () => {
  it("is gone from the Worker for good", async () => {
    for (const path of ["/api/ops/secret-transfer", "/api/ops/secret-check"]) {
      expect((await SELF.fetch(`${BASE}${path}`, { method: "POST" })).status, path).toBe(404)
    }
  })
})
