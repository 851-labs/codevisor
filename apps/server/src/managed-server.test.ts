import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { McpServer } from "@codevisor/api"
import type { ManagedMachine } from "@codevisor/runner/standalone"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"
import { WebSocket } from "ws"

import { account, entry, linear, linked, snapshot } from "./managed-plugin-test-support.js"
import { serveManagedMachine } from "./managed-server.js"
import { start, tempDirs } from "./test-support.js"

const managed = async (environment?: () => ReturnType<typeof snapshot>) => {
  const { services, server } = await start()
  const root = mkdtempSync(join(tmpdir(), "managed-machine-"))
  tempDirs.push(root)
  const dataDir = join(root, "data")
  const folderPath = join(root, "checkout")
  for (const dir of [dataDir, folderPath, join(root, "runner")]) mkdirSync(dir)
  writeFileSync(join(root, "runner/VERSION"), "1.2.3")
  const machine = { id: randomUUID(), name: "Worker" }
  const id = randomUUID()
  const createdAt = new Date().toISOString()
  const host: ManagedMachine = {
    machine,
    sandboxId: environment ? "sandbox" : undefined,
    dataDir,
    serverUrl: "https://cloud.example",
    secretKey: "",
    project: {
      id,
      name: "Scratch",
      origin: "codevisor",
      createdAt,
      locations: [{ id, projectId: id, folderPath, serverId: machine.id, createdAt }]
    },
    services: {
      runtime: services.agents,
      checkouts: services.checkouts,
      files: services.files,
      terminals: services.terminal,
      saveTerminals: () => undefined
    },
    sessions: {
      request: async (req, res, url) => {
        if (url.pathname !== "/v1/sessions" || req.method !== "GET") return false
        res.end(JSON.stringify([{ title: "Cloud chat" }]))
        return true
      },
      events: (subjectId, since, socket) => {
        socket.send(JSON.stringify({ kind: "keepalive", subjectId, id: since }))
      }
    },
    refresh: async () => undefined,
    cwd: () => folderPath,
    state: () => "connected",
    ack: () => undefined,
    request: async (method, path) => {
      if (environment && method === "GET" && path === "/api/machine/sandboxes/sandbox/environment")
        return environment()
      throw new Error("Unexpected account request")
    },
    fleet: {
      machines: () => [],
      request: async () => {
        throw new Error("Unexpected peer request")
      }
    }
  }

  let routes = await serveManagedMachine(host)
  onTestFinished(() => routes.close())
  return {
    host,
    folderPath,
    regular: server.url,
    url: routes.baseUrl,
    restart: async () => {
      await routes.close()
      routes = await serveManagedMachine(host)
      return routes.baseUrl
    }
  }
}

const get = async (base: string, path: string) => {
  const response = await fetch(base + path)
  expect(response.status, path).toBe(200)
  return response.json()
}

it("serves the same machine API alongside authoritative Cloud sessions with no peer", async () => {
  const { url, regular, folderPath, host } = await managed()
  const catalog = "/v1/mcps/codevisor/tools"
  expect(await get(url, catalog)).toEqual(await get(regular, catalog))
  for (const path of [
    "/v1/bots",
    "/v1/workspaces",
    "/v1/fs/list?path=" + encodeURIComponent(folderPath)
  ])
    expect(await get(url, path)).toEqual(await get(regular, path))
  expect(await get(url, "/v1/info")).toMatchObject({
    id: host.machine.id,
    cloudDeviceId: host.machine.id,
    name: "Worker",
    kind: "remote",
    version: "1.2.3"
  })
  expect(await get(url, "/v1/sessions")).toEqual([{ title: "Cloud chat" }])
  expect(await get(url, "/v1/projects")).toMatchObject([{ id: host.project!.id }])
  const denied = await fetch(url + "/v1/sync/mcps", { method: "PUT", body: "{}" })
  expect(denied.status).toBe(403)
})

it("reconnects to the exact Cloud chat ID at the client's last event", async () => {
  const { url } = await managed()
  const id = "8CF59B01-732D-48A2-8A59-9917C08A4FB3"
  const socket = new WebSocket(
    url.replace("http:", "ws:") + `/v1/sessions/${id}/events/socket?since=41&sync=1`
  )
  onTestFinished(() => socket.terminate())
  const [frame] = await once(socket, "message")
  expect(JSON.parse(String(frame))).toEqual({ kind: "keepalive", subjectId: id, id: 41 })
})

it("shows Cloud plugin and account changes on the next read without a reconnect", async () => {
  let current = snapshot([])
  const { url } = await managed(() => current)
  const installed = async () => {
    const servers = Schema.decodeUnknownSync(Schema.Array(McpServer))(await get(url, "/v1/mcps"))
    return servers.find((server) => server.catalogId === linear.catalogId)
  }
  expect(await installed()).toBeUndefined()
  current = snapshot([entry(linear.name, linear)])
  const server = await installed()
  expect(server?.enabled).toBe(true)
  const accounts = () => get(url, `/v1/plugins/${server!.id}/accounts`)

  current = linked
  expect(await accounts()).toMatchObject({ accounts: [{ id: account.id }] })
  current = snapshot([entry(linear.name, linear)])
  expect(await accounts()).toEqual({ accounts: [] })

  current = snapshot([])
  const results = await get(url, "/v1/plugins/search?query=Linear")
  expect(results).toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ plugin: linear.catalogId, installed: false })
    ])
  })
  expect(await installed()).toBeUndefined()
})

it("reopens an existing managed installation without replacing the checkout, credentials or chat bindings", async () => {
  const { host, folderPath, restart, url } = await managed()
  const protectedFiles = [
    join(folderPath, "notes"),
    join(host.dataDir, "runner.json"),
    join(host.dataDir, "chats.json")
  ]
  const marker = randomUUID()
  for (const path of protectedFiles) writeFileSync(path, marker)
  const created = await fetch(url + "/v1/skills", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "demo", description: "Sample skill" })
  })
  expect(created.status).toBe(201)
  const reopened = await restart()
  expect(await get(reopened, "/v1/skills")).toMatchObject({ skills: [{ name: "demo" }] })
  expect(await get(reopened, "/v1/projects")).toMatchObject([{ id: host.project!.id }])
  for (const path of protectedFiles) expect(readFileSync(path, "utf8")).toBe(marker)
})
