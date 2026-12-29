import {
  sandboxArchive,
  sandboxConsent,
  sandboxDevice,
  sandboxProfile,
  sandboxRecord,
  sandboxSecret
} from "@codevisor/cloud-db/schema"
import { SELF } from "cloudflare:test"
import { beforeEach, describe, expect, it } from "vitest"
import { z } from "zod"

import { authed, BASE, connectMachine, devLogin } from "./cloud-test-support.js"
import { testDb } from "./database-test-support.js"
import { cloud, grant } from "./oauth-test-support.js"

const call = (path: string, init: RequestInit = {}) => SELF.fetch(`${BASE}${path}`, init)

const put = (path: string, body: unknown, headers: Record<string, string>) =>
  call(path, {
    method: "PUT",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body)
  })

const agree = (session: string) =>
  put("/api/sandbox-consent", { statementVersion: 1 }, authed(session))

beforeEach(async () => {
  await testDb().delete(sandboxSecret)
  await testDb().delete(sandboxConsent)
  await testDb().delete(sandboxRecord)
  await testDb().delete(sandboxArchive)
  await testDb().delete(sandboxDevice)
  await testDb().delete(sandboxProfile)
})

describe("the account's projects in Codevisor Cloud", () => {
  it("keeps each machine's projects sealed, replaces them on each upload, and lists them for the account", async () => {
    const session = await devLogin()
    const studio = await connectMachine(session, "mac-studio", undefined, { serverId: "m-studio" })
    const laptop = await connectMachine(session, "laptop")
    await agree(session)

    await put(
      "/api/sandbox-environment/projects",
      {
        projects: [
          { id: "p-1", name: "Hello-World", repoUrl: "https://github.com/octocat/Hello-World.git" },
          { id: "p-2", name: "Old name" }
        ]
      },
      { "x-api-key": studio.apiKey }
    )
    await put(
      "/api/sandbox-environment/projects",
      { projects: [{ id: "p-2", name: "Renamed" }] },
      { "x-api-key": studio.apiKey }
    )
    await put(
      "/api/sandbox-environment/projects",
      { projects: [{ id: "p-9", name: "emojis", repoUrl: "https://github.com/851-labs/emojis" }] },
      { "x-api-key": laptop.apiKey }
    )
    const listed = await call("/api/sandbox-projects", { headers: authed(session) })

    expect(listed.status).toBe(200)
    const { projects } = z.object({ projects: z.array(z.unknown()) }).parse(await listed.json())
    expect(projects).toHaveLength(2)
    expect(projects).toContainEqual({ id: "p-2", name: "Renamed", machineId: "m-studio" })
    expect(projects).toContainEqual({
      id: "p-9",
      name: "emojis",
      repoUrl: "https://github.com/851-labs/emojis",
      repoKey: "github.com/851-labs/emojis",
      machineId: `cloud:${laptop.deviceId}`
    })
    const rows = await testDb().select({ sealed: sandboxSecret.sealed }).from(sandboxSecret)
    expect(rows.map((row) => row.sealed).join()).not.toContain("emojis")
  })

  it("keeps client and machine project lists separate and requires consent for both", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    const upload = { projects: [{ id: "p-1", name: "app" }] }
    const fromClient = { projects: [{ id: "p-2", name: "Cloud project" }] }

    expect(
      (await put("/api/sandbox-environment/projects", fromClient, authed(session))).status
    ).toBe(409)
    expect(
      (await put("/api/sandbox-environment/projects", upload, { "x-api-key": machine.apiKey }))
        .status
    ).toBe(409)
    await agree(session)
    expect(
      (await put("/api/sandbox-environment/projects", fromClient, authed(session))).status
    ).toBe(204)
    const unsafe = {
      projects: [{ id: "p-3", name: "Private", repoUrl: "https://token@github.com/org/project" }]
    }
    expect((await put("/api/sandbox-environment/projects", unsafe, authed(session))).status).toBe(
      400
    )
    const status = async () => {
      const response = await call("/api/sandbox-environment", {
        headers: { "x-api-key": machine.apiKey }
      })
      return z.object({ holdsProjects: z.boolean() }).parse(await response.json()).holdsProjects
    }
    expect(await status()).toBe(false)
    expect(
      (await put("/api/sandbox-environment/projects", upload, { "x-api-key": machine.apiKey }))
        .status
    ).toBe(204)
    expect(await status()).toBe(true)
    const listed = await call("/api/sandbox-projects", { headers: authed(session) })
    expect(await listed.json()).toEqual({
      projects: expect.arrayContaining([
        { id: "p-1", name: "app", machineId: `cloud:${machine.deviceId}` },
        { id: "p-2", name: "Cloud project", machineId: "codevisor-cloud" }
      ])
    })
  })
})

describe("a connected agent in Codevisor Cloud's sandboxes", () => {
  it("reads the account's sandboxes and projects with its own access token", async () => {
    const { browser, tokens } = await grant(cloud)
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    await put(
      "/api/sandbox-environment/projects",
      { projects: [{ id: "p-1", name: "app" }] },
      { "x-api-key": machine.apiKey }
    )
    const agent = authed(tokens.access_token)

    expect(browser).toBeDefined()
    expect((await call("/api/sandboxes", { headers: agent })).status).toBe(200)
    const projects = await call("/api/sandbox-projects", { headers: agent })
    expect(await projects.json()).toEqual({
      projects: [{ id: "p-1", name: "app", machineId: `cloud:${machine.deviceId}` }]
    })
  })

  it("can't agree for the person, write what machines upload, or touch saved chats and device keys", async () => {
    const { tokens } = await grant(cloud)
    const session = await devLogin()
    await agree(session)
    const agent = authed(tokens.access_token)

    expect((await put("/api/sandbox-consent", { statementVersion: 1 }, agent)).status).toBe(403)
    expect(
      (await put("/api/sandbox-environment/namespaces/settings", { entries: [] }, agent)).status
    ).toBe(403)
    expect((await put("/api/sandbox-environment/projects", { projects: [] }, agent)).status).toBe(
      403
    )
    expect((await put("/api/sandbox-environment/git", { signIns: [] }, agent)).status).toBe(403)
    expect(
      (await put("/api/sandbox-environment/sign-ins/codex", { apiKey: "secret" }, agent)).status
    ).toBe(403)
    expect(
      (
        await put(
          "/api/sandbox-environment/plugins/github",
          { catalogId: "dev.codevisor/github" },
          agent
        )
      ).status
    ).toBe(403)
    expect(
      (
        await put(
          "/api/sandbox-devices/11111111-2222-4333-8444-555555555555",
          { publicKey: "a".repeat(43) },
          agent
        )
      ).status
    ).toBe(403)
    expect((await call("/api/sandbox-archives/some-sandbox", { headers: agent })).status).toBe(403)
  })

  it("is refused with a token that isn't one", async () => {
    const response = await call("/api/sandboxes", { headers: authed("not-a-token") })
    expect(response.status).toBe(401)
  })
})

const post = (path: string, body: unknown, headers: Record<string, string>) =>
  call(path, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify(body)
  })

const withId = z.object({ id: z.string() })
const startedSandbox = z.object({ sandboxId: z.string() }).loose()

const daytonaProfile = async (session: string): Promise<string> => {
  const account = await post(
    "/api/sandbox-accounts",
    { provider: "daytona", label: "Work", values: { apiKey: "dtn_secret_value" } },
    authed(session)
  )
  const { id: accountId } = withId.parse(await account.json())
  const profile = await post(
    "/api/sandbox-profiles",
    { name: "Small", provider: "daytona", accountId, values: {} },
    authed(session)
  )
  return withId.parse(await profile.json()).id
}

const helloWorld = {
  id: "p-1",
  name: "Hello-World",
  repoUrl: "https://github.com/octocat/Hello-World.git"
}

const sandboxNamed = async (id: string, session: string) =>
  z
    .record(z.string(), z.unknown())
    .parse(await (await call(`/api/sandboxes/${id}`, { headers: authed(session) })).json())

describe("starting an agent on a cloud sandbox with no machine online", () => {
  it("starts one from a profile and project named as an agent would, cloning the project's remote", async () => {
    const { tokens } = await grant(cloud)
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const profileId = await daytonaProfile(session)
    await put(
      "/api/sandbox-environment/projects",
      { projects: [helloWorld] },
      {
        "x-api-key": machine.apiKey
      }
    )

    const response = await post(
      "/api/agents",
      { prompt: "Say hi", title: "Hi", sandbox: "small", project: "hello-world", harness: "codex" },
      authed(tokens.access_token)
    )

    expect(response.status).toBe(202)
    const started = startedSandbox.parse(await response.json())
    expect(started).toMatchObject({ title: "Hi", projectId: "p-1", profileId })
    expect(await sandboxNamed(started.sandboxId, session)).toMatchObject({
      name: "Hi",
      projectName: "Hello-World",
      repoUrl: helloWorld.repoUrl,
      agent: { prompt: "Say hi", title: "Hi", harness: "codex" }
    })
  })

  it("starts one in an empty folder with checkout none, and says what's missing otherwise", async () => {
    const session = await devLogin()
    await agree(session)
    await daytonaProfile(session)
    const start = (fields: Record<string, unknown>) =>
      post("/api/agents", { prompt: "Go", title: "Go", ...fields }, authed(session))

    const empty = await start({ sandbox: "Small", checkout: "none", harness: "codex" })
    const noSandbox = await start({ project: "app", harness: "codex", checkout: "worktree" })
    const noHarness = await start({ sandbox: "Small", checkout: "none" })
    const noProject = await start({ sandbox: "Small", project: "app", harness: "codex" })
    const noProfile = await start({ sandbox: "gpu", checkout: "none", harness: "codex" })

    expect(empty.status).toBe(202)
    const { sandboxId } = startedSandbox.parse(await empty.json())
    expect((await sandboxNamed(sandboxId, session))["repoUrl"]).toBeUndefined()
    expect(noSandbox.status).toBe(422)
    expect(noHarness.status).toBe(422)
    expect(await noProject.json()).toMatchObject({
      error: expect.stringContaining('No project matches "app"')
    })
    expect(await noProfile.json()).toMatchObject({
      error: expect.stringMatching(/^No sandbox profile matches "gpu"\. Profiles: Small \(/)
    })
  })

  it("fills in a new sandbox's project remote from the stored list when the request has none", async () => {
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const profileId = await daytonaProfile(session)
    await put(
      "/api/sandbox-environment/projects",
      { projects: [helloWorld] },
      {
        "x-api-key": machine.apiKey
      }
    )

    const created = await post("/api/sandboxes", { profileId, projectId: "P-1" }, authed(session))

    expect(created.status).toBe(201)
    const { id } = withId.parse(await created.json())
    expect(await sandboxNamed(id, session)).toMatchObject({
      projectId: "P-1",
      projectName: "Hello-World",
      repoUrl: helloWorld.repoUrl
    })
  })
})

describe("a connected agent reading your skills from Codevisor Cloud", () => {
  it("lists the skills machines uploaded and hands over only their archives", async () => {
    const { tokens } = await grant(cloud)
    const session = await devLogin()
    const machine = await connectMachine(session, "mac-studio")
    await agree(session)
    const hash = "c".repeat(64)
    const machineKey = { "x-api-key": machine.apiKey }
    await put(
      "/api/sandbox-environment/namespaces/codevisor-skills",
      {
        entries: [
          {
            key: "release-notes",
            value: { hash, name: "release-notes" },
            timestamp: { wallMs: 1, counter: 0, deviceId: machine.deviceId }
          }
        ]
      },
      machineKey
    )
    await call(`/api/sandbox-environment/blobs/${hash}`, {
      method: "PUT",
      headers: machineKey,
      body: new Uint8Array([1, 2, 3])
    })
    const agent = authed(tokens.access_token)

    const listed = await call("/api/sandbox-skills", { headers: agent })
    const archive = await call(`/api/sandbox-skills/${hash}`, { headers: agent })
    const unlisted = await call(`/api/sandbox-skills/${"d".repeat(64)}`, { headers: agent })

    expect(await listed.json()).toEqual({ skills: [{ name: "release-notes", hash }] })
    expect([...new Uint8Array(await archive.arrayBuffer())]).toEqual([1, 2, 3])
    expect(unlisted.status).toBe(404)
  })
})

describe("an agent on one of your machines starting an agent on a cloud sandbox", () => {
  it("keeps the link to the parent only when the parent's own machine asks", async () => {
    const session = await devLogin()
    const mac = await connectMachine(session, "mac-studio", undefined, { serverId: "machine-mac" })
    const other = await connectMachine(session, "laptop", undefined, { serverId: "machine-laptop" })
    await agree(session)
    await daytonaProfile(session)
    const start = (headers: Record<string, string>) =>
      post(
        "/api/agents",
        {
          prompt: "Go",
          title: "Child",
          sandbox: "Small",
          checkout: "none",
          harness: "codex",
          callerAgentId: "parent-agent",
          callerAgentMachineId: "machine-mac"
        },
        headers
      )

    const fromMac = await start({ "x-api-key": mac.apiKey })
    const fromOther = await start({ "x-api-key": other.apiKey })
    const fromPerson = await start(authed(session))

    expect(fromMac.status).toBe(202)
    const { sandboxId } = startedSandbox.parse(await fromMac.json())
    expect((await sandboxNamed(sandboxId, session))["agent"]).toMatchObject({
      createdByAgentId: "parent-agent",
      createdByAgentMachineId: "machine-mac"
    })
    expect(fromOther.status).toBe(403)
    expect(fromPerson.status).toBe(403)
    const recordedByOther = await post(
      `/api/sandboxes/${sandboxId}/agent`,
      { agentId: "child" },
      { "x-api-key": other.apiKey }
    )
    expect(recordedByOther.status).toBe(403)
  })
})
