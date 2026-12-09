import { SELF } from "cloudflare:test"
import { describe, expect, it } from "vitest"

import { BASE } from "./cloud-test-support.js"

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47]

const png = async (path: string) => {
  const response = await SELF.fetch(`${BASE}${path}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  return { response, bytes }
}

describe("Codevisor's icon", () => {
  it("is served in every advertised size and as the favicon", async () => {
    for (const path of [
      "/icons/codevisor-32.png",
      "/icons/codevisor-64.png",
      "/icons/codevisor-128.png",
      "/icons/codevisor-256.png",
      "/favicon.ico"
    ]) {
      const { response, bytes } = await png(path)
      expect(response.status).toBe(200)
      expect(response.headers.get("content-type")).toBe("image/png")
      expect(Array.from(bytes.subarray(0, 4))).toEqual(PNG_SIGNATURE)
    }
    expect((await SELF.fetch(`${BASE}/icons/codevisor-48.png`)).status).toBe(404)
  })

  it("is linked from the cloud's pages", async () => {
    const page = await (await SELF.fetch(`${BASE}/`)).text()
    expect(page).toContain(
      '<link rel="icon" type="image/png" sizes="64x64" href="/icons/codevisor-64.png"/>'
    )
  })
})
