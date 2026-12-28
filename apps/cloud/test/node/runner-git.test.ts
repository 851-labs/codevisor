import { defaultKeyHasher } from "@better-auth/api-key"
import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { apikey } from "@codevisor/cloud-db/schema"
import { expect, it } from "vitest"

import type { StoredSandbox } from "../../src/sandboxes/records.ts"
import { runnerGitRoutes } from "../../src/sandboxes/runner-git.ts"
import { fakeSandboxWorld } from "./sandbox-test-support.ts"

const repoUrl = "https://github.com/Acme/Runner.git"
const projectId = "runner-project"
const deviceId = "assigned-machine"
const sandbox: StoredSandbox = {
  id: "sandbox",
  name: "Sandbox",
  projectId: "local-project",
  repoUrl,
  provider: "daytona",
  platform: "linux",
  createdOn: "codevisor-cloud",
  createdAt: "2026-12-04T00:00:00Z",
  deviceId,
  state: "ready",
  runner: { projectId, accountId: "account", archiveBase: "base" }
}

const setup = async () => {
  const { db, deps } = await fakeSandboxWorld()
  const key = crypto.randomUUID()
  const createdAt = new Date(sandbox.createdAt)
  await db.insert(apikey).values({
    id: crypto.randomUUID(),
    referenceId: deps.userId,
    key: await defaultKeyHasher(key),
    metadata: JSON.stringify({ deviceId }),
    createdAt,
    updatedAt: createdAt
  })
  const env = {
    DB: db,
    sandboxRuntime: deps.services.runtime,
    SANDBOX_SECRETS_KEY: "1:" + Buffer.alloc(32, 7).toString("base64url")
  }
  const request = (project = { projectId, repoUrl }, credential = key) =>
    runnerGitRoutes.request(
      "/api/machine/sandboxes/sandbox/git-credential",
      {
        method: "POST",
        headers: { "x-api-key": credential, "content-type": "application/json" },
        body: JSON.stringify(project)
      },
      env
    )

  await deps.records.put(sandbox)
  await deps.environment.replaceGitSignIns([
    { host: "gitlab.com", token: "unrelated" },
    { host: "GitHub.com", token: "first" }
  ])
  return {
    request,
    deps,
    consent: () => deps.services.store.agree(deps.userId, SANDBOX_STATEMENT_VERSION)
  }
}

it("shares only the current GitHub sign-in with a consenting runner's assigned project", async () => {
  const { request, deps, consent } = await setup()
  expect((await request(undefined, "invalid-key")).status).toBe(401)
  expect((await request()).status).toBe(409)
  await consent()
  const first = await request()
  expect(first.status).toBe(200)
  expect(first.headers.get("cache-control")).toContain("no-store")
  expect(await first.json()).toEqual({ gitToken: "first" })

  await deps.environment.replaceGitSignIns([{ host: "github.com", token: "rotated" }])
  expect(await (await request()).json()).toEqual({ gitToken: "rotated" })
  await deps.environment.replaceGitSignIns([{ host: "github.com", token: "bad\npassword=bad" }])
  expect((await request()).status).toBe(204)
  await deps.environment.replaceGitSignIns([{ host: "github.com.example.test", token: "other" }])
  expect((await request()).status).toBe(204)
})

it("rejects credentials for other checkouts, inactive assignments and non-runner machines", async () => {
  const { request, deps, consent } = await setup()
  await consent()
  expect((await request({ projectId, repoUrl: "https://github.com/Acme/Other" })).status).toBe(403)
  expect((await request({ projectId: "other", repoUrl })).status).toBe(403)
  const unsupported = "https://github.com@example.test/Acme/Runner"
  await deps.records.put({ ...sandbox, repoUrl: unsupported })
  expect((await request({ projectId, repoUrl: unsupported })).status).toBe(400)

  const invalid: Partial<StoredSandbox>[] = [
    { deviceId: "replacement" },
    { runner: undefined },
    { repoUrl: undefined },
    { createdOn: "mac" },
    { state: "bootstrapping" },
    { state: "archived" },
    { power: "paused" },
    { replacingDevice: deviceId },
    { cancelled: true }
  ]
  for (const changes of invalid) {
    await deps.records.put({ ...sandbox, ...changes })
    const denied = await request()
    expect(denied.status, JSON.stringify(changes)).toBe(403)
    expect(await denied.text()).not.toContain("first")
  }
})
