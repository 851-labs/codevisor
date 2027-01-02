import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { IncomingMessage, ServerResponse } from "node:http"
import { Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { makeLocalFiles, type FileService } from "@codevisor/files"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { routeFileDocuments } from "./file-documents.js"

let root: string
let files: FileService
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "codevisor-document-routes-")))
  files = { ...makeLocalFiles({ previewCache: root }), homeDirectory: async () => root }
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

const makeRequest = (method: string, body?: unknown) => {
  const request = new IncomingMessage(new Socket())
  request.method = method
  if (body !== undefined) request.push(Buffer.from(JSON.stringify(body)))
  request.push(null)
  return request
}

const response = () => {
  const output = new ServerResponse(makeRequest("GET"))
  vi.spyOn(output, "writeHead").mockReturnValue(output)
  return {
    output,
    setHeader: vi.spyOn(output, "setHeader").mockReturnValue(output),
    end: vi.spyOn(output, "end").mockReturnValue(output)
  }
}

const invoke = async (endpoint: string, method = "GET", body?: unknown) => {
  const { output, setHeader, end } = response()
  const handled = await routeFileDocuments(
    files,
    makeRequest(method, body),
    output,
    new URL(endpoint, "http://localhost")
  )
  return { handled, output, setHeader, body: JSON.parse(String(end.mock.calls[0]?.[0])) }
}
const endpoint = (route: string, path: string) => `/v1/fs/${route}?path=${encodeURIComponent(path)}`
const document = (path: string) => endpoint("document", path)
const create = (content = "original") => {
  const path = join(root, "file.txt")
  writeFileSync(path, content)
  return path
}

it("expands the machine's home and answers unchanged document revisions", async () => {
  const path = create()
  await expect(invoke(document("~"))).rejects.toMatchObject({ status: 400, code: "not_a_file" })
  const loaded = await invoke(document("~/file.txt"))
  expect(loaded.body).toMatchObject({ path, content: "original", reason: null })
  expect(loaded.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  expect((await invoke(`${document(path)}&version=${loaded.body.version}`)).body).toEqual({
    unchanged: true
  })
  await expect(invoke("/v1/fs/document")).rejects.toMatchObject({ code: "invalid_path" })
})

it.each([
  "bad",
  null,
  {},
  { content: "" },
  { content: 1, version: "v" },
  { content: "", version: 1 }
])("rejects malformed save payload %j without modifying the file", async (body) => {
  const path = create()
  await expect(invoke(document(path), "PUT", body)).rejects.toMatchObject({
    code: "invalid_request"
  })
})

it.each(["bad", null, {}, { content: 1 }])("rejects malformed create payload %j", async (body) => {
  await expect(invoke(document(join(root, "new.txt")), "POST", body)).rejects.toMatchObject({
    code: "invalid_request"
  })
})

it("answers the machine's refusals with their HTTP meaning", async () => {
  const path = create()
  await expect(
    invoke(document(path), "PUT", { content: "\0", version: "v" })
  ).rejects.toMatchObject({ status: 413, code: "file_too_large" })
  await expect(
    invoke(document(path), "PUT", { content: "edit", version: "stale" })
  ).rejects.toMatchObject({ status: 409, code: "file_conflict" })
  await expect(invoke(document(join(root, "gone.txt")))).rejects.toMatchObject({
    status: 404,
    code: "not_found"
  })
  await expect(invoke(document(path), "POST", { content: "again" })).rejects.toMatchObject({
    status: 409,
    code: "file_conflict"
  })
  await expect(invoke(endpoint("entries", path))).rejects.toMatchObject({
    status: 400,
    code: "not_a_directory"
  })
})

it.each(["EACCES", "EPERM", "EIO"])("reports filesystem error %s", async (code) => {
  const failure = Object.assign(new Error(code), { code })
  files = { ...files, readDocument: () => Promise.reject(failure) }
  const pending = invoke(document(join(root, "file.txt")))
  if (code === "EIO") await expect(pending).rejects.toBe(failure)
  else await expect(pending).rejects.toMatchObject({ status: 403, code: "permission_denied" })
})

it("says when another program keeps a file to itself", async () => {
  const held = Object.assign(new Error("held"), { code: "EBUSY" })
  files = { ...files, readDocument: () => Promise.reject(held) }
  await expect(invoke(document(join(root, "file.txt")))).rejects.toMatchObject({
    status: 423,
    code: "file_in_use"
  })
})

it.each(["document", "entries", "search"])("rejects unsupported methods for %s", async (route) => {
  await expect(invoke(endpoint(route, root), "DELETE")).rejects.toMatchObject({
    status: 405,
    code: "method_not_allowed"
  })
})

it("serves recursive searches and removes its disconnect listener after completion", async () => {
  create()
  const result = await invoke(`${endpoint("search", root)}&query=file`)
  expect(result.body.entries).toMatchObject([{ path: join(root, "file.txt") }])
  expect(result.setHeader).toHaveBeenCalledWith("Cache-Control", "private, no-store")
  expect(result.output.listenerCount("close")).toBe(0)
  expect((await invoke(endpoint("search", root))).body.entries).toEqual([])
})

it("cancels a search when its response disconnects and releases the listener", async () => {
  const searching = Promise.withResolvers<void>()
  files = {
    ...files,
    searchFiles: (_root, _query, options) =>
      new Promise((_resolve, reject) => {
        searching.resolve()
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), {
          once: true
        })
      })
  }
  const { output, end } = response()
  const pending = routeFileDocuments(
    files,
    makeRequest("GET"),
    output,
    new URL(endpoint("search", root), "http://localhost")
  )
  const cancelled = expect(pending).rejects.toMatchObject({ name: "AbortError" })
  await searching.promise
  output.emit("close")
  await cancelled
  expect(output.listenerCount("close")).toBe(0)
  expect(end).not.toHaveBeenCalled()
})
