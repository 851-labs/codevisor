import { FLEET_SANDBOX_CHATS_PATH, type SavedChat } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it } from "vitest"

import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"
import {
  type SandboxArchivePayload,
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
      path.endsWith("/pushed-branch") ? { branch: "codevisor/pear" } : (localAnswers[path] ?? {})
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

const megabyte = 1024 * 1024
const chunkBytes = 4 * megabyte

const chatWithSession = (id: string, updatedAt: string, megabytes: number): SavedChat => ({
  session: { ...chat.session, id, title: `Chat ${id}`, updatedAt },
  itemIds: [`${id}-item`],
  files: [],
  resume: {
    agentSessionId: `agent-${id}`,
    files: [{ path: `${id}.jsonl`, sizeBytes: megabytes * megabyte }]
  }
})

const localWith = (chats: ReadonlyArray<SavedChat>, chunk: string): LocalServer => ({
  ...local(),
  invoke: async (_tool, args) => {
    const action = Reflect.get(Object(args), "action")
    if (action === "list") return { format: 1, chats, panes: [] }
    if (action === "item") return { item: { id: "item", text: "hello" }, children: {} }
    return { data: chunk }
  }
})

const manifestIn = (sealedText: string): unknown => {
  const payload: SandboxArchivePayload = JSON.parse(
    new TextDecoder().decode(
      openForDevice(macKeys.secretKey, "mac", sandboxKeys.publicKey, parseSealedPackage(sealedText))
    )
  )
  const manifest = payload.chatFiles.find((file) => file.path === "manifest.json")
  return JSON.parse(Buffer.from(manifest?.data ?? "", "base64").toString("utf8"))
}

describe("a sandbox's archive", () => {
  it("fits a recovery copy to what Cloud accepts, keeping every transcript and the latest agent sessions", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const chats = [
      chatWithSession("old", "2026-12-20T00:00:00.000Z", 30),
      chatWithSession("latest", "2026-12-24T00:00:00.000Z", 40)
    ]
    const config = { ...deps(stored), local: localWith(chats, "aGVsbG8=") }

    await storeSandboxArchive(config, { ...request, checkpoint: true })

    expect(manifestIn(stored[0]?.text ?? "")).toMatchObject({
      chats: [
        { session: { id: "old" } },
        { session: { id: "latest" }, resume: { agentSessionId: "agent-latest" } }
      ],
      leftOut: [
        "The agent in the chat Chat old starts a new session with a recap instead of resuming: its agent session is 30 MB, more than the recovery copy had room for"
      ]
    })
  })

  it("refuses a final archive Cloud wouldn't accept instead of dropping chats from it", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const chunk = Buffer.alloc(chunkBytes).toString("base64")
    const chats = [chatWithSession("huge", "2026-12-24T00:00:00.000Z", 60)]
    const config = { ...deps(stored), local: localWith(chats, chunk) }

    await expect(storeSandboxArchive(config, request)).rejects.toMatchObject({
      status: 413,
      message: "Its chats take 112 MB to upload, more than the 95 MB Codevisor Cloud accepts"
    })
    expect(stored).toEqual([])
  })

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

  it("seals its chats and pushed branch name for the user's machines and hands them to Codevisor Cloud", async () => {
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
      work: { branch: "codevisor/pear" }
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

  it("saves its chats even when its project isn't in git", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const config = deps(stored)
    const withoutGit = async (method: string, path: string) => {
      if (path.endsWith("/pushed-branch")) throw new Error("fatal: not a git repository")
      return config.local.request(method, path)
    }

    const archived = await storeSandboxArchive(
      { ...config, local: { ...config.local, request: withoutGit } },
      request
    )

    expect(archived).toEqual({ chats: 1, work: false })
    expect(stored).toHaveLength(1)
  })

  it("stores nothing when its chats can't be saved, so the sandbox isn't destroyed", async () => {
    const stored: Array<{ path: string; text: string }> = []

    await expect(storeSandboxArchive(deps(stored, true), request)).rejects.toThrow("locked")
    expect(stored).toEqual([])
  })
})
