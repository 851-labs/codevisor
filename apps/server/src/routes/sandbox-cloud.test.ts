import type { Sandbox } from "@codevisor/api"
import { describe, expect, it, vi } from "vitest"

import { CloudSandboxError } from "../infra/cloud-sandbox-client.js"
import { sandboxHarness } from "../infra/sandbox-test-support.js"
import { makeEventFanout } from "../server-context.js"
import { jsonRequest, run, startWithApp } from "../test-support.js"
import type { CloudSandboxes } from "./sandboxes.js"

const record = (id: string, provider: Sandbox["provider"]): Sandbox => ({
  id,
  provider,
  name: id,
  projectId: "project-1",
  state: "ready",
  createdAt: "2026-12-01T00:00:00.000Z"
})

const fakeCloud = (
  answer: (method: string, path: string, body: unknown) => unknown,
  waiting: ReadonlyArray<Sandbox> = []
) => {
  const calls: Array<{ method: string; path: string; body: unknown }> = []
  const cloud: CloudSandboxes = {
    exchange: async (method, path, body) => {
      calls.push({ method, path, body })
      const answered = answer(method, path, body)
      if (answered instanceof CloudSandboxError) throw answered
      return { status: method === "POST" ? 202 : 200, body: answered }
    },
    awaitingHandoff: async () => waiting,
    restore: async () => {}
  }
  return { cloud, calls }
}

const serverWith = async (cloud: CloudSandboxes, releaseChannel?: () => "stable" | "alpha") => {
  const harness = await sandboxHarness()
  return startWithApp({
    ...harness.services,
    sandboxes: {
      sandboxes: harness.machines,
      catalog: harness.catalog,
      cloud,
      ...(releaseChannel && { releaseChannel })
    }
  })
}

describe("a machine passing cloud sandboxes through to Codevisor Cloud", () => {
  it("starts a sandbox on this machine's release channel unless the request names one", async () => {
    const { cloud, calls } = fakeCloud(() => record("new", "e2b"))
    const server = await serverWith(cloud, () => "alpha")
    const start = (body: object) =>
      jsonRequest(server, "/v1/sandboxes", { method: "POST", body: JSON.stringify(body) })
    const request = { profileId: "cloud-profile", projectId: "project-1" }

    await start(request)
    await start({ ...request, releaseChannel: "stable" })

    expect(calls.map(({ body }) => body)).toEqual([
      { ...request, releaseChannel: "alpha" },
      { ...request, releaseChannel: "stable" }
    ])
  })

  it("requests an environment upload when a shared login changes, ignoring repeated syncs", async () => {
    const { services, machines, catalog } = await sandboxHarness()
    const environmentChanged = vi.fn()
    const fanout = await run(makeEventFanout)
    const server = await startWithApp(
      {
        ...services,
        sandboxes: { sandboxes: machines, catalog, environmentChanged }
      },
      fanout
    )
    const published = Promise.withResolvers<void>()
    let changes = 0
    const unsubscribe = fanout.subscribe((event) => {
      if (
        event.kind === "sync.changed" &&
        event.subjectId === "harness-shared-accounts" &&
        ++changes === 2
      )
        published.resolve()
    })
    const sync = (wallMs: number) =>
      jsonRequest(server, "/v1/sync/harness-shared-accounts", {
        method: "PUT",
        body: JSON.stringify({
          entries: [
            {
              key: "shared-claude",
              value: {
                harnessId: "claude-code",
                credential: { id: "claude-credential-" + wallMs, key: "k".repeat(43) }
              },
              timestamp: { wallMs, counter: 0, deviceId: "mac" }
            }
          ]
        })
      })

    expect((await sync(1)).status).toBe(200)
    expect((await sync(1)).status).toBe(200)
    expect((await sync(2)).status).toBe(200)
    await published.promise
    unsubscribe()
    expect(environmentChanged).toHaveBeenCalledTimes(2)
  })

  it("lists the cloud's sandboxes beside its own and the ones still waiting to move", async () => {
    const { cloud } = fakeCloud((_method, path) =>
      path === "/api/sandboxes" ? [record("in-cloud", "daytona"), record("waiting", "daytona")] : {}
    )
    const server = await serverWith({
      ...cloud,
      awaitingHandoff: async () => [record("waiting", "daytona")]
    })

    const listed = await jsonRequest(server, "/v1/sandboxes")

    expect(listed.body).toEqual([record("waiting", "daytona"), record("in-cloud", "daytona")])
  })

  it("lists a provider still waiting to move without any of its values", async () => {
    const harness = await sandboxHarness()
    await harness.catalog.settings.putAccount({
      id: "legacy",
      provider: "daytona",
      values: { apiKey: "dtn_secret" },
      createdAt: "2026-11-01T00:00:00.000Z"
    })
    const server = await startWithApp({
      ...harness.services,
      sandboxes: {
        sandboxes: harness.machines,
        catalog: harness.catalog,
        cloud: fakeCloud(() => ({ accounts: [] })).cloud
      }
    })

    const listed = await jsonRequest(server, "/v1/sandbox-accounts")

    expect(Reflect.get(Object(listed.body), "accounts")).toContainEqual(
      expect.objectContaining({
        id: "legacy",
        provider: "daytona",
        values: {},
        secretsSet: ["apiKey"]
      })
    )
    expect(JSON.stringify(listed.body)).not.toContain("dtn_secret")
  })

  it("sends a cloud provider's sandbox actions to the cloud, and the cloud's refusals back", async () => {
    const { cloud, calls } = fakeCloud((_method, path) =>
      path === "/api/sandbox-accounts"
        ? new CloudSandboxError(409, "Agree first", "sandboxConsentNeeded")
        : record("in-cloud", "daytona")
    )
    const server = await serverWith(cloud)

    const woken = await jsonRequest(server, "/v1/sandboxes/in-cloud/wake", { method: "POST" })
    const added = await jsonRequest(server, "/v1/sandbox-accounts", {
      method: "POST",
      body: JSON.stringify({ provider: "daytona", values: { apiKey: "dtn_key" } })
    })

    expect(woken.status).toBe(202)
    expect(added.status).toBe(409)
    expect(added.body).toMatchObject({ code: "sandboxConsentNeeded" })
    expect(calls).toEqual([
      { method: "POST", path: "/api/sandboxes/in-cloud/wake", body: {} },
      {
        method: "POST",
        path: "/api/sandbox-accounts",
        body: { provider: "daytona", values: { apiKey: "dtn_key" } }
      }
    ])
  })

  it("holds actions on a sandbox that hasn't moved yet until the person agrees", async () => {
    const { cloud, calls } = fakeCloud(() => ({}), [record("waiting", "daytona")])
    const server = await serverWith(cloud)

    const paused = await jsonRequest(server, "/v1/sandboxes/waiting", { method: "DELETE" })

    expect(paused.status).toBe(409)
    expect(paused.body).toMatchObject({ code: "sandboxConsentNeeded" })
    expect(calls).toEqual([])
  })
})
