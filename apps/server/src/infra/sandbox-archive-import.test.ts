import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Sandbox } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import {
  openForDevice,
  parseSealedPackage,
  parseRecipient,
  sealForDevices,
  type SealedRecipient
} from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it, onTestFinished } from "vitest"

import { importSandboxArchives } from "./sandbox-archive-import.js"
import type { SandboxArchivePayload } from "./sandbox-archive.js"
import type { ArchivedWorkspace } from "./sandbox-archived-workspace.js"

const sandboxKeys = generateDeviceKeyPair()
const macKeys = generateDeviceKeyPair()
const work = { head: "abc", snapshot: "def", bundle: "Zm9v" }

const archived: Sandbox = {
  id: "sandbox-1",
  provider: "daytona",
  name: "Spike box",
  projectId: "project-1",
  state: "archived",
  createdAt: "2026-12-01T00:00:00.000Z",
  workspaceId: "workspace-1",
  workspaceName: "Fix README",
  hasSavedChats: true,
  hasSavedWork: true,
  archivedAt: "2026-12-02T10:00:00.000Z"
}

const sealed = (payload: SandboxArchivePayload) =>
  JSON.stringify(
    sealForDevices(
      sandboxKeys.secretKey,
      [{ deviceId: "mac", publicKey: macKeys.publicKey }],
      new TextEncoder().encode(JSON.stringify(payload))
    )
  )

const machine = async (packaged: string, projects = ["project-1"], canRetainChats = false) => {
  const dataDir = await mkdtemp(join(tmpdir(), "archive-import-"))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const calls: string[] = []
  const saved = new Map<string, unknown>()
  const kept: ArchivedWorkspace[] = []
  const deps = {
    cloud: {
      getBytes: async () => {
        throw new Error("Unexpected part")
      },
      identity: async () => ({
        serverUrl: "https://cloud.test",
        deviceId: "mac",
        publicKey: macKeys.publicKey,
        secretKey: macKeys.secretKey,
        apiKey: "key"
      }),
      request: async (method: string, path: string) => {
        calls.push(`${method} ${path}`)
        if (path === "/api/sandboxes") return [archived]
        if (path.endsWith("/claim?format=2&intent=import"))
          return {
            sealed: packaged,
            bytes: packaged.length,
            ...(canRetainChats ? { canRetainChats, createdAt: 42 } : {})
          }
        return undefined
      }
    },
    dataDir,
    savedWork: {
      put: async (workspaceId: string, value: unknown) => {
        saved.set(workspaceId, value)
      }
    },
    hasProject: async (projectId: string) => projects.includes(projectId),
    localWorkspaces: {
      keepArchived: async (placeholder: ArchivedWorkspace) => {
        kept.push(placeholder)
        return true
      }
    },
    log: () => {}
  }
  return { deps, dataDir, calls, saved, kept }
}

describe("turning a destroyed sandbox's sealed package into an archived workspace", () => {
  it("retains old chat packages after import and keeps Git bundles off object storage", async () => {
    const payload = {
      format: 1 as const,
      sandboxId: archived.id,
      workspaceId: "workspace-1",
      chatFiles: [{ path: "manifest.json", data: "e30=" }]
    }
    const chats = await machine(sealed({ ...payload, work: { branch: "main" } }), undefined, true)
    expect(await importSandboxArchives(chats.deps)).toBe(1)
    expect(chats.calls.at(-1)).toBe(
      "POST /api/machine/sandbox-archives/sandbox-1/received?version=42&legacy=chats"
    )
    const bundle = await machine(sealed({ ...payload, work }), undefined, true)
    expect(await importSandboxArchives(bundle.deps)).toBe(1)
    expect(bundle.calls.at(-1)).toBe("DELETE /api/machine/sandbox-archives/sandbox-1?version=42")
  })

  it("leaves checkpoints that Cloud can recover alone", async () => {
    const mac = await machine("")
    const request = mac.deps.cloud.request
    const cloud = {
      ...mac.deps.cloud,
      request: async (method: string, path: string) => {
        const result = await request(method, path)
        if (path === "/api/sandboxes") return [{ ...archived, cloudRecovery: true }]
        return result
      }
    }
    expect(await importSandboxArchives({ ...mac.deps, cloud })).toBe(0)
    expect(mac.calls).toEqual(["GET /api/sandboxes"])
  })

  it("hands a checkpoint only to the new cloud sandbox without importing or deleting it", async () => {
    const target = generateDeviceKeyPair()
    const packaged = sealed({ format: 1, sandboxId: archived.id, workspaceId: "ws", chatFiles: [] })
    const mac = await machine(packaged)
    const sandbox = {
      ...archived,
      state: "cloning",
      restoreFrom: archived.id,
      restoresWorkspace: true,
      deviceId: "replacement",
      keptInCloud: true,
      createdOn: "codevisor-cloud"
    }
    const recipient = {
      deviceId: "replacement",
      publicKey: target.publicKey,
      online: true,
      name: "Box",
      lastSeenAt: "",
      ephemeral: { provider: "daytona", ownerDeviceId: "unrelated" }
    }
    const sent: SealedRecipient[] = []
    const deps = {
      ...mac.deps,
      machines: [recipient],
      cloud: {
        ...mac.deps.cloud,
        request: async (method: string, path: string, body?: unknown) => {
          if (path === "/api/sandboxes") return [sandbox]
          if (method === "GET" && path === "/api/sandbox-archives/sandbox-1")
            return { sealed: packaged }
          if (method === "POST" && path === "/api/sandbox-archives/sandbox-1/recipients") {
            const items: unknown = Reflect.get(Object(body), "recipients")
            if (Array.isArray(items)) sent.push(...items.map(parseRecipient))
            return {}
          }
          return mac.deps.cloud.request(method, path)
        }
      }
    }
    await importSandboxArchives(deps)
    expect(sent).toEqual([])
    recipient.ephemeral.ownerDeviceId = "codevisor-cloud"
    expect(await importSandboxArchives(deps)).toBe(0)
    expect(sent.map((item) => item.deviceId)).toEqual(["replacement"])
    const original = parseSealedPackage(packaged)
    const opened = openForDevice(target.secretKey, recipient.deviceId, original.sender, {
      ...original,
      recipients: sent
    })
    expect(JSON.parse(new TextDecoder().decode(opened))).toMatchObject({ sandboxId: archived.id })
    expect(mac.calls).toEqual([])
  })
  it("opens the package on a machine it was sealed for, keeps the work and chats as a workspace archived when the sandbox was, then lets the cloud forget it", async () => {
    const packaged = sealed({
      format: 1,
      sandboxId: "sandbox-1",
      workspaceId: "workspace-1",
      workspaceName: "Identify OS and hostname",
      work,
      chatFiles: [{ path: "manifest.json", data: Buffer.from("{}").toString("base64") }]
    })
    const mac = await machine(packaged)

    expect(await importSandboxArchives(mac.deps)).toBe(1)
    expect(mac.saved.get("workspace-1")).toEqual(work)
    expect(
      await readFile(
        join(mac.dataDir, "sandbox-saved-chats", "workspace-1", "manifest.json"),
        "utf8"
      )
    ).toBe("{}")
    expect(mac.kept).toEqual([
      {
        workspaceId: "workspace-1",
        name: "Identify OS and hostname",
        projectId: "project-1",
        sandboxId: "sandbox-1",
        archivedAt: "2026-12-02T10:00:00.000Z"
      }
    ])
    expect(mac.calls.at(-1)).toBe("DELETE /api/machine/sandbox-archives/sandbox-1")
  })

  it("leaves the package for a machine that has the project", async () => {
    const mac = await machine("unused", [])

    expect(await importSandboxArchives(mac.deps)).toBe(0)
    expect(mac.calls).toEqual(["GET /api/sandboxes"])
  })

  it("keeps the package in the cloud when it names a file outside its folder", async () => {
    const packaged = sealed({
      format: 1,
      sandboxId: "sandbox-1",
      chatFiles: [{ path: "../../escape", data: "eA==" }]
    })
    const mac = await machine(packaged)

    expect(await importSandboxArchives(mac.deps)).toBe(0)
    expect(mac.calls).not.toContain("DELETE /api/machine/sandbox-archives/sandbox-1")
    expect(mac.kept).toEqual([])
  })
})
