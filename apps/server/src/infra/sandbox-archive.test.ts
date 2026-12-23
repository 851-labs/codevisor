import { FLEET_SANDBOX_CHATS_PATH } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it } from "vitest"

import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"
import {
  storeSandboxArchive,
  type LocalServer,
  type SandboxArchiveRequest
} from "./sandbox-archive.js"

const sandboxKeys = generateDeviceKeyPair()
const macKeys = generateDeviceKeyPair()

const cloud = (
  stored: Array<{ path: string; text: string }>
): Pick<CloudSandboxClient, "identity" | "putText"> => ({
  identity: () =>
    Promise.resolve({
      serverUrl: "https://cloud.test",
      deviceId: "sandbox-device",
      publicKey: sandboxKeys.publicKey,
      secretKey: sandboxKeys.secretKey,
      apiKey: "key"
    }),
  putText: (path, text) => {
    stored.push({ path, text })
    return Promise.resolve()
  }
})

const chat = {
  session: {
    id: "chat-1",
    title: "Fix README",
    harnessId: "codex",
    createdAt: "2026-12-07T00:00:00.000Z"
  },
  itemIds: ["item-1"],
  files: []
}

const localAnswers: Record<string, unknown> = {
  "/v1/workspaces": [{ id: "WS-1", name: "Fix README" }]
}

const local = (chatsFail = false): LocalServer => ({
  request: (_method, path) =>
    Promise.resolve(
      path.endsWith("/saved-work")
        ? { head: "abc", snapshot: "def", bundle: "Zm9v" }
        : (localAnswers[path] ?? {})
    ),
  invoke: (tool, args) => {
    if (tool !== FLEET_SANDBOX_CHATS_PATH) return Promise.resolve({})
    const action =
      typeof args === "object" && args !== null ? Reflect.get(args, "action") : undefined
    if (chatsFail) return Promise.reject(new Error("the transcript store is locked"))
    if (action === "list") return Promise.resolve({ format: 1, chats: [chat], panes: [] })
    if (action === "item")
      return Promise.resolve({ item: { id: "item-1", text: "hello" }, children: {} })
    return Promise.resolve({})
  }
})

const request: SandboxArchiveRequest = {
  sandboxId: "sandbox-1",
  name: "Readme box",
  provider: "daytona",
  workspaceId: "ws-1",
  remoteProjectId: "project-1",
  recipients: [{ deviceId: "mac", publicKey: macKeys.publicKey }]
}

const deps = (stored: Array<{ path: string; text: string }>, chatsFail = false) => ({
  cloud: cloud(stored),
  local: local(chatsFail),
  serverId: "sandbox-server",
  clock: { now: Date.now, sleep: () => Promise.resolve() },
  log: () => undefined
})

describe("a sandbox's archive", () => {
  it("doesn't overwrite the previous checkpoint with an empty export", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const empty = {
      ...deps(stored),
      local: { ...local(), invoke: async () => ({ format: 1, chats: [], panes: [] }) }
    }
    await expect(storeSandboxArchive(empty, { ...request, checkpoint: true })).rejects.toThrow(
      "No chats"
    )
    expect(stored).toEqual([])
  })

  it("never exports project files on an automatic save, even for an older Cloud request", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const archived = await storeSandboxArchive(deps(stored), { ...request, checkpoint: true })
    expect(archived).toEqual({ chats: 1, work: false })
    const sealed = parseSealedPackage(stored[0]!.text)
    const payload: unknown = JSON.parse(
      new TextDecoder().decode(
        openForDevice(macKeys.secretKey, "mac", sandboxKeys.publicKey, sealed)
      )
    )
    expect(payload).not.toHaveProperty("work")
    expect(payload).toHaveProperty("chatFiles")
  })

  it("seals its chats and work for the user's machines and hands them to Codevisor Cloud", async () => {
    const stored: Array<{ path: string; text: string }> = []

    const archived = await storeSandboxArchive(deps(stored), request)

    expect(archived).toEqual({ chats: 1, work: true })
    expect(stored.map((entry) => entry.path)).toEqual(["/api/machine/sandbox-archive/sandbox-1"])
    const text = stored[0]?.text ?? ""
    expect(text).not.toContain("hello")
    const sealed = parseSealedPackage(text)
    const payload: unknown = JSON.parse(
      new TextDecoder().decode(
        openForDevice(macKeys.secretKey, "mac", sandboxKeys.publicKey, sealed)
      )
    )
    expect(payload).toMatchObject({
      format: 1,
      sandboxId: "sandbox-1",
      workspaceName: "Fix README",
      work: { head: "abc" }
    })
    const files =
      typeof payload === "object" && payload !== null ? Reflect.get(payload, "chatFiles") : []
    expect(JSON.stringify(files)).toContain("manifest.json")
  })

  it("retries the identical sealed archive after a gateway failure", async () => {
    const uploads: string[] = []
    const config = deps([])
    config.cloud = {
      ...config.cloud,
      putText: async (_path, text) => {
        uploads.push(text)
        if (uploads.length === 1) throw new CloudSandboxError(502, "Bad gateway")
      }
    }
    await expect(storeSandboxArchive(config, request)).resolves.toEqual({ chats: 1, work: true })
    expect(uploads).toHaveLength(2)
    expect(uploads[1]).toBe(uploads[0])
  })

  it.each([
    { status: 403, attempts: 1 },
    { status: 502, attempts: 2 }
  ])(
    "propagates a persistent $status without claiming the archive is safe",
    async ({ status, attempts }) => {
      const config = deps([])
      const failure = new CloudSandboxError(status, "Upload failed")
      let uploads = 0
      config.cloud = {
        ...config.cloud,
        putText: async () => {
          uploads += 1
          throw failure
        }
      }
      await expect(storeSandboxArchive(config, request)).rejects.toBe(failure)
      expect(uploads).toBe(attempts)
    }
  )

  it("stores nothing when its chats can't be saved, so the sandbox isn't destroyed", async () => {
    const stored: Array<{ path: string; text: string }> = []

    await expect(storeSandboxArchive(deps(stored, true), request)).rejects.toThrow("locked")
    expect(stored).toEqual([])
  })
})
