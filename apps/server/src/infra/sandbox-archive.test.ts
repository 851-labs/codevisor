import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FLEET_SANDBOX_CHATS_PATH, type SavedChat } from "@codevisor/api"
import { generateDeviceKeyPair } from "@codevisor/cloud-crypto"
import { openForDevice, parseSealedPackage } from "@codevisor/cloud-crypto/sealed-package"
import { describe, expect, it, onTestFinished } from "vitest"

import { CloudSandboxError, type CloudSandboxClient } from "./cloud-sandbox-client.js"
import { importSandboxArchives } from "./sandbox-archive-import.js"
import {
  storeSandboxArchive,
  type LocalServer,
  type SandboxArchiveRequest
} from "./sandbox-archive.js"

const sandboxKeys = generateDeviceKeyPair()
const macKeys = generateDeviceKeyPair()

const cloud = (
  stored: Array<{ path: string; text: string }>
): Pick<CloudSandboxClient, "identity" | "putText" | "request" | "putBytes"> => ({
  identity: () =>
    Promise.resolve({
      serverUrl: "https://cloud.test",
      deviceId: "sandbox-device",
      publicKey: sandboxKeys.publicKey,
      secretKey: sandboxKeys.secretKey,
      apiKey: "key"
    }),
  request: async () => ({ parts: [] }),
  putBytes: async () => {
    throw new Error("Unexpected part")
  },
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
  dataDir: "",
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

describe("a sandbox's archive", () => {
  it("rejects a truncated agent session instead of publishing an incomplete checkpoint", async () => {
    const stored: Array<{ path: string; text: string }> = []
    const chats = [chatWithSession("large", "2026-12-20T00:00:00.000Z", 101)]
    const config = { ...deps(stored), local: localWith(chats, "aGVsbG8=") }
    await expect(storeSandboxArchive(config, { ...request, checkpoint: true })).rejects.toThrow(
      "large.jsonl"
    )
    expect(stored).toEqual([])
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

it("reuses encrypted files, rejects damaged downloads and imports the latest whole chat", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "sandbox-archive-"))
  onTestFinished(() => rm(dataDir, { recursive: true, force: true }))
  const parts = new Map<string, Uint8Array>()
  let sealed = ""
  const config = deps([])
  const upload = {
    ...config.cloud,
    request: async () => ({ parts: [...parts.keys()] }),
    putBytes: async (path: string, bytes: Uint8Array) => {
      parts.set(path.split("/").at(-1)!, bytes)
    },
    putText: async (_path: string, text: string) => {
      sealed = JSON.parse(text).sealed
    }
  }
  const save = (text: string) =>
    storeSandboxArchive(
      {
        ...config,
        dataDir,
        cloud: upload,
        local: {
          ...config.local,
          invoke: async (tool, args) => {
            if (Reflect.get(Object(args), "action") === "item")
              return { item: { id: "item-1", text }, children: {} }
            return config.local.invoke(tool, args)
          }
        }
      },
      { ...request, chunked: true, checkpoint: true }
    )

  await save("before")
  const original = parts.size
  await save("after")
  expect(parts.size).toBe(original + 1)
  expect(sealed).not.toContain("manifest.json")
  let damaged = true
  const acknowledgments: string[] = []
  const receiver = {
    dataDir,
    cloud: {
      identity: async () => ({
        serverUrl: "https://cloud.test",
        apiKey: "mac",
        deviceId: "mac",
        ...macKeys
      }),
      request: async (method: string, path: string) => {
        if (method === "GET")
          return [
            {
              id: request.sandboxId,
              workspaceId: "ws-1",
              provider: "daytona",
              state: "archived",
              hasSavedChats: true,
              name: "Box",
              projectId: "p",
              createdAt: "2026-12-10"
            }
          ]
        if (method === "DELETE" || path.includes("/received"))
          acknowledgments.push(method + " " + path)
        return { sealed, createdAt: 123 }
      },
      getBytes: async (path: string) => {
        if (damaged) return Uint8Array.of(0)
        return parts.get(path.split("/").at(-1)!)!
      }
    },
    savedWork: { put: async () => {} },
    hasProject: async () => true,
    localWorkspaces: { keepArchived: async () => true },
    log: () => {}
  }
  expect(await importSandboxArchives(receiver)).toBe(0)
  expect(acknowledgments).toEqual([])
  damaged = false
  expect(await importSandboxArchives(receiver)).toBe(1)
  expect(acknowledgments).toEqual([
    "POST /api/machine/sandbox-archives/sandbox-1/received?version=123"
  ])
  const file = join(dataDir, "sandbox-saved-chats", "ws-1", "chat-1.items.ndjson")
  expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({ item: { text: "after" } })
})
