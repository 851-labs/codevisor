import { describe, expect, it } from "vitest"

import { resolveServeModes } from "./serve-boot.js"
import { jsonRequest, run, start } from "./test-support.js"

describe("access through a local proxy", () => {
  it("keeps Windows token authentication enabled when a preview forwards to loopback", () => {
    expect(resolveServeModes({}, "127.0.0.1", "win32").authMode).toBe("token")
    expect(resolveServeModes({ auth: "none" }, "127.0.0.1", "win32").authMode).toBe("none")
    expect(resolveServeModes({}, "127.0.0.1", "darwin").authMode).toBe("none")
  })

  it("allows a direct local client but requires a bearer on forwarded requests", async () => {
    const { server, services } = await start({
      requireBearerToken: true,
      allowLocalhostWithoutAuth: true
    })
    const read = async (headers: Record<string, string>) =>
      (await jsonRequest(server, "/v1/info", { headers })).status
    expect(await read({})).toBe(200)
    expect(await read({ "X-Forwarded-For": "127.0.0.1" })).toBe(401)
    expect(await read({ Forwarded: "for=192.0.2.5" })).toBe(401)
    expect(await read({ "X-Forwarded-Host": "preview.example" })).toBe(401)
    expect(await read({ Via: "1.1 preview.example" })).toBe(401)
    const token = await run(services.db.issuePairingToken)
    expect(await read({ "X-Forwarded-For": "192.0.2.5", Authorization: `Bearer ${token}` })).toBe(
      200
    )
  })
})
