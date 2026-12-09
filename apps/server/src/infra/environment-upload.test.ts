import type { SyncEntryRecord } from "@codevisor/sync"
import { Effect } from "effect"
import { describe, expect, it } from "vitest"

import type { CloudSandboxClient } from "./cloud-sandbox-client.js"
import { makeEnvironmentUpload } from "./environment-upload.js"

const at = { wallMs: 1, counter: 0, deviceId: "mac" }
const sealed = { id: "credential-0123456789", key: "k".repeat(43) }

const cloudWith = (agreed: boolean) => {
  const sent: Array<{ method: string; path: string; body?: unknown }> = []
  const stored = new Map<string, number>()
  const blobs = new Set<string>()
  const gitHosts = new Set<string>()
  const client: CloudSandboxClient = {
    identity: async () => undefined,
    request: async (method, path, body) => {
      if (path === "/api/sandbox-consent") return { agreed, statementVersion: 1 }
      if (path === "/api/sandbox-environment") {
        return {
          namespaces: [...stored].map(([namespace, entries]) => ({ namespace, entries })),
          missingBlobs: ["a".repeat(64), "b".repeat(64)].filter((hash) => !blobs.has(hash)),
          gitHosts: [...gitHosts]
        }
      }
      sent.push({ method, path, body })
      if (path.endsWith("/git")) gitHosts.add("github.com")
      const namespace = path.split("/").at(-1) ?? ""
      const entries = Reflect.get(Object(body), "entries")
      if (Array.isArray(entries)) stored.set(namespace, entries.length)
      return undefined
    },
    putText: async () => {},
    putBytes: async (path) => {
      sent.push({ method: "PUT", path })
      blobs.add(path.split("/").at(-1) ?? "")
    }
  }
  const forget = () => {
    stored.clear()
    blobs.clear()
    gitHosts.clear()
  }
  return { client, sent, forget }
}

const machine = (entries: Record<string, ReadonlyArray<SyncEntryRecord>>) => ({
  db: { getSyncEntries: (namespace: string) => Effect.succeed(entries[namespace] ?? []) },
  blobs: { has: (hash: string) => hash.startsWith("a"), read: async () => Buffer.from("skill") },
  gitSignIns: { saved: async () => [{ host: "github.com", token: "gho_token" }] }
})

describe("uploading a machine's environment for sandboxes", () => {
  it("uploads nothing at all until the person has agreed", async () => {
    const cloud = cloudWith(false)
    const upload = makeEnvironmentUpload({
      ...machine({ settings: [{ key: "theme", value: "dark", timestamp: at }] }),
      cloud: cloud.client
    })

    expect(await upload.upload()).toBe("waiting-for-consent")
    expect(cloud.sent).toEqual([])
  })

  it("uploads what a new machine receives once, then only what changes, and never a cloud pointer", async () => {
    const cloud = cloudWith(true)
    const accounts: Array<SyncEntryRecord> = [
      { key: "mine", value: { credential: sealed }, timestamp: at },
      { key: "sandbox", value: { credential: { id: sealed.id, cloud: true } }, timestamp: at }
    ]
    const upload = makeEnvironmentUpload({
      ...machine({ "harness-shared-accounts": accounts }),
      cloud: cloud.client
    })

    await upload.upload()
    const first = cloud.sent.map((request) => request.path)
    const firstBodies = JSON.stringify(cloud.sent)
    cloud.sent.length = 0
    await upload.upload()

    expect(first).toContain("/api/sandbox-environment/namespaces/harness-shared-accounts")
    expect(first).toContain("/api/sandbox-environment/namespaces/plugin-accounts")
    expect(first).toContain(`/api/sandbox-environment/blobs/${"a".repeat(64)}`)
    expect(first).not.toContain(`/api/sandbox-environment/blobs/${"b".repeat(64)}`)
    expect(first).toContain("/api/sandbox-environment/git")
    expect(firstBodies).toContain(sealed.key)
    expect(firstBodies).not.toContain('"cloud":true')
    expect(cloud.sent).toEqual([])
  })

  it("sends everything again when the cloud has lost it", async () => {
    const cloud = cloudWith(true)
    const upload = makeEnvironmentUpload({
      ...machine({ settings: [{ key: "theme", value: "dark", timestamp: at }] }),
      cloud: cloud.client
    })

    await upload.upload()
    cloud.forget()
    cloud.sent.length = 0
    await upload.upload()

    expect(cloud.sent.map((request) => request.path)).toEqual([
      "/api/sandbox-environment/namespaces/settings",
      `/api/sandbox-environment/blobs/${"a".repeat(64)}`,
      "/api/sandbox-environment/git"
    ])
  })
})
