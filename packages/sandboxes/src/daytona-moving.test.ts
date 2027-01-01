import { once } from "node:events"
import { createServer } from "node:http"

import { describe, expect, it, onTestFinished, vi } from "vitest"

import { daytonaMoving } from "./daytona-moving.js"
import type { DaytonaV0 } from "./daytona-v0.js"
import { readComparison } from "./moving.js"

const onV0 = "00000000-1234-4000-8000-000000000001"
const another = "00000000-1234-4000-8000-000000000002"
const stillOnV0 = "Until then, you can wake this sandbox and push your work."

interface Answer {
  readonly status?: number
  readonly body: unknown
}

const listing = (...sandboxes: ReadonlyArray<object>): Answer => ({
  body: { sandboxes, next_cursor: null }
})
const offered = { v0_id: onV0, importable: true, reason: null }
const notArchived = { v0_id: onV0, importable: false, reason: "not_archived" }
const broken = { v0_id: onV0, importable: false, reason: "backup_failed" }

const migrationApi = async (answer: (url: URL, body: unknown) => Answer) => {
  const server = createServer(async (req, res) => {
    let data = ""
    for await (const part of req) data += part
    const url = new URL(req.url ?? "", "http://localhost")
    const { status = 200, body } = answer(url, data ? JSON.parse(data) : undefined)
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify(body))
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = server.address()
  if (!address || typeof address === "string") throw new Error("Missing server address")
  vi.stubEnv("DAYTONA_V2_API_URL", `http://127.0.0.1:${address.port}`)
  onTestFinished(() => {
    vi.unstubAllEnvs()
    server.close()
  })
}

const original = (state?: string) => {
  const archive = vi.fn<DaytonaV0["archive"]>(() => Promise.resolve())
  const found = state === undefined ? undefined : { id: onV0, state, labels: {} }
  const info = () => Promise.resolve(found)
  return { archive, moving: daytonaMoving("key", { archive, info }) }
}

describe("moving a Daytona sandbox to v2", () => {
  it.each([
    { sandbox: "Linux on v0", platform: "linux", id: onV0, needed: true },
    { sandbox: "Windows on v0", platform: "win32", id: onV0, needed: false },
    { sandbox: "Linux on v2", platform: "linux", id: "sbx_1", needed: false },
    { sandbox: "a Mac", platform: "darwin", id: "macos:sbx_1", needed: false },
    { sandbox: "one that was never created", platform: "linux", id: undefined, needed: false }
  ] as const)("is needed: $needed for $sandbox", ({ platform, id, needed }) => {
    expect(original().moving.isNeeded({ providerMachineId: id, platform })).toBe(needed)
  })

  it("finds the sandbox on a later page, and lets it move before it's archived", async () => {
    await migrationApi(({ searchParams }) => {
      if (searchParams.get("cursor") === "a+b") return listing(notArchived)
      return { body: { sandboxes: [{ ...broken, v0_id: another }], next_cursor: "a+b" } }
    })

    await expect(original().moving.check(onV0)).resolves.toBeUndefined()
  })

  it.each([
    {
      problem: "a key for another project",
      answer: { status: 403, body: { code: "V0_MIGRATION_DEFAULT_PROJECT_ONLY" } },
      says: "default Daytona project"
    },
    {
      problem: "a key without access to v2",
      answer: { status: 401, body: { code: "UNAUTHORIZED" } },
      says: "no access to Daytona v2"
    },
    {
      problem: "an account that has to pay first",
      answer: { status: 402, body: { message: "Add a payment method" } },
      says: "Add a payment method"
    },
    {
      problem: "a sandbox that Daytona can't import",
      answer: listing(broken),
      says: "backup_failed"
    },
    {
      problem: "a sandbox that Daytona doesn't list",
      answer: listing(),
      says: "doesn’t offer this sandbox"
    }
  ])("explains $problem, and that the work is still there", async ({ answer, says }) => {
    await migrationApi(() => answer)

    const checked = original().moving.check(onV0)

    await expect(checked).rejects.toThrow(says)
    await expect(checked).rejects.toThrow(stillOnV0)
  })

  it("reports an outage without calling the sandbox impossible to move", async () => {
    await migrationApi(() => ({ status: 503, body: "down" }))

    await expect(original().moving.check(onV0)).rejects.toThrow(/^Daytona answered with 503$/)
  })

  it.each([
    { state: "stopped", listed: notArchived, archives: 1, ready: false },
    { state: "archiving", listed: notArchived, archives: 0, ready: false },
    { state: "archived", listed: notArchived, archives: 0, ready: false },
    { state: "archived", listed: offered, archives: 0, ready: true }
  ])(
    "is ready to copy: $ready while v0 says $state",
    async ({ state, listed, archives, ready }) => {
      await migrationApi(() => listing(listed))
      const { archive, moving } = original(state)

      expect(await moving.archive(onV0)).toBe(ready)
      expect(archive).toHaveBeenCalledTimes(archives)
    }
  )

  it("stops when the original is gone or can't be imported once it's archived", async () => {
    await migrationApi(() => listing(broken))

    await expect(original().moving.archive(onV0)).rejects.toThrow("no longer has this sandbox")
    await expect(original("archived").moving.archive(onV0)).rejects.toThrow("backup_failed")
  })

  it("takes the copy that exists unless a new one is asked for", async () => {
    await migrationApi(({ pathname }, body) => {
      if (pathname !== `/migration/v0/sandboxes/${onV0}/import`) return { status: 404, body: {} }
      const isNew = JSON.stringify(body) === JSON.stringify({ force: true })
      return { body: { sandbox_id: isNew ? "sbx_new" : "sbx_existing" } }
    })
    const { moving } = original()

    expect(await moving.copy(onV0, { anew: false })).toBe("sbx_existing")
    expect(await moving.copy(onV0, { anew: true })).toBe("sbx_new")
  })

  it("fails when Daytona doesn't name the copy", async () => {
    await migrationApi(() => ({ body: {} }))

    await expect(original().moving.copy(onV0, { anew: false })).rejects.toThrow("didn’t name")
  })
})

it.each(["", "sam", "Killed"])("never takes a cut-off comparison (%j) for a result", (stdout) => {
  expect(() => readComparison(stdout)).toThrow("didn’t compare its files")
})
