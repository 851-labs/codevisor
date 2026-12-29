import type { PluginEventType } from "@codevisor/api"
import { refreshOAuthGrant } from "@codevisor/mcp/oauth-grant"
import {
  githubApi,
  repoPath,
  eventTypes,
  schema,
  summary
} from "@codevisor/plugin-github/release-events"
import { z } from "zod"

import { SandboxFailure } from "../../sandboxes/errors.js"
import { requireAccountGrant } from "../../sandboxes/runner-plugins-auth.js"
import type { RunnerPlugin, RunnerPluginAccount } from "../../sandboxes/runner-plugins-catalog.js"
import { issueSandboxToken } from "../../sandboxes/token-routes.js"
import type { SignInBundle } from "../../sandboxes/tokens.js"
import type { Watch } from "./event-state.js"
import type { EventBatch, PluginScope } from "./plugin-sources.js"

const catalogId = "dev.codevisor/github"
const eventName = "release.published"
const descriptor = eventTypes.find(({ name }) => name === eventName)!
const releaseInput = schema(eventName).strict()
const interval = 60_000
const pageSize = 50

export const bundledGithub = (plugin: RunnerPlugin) =>
  plugin.transport === "stdio" &&
  plugin.catalogId === catalogId &&
  plugin.accountSpec?.oauth?.provider === "github-plugin" &&
  plugin.accounts.length > 0

export const releaseTopic = (plugin: RunnerPlugin): PluginEventType => ({
  ...descriptor,
  plugin: plugin.id,
  pluginName: plugin.name,
  delivery: ["poll"]
})

export const resolveRelease = async (
  scope: PluginScope,
  plugin: RunnerPlugin,
  account: RunnerPluginAccount | undefined,
  event: string,
  args: Record<string, unknown>,
  prepare: boolean
) => {
  if (event !== eventName || !account) throw new SandboxFailure(404, "No such GitHub event")
  const type = releaseTopic(plugin)
  if (!prepare) return { type, accountId: account.id, args: {} }
  const parsed = releaseInput.safeParse(args)
  if (!parsed.success) throw new SandboxFailure(400, "Expected a GitHub owner/repository")
  const { repo } = parsed.data
  const since = scope.services.runtime.clock.now()
  const baseline = await releases(scope, plugin, account, repo, 1)
  const existing = baseline.filter((item) => published(item) >= since - 1000).map(({ id }) => id)
  return { type, accountId: account.id, args: { repo, since, existing } }
}

const release = z.object({
  id: z.number().int().positive(),
  draft: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  tag_name: z.string(),
  name: z.string().nullable(),
  html_url: z.string(),
  author: z.object({ login: z.string() }).optional()
})

type Release = z.infer<typeof release>

const published = (item: Release) =>
  item.draft || !item.published_at ? 0 : Date.parse(item.published_at)

const prepared = z.object({ repo: z.string(), since: z.number(), existing: z.array(z.number()) })
const progress = z.object({
  page: z.int().positive(),
  cutoff: z.number(),
  latest: z.number()
})

export const pollReleases = async (
  scope: PluginScope,
  plugin: RunnerPlugin,
  account: RunnerPluginAccount,
  watch: Watch
): Promise<EventBatch> => {
  if (watch.subscription.event !== eventName) throw new SandboxFailure(400, "Invalid event")
  const { repo, since, existing } = prepared.parse(watch.subscription.arguments)
  const start = Math.floor(since / 1000) * 1000
  const { page, cutoff, latest } = watch.cursor
    ? progress.parse(JSON.parse(watch.cursor))
    : { page: 1, cutoff: start, latest: start }
  const items = await releases(scope, plugin, account, repo, page)
  const through = Math.max(latest, ...items.map(published))
  const more =
    items.length === pageSize && items.every((item) => item.draft || published(item) >= cutoff)
  const events = items
    .filter((item) => published(item) >= cutoff && !existing.includes(item.id))
    .toSorted((a, b) => published(a) - published(b))
    .map((item) => ({
      name: eventName,
      eventId: "release:" + item.id,
      timestamp: item.published_at!,
      data: {
        ...summary(item),
        repo,
        kind: "release",
        action: "published",
        releaseId: item.id,
        author: item.author?.login,
        ref: item.tag_name
      }
    }))
  const now = scope.services.runtime.clock.now()
  const cursor = JSON.stringify({
    page: more ? page + 1 : 1,
    cutoff: more ? cutoff : Math.max(start, through - interval),
    latest: through
  })
  return { events, cursor, nextAt: more ? now : now + interval }
}

const releases = async (
  scope: PluginScope,
  plugin: RunnerPlugin,
  account: RunnerPluginAccount,
  repo: string,
  page: number
) => {
  const { env, services, userId, signal } = scope
  const spec = plugin.accountSpec
  const { runtime } = services
  if (!spec || !runtime.signIns) throw unavailable()
  const { pluginNetwork } = await import("../../sandboxes/runner-plugins-fetch.js")
  const network = pluginNetwork(signal)
  try {
    const refresh = (grant: SignInBundle) => refreshGithub(scope, grant, network.request)
    const scoped = {
      ...services,
      runtime: { ...runtime, signIns: { ...runtime.signIns, refresh } }
    }
    const token = await issueSandboxToken(
      env,
      scoped,
      userId,
      account.credential,
      undefined,
      (grant) => requireAccountGrant(grant, account, spec)
    )
    const api = githubApi(network.request, token.accessToken, signal)
    const path = repoPath(repo) + "/releases?per_page=" + pageSize + "&page=" + page
    const items = z
      .array(release)
      .max(pageSize)
      .parse(await api.request(path))
    if (JSON.stringify(items).includes(token.accessToken)) throw unavailable()
    return items
  } catch {
    throw unavailable()
  } finally {
    await network.close()
  }
}

const unavailable = () => new SandboxFailure(502, "Check the GitHub account and repository access")

const refreshGithub = async (
  { env, services }: PluginScope,
  grant: SignInBundle,
  request: typeof fetch
): Promise<SignInBundle> => {
  const { GITHUB_PLUGIN_CLIENT_ID: clientId, GITHUB_PLUGIN_CLIENT_SECRET: secret } = env
  const client = z.object({ client_id: z.string() }).parse(grant.credential?.client)
  if (!secret || !clientId || client.client_id !== clientId) throw unavailable()
  const refreshed = await refreshOAuthGrant(
    { ...grant, harnessId: "mcp", ownership: "managed" },
    {
      now: services.runtime.clock.now,
      fetch: async (input, init) => {
        const req = new Request(input, init)
        if (req.url !== "https://github.com/login/oauth/access_token" || req.method !== "POST")
          throw unavailable()
        const form = new URLSearchParams(await req.text())
        if (form.get("grant_type") !== "refresh_token") throw unavailable()
        form.set("client_id", clientId)
        form.set("client_secret", secret)
        return request(req.url, {
          method: "POST",
          body: form,
          headers: { accept: "application/json" }
        })
      }
    }
  )
  return { ...refreshed, harnessId: "plugin" }
}
