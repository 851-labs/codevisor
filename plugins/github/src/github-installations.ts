import { z } from "zod"

import { githubApi, type Fetch } from "./github-api.js"

const pageSize = 100
const lookupTimeoutMs = 5000
const avatarSize = 96

const avatarOf = (value: string) => {
  const url = URL.parse(value)
  if (url?.origin !== "https://avatars.githubusercontent.com" || url.username || url.password)
    return {}
  url.searchParams.set("s", String(avatarSize))
  return { avatarUrl: url.href }
}

const installation = z
  .object({
    id: z.number().int().positive(),
    account: z.object({
      login: z.string().min(1),
      type: z.enum(["User", "Organization"]),
      avatar_url: z.string().catch("")
    }),
    repository_selection: z.enum(["all", "selected"]),
    suspended_at: z.string().nullish()
  })
  .transform(({ id, account, repository_selection, suspended_at }) => ({
    id: String(id),
    login: account.login,
    ...avatarOf(account.avatar_url),
    kind: account.type === "User" ? "user" : "organization",
    repositorySelection: repository_selection,
    suspended: suspended_at != null
  }))

const installationPage = z.object({
  total_count: z.number().int().nonnegative(),
  installations: z.array(installation)
})

type Installation = z.infer<typeof installation>

const personalFirst = (a: Installation, b: Installation) => {
  if (a.kind === b.kind) return a.login.localeCompare(b.login)
  return a.kind === "user" ? -1 : 1
}

export const githubInstallations = async (fetcher: Fetch, token: string) => {
  const api = githubApi(fetcher, token, AbortSignal.timeout(lookupTimeoutMs))
  const installations = new Map<string, Installation>()
  for (let page = 1; ; page++) {
    const result = installationPage.parse(
      await api.request(`/user/installations?per_page=${pageSize}&page=${page}`)
    )
    for (const item of result.installations) installations.set(item.id, item)
    if (result.installations.length === 0 || page * pageSize >= result.total_count) break
  }
  return [...installations.values()].toSorted(personalFirst)
}
