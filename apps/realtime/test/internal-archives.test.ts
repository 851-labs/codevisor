import { DEV_REALTIME_SIGNING_KEY, realtimeSigner } from "@codevisor/cloud-realtime"
import { SELF } from "cloudflare:test"
import { expect, it } from "vitest"

import { BASE } from "./realtime-test-support.js"

it("only serves private sandbox bytes to the signed cloud service", async () => {
  const url = BASE + "/internal/v1/sandbox-archives/1e928ebf-97fe-4f76-ab37-aafc82a16512"
  const headers = {
    authorization: "Bearer " + (await realtimeSigner(DEV_REALTIME_SIGNING_KEY).internalToken())
  }
  const body = Uint8Array.of(0, 255, 19)
  expect((await SELF.fetch(url, { method: "PUT", body })).status).toBe(401)
  expect((await SELF.fetch(url, { method: "PUT", body, headers })).status).toBe(204)
  expect((await SELF.fetch(url)).status).toBe(401)
  expect((await SELF.fetch(url, { method: "DELETE" })).status).toBe(401)
  const reply = await SELF.fetch(url, { headers })
  expect(reply.headers.get("cache-control")).toContain("no-store")
  expect(new Uint8Array(await reply.arrayBuffer())).toEqual(body)
  expect((await SELF.fetch(url, { method: "DELETE", headers })).status).toBe(204)
  expect((await SELF.fetch(url, { headers })).status).toBe(404)
})
