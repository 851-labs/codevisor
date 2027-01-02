import type { IncomingMessage, ServerResponse } from "node:http"
import { isAbsolute, resolve } from "node:path"

import type { FileService } from "@codevisor/files"

import { expandMachineHome, fileFailure } from "./fs-paths.js"
import { errorCode, HttpFailure, readJson, writeJson } from "./http.js"

const requestedPath = async (files: FileService, url: URL): Promise<string> => {
  const expanded = await expandMachineHome(files, url.searchParams.get("path") ?? "")
  if (!isAbsolute(expanded))
    throw new HttpFailure(400, "Choose an absolute file path.", "invalid_path")
  return resolve(expanded)
}

function assertSaveInput(input: unknown): asserts input is { content: string; version: string } {
  if (
    typeof input !== "object" ||
    input === null ||
    !("content" in input) ||
    !("version" in input) ||
    typeof input.content !== "string" ||
    typeof input.version !== "string"
  ) {
    throw new HttpFailure(
      400,
      "File contents and the original version are required.",
      "invalid_request"
    )
  }
}

function assertCreateInput(input: unknown): asserts input is { content: string } {
  if (
    typeof input !== "object" ||
    input === null ||
    !("content" in input) ||
    typeof input.content !== "string"
  ) {
    throw new HttpFailure(400, "File contents are required.", "invalid_request")
  }
}

export async function routeFileDocuments(
  files: FileService,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL
): Promise<boolean> {
  if (!["/v1/fs/document", "/v1/fs/entries", "/v1/fs/search"].includes(url.pathname)) return false
  try {
    const path = await requestedPath(files, url)
    if (url.pathname === "/v1/fs/search" && request.method === "GET")
      return await searchDocuments(files, response, url, path)
    if (url.pathname === "/v1/fs/entries" && request.method === "GET")
      return await listDocumentEntries(files, response, url, path)
    if (url.pathname === "/v1/fs/document" && request.method === "GET")
      return await readDocument(files, response, url, path)
    if (url.pathname === "/v1/fs/document" && request.method === "PUT")
      return await writeDocument(files, request, response, path)
    if (url.pathname === "/v1/fs/document" && request.method === "POST")
      return await createDocument(files, request, response, path)
    throw new HttpFailure(405, "This file operation is not supported.", "method_not_allowed")
  } catch (error) {
    throw documentFailure(error)
  }
}

async function searchDocuments(
  files: FileService,
  response: ServerResponse,
  url: URL,
  path: string
): Promise<boolean> {
  const controller = new AbortController()
  const cancel = () => controller.abort()
  response.once("close", cancel)
  try {
    const result = await files.searchFiles(path, url.searchParams.get("query") ?? "", {
      signal: controller.signal
    })
    response.setHeader("Cache-Control", "private, no-store")
    writeJson(response, 200, result)
  } finally {
    response.off("close", cancel)
  }
  return true
}

async function listDocumentEntries(
  files: FileService,
  response: ServerResponse,
  url: URL,
  path: string
): Promise<boolean> {
  const showHidden = url.searchParams.get("showHidden") === "true"
  const entries = await files.documentEntries(path, showHidden)
  writeJson(response, 200, { path, entries })
  return true
}

async function readDocument(
  files: FileService,
  response: ServerResponse,
  url: URL,
  path: string
): Promise<boolean> {
  const value = await files.readDocument(path)
  response.setHeader("Cache-Control", "private, no-store")
  if (url.searchParams.get("version") === value.version)
    writeJson(response, 200, { unchanged: true })
  else writeJson(response, 200, value)
  return true
}

async function writeDocument(
  files: FileService,
  request: IncomingMessage,
  response: ServerResponse,
  path: string
): Promise<boolean> {
  const body = await readJson(request)
  assertSaveInput(body)
  writeJson(response, 200, await files.saveDocument(path, body.content, body.version))
  return true
}

async function createDocument(
  files: FileService,
  request: IncomingMessage,
  response: ServerResponse,
  path: string
): Promise<boolean> {
  const body = await readJson(request)
  assertCreateInput(body)
  writeJson(response, 201, await files.createDocument(path, body.content))
  return true
}

function documentFailure(error: unknown): unknown {
  if (error instanceof HttpFailure) return error
  const code = errorCode(error)
  if (code === "ENOENT")
    return new HttpFailure(404, "This file has been moved or deleted.", "not_found")
  if (code === "EACCES" || code === "EPERM")
    return new HttpFailure(
      403,
      "You don’t have permission to access this file.",
      "permission_denied"
    )
  if (code === "EBUSY")
    return new HttpFailure(423, "Another program is using this file.", "file_in_use")
  if (code === "EEXIST")
    return new HttpFailure(409, "A file already exists at this path.", "file_conflict")
  if (code === "ENOTDIR")
    return new HttpFailure(400, "This path is not a folder.", "not_a_directory")
  return fileFailure(error)
}
