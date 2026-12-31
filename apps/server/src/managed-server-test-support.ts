import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { ManagedMachine } from "@codevisor/runner/standalone"
import { onTestFinished } from "vitest"

import type { snapshot } from "./managed-plugin-test-support.js"
import { serveManagedMachine } from "./managed-server.js"
import { start, tempDirs } from "./test-support.js"

const environmentPath = "/api/machine/sandboxes/sandbox/environment?include=feature-flags"

interface ManagedOptions {
  readonly machines?: ReturnType<ManagedMachine["fleet"]["machines"]>
  readonly notifyChat?: ManagedMachine["notifyChat"]
}

export const managed = async (
  environment?: () => ReturnType<typeof snapshot>,
  { machines = [], notifyChat }: ManagedOptions = {}
) => {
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
    notifyChat,
    cwd: () => folderPath,
    state: () => "connected",
    ack: () => undefined,
    request: async (method, path) => {
      if (environment && method === "GET" && path === environmentPath) return environment()
      throw new Error("Unexpected account request")
    },
    fleet: {
      machines: () => machines,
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
    routes,
    restart: async () => {
      await routes.close()
      routes = await serveManagedMachine(host)
      return routes.baseUrl
    }
  }
}
