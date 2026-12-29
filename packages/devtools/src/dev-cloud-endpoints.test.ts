import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { advertisedEndpoints, devSandboxKey } from "./dev-cloud.ts"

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

it("keeps sandbox secrets readable across local restarts and separate across worktrees", () => {
  const root = mkdtempSync(join(tmpdir(), "dev-cloud-"))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const first = join(root, "first")
  expect(devSandboxKey(first, "configured")).toBe("configured")
  expect(existsSync(first)).toBe(false)
  const key = devSandboxKey(first)
  expect(key).toMatch(/^1:[A-Za-z0-9_-]{43}$/)
  expect(devSandboxKey(first)).toBe(key)
  expect(devSandboxKey(join(root, "other"))).not.toBe(key)
  if (process.platform !== "win32")
    expect(statSync(join(first, "sandbox-secrets.key")).mode & 0o077).toBe(0)
})
