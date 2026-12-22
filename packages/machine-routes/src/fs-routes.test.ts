import { execFileSync } from "node:child_process"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeLocalFiles, MediaPreviewBusy } from "@codevisor/files"
import { makeTerminalManager } from "@codevisor/terminal"
import { makeLocalCheckouts } from "@codevisor/worktrees"
import { Effect } from "effect"
import { describe, expect, it, onTestFinished } from "vitest"

import { requestedByteRange } from "./http.js"
import { servedMediaPreview } from "./media-preview-response.js"
import { serveMachineRoutes } from "./serve.js"

const folder = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "machine-fs-")))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  return root
}

const serve = async (root: string) => {
  const served = await serveMachineRoutes({
    files: { ...makeLocalFiles({ previewCache: root }), homeDirectory: async () => root },
    checkouts: makeLocalCheckouts({
      gitEnvironment: () => Promise.resolve(process.env),
      findPullRequest: () => Promise.resolve(undefined)
    }),
    terminal: makeTerminalManager({
      spawner: { spawn: () => Effect.die("no shells here") }
    }),
    sessionCwd: async () => undefined,
    ownedBranch: async () => undefined
  })
  onTestFinished(served.close)
  return served.baseUrl
}

const at = (path: string) => encodeURIComponent(path)

const send = (url: string, method: string, body: unknown) =>
  fetch(url, {
    method,
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" }
  })

describe("file routes", () => {
  it("specifies the encoding when returning paths and documents to Windows PowerShell", async () => {
    const root = folder()
    const base = await serve(root)
    const path = join(root, "check Windows 工具.txt")
    const content = "Windows archive marker Ω"
    const uploaded = await fetch(`${base}/v1/fs/file?path=${at(path)}`, {
      method: "PUT",
      body: content
    })
    expect(uploaded.status).toBe(201)
    const response = await fetch(`${base}/v1/fs/document?path=${at(path)}`)
    expect(response.headers.get("content-type")).toMatch(/application\/json;\s*charset=utf-8/i)
    expect(await response.json()).toMatchObject({ path, content })
  })

  it("writes, reads, moves, archives and deletes files", async () => {
    const root = folder()
    const base = await serve(root)

    const made = await send(`${base}/v1/fs/mkdir`, "POST", { path: join(root, "docs") })
    expect(made.status).toBe(201)
    const uploaded = await fetch(`${base}/v1/fs/file?path=${at(join(root, "docs", "a.txt"))}`, {
      method: "PUT",
      body: "one\ntwo\nthree\n"
    })
    expect(uploaded.status).toBe(201)
    expect(
      (
        await fetch(
          `${base}/v1/fs/file?path=${at(join(root, "docs", "a.txt"))}&conflict=sideways`,
          {
            method: "PUT",
            body: "x"
          }
        )
      ).status
    ).toBe(400)

    const read = await fetch(
      `${base}/v1/fs/read?path=${at(join(root, "docs", "a.txt"))}&offset=2&limit=1`
    )
    expect(await read.json()).toMatchObject({ startLine: 2, endLine: 2, totalLines: 3 })
    expect((await fetch(`${base}/v1/fs/read?path=${at(join(root, "docs"))}`)).status).toBe(400)
    expect((await fetch(`${base}/v1/fs/read?path=${at(join(root, "nope.txt"))}`)).status).toBe(404)

    const ranged = await fetch(`${base}/v1/fs/file?path=${at(join(root, "docs", "a.txt"))}`, {
      headers: { range: "bytes=0-2" }
    })
    expect(ranged.status).toBe(206)
    expect(await ranged.text()).toBe("one")

    const moved = await send(`${base}/v1/fs/move`, "POST", {
      from: join(root, "docs", "a.txt"),
      to: join(root, "docs", "b.txt")
    })
    expect(await moved.json()).toEqual({ path: join(root, "docs", "b.txt") })
    expect(
      (await send(`${base}/v1/fs/move`, "POST", { from: join(root, "gone"), to: join(root, "x") }))
        .status
    ).toBe(404)

    const archive = await fetch(`${base}/v1/fs/archive?path=${at(join(root, "docs"))}`)
    expect(archive.headers.get("content-type")).toBe("application/x-tar")
    expect((await archive.arrayBuffer()).byteLength).toBeGreaterThan(0)
    expect((await fetch(`${base}/v1/fs/archive?path=${at(join(root, "gone"))}`)).status).toBe(404)

    expect((await send(`${base}/v1/fs/delete`, "POST", { paths: [root] })).status).toBe(400)
    const deleted = await send(`${base}/v1/fs/delete`, "POST", { paths: [join(root, "docs")] })
    expect(deleted.status).toBe(200)
    expect(existsSync(join(root, "docs"))).toBe(false)
  })

  it("lists folders, refuses a file in the way, and needs a session for relative paths", async () => {
    const root = folder()
    writeFileSync(join(root, "plain"), "x")
    mkdirSync(join(root, ".hidden"))
    const base = await serve(root)

    const listing = await fetch(`${base}/v1/fs/list?path=${at(root)}&showHidden=true`)
    expect(await listing.json()).toMatchObject({ path: root, parent: expect.any(String) })
    expect((await fetch(`${base}/v1/fs/list?path=${at(join(root, "plain"))}`)).status).toBe(400)
    expect(
      (await send(`${base}/v1/fs/mkdir`, "POST", { path: join(root, "plain", "x") })).status
    ).toBe(409)
    expect((await fetch(`${base}/v1/fs/file?path=plain`)).status).toBe(400)
    expect((await fetch(`${base}/v1/fs/file?path=plain&sessionId=elsewhere`)).status).toBe(409)
    expect((await send(`${base}/v1/fs/mkdir`, "POST", "not json")).status).toBe(400)
  })
})

describe("git review routes", () => {
  it("reads a checkout's refs, changes and pull request", async () => {
    const root = folder()
    const git = (...args: ReadonlyArray<string>) =>
      execFileSync("git", ["-C", root, ...args], { stdio: "pipe" })
    git("init", "-q", "-b", "main")
    git("config", "user.email", "test@example.com")
    git("config", "user.name", "Test")
    writeFileSync(join(root, "a.txt"), "one\n")
    git("add", ".")
    git("commit", "-q", "-m", "first")
    writeFileSync(join(root, "a.txt"), "a longer second line\n")
    const base = await serve(root)

    const refs = await fetch(`${base}/v1/fs/git/refs?path=${at(root)}`)
    expect(refs.status).toBe(200)
    const diff = await fetch(`${base}/v1/fs/git/diff?path=${at(root)}&mode=uncommitted`)
    expect(JSON.stringify(await diff.json())).toContain("a.txt")
    expect((await fetch(`${base}/v1/fs/git/diff?path=${at(root)}&mode=sideways`)).status).toBe(400)
    const pullRequest = await fetch(`${base}/v1/fs/git/pull-request?path=${at(root)}`)
    expect(await pullRequest.json()).toEqual({ pullRequest: null })
    expect((await fetch(`${base}/v1/fs/git/refs?path=${at(join(root, "a.txt"))}`)).status).toBe(400)
    expect((await fetch(`${base}/v1/fs/git/refs?path=${at(join(root, "gone"))}`)).status).toBe(404)
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("a longer second line\n")
  })
})

describe("http helpers", () => {
  it("reads byte ranges", () => {
    expect(requestedByteRange(undefined, 10)).toBeUndefined()
    expect(requestedByteRange("bytes=2-4", 10)).toEqual({ start: 2, end: 4 })
    expect(requestedByteRange("bytes=-3", 10)).toEqual({ start: 7, end: 9 })
    expect(requestedByteRange("bytes=5-", 10)).toEqual({ start: 5, end: 9 })
    expect(requestedByteRange("bytes=9-2", 10)).toBe("invalid")
    expect(requestedByteRange("bytes=-0", 10)).toBe("invalid")
    expect(requestedByteRange("lines=1-2", 10)).toBe("invalid")
  })

  it("explains a preview that couldn't be made", async () => {
    await expect(servedMediaPreview(async () => Buffer.from("ok"))).resolves.toEqual(
      Buffer.from("ok")
    )
    await expect(
      servedMediaPreview(async () => {
        throw new MediaPreviewBusy()
      })
    ).rejects.toMatchObject({ status: 503 })
    await expect(
      servedMediaPreview(async () => {
        throw new Error("bad image")
      })
    ).rejects.toMatchObject({ status: 422 })
    const missing = Object.assign(new Error("Cannot find package 'sharp'"), {
      code: "ERR_MODULE_NOT_FOUND"
    })
    await expect(servedMediaPreview(async () => Promise.reject(missing))).rejects.toMatchObject({
      status: 422,
      code: "preview_unavailable"
    })
    const fault = Object.assign(new Error("disk"), { code: "EIO" })
    await expect(servedMediaPreview(async () => Promise.reject(fault))).rejects.toBe(fault)
  })
})
