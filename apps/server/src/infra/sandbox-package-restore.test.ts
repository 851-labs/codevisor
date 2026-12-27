import type { Sandbox } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { reshareForDevices, sealForDevices } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it } from "vitest"

import type { SandboxArchivePayload } from "./sandbox-archive.js"
import { restoreSandboxPackage } from "./sandbox-package-restore.js"

const oldSandbox = generateDeviceKeyPair()
const phone = generateDeviceKeyPair()
const newSandbox = generateDeviceKeyPair()

const archived: Sandbox = {
  id: "old-box",
  provider: "daytona",
  name: "Daytona sandbox 1",
  projectId: "project-1",
  state: "archived",
  createdAt: "2026-12-01T00:00:00.000Z",
  workspaceId: "workspace-1",
  hasSavedChats: true,
  hasSavedWork: true
}

const session = { id: "chat-1", title: "Fix README", harnessId: "codex", createdAt: "2026-12-01" }
const text = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64")
const payload: SandboxArchivePayload = {
  format: 1,
  sandboxId: "old-box",
  workspaceId: "workspace-1",
  workspaceName: "Fix README",
  work: { head: "abc", snapshot: "def", bundle: "Zm9v" },
  chatFiles: [
    {
      path: "manifest.json",
      data: text({ format: 1, chats: [{ session, files: [] }], panes: [], leftOut: [] })
    },
    {
      path: "chat-1.items.ndjson",
      data: Buffer.from(
        `${JSON.stringify({ item: { id: "i1", role: "user" }, children: {} })}\n`
      ).toString("base64")
    }
  ]
}

const actionOf = (args: unknown): unknown =>
  typeof args === "object" && args !== null ? Reflect.get(args, "action") : undefined

const handedToNewSandbox = (): string => {
  const sealed = sealForDevices(
    oldSandbox.secretKey,
    [{ deviceId: "phone", publicKey: phone.publicKey }],
    new TextEncoder().encode(JSON.stringify(payload))
  )
  const added = reshareForDevices(phone.secretKey, "phone", oldSandbox.publicKey, sealed, [
    { deviceId: "new-box-device", publicKey: newSandbox.publicKey }
  ])
  return JSON.stringify({ ...sealed, recipients: [...sealed.recipients, ...added] })
}

describe("a new sandbox restoring a destroyed one straight from its cloud package", () => {
  it("opens the package a device shared with it, and puts back the work, workspace and chats", async () => {
    const cloudCalls: string[] = []
    const invoked: Array<{ tool: string; action: unknown }> = []
    const packaged = handedToNewSandbox()

    const restored = await restoreSandboxPackage(
      {
        cloud: {
          getBytes: async () => {
            throw new Error("Unexpected part")
          },
          identity: async () => ({
            serverUrl: "https://cloud.test",
            deviceId: "new-box-device",
            publicKey: newSandbox.publicKey,
            secretKey: newSandbox.secretKey,
            apiKey: "key"
          }),
          request: async (method: string, path: string) => {
            cloudCalls.push(`${method} ${path}`)
            if (path === "/api/sandboxes/old-box") return archived
            if (path.endsWith("/claim?format=2")) return { sealed: packaged }
            return undefined
          }
        },
        local: {
          request: async (method, path) => {
            invoked.push({ tool: `${method} ${path}`, action: undefined })
            return undefined
          },
          invoke: async (tool, args) => {
            invoked.push({ tool, action: actionOf(args) })
            return {}
          }
        },
        serverId: "new-box-server",
        clock: { now: () => 0, sleep: async () => {} },
        log: () => {}
      },
      {
        archivedId: "old-box",
        sandboxId: "new-box",
        remoteProjectId: "remote-project",
        name: "Daytona sandbox 1",
        provider: "daytona",
        workspaceId: "workspace-1"
      }
    )

    expect(restored).toEqual({ workspaceId: "workspace-1", chats: true, work: true })
    expect(cloudCalls).toEqual(["POST /api/machine/sandbox-archives/old-box/claim?format=2"])
    expect(invoked.map((call) => call.action ?? call.tool)).toEqual([
      "restore_work",
      "PUT /v1/workspaces/workspace-1",
      "restore_chat",
      "restore_item",
      "finish_chat"
    ])
  })
})
