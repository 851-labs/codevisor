import { randomBytes } from "node:crypto"
import { mkdtemp, readFile, rm, mkdir, writeFile, symlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { FileMetadata, AttachmentRef } from "@codevisor/api"
import { makeLocalFiles } from "@codevisor/files"
import { serveMachineRoutes } from "@codevisor/machine-routes"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import type { UploadClientOptions } from "./chat-upload-client.js"
import type { UploadBatch } from "./chat-uploads.js"
import { withRunnerArtifacts } from "./runner-artifacts.js"
import { partBytes } from "./runner-file-store.js"
import { makeRunnerFiles } from "./runner-files.js"
import { withGeneratedImages } from "./runner-generated-images.js"

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
const setup = async () => {
  const dir = await mkdtemp(join(tmpdir(), "runner-files-"))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const stored = new Map<string, Uint8Array<ArrayBuffer>>()
  const reads: string[] = []
  const cloud: UploadClientOptions = {
    api: () => "https://cloud.example",
    apiKey: "machine",
    keyFor: () => "unused",
    fetch: async (url, init) => {
      const request = new Request(url, init)
      expect(request.headers.get("x-api-key")).toBe("machine")
      const path = new URL(request.url).pathname.split("/files/")[1]!
      if (request.method !== "GET") {
        stored.set(path, new Uint8Array(await request.arrayBuffer()))
        return new Response(null, { status: 204 })
      }
      reads.push(path)
      const bytes = stored.get(path)
      return bytes ? new Response(bytes) : new Response(null, { status: 404 })
    }
  }
  const key = randomBytes(32).toString("base64url")
  const files = makeRunnerFiles(cloud, "first", key, dir)
  const restored = makeRunnerFiles(cloud, "second", key, join(dir, "fresh"))
  const server = await serveMachineRoutes(
    {
      files: makeLocalFiles({ previewCache: dir }),
      checkouts: makeLocalCheckouts({
        gitEnvironment: () => Promise.resolve(process.env),
        findPullRequest: () => Promise.resolve(undefined)
      }),
      terminal: makeTerminalManager({}),
      sessionCwd: async () => undefined,
      ownedBranch: async () => undefined
    },
    {
      request: (req, res, url) => (req.method === "POST" ? files : restored).request(req, res, url),
      events: () => undefined
    }
  )
  onTestFinished(server.close)
  const base = server.baseUrl + "/v1/files"
  const upload = async (body: Buffer<ArrayBuffer>, mimeType: string) => {
    const result = await fetch(base + "?name=..%2Fprivate.png", {
      method: "POST",
      body,
      headers: { "Content-Type": mimeType }
    })
    expect(result.status).toBe(201)
    return Schema.decodeUnknownSync(FileMetadata)(await result.json())
  }
  return { base, files, restored, stored, reads, upload }
}

it("loads an independent preview and authenticates the original before giving it to the agent", async () => {
  const { base, files, restored, stored, reads, upload } = await setup()
  const bytes = Buffer.from(png, "base64")
  const { id, name, mimeType, kind, sizeBytes } = await upload(bytes, "image/png")
  expect(name).not.toContain("/")
  expect(Buffer.from(stored.get(id)!).toString()).not.toContain(name)
  expect(Buffer.from(stored.get(id + "/0")!).includes(bytes)).toBe(false)
  const preview = await fetch(base + "/" + id + "?preview=1")
  expect(preview.headers.get("content-type")).toBe("image/png")
  expect(Buffer.from(await preview.arrayBuffer()).subarray(0, 8)).toEqual(bytes.subarray(0, 8))
  expect(reads).toEqual([id, id + "/1"])
  const refs = [{ fileId: id, name: "../../bad", mimeType, kind, sizeBytes }]
  reads.length = 0
  const [local] = await files.attachments(refs)
  expect(local?.inline?.data).toEqual(bytes)
  expect(reads).toEqual([])
  const [input] = await restored.attachments(refs)
  expect(input?.name).toBe(name)
  expect(await readFile(input!.path)).toEqual(bytes)
  stored.set(id + "/0", stored.get(id + "/1")!)
  await expect(restored.attachments(refs)).rejects.toThrow()
})

it("only downloads parts intersecting a requested range", async () => {
  const { base, reads, upload } = await setup()
  const data = randomBytes(2 * partBytes + 3)
  const { id } = await upload(data, "application/octet-stream")
  const url = base + "/" + id
  expect((await fetch(url + "?preview=1")).status).toBe(404)
  expect((await fetch(url, { method: "HEAD" })).headers.get("content-length")).toBe(
    String(data.length)
  )
  expect((await fetch(url, { headers: { range: "bytes=9999999-" } })).status).toBe(416)
  expect(reads.every((path) => path === id)).toBe(true)
  reads.length = 0
  const range = await fetch(url, {
    headers: { range: "bytes=" + String(partBytes - 2) + "-" + String(partBytes + 1) }
  })
  expect(range.status).toBe(206)
  expect(Buffer.from(await range.arrayBuffer())).toEqual(
    data.subarray(partBytes - 2, partBytes + 2)
  )
  expect(reads).toEqual([id, id + "/0", id + "/1"])
  const original = Buffer.from(await (await fetch(url)).arrayBuffer())
  expect(original.equals(data)).toBe(true)
})

it("reuses one generated image reference when delivery is retried", async () => {
  const { files, stored } = await setup()
  const sent: UploadBatch[] = []
  const send = withGeneratedImages(files, async (_, batch) => {
    sent.push(batch)
    if (sent.length === 1) throw new Error("disconnected")
    return { kind: "committed", through: 1 }
  })
  const event = {
    seq: 1,
    kind: "session.output",
    payload: {
      sessionUpdate: "tool_call_update",
      kind: "image_generation",
      status: "completed",
      generatedImage: { result: png }
    }
  }
  const batch = { journal: "id", after: 0, events: [event] }
  await expect(send("chat", batch)).rejects.toThrow("disconnected")
  await send("chat", batch)
  expect(stored.size).toBe(3)
  expect(sent[0]).toEqual(sent[1])
  expect(JSON.stringify(sent)).not.toContain(png)
  expect(sent[0]?.events[0]?.payload).toMatchObject({
    rawOutput: { attachment: { kind: "image" } }
  })
})

const chunk = (seq: number, text: string) => ({
  seq,
  kind: "session.output",
  payload: {
    sessionUpdate: "agent_message_chunk",
    messageId: "answer",
    content: { type: "text", text }
  }
})
it("preserves linked outputs and tool images across retries, excluding code examples and files outside the root", async () => {
  const { files, stored, restored } = await setup()
  const root = await mkdtemp(join(tmpdir(), "project-"))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const data = join(root, ".codevisor", "project")
  await mkdir(data, { recursive: true })
  await writeFile(join(data, "Six Ready.png"), Buffer.from(png, "base64"))
  await writeFile(join(root, "outside.zip"), "private")
  await writeFile(join(data, "shots.zip"), "original")
  await writeFile(join(data, "sample.txt"), "ignore")
  await symlink(join(root, "outside.zip"), join(data, "outside.zip"))
  const sent: UploadBatch[] = []
  const send = withRunnerArtifacts(
    files,
    () => data,
    async (_, batch) => {
      sent.push(batch)
      if (sent.length === 2) throw new Error("offline")
      return { kind: "committed", through: batch.events.at(-1)!.seq }
    },
    data
  )
  await send("chat", {
    journal: "id",
    after: 0,
    events: [chunk(1, "![Squad](<sandbox:/mnt/data/Six%20Ready.png>")]
  })
  const batch = {
    journal: "id",
    after: 1,
    events: [
      chunk(
        2,
        ") [All](" +
          join(data, "shots.zip") +
          ") [bad](sandbox:/mnt/data/outside.zip) [bad](sandbox:/mnt/data/../shots.zip) [bad](https://example.org/a.png) `[ignore](sample.txt)`"
      ),
      {
        seq: 3,
        kind: "session.output",
        payload: {
          sessionUpdate: "tool_call_update",
          rawOutput: [
            { type: "image", source: { type: "base64", data: png, media_type: "image/png" } }
          ]
        }
      },
      chunk(4, " ![Again](sandbox:/mnt/data/Six%20Ready.png)"),
      { seq: 5, kind: "session.updated", payload: { turnState: "ended" } }
    ]
  }
  await expect(send("chat", batch)).rejects.toThrow("offline")
  await send("chat", batch)
  expect(sent[1]).toEqual(sent[2])
  expect(JSON.stringify(sent)).not.toContain(png)
  const events = sent[2]!.events
  const refs = Schema.decodeUnknownSync(
    Schema.Struct({ runnerFiles: Schema.Array(Schema.Struct({ attachment: AttachmentRef })) })
  )
  const [image, zip] = refs(events[0]!.payload).runnerFiles.map((ref) => ref.attachment)
  expect(events[0]?.payload).toMatchObject({
    runnerFiles: [{ attachment: { kind: "image" } }, { attachment: { name: "shots.zip" } }]
  })
  expect(events[1]?.payload).toMatchObject({
    toolImages: [{ kind: "image" }],
    rawOutput: [{ source: { data: "" }, attachment: { kind: "image" } }]
  })
  expect(refs(events[2]!.payload).runnerFiles).toEqual([{ attachment: image }])
  expect(stored.size).toBe(8)
  const [local] = await restored.attachments([zip!])
  expect(await readFile(local!.path, "utf8")).toBe("original")
})
