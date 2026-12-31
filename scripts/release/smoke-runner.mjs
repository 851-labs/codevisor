import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { cpSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { join } from "node:path"

import variant from "@jitl/quickjs-ng-wasmfile-release-sync"
import Database from "better-sqlite3"
import pty from "node-pty"
import { newQuickJSWASMModule } from "quickjs-emscripten"

const install = import.meta.dirname
const launcher = join(install, "bin/codevisor-runner")
const dataDir = join(process.cwd(), "runner-data")
const githubId = "dev.codevisor/github"
const apiKey = "smoke-machine"
const updateDeferred = 75

const smoke = async (media) => {
  const assignments = []
  const cloud = createServer(cloudRequest(assignments))
  cloud.listen(0, "127.0.0.1")
  await once(cloud, "listening")
  try {
    await checkNativeModules()
    await provision("http://127.0.0.1:" + cloud.address().port)
    checkActiveUpdate()
    execFileSync("tar", ["-C", install, "-xzf", media])
    await checkManagedRuntime(assignments)
    checkDatabase()
  } finally {
    await cloud[Symbol.asyncDispose]()
  }
}

const checkNativeModules = async () => {
  assert.equal(typeof pty.spawn, "function")
  const vm = await newQuickJSWASMModule(variant)
  assert.equal(vm.evalCode("40+2"), 42)
  readFileSync(join(install, "packages/automation/resources/automation-skills/codevisor/SKILL.md"))
}

const provision = async (serverUrl) => {
  const inviteCode =
    "cvi1." + Buffer.from(serverUrl).toString("base64url") + ".packaging-smoke-invitation"
  const child = spawn(launcher, ["--data-dir", dataDir, "--provision"], {
    stdio: ["pipe", "inherit", "inherit"]
  })
  const exited = once(child, "exit")
  child.stdin.end(JSON.stringify({ inviteCode, sandboxId: "sandbox", name: "Packaged runner" }))
  const [code] = await exited
  assert.equal(code, 0, "The core could not provision a managed project")
}

const checkActiveUpdate = () => {
  const legacy = join(process.cwd(), "legacy/runner-data")
  const stage = join(process.cwd(), "legacy/next")
  cpSync(join(dataDir, "runner.json"), join(legacy, "runner.json"))
  cpSync(join(install, "BUILD.json"), join(stage, "BUILD.json"))
  const { deviceId } = JSON.parse(readFileSync(join(legacy, "runner.json"), "utf8"))
  const { version } = JSON.parse(readFileSync(join(stage, "BUILD.json"), "utf8"))
  const args = ["--data-dir", legacy, "--activate-update", stage, deviceId, "active", version]
  const result = spawnSync(launcher, args, { stdio: "inherit" })
  assert.equal(result.status, updateDeferred, "An active legacy runner must defer the update")
}

const checkManagedRuntime = async (assignments) => {
  const { startStandaloneRunner } = await import("./modules/standalone-runner.js")
  let routes
  const runner = await startStandaloneRunner({
    dataDir,
    serve: async (machine) => {
      const { serveManagedMachine } = await import("./modules/managed-server.js")
      routes = await serveManagedMachine(machine)
      return routes
    }
  })

  try {
    const get = readFrom(routes.baseUrl)
    await checkServer(get)
    await checkCatalog(get)

    assignments.push(githubAssignment)
    await routes.connected()
    await checkSyncedPlugin(get)
  } finally {
    await runner.stop()
  }
}

const readFrom = (baseUrl) => async (path) => {
  const response = await fetch(new URL(path, baseUrl), { redirect: "error" })
  if (response.status !== 200) {
    throw new Error(path + " returned " + response.status + ": " + (await response.text()))
  }
  return response.json()
}

const checkServer = async (get) => {
  const health = await get("/v1/health")
  assert.equal(health.ok, true)
  assert.equal(health.database, "ready")
  assert.equal(health.version, readFileSync(join(install, "VERSION"), "utf8").trim())

  const info = await get("/v1/info")
  assert.ok(info.features.includes("plugins-v2"))
  assert.equal(info.kind, "remote")
}

const checkCatalog = async (get) => {
  const catalog = await get("/v1/plugins/catalog?query=GitHub")
  const github = catalog.entries.find((entry) => entry.id === githubId)
  assert.equal(github?.install.kind, "bundled")

  const tools = await get("/v1/mcps/codevisor/tools")
  assert.ok(tools.some((tool) => tool.name === "plugins.request_setup"))
  const results = await get("/v1/plugins/search?query=GitHub")
  assert.ok(results.items.some((item) => item.plugin === githubId && !item.installed))
}

const checkSyncedPlugin = async (get) => {
  const servers = await get("/v1/mcps")
  const github = servers.find((server) => server.catalogId === githubId)
  assert.ok(github?.enabled, "The managed runner did not install the Cloud-assigned GitHub plugin")

  const tools = await get("/v1/mcps/" + github.id + "/tools")
  assert.ok(tools.some((tool) => tool.name === "get_me"))
}

const checkDatabase = () => {
  const db = new Database(join(dataDir, "machine.sqlite"), { readonly: true })
  try {
    const migrationsSql = "select count(*) from schema_migrations"
    assert.ok(db.prepare(migrationsSql).pluck().get() > 0)
  } finally {
    db.close()
  }
}

const cloudRequest = (assignments) => (request, response) => {
  request.resume()
  const reply = (value) =>
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value))
  if (request.url === "/api/machine/invites/redeem") return reply({ key: apiKey })
  if (request.headers["x-api-key"] !== apiKey) return response.writeHead(403).end()

  if (request.url === "/api/machine/sandboxes/sandbox/runner-setup")
    return reply({
      projectId: "00000000-0000-4000-8000-000000000002",
      projectName: "Scratch",
      createdAt: "2026-01-01T00:00:00.000Z",
      accountId: "account",
      credentialId: "credential",
      chatKey: Buffer.alloc(32, 3).toString("base64url"),
      harnessId: "codex"
    })
  if (request.url === "/api/machine/sandboxes/sandbox/environment?include=feature-flags")
    return reply({
      namespaces: [
        { namespace: "mcps", entries: assignments },
        { namespace: "plugin-accounts", entries: [] },
        { namespace: "feature-flags", entries: [] }
      ]
    })
  return response.writeHead(404).end()
}

const githubAssignment = {
  key: "GitHub",
  timestamp: { wallMs: 1, counter: 0, deviceId: "cloud" },
  value: {
    name: "GitHub",
    catalogId: githubId,
    command: "codevisor-plugin",
    args: [githubId],
    transport: "stdio",
    authType: "none",
    enabled: true
  }
}

await smoke(process.argv[2])
