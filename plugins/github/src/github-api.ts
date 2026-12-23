import { z } from "zod"

export const installationUrl = "https://github.com/apps/codevisor-agent/installations/new"
export type Fetch = (url: string, init: RequestInit) => Promise<Response>
export type Row = Record<string, unknown>
export const row = (value: unknown): Row =>
  z.record(z.string(), z.unknown()).safeParse(value).data ?? {}
export const rows = (value: unknown): Row[] => (Array.isArray(value) ? value.map(row) : [])
export const repository = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+$/, "Expected owner/repository")
  .refine((v) => v.split("/").every((s) => s !== "." && s !== ".."))
export const repoPath = (value: unknown) => "/repos/" + repository.parse(value)
export interface GitHubApi {
  request(path: string, method?: string, body?: unknown): Promise<unknown>
  graphql(query: string, variables: Row): Promise<Row>
}
const maxLogBytes = 64000
const maxDownload = 2 * 1024 * 1024
const timeoutMs = 25000
const redirects = new Set([301, 302, 303, 307, 308])
export const githubApi = (fetcher: Fetch, token: string, signal?: AbortSignal): GitHubApi => {
  const request = async (path: string, method = "GET", body?: unknown) => {
    const response = await fetcher("https://api.github.com" + path, {
      method,
      redirect: "manual",
      signal: signal ?? AbortSignal.timeout(timeoutMs),
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "user-agent": "Codevisor-GitHub",
        "content-type": "application/json"
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    if (redirects.has(response.status) && method === "GET" && path.includes("/actions/"))
      return download(fetcher, response)
    if (!response.ok) throw await apiFailure(response)
    if (response.status === 204) return { success: true }
    const text = await response.text()
    if (!text) return { success: true }
    try {
      return JSON.parse(text, redact) as unknown
    } catch {
      return { text: text.slice(0, maxLogBytes) }
    }
  }
  return {
    request,
    graphql: async (query, variables) => {
      const reply = row(await request("/graphql", "POST", { query, variables }))
      const errors = rows(reply.errors)
      if (errors.length) throw new Error(errors.map((error) => String(error.message)).join(", "))
      return row(reply.data)
    }
  }
}

const redact = (key: string, value: unknown) =>
  /^(secret|token|access_token|client_secret|private_key)$/i.test(key) ? "[redacted]" : value

const apiFailure = async (response: Response) => {
  const payload: unknown = await response.json().catch(() => ({}))
  const needed = response.headers.get("x-accepted-github-permissions")
  const parts = [
    "GitHub " + response.status,
    z.string().safeParse(row(payload).message).data ?? response.statusText
  ]
  if (needed) parts.push("Required access: " + needed)
  if (response.status === 401) parts.push("Reconnect your GitHub account in Codevisor.")
  if (response.status === 404 || response.status === 403)
    parts.push("Check repository access at " + installationUrl)
  const retry = response.headers.get("retry-after")
  if (retry) parts.push("Retry after " + retry + " seconds")
  return new Error(parts.join(". "))
}

const download = async (fetcher: Fetch, response: Response) => {
  const url = new URL(response.headers.get("location") ?? "")
  if (url.protocol !== "https:" || url.username || url.password)
    throw new Error("Invalid GitHub download")
  if (
    !/\.(githubusercontent\.com|blob\.core\.windows\.net|actions\.github\.com|github\.com)$/.test(
      url.hostname
    )
  )
    throw new Error("Unknown GitHub download host")
  const result = await fetcher(url.href, {
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs)
  })
  if (!result.ok || !result.body) throw new Error("GitHub download failed")
  const reader = result.body.getReader()
  let buffer = Buffer.alloc(0)
  let total = 0
  const binary = !result.headers.get("content-type")?.startsWith("text/")
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (binary && total > maxDownload)
        throw new Error("Artifact exceeds 2 MiB. Use GitHub to download it.")
      buffer = Buffer.concat([buffer, value])
      if (!binary) buffer = buffer.subarray(-maxLogBytes)
    }
  } finally {
    await reader.cancel()
  }
  if (binary) return { base64: buffer.toString("base64"), bytes: total }
  return { text: buffer.toString("utf8"), truncated: total > buffer.length }
}
