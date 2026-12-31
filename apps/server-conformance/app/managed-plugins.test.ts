import { randomUUID } from "node:crypto"
import { join } from "node:path"

import { expect, it, vi } from "vitest"

import { shaped } from "./reading.js"
import { fieldAccounts, MAILBOX, writeCatalog } from "./stand-in-plugins.js"
import { ENVIRONMENT_PATH, greeting, PATIENCE, startSandbox, toolsOf } from "./stand-in-sandbox.js"

const REMOTE = "https://tools.example.invalid/mcp"
const REPOSITORY = "https://example.invalid/team/shop.git"
const CREDENTIAL = "credential-0123456789"

const entry = (key: string, value: unknown, more: object = {}) => ({
  key,
  value,
  timestamp: { wallMs: 1, counter: 0, deviceId: "cloud" },
  ...more
})

const mailbox = {
  name: "Mailbox",
  enabled: true,
  catalogId: MAILBOX,
  transport: "stdio",
  command: "codevisor-plugin",
  args: [MAILBOX],
  authType: "none"
}

const account = {
  id: "account-1",
  plugin: MAILBOX,
  method: "fields",
  label: "Work",
  identity: "dana@mailbox.example",
  values: { name: "dana" },
  secretsSet: ["token"],
  status: "ok",
  createdAt: "2026-10-27T09:00:00.000Z",
  credential: { id: CREDENTIAL, cloud: true }
}

const secretBundle = {
  harnessId: "plugin",
  authMethod: "apiKey",
  subject: "dana",
  accessToken: "",
  expiresAt: 9_000_000_000_000,
  ownership: "managed",
  refreshToken: "never-shown",
  credential: { secrets: { token: "secret-1" } }
}

const environmentOf = (servers: ReadonlyArray<object>, accounts: ReadonlyArray<object>) => ({
  namespaces: [
    { namespace: "mcps", entries: servers },
    { namespace: "plugin-accounts", entries: accounts }
  ]
})

const pluginSandbox = async (project: Readonly<Record<string, unknown>> = {}) => {
  const cloudSide = {
    environment: {
      value: environmentOf([entry("Mailbox", mailbox)], [entry("account-1", account)])
    } as { status?: number; value: unknown },
    token: { value: secretBundle } as { status?: number; value: unknown }
  }
  const sandbox = await startSandbox({
    codex: greeting(),
    project,
    prepare: (base, cloud) => {
      writeCatalog(join(base, "plugins"), { accounts: fieldAccounts })
      cloud.answers.unshift(({ path }) => {
        if (path === ENVIRONMENT_PATH) return cloudSide.environment
        if (path === `/api/machine/sandbox-credentials/${CREDENTIAL}/token`) return cloudSide.token
        return undefined
      })
    }
  })
  const servers = async () => {
    const { body } = await sandbox.get("/v1/mcps")
    return shaped<
      ReadonlyArray<{ id: string; kind: string; name: string; connectionState: string }>
    >(body).filter(({ kind }) => kind === "managed")
  }
  const connected = () =>
    vi.waitFor(async () => {
      const found = (await servers()).find(({ name }) => name === "Mailbox")
      expect(found?.connectionState).toBe("connected")
      return found!
    }, PATIENCE)
  return { ...sandbox, sandbox, cloudSide, servers, connected }
}

it("installs the account's plugins and calls them with its sign-ins", async () => {
  const { sandbox, cloudSide, chats, connected, get } = await pluginSandbox()
  const chat = chats.newChat()
  const tools = await toolsOf(sandbox, chat)
  const plugin = await connected()
  const listed = {
    id: randomUUID(),
    name: "Mailbox",
    catalogId: MAILBOX,
    transport: "stdio",
    connectionState: "unavailable",
    authType: "none",
    accounts: [],
    tools: []
  }
  chat.answers.set("plugins", (body) => {
    if (body["action"] === "catalog") return [listed]
    if (body["action"] === "describe") return listed
    return { localPlugin: "Mailbox", catalogId: MAILBOX }
  })

  const path = `${listed.id}.whoami`
  const { result } = await tools.result(`async () => ({
    ready: (await plugins.search({ query: "mailbox" })).items[0],
    used: await machines.current.tools["${path}"]({})
  })`)
  expect(result).toMatchObject({
    ready: {
      plugin: listed.id,
      ready: true,
      detail: "Runs on this sandbox",
      tools: ["whoami", "deliver", "diary"]
    },
    used: {
      account: { id: "account-1", label: "Work", fields: { name: "dana", token: "secret-1" } }
    }
  })
  expect((await get(`/v1/plugins/${plugin.id}/accounts`)).body).toMatchObject({
    accounts: [{ id: "account-1", label: "Work" }]
  })

  cloudSide.token = { status: 409, value: { error: "Revoked" } }
  const refused = await tools.execute(`async () => await machines.current.tools["${path}"]({})`)
  expect(JSON.stringify(refused)).toContain("This plugin account is unavailable")
  await vi.waitFor(async () => {
    expect((await get(`/v1/plugins/${plugin.id}/accounts`)).body).toEqual({ accounts: [] })
  }, PATIENCE)
})

it("keeps only definitions a sandbox may run and follows later changes", async () => {
  const { cloudSide, connected, servers, call } = await pluginSandbox()
  const first = await connected()
  const remote = {
    name: "Tools",
    enabled: true,
    transport: "http",
    url: REMOTE,
    authType: "none",
    args: []
  }

  cloudSide.environment = {
    value: environmentOf(
      [
        entry("Mailbox", { ...mailbox, catalogVersion: "2.0.0" }),
        entry("Tools", remote),
        entry("Shell", { ...mailbox, name: "Shell", command: "/bin/sh", args: ["-c", "true"] }),
        entry("Renamed", { ...remote, name: "Other" }),
        entry("Off", { ...remote, name: "Off", enabled: false }),
        entry("Plain", { ...remote, name: "Plain", url: "http://tools.example.invalid/mcp" }),
        entry("Known", {
          ...remote,
          name: "Known",
          url: "https://user:secret@tools.example.invalid/mcp"
        }),
        entry("Owned", {
          ...remote,
          name: "Owned",
          authType: "oauth",
          oauthCredential: { id: CREDENTIAL, key: "k".repeat(43) }
        }),
        entry("Gone", { ...remote, name: "Gone" }, { deleted: true })
      ],
      []
    )
  }
  expect((await servers()).map(({ name }) => name).toSorted()).toEqual(["Mailbox", "Tools"])
  expect((await connected()).id).not.toBe(first.id)

  cloudSide.environment = { status: 403, value: { error: "Not yours" } }
  expect(await servers()).toEqual([])
  expect((await call("POST", "/v1/mcps", remote)).status).toBe(403)
})

it("clears its plugins when the cloud can't tell which are allowed", async () => {
  const { cloudSide, connected, call, servers } = await pluginSandbox()
  await connected()

  cloudSide.environment = { value: { namespaces: [] } }
  expect((await call("GET", "/v1/mcps")).status).toBe(502)
  cloudSide.environment = { status: 403, value: {} }
  expect(await servers()).toEqual([])
})

it("creates and retries sandboxes through the cloud with its own project", async () => {
  const { cloud, call, get, deviceId, project } = await pluginSandbox({ repoUrl: REPOSITORY })
  const made = {
    id: "box-2",
    name: "Second",
    profileId: "small",
    projectId: project.id,
    state: "creating",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z"
  }
  cloud.answers.unshift(({ method, path }) => {
    if (path === "/api/sandboxes")
      return method === "GET" ? { value: [made] } : { status: 201, value: made }
    if (path === "/api/sandboxes/box-2/retry")
      return {
        status: 202,
        value: {
          ...made,
          agent: { prompt: "Go", harness: "codex", createdByAgentMachineId: deviceId }
        }
      }
    if (path === "/api/sandboxes/box-2/wait") return { value: { ...made, state: "failed" } }
    if (path === "/api/sandbox-providers") return { value: { providers: [{ id: "runpod" }] } }
    return undefined
  })

  const created = await call("POST", "/v1/sandboxes", {
    profileId: "small",
    projectId: project.id.toUpperCase()
  })
  expect([created.status, created.body.id]).toEqual([201, "box-2"])
  expect(
    cloud.asked.findLast(({ method, path }) => method === "POST" && path === "/api/sandboxes")?.body
  ).toEqual({
    profileId: "small",
    projectId: project.id.toUpperCase(),
    projectName: "Shop",
    repoUrl: REPOSITORY
  })
  expect((await get("/v1/sandboxes")).body).toEqual([made])
  expect((await get("/v1/sandbox-providers")).body).toEqual({
    providers: [{ id: "runpod" }],
    capabilities: [],
    maximums: {}
  })

  expect((await call("POST", "/v1/sandboxes/box-2/retry", {})).status).toBe(202)
  await vi.waitFor(
    () => expect(cloud.asked.some(({ path }) => path === "/api/sandboxes/box-2/wait")).toBe(true),
    PATIENCE
  )
  const local = await call("POST", "/v1/sandbox-accounts", {
    provider: "tart",
    name: "Mac",
    values: {}
  })
  expect([local.status, local.body]).toEqual([
    501,
    { error: "This machine doesn't host local sandboxes" }
  ])
})
