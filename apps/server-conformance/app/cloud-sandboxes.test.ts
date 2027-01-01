import { createBot, decodeBot } from "@codevisor/server/src/routes/bot-test-support.js"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import {
  openCloud,
  SESSION_TOKEN,
  type Asked,
  type CloudAnswer,
  type StandInCloud
} from "./stand-in-cloud.js"
import { ownSkills } from "./stand-in-sandboxes.js"
import { clearForTest, setForTest, temporaryHome } from "./stand-in-server.js"
import { startMachine, type MachineOptions } from "./tool-machine.js"

const SLOW = { timeout: 25_000, interval: 50 }
const PROFILE = {
  id: "profile-cloud",
  name: "Cloud Box",
  provider: "e2b",
  accountId: "account-cloud",
  values: {},
  createdAt: "2026-01-01T00:00:00.000Z"
}
const CLOUD_SANDBOX = {
  id: "cloud-1",
  name: "Cloud One",
  provider: "e2b",
  state: "ready",
  projectId: "p",
  createdAt: "2026-01-01T00:00:00.000Z"
}

type Route = (asked: Asked) => CloudAnswer | undefined

const openSandboxCloud = async (
  routes: Readonly<Record<string, unknown>> = {},
  more: Route = () => undefined
) => {
  setForTest("HOME", temporaryHome())
  setForTest("SHELL", "/bin/sh")
  clearForTest([
    "CODEX_HOME",
    "CLAUDE_CONFIG_DIR",
    "XDG_DATA_HOME",
    "XDG_CONFIG_HOME",
    "PI_CODING_AGENT_DIR",
    "GROK_HOME"
  ])
  setForTest("BLOOD_SERVER_JOINS_CLOUD", "1")
  setForTest("CODEVISOR_CONTAINER_PATH", "/nope/container")
  setForTest("CODEVISOR_TART_PATH", "/nope/tart")
  const cloud = await openCloud()
  cloud.answers.push((asked) => {
    const given = more(asked)
    if (given !== undefined) return given
    const known = routes[`${asked.method} ${asked.path}`]
    return known === undefined ? undefined : { value: known }
  })
  return cloud
}

const join = async (cloud: StandInCloud, machineName: string, options: MachineOptions) => {
  const machine = await startMachine({ services: ownSkills(), ...options })
  const joined = await machine.post("/v1/cloud/connect", {
    serverUrl: cloud.url,
    sessionToken: SESSION_TOKEN,
    machineName
  })
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  await cloud.waitForLine(deviceId)
  return { ...machine, deviceId }
}

const askedOf = (cloud: StandInCloud, method: string, path: string) =>
  cloud.asked
    .filter((asked) => asked.method === method && asked.path === path)
    .map(({ body }) => body)

test("shows the cloud's sandboxes next to its own and forwards what belongs to the cloud", async () => {
  const cloud = await openSandboxCloud(
    {
      "GET /api/sandboxes": [CLOUD_SANDBOX],
      "GET /api/sandbox-profiles": { profiles: [PROFILE] },
      "GET /api/sandbox-accounts": { accounts: [] },
      "POST /api/sandboxes/cloud-1/pause": { ...CLOUD_SANDBOX, power: "paused" }
    },
    ({ method, path }) =>
      method === "DELETE" && path === "/api/sandbox-profiles/profile-cloud?force=true"
        ? { status: 409, value: { error: "Still in use", code: "inUse" } }
        : undefined
  )
  const studio = await join(cloud, "Studio", { id: "machine-studio" })

  expect(await studio.get("/v1/sandboxes")).toEqual([CLOUD_SANDBOX])
  expect(await studio.get("/v1/sandbox-profiles")).toEqual({ profiles: [PROFILE] })
  expect(await studio.post("/v1/sandboxes/cloud-1/pause", {})).toMatchObject({
    status: 200,
    body: { power: "paused" }
  })
  expect(
    await jsonRequest(studio.server, "/v1/sandbox-profiles/profile-cloud?force=true", {
      method: "DELETE"
    })
  ).toEqual({
    status: 409,
    body: { error: "Still in use", code: "inUse" }
  })
})

test("hands cloud sandboxes and this machine's setup over once the account agrees", async () => {
  let agreed = false
  const imported: Array<unknown> = []
  const cloud = await openSandboxCloud({ "GET /api/sandboxes": [] }, ({ method, path, body }) => {
    if (path === "/api/sandbox-consent") return { value: { agreed } }
    if (method === "GET" && path === "/api/sandbox-environment") {
      return { value: { namespaces: [], missingBlobs: [], gitHosts: [], holdsProjects: false } }
    }
    if (path.startsWith("/api/sandbox-environment/")) return { value: {} }
    if (path !== "/api/sandboxes/import") return undefined
    imported.push(body)
    return { value: {} }
  })
  const studio = await join(cloud, "Studio", { id: "machine-studio" })
  const at = { wallMs: 1, counter: 0, deviceId: "another-mac" }
  const { createdAt, ...profile } = PROFILE
  await studio.put("/v1/sync/sandbox-accounts", {
    entries: [
      {
        key: "account-cloud",
        timestamp: at,
        value: {
          id: "account-cloud",
          provider: "e2b",
          label: "Team",
          values: { apiKey: "k" },
          createdAt
        }
      }
    ]
  })
  await studio.put("/v1/sync/sandbox-profiles", {
    entries: [{ key: PROFILE.id, timestamp: at, value: { ...profile, createdAt } }]
  })
  expect(await studio.get("/v1/sandbox-accounts")).toMatchObject({
    accounts: [{ id: "account-cloud", values: {}, secretsSet: ["apiKey"] }]
  })
  expect(
    await jsonRequest(studio.server, "/v1/sandbox-profiles/profile-cloud", { method: "DELETE" })
  ).toMatchObject({
    status: 409,
    body: { code: "sandboxConsentNeeded" }
  })

  agreed = true
  await studio.patch("/v1/projects/tools-project", { name: "Renamed" })
  await vi.waitFor(() => expect(imported).toHaveLength(1), SLOW)
  expect(imported[0]).toMatchObject({
    accounts: [{ id: "account-cloud", values: { apiKey: "k" } }],
    profiles: [{ id: "profile-cloud" }],
    sandboxes: []
  })
  expect(await studio.get("/v1/sandbox-accounts")).toEqual({ accounts: [] })
  expect(askedOf(cloud, "PUT", "/api/sandbox-environment/projects")).toEqual([
    { projects: [{ id: "tools-project", name: "Renamed" }] }
  ])
  expect(askedOf(cloud, "PUT", "/api/sandbox-environment/namespaces/feature-flags")).toHaveLength(1)
})

test("sends a changed shared sign-in to the cloud's sandboxes, once", async () => {
  const cloud = await openSandboxCloud({ "GET /api/sandboxes": [] }, ({ method, path }) => {
    if (path === "/api/sandbox-consent") return { value: { agreed: true } }
    if (method === "GET" && path === "/api/sandbox-environment") {
      return { value: { namespaces: [], missingBlobs: [], gitHosts: [], holdsProjects: false } }
    }
    return path.startsWith("/api/sandbox-environment/") ? { value: {} } : undefined
  })
  const studio = await join(cloud, "Studio", { id: "machine-studio" })
  const signIn = (wallMs: number) =>
    studio.put("/v1/sync/harness-shared-accounts", {
      entries: [
        {
          key: "shared-claude",
          value: {
            harnessId: "claude-code",
            credential: { id: `claude-credential-${wallMs}`, key: "k".repeat(43) }
          },
          timestamp: { wallMs, counter: 0, deviceId: "mac" }
        }
      ]
    })
  const sent = () =>
    askedOf(cloud, "PUT", "/api/sandbox-environment/namespaces/harness-shared-accounts")

  await signIn(1)
  await vi.waitFor(() => expect(sent()).toHaveLength(1), SLOW)
  await signIn(1)
  await signIn(2)
  await vi.waitFor(() => expect(sent()).toHaveLength(2), SLOW)
  expect(JSON.stringify(sent()[1])).toContain("claude-credential-2")
})

test("starts an agent on a sandbox the cloud creates", async () => {
  const cloud = await openSandboxCloud({}, ({ method, path, body }) => {
    if (method === "POST" && path === "/api/agents") {
      return {
        status: 202,
        value: {
          sandboxId: "cloud-1",
          title: body["title"],
          projectId: "p",
          profileId: "profile-cloud",
          state: "creating"
        }
      }
    }
    if (path === "/api/sandboxes/cloud-1/agent") return { value: CLOUD_SANDBOX }
    if (path !== "/api/sandboxes/cloud-1/wait") return undefined
    const agent = {
      prompt: "Fix it",
      title: "Fix the flake",
      harness: "codex",
      createdByAgentId: caller,
      createdByAgentMachineId: "machine-studio"
    }
    return {
      value: {
        ...CLOUD_SANDBOX,
        machineId: "machine-guest",
        remoteProjectId: "guest-project",
        agent,
        timedOut: false
      }
    }
  })
  let caller = ""
  const studio = await join(cloud, "Studio", { id: "machine-studio" })
  const guest = await join(cloud, "Cloud One", { id: "machine-guest", project: "guest-project" })
  caller = (await studio.newChat("Delegate")).id

  const started = await studio.post("/v1/agents", {
    callerAgentId: caller,
    sandbox: "Cloud Box",
    title: "Fix the flake",
    prompt: "Fix it"
  })
  expect(started).toMatchObject({
    status: 202,
    body: { sandboxId: "cloud-1", title: "Fix the flake" }
  })
  expect(askedOf(cloud, "POST", "/api/agents")).toMatchObject([
    {
      sandbox: "Cloud Box",
      harness: "codex",
      callerAgentId: caller,
      callerAgentMachineId: "machine-studio",
      project: "tools-project"
    }
  ])
  await vi.waitFor(
    () => expect(askedOf(cloud, "POST", "/api/sandboxes/cloud-1/agent")).toHaveLength(1),
    SLOW
  )
  const [{ agentId } = { agentId: "" }] = shaped<Array<{ agentId: string }>>(
    askedOf(cloud, "POST", "/api/sandboxes/cloud-1/agent")
  )
  expect(await guest.get(`/v1/sessions/${agentId}`)).toMatchObject({
    session: { title: "Fix the flake", createdByAgentId: caller }
  })
  expect(
    await studio.post("/v1/agents", {
      callerAgentId: caller,
      sandbox: "x",
      prompt: "p",
      title: "t",
      checkout: "none"
    })
  ).toMatchObject({
    status: 202
  })
})

test("starts a cloud sandbox on this machine's release channel unless the request names one", async () => {
  const cloud = await openSandboxCloud(
    { "GET /api/sandboxes": [], "GET /api/sandbox-profiles": { profiles: [PROFILE] } },
    ({ method, path }) =>
      method === "POST" && path === "/api/sandboxes"
        ? { status: 201, value: CLOUD_SANDBOX }
        : undefined
  )
  const studio = await join(cloud, "Studio", { id: "machine-studio" })
  const request = { profileId: PROFILE.id, projectId: "p" }

  await studio.post("/v1/sandboxes", request)
  await jsonRequest(studio.server, "/v1/sync/settings", {
    method: "PUT",
    body: JSON.stringify({
      entries: [
        {
          key: "updateChannel",
          value: "alpha",
          timestamp: { wallMs: Date.now(), counter: 0, deviceId: "phone" }
        }
      ]
    })
  })
  await studio.post("/v1/sandboxes", request)
  await studio.post("/v1/sandboxes", { ...request, releaseChannel: "stable" })

  expect(askedOf(cloud, "POST", "/api/sandboxes")).toEqual([
    request,
    { ...request, releaseChannel: "alpha" },
    { ...request, releaseChannel: "stable" }
  ])
})

test("names the sandbox profiles there are when none matches", async () => {
  const cloud = await openSandboxCloud(
    { "GET /api/sandboxes": [], "GET /api/sandbox-profiles": { profiles: [PROFILE] } },
    ({ method, path }) =>
      method === "POST" && path === "/api/agents"
        ? { status: 422, value: { error: 'No sandbox profile matches "gpu box"' } }
        : undefined
  )
  const studio = await join(cloud, "Studio", { id: "machine-studio" })

  expect(
    await studio.post("/v1/agents", {
      sandbox: "gpu box",
      harness: "codex",
      title: "Check",
      prompt: "Check it"
    })
  ).toEqual({ status: 422, body: { error: 'No sandbox profile matches "gpu box"' } })
})

const inviteTo = async (cloud: StandInCloud, machineKey: string) => {
  const answer = await fetch(`${cloud.url}/api/machine/invites`, {
    method: "POST",
    headers: { "x-api-key": machineKey, "content-type": "application/json" },
    body: JSON.stringify({ ephemeral: { provider: "e2b" } })
  })
  const { token } = shaped<{ token: string }>(await answer.json())
  return `cvi1.${Buffer.from(cloud.url).toString("base64url")}.${token}`
}

test("starts each agent of a bot in a cloud sandbox on a sandbox of its own, like the bot's", async () => {
  let listed: ReadonlyArray<object> = []
  const cloud = await openSandboxCloud({}, ({ method, path }) => {
    if (method === "GET" && path === "/api/sandboxes") return { value: listed }
    if (method !== "POST" || path !== "/api/agents") return undefined
    return { status: 202, value: { sandboxId: "child", state: "creating" } }
  })
  const studio = await join(cloud, "Studio", { id: "machine-studio" })
  await studio.get("/v1/sandboxes")
  const studioKey = cloud.asked.findLast(({ key }) => key !== undefined)?.key ?? ""
  const guest = await startMachine({ services: ownSkills(), id: "machine-guest" })
  const joined = await guest.post("/v1/cloud/connect", {
    inviteCode: await inviteTo(cloud, studioKey),
    machineName: "Guest"
  })
  expect(joined).toMatchObject({ status: 200 })
  const { deviceId } = shaped<{ deviceId: string }>(joined.body)
  await cloud.waitForLine(deviceId)
  const bot = decodeBot((await createBot(guest, { projectIds: [] })).body)
  const start = (more: object = {}) =>
    guest.post("/v1/agents", {
      callerAgentId: bot.sessionId,
      title: "Check",
      prompt: "Check it",
      ...more
    })

  await vi.waitFor(async () => {
    expect(await start()).toMatchObject({
      status: 409,
      body: { error: "This bot's sandbox profile is unavailable" }
    })
  }, SLOW)
  listed = [
    { ...CLOUD_SANDBOX, id: "other", deviceId: "another-device", profileId: "wrong" },
    { ...CLOUD_SANDBOX, deviceId, profileId: PROFILE.id }
  ]
  expect((await start()).status).toBe(202)
  expect((await start({ sandbox: "bigger", checkout: "none" })).status).toBe(202)

  const creator = { callerAgentId: bot.sessionId, callerAgentMachineId: "machine-guest" }
  expect(askedOf(cloud, "POST", "/api/agents")).toMatchObject([
    { ...creator, sandbox: PROFILE.id, checkout: "none" },
    { ...creator, sandbox: "bigger", checkout: "none" }
  ])
})
