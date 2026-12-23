import { accountMeta } from "@codevisor/plugin-kit"
import { anyResult, connectClient } from "@codevisor/plugin-kit/test-support"
import { expect, it } from "vitest"

import type { Fetch } from "./github-api.js"
import { createGitHubServer } from "./github-server.js"

const check = async (fetch: Fetch) => {
  const { client } = await connectClient(createGitHubServer({ fetch }))
  const _meta = { [accountMeta]: { id: "work", identity: "octocat", accessToken: "work-token" } }
  try {
    return await client.request({ method: "codevisor/account/check", params: { _meta } }, anyResult)
  } finally {
    await client.close()
  }
}

const organization = (id: number) => ({
  id,
  account: {
    type: "Organization",
    login: `org-${id}`,
    avatar_url: `https://avatars.githubusercontent.com/u/${id}?v=4`
  },
  repository_selection: "selected",
  suspended_at: null
})

it("shows the personal installation first and includes organizations across pages for the saved login", async () => {
  const reply = await check(async (url, init) => {
    const request = new URL(url)
    if (request.pathname !== "/user/installations") return new Response(null, { status: 404 })
    const page = request.searchParams.get("page")
    if (new Headers(init.headers).get("authorization") !== "Bearer work-token")
      return new Response(null, { status: 401 })
    if (page === "1")
      return Response.json({
        total_count: 102,
        installations: Array.from({ length: 100 }, (_, i) => organization(i + 1))
      })
    const installations = [
      { id: 101, account: { type: "User", login: "octocat" }, repository_selection: "all" },
      { ...organization(102), suspended_at: "2026-01-01T00:00:00Z" }
    ]
    return Response.json({ total_count: 102, installations })
  })
  expect(reply.githubInstallations).toHaveLength(102)
  expect(reply.githubInstallations).toEqual(
    expect.arrayContaining([
      {
        id: "1",
        login: "org-1",
        avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4&s=96",
        kind: "organization",
        repositorySelection: "selected",
        suspended: false
      },
      {
        id: "102",
        login: "org-102",
        avatarUrl: "https://avatars.githubusercontent.com/u/102?v=4&s=96",
        kind: "organization",
        repositorySelection: "selected",
        suspended: true
      }
    ])
  )
  expect(reply.githubInstallations).toHaveProperty("[0]", {
    id: "101",
    login: "octocat",
    kind: "user",
    repositorySelection: "all",
    suspended: false
  })
})

it("distinguishes an empty installation list from a failed lookup", async () => {
  expect(
    await check(async () => Response.json({ total_count: 0, installations: [] }))
  ).toMatchObject({ githubInstallations: [] })
  await expect(check(async () => new Response(null, { status: 403 }))).rejects.toThrow(/403/)
})

it("keeps installations with missing or untrusted pictures and only requests GitHub avatars", async () => {
  const accounts = [
    { type: "User", login: "octocat", avatar_url: "https://avatars.githubusercontent.com/u/81" },
    {
      type: "Organization",
      login: "acme",
      avatar_url: "https://avatars.githubusercontent.com.example.org/u/82"
    },
    { type: "Organization", login: "other", avatar_url: null }
  ]
  const installations = accounts.map((account, i) => ({ ...organization(i + 1), account }))
  const result = await check(async () =>
    Response.json({ total_count: installations.length, installations })
  )
  expect(result.githubInstallations).toMatchObject([
    { login: "octocat", avatarUrl: "https://avatars.githubusercontent.com/u/81?s=96" },
    { login: "acme" },
    { login: "other" }
  ])
  expect(result.githubInstallations).not.toHaveProperty("[1].avatarUrl")
  expect(result.githubInstallations).not.toHaveProperty("[2].avatarUrl")
})
