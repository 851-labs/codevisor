import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Sandbox } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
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

const machine = async (packaged: string, projects = ["project-1"]) => {
  const dataDir = await mkdtemp(join(tmpdir(), "archive-import-"))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const calls: string[] = []
  const saved = new Map<string, unknown>()
  const kept: ArchivedWorkspace[] = []
  const deps = {
    cloud: {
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
        if (path.endsWith("/claim")) return { sealed: packaged, bytes: packaged.length }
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
