import { expect, it } from "vitest"

import { githubApi } from "./github-api.js"

const logs = "/repos/demo/widgets/actions/jobs/7/logs"
const target = "https://jobs.blob.core.windows.net/signed"
it("follows Actions download links without sending GitHub credentials and keeps the end of long logs", async () => {
  const api = githubApi(async (url, init) => {
    if (url === target) {
      expect(new Headers(init.headers).has("authorization")).toBe(false)
      expect(init.redirect).toBe("error")
      return new Response("x".repeat(64000) + "failed")
    }
    return Response.redirect(target)
  }, "token")
  expect(await api.request(logs)).toEqual({ text: "x".repeat(63994) + "failed", truncated: true })
})
it.each([
  "http://objects.githubusercontent.com/file",
  "https://x.github.com.example.org/file",
  "https://user@x.github.com/file"
])("refuses untrusted Actions redirect to %s", async (url) => {
  const api = githubApi(async () => Response.redirect(url), "token")
  await expect(api.request(logs)).rejects.toThrow(/GitHub download/)
})
const artifact = (bytes: Uint8Array<ArrayBuffer>) =>
  githubApi(
    async (url) => (url === target ? new Response(bytes) : Response.redirect(target)),
    "token"
  ).request("/repos/demo/widgets/actions/artifacts/1/zip")
it("returns small artifacts as base64 and stops oversized downloads", async () => {
  expect(await artifact(new Uint8Array([0, 1, 2]))).toEqual({ bytes: 3, base64: "AAEC" })
  await expect(artifact(new Uint8Array(2097153))).rejects.toThrow(/2 MiB/)
})
it("surfaces the required app permission and retry delay without leaking private error fields", async () => {
  const api = githubApi(
    async () =>
      Response.json(
        { message: "Forbidden", details: "sensitive" },
        {
          status: 403,
          headers: { "x-accepted-github-permissions": "contents=read", "retry-after": "30" }
        }
      ),
    "token"
  )
  await expect(api.request("/user")).rejects.toThrow(
    /^GitHub 403\. Forbidden\. Required access: contents=read.*codevisor-agent.*Retry after 30 seconds$/
  )
})
it("distinguishes revoked access from a missing installation", async () => {
  const api = githubApi(
    async () => new Response("Expired", { status: 401, statusText: "Unauthorized" }),
    "token"
  )
  await expect(api.request("/user")).rejects.toThrow(/401.*Reconnect/)
})
it("rejects partial GraphQL results when GitHub reports a field error", async () => {
  const api = githubApi(
    async () =>
      Response.json({ data: { repository: null }, errors: [{ message: "Missing access" }] }),
    "token"
  )
  await expect(api.graphql("query {viewer{login}}", {})).rejects.toThrow("Missing access")
})
