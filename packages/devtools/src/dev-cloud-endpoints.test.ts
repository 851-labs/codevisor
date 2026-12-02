import { describe, expect, it } from "vitest"

import { advertisedEndpoints } from "./dev-cloud.ts"

describe("the dev cloud's advertised addresses", () => {
  it("advertises the Node cloud as api and the Worker as realtime, unless overridden", () => {
    const ports = { cloudPort: 49664, cloudServerPort: 14664 }
    expect(advertisedEndpoints({}, ports)).toEqual({
      ADVERTISED_API_URL: "http://127.0.0.1:14664",
      ADVERTISED_REALTIME_URL: "http://127.0.0.1:49664"
    })
    expect(
      advertisedEndpoints(
        {
          CODEVISOR_DEV_ADVERTISED_API_URL: "http://127.0.0.1:9",
          CODEVISOR_DEV_ADVERTISED_REALTIME_URL: "http://127.0.0.1:9"
        },
        ports
      )
    ).toEqual({
      ADVERTISED_API_URL: "http://127.0.0.1:9",
      ADVERTISED_REALTIME_URL: "http://127.0.0.1:9"
    })
  })
})
