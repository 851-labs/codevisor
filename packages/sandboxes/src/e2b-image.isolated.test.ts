import { Template } from "e2b"
import { beforeEach, expect, it, vi } from "vitest"

import { e2bSdkClient } from "./e2b-sdk.js"

const { exists, tags, build } = vi.hoisted(() => ({
  exists: vi.fn<typeof Template.exists>(),
  tags: vi.fn<typeof Template.getTags>(),
  build: vi.fn<typeof Template.build>()
}))

vi.mock("e2b", async (original) => {
  const sdk = await original<typeof import("e2b")>()
  const factory = Object.assign(() => sdk.Template(), {
    exists,
    getTags: tags,
    build,
    toJSON: (image: Parameters<typeof Template.toJSON>[0]) => sdk.Template.toJSON(image)
  })
  return { ...sdk, Template: factory }
})

beforeEach(() => vi.resetAllMocks())

const size = { cpuCount: 2, memoryMB: 4096 }
const release = "0.1.120"
const template = "codevisor-base-2c-4g-server"

it("reuses a sized E2B template only for the requested server release", async () => {
  const client = e2bSdkClient("test-key")
  exists.mockResolvedValue(true)
  tags.mockResolvedValue([{ tag: "v0.1.120", buildId: "build", createdAt: new Date(0) }])
  build.mockResolvedValue({
    alias: template,
    name: template,
    tags: [],
    buildId: "new",
    templateId: "id"
  })
  await expect(client.sizedTemplate("base", size, release)).resolves.toBe(template + ":v0.1.120")
  expect(build).not.toHaveBeenCalled()
  const next = "0.1.121-alpha.3139"
  await expect(client.sizedTemplate("base", size, next)).resolves.toBe(template + ":v" + next)
  expect(build).toHaveBeenCalledWith(expect.anything(), template, {
    ...size,
    apiKey: "test-key",
    tags: ["v" + next]
  })
  const recipe = await Template.toJSON(build.mock.calls[0]![0])
  expect(recipe).toContain("CODEVISOR_VERSION='0.1.121-alpha.3139'")
  expect(recipe).toContain("root")
  expect(recipe).not.toContain("test-key")
})

it("retains the ordinary sized template when E2B refuses to build a runtime image", async () => {
  const client = e2bSdkClient("test-key")
  exists.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
  build.mockRejectedValue(new Error("quota"))
  await expect(client.sizedTemplate("base", size, release)).resolves.toBe("codevisor-base-2c-4g")
})
