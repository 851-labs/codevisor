import { describe, expect, it } from "vitest"

import { advertisedEndpoints } from "../../src/endpoints.ts"

describe("advertising the api and realtime addresses", () => {
  it("advertises both origins only when both are set", () => {
    expect(
      advertisedEndpoints({
        ADVERTISED_API_URL: "https://api.codevisor.dev/",
        ADVERTISED_REALTIME_URL: "https://realtime.codevisor.dev"
      })
    ).toEqual({ api: "https://api.codevisor.dev", realtime: "https://realtime.codevisor.dev" })
    expect(advertisedEndpoints({ ADVERTISED_API_URL: "https://api.codevisor.dev" })).toBeUndefined()
    expect(advertisedEndpoints({})).toBeUndefined()
  })

  it("ignores values that aren't web origins", () => {
    expect(
      advertisedEndpoints({
        ADVERTISED_API_URL: "not a url",
        ADVERTISED_REALTIME_URL: "ftp://x.example"
      })
    ).toBeUndefined()
  })
})
