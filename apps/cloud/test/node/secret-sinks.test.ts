import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it, onTestFinished } from "vitest"

import { flySink } from "../../src/ops/secret-sinks.ts"

const fakeFlyctl = async (script: string): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "fake-flyctl-"))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  const path = join(directory, "flyctl")
  await writeFile(path, `#!/bin/sh\n${script}\n`)
  await chmod(path, 0o755)
  return path
}

const secrets = { values: { BETTER_AUTH_SECRET: "super-secret-value-123" }, missing: [] }

describe("Fly sink", () => {
  it("surfaces flyctl's error without ever showing a secret value", async () => {
    const flyctl = await fakeFlyctl('cat >&2; echo " could not import" >&2; exit 1')

    const failure = await flySink("app", flyctl)
      .write(secrets)
      .catch((cause: Error) => cause.message)

    expect(failure).toContain("could not import")
    expect(failure).toContain("[redacted]")
    expect(failure).not.toContain("super-secret-value-123")
  })

  it("checks it can list and write the app's secrets before anything is transferred", async () => {
    process.env.FLY_API_TOKEN = "token"
    onTestFinished(() => void delete process.env.FLY_API_TOKEN)
    const calls = await mkdtemp(join(tmpdir(), "fake-flyctl-calls-"))
    onTestFinished(() => rm(calls, { recursive: true, force: true }))
    const flyctl = await fakeFlyctl(`echo "$*" >> ${join(calls, "log")}; [ "$2" != "unset" ]`)

    const failure = await flySink("app", flyctl)
      .check()
      .catch((cause: Error) => cause.message)

    expect(failure).toMatch(/secrets unset exited with 1/)
  })

  it("reports a flyctl that exits without reading its input instead of crashing", async () => {
    const flyctl = await fakeFlyctl('echo "unknown flag" >&2; exit 1')
    const values = { values: { BETTER_AUTH_SECRET: "x".repeat(1_000_000) }, missing: [] }

    const failure = await flySink("app", flyctl)
      .write(values)
      .catch((cause: Error) => cause.message)

    expect(failure).toMatch(/exited with 1: unknown flag/)
  })

  it("refuses at once without a Fly token", async () => {
    process.env.FLY_API_TOKEN = ""
    onTestFinished(() => void delete process.env.FLY_API_TOKEN)

    await expect(flySink("app", "/bin/true").check()).rejects.toThrow("FLY_API_TOKEN is empty")
  })
})
