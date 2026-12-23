import { createPrivateKey } from "node:crypto"

import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { SignJWT } from "jose"
import { z } from "zod"

import type { CloudEnv, FetchLike } from "./env.js"
import { requireMachine } from "./machine-auth.js"

const timeoutMs = 10_000
const request = z.strictObject({ accessToken: z.string().min(1) })
const id = z.number().int().positive()
const user = z.object({ id, type: z.literal("User") })
const grant = z.object({
  app: z.object({ client_id: z.string() }),
  user: user.extend({ login: z.string().regex(/^[a-zA-Z0-9_-]+$/) })
})
const personal = z.object({
  id,
  account: user,
  target_type: z.literal("User"),
  target_id: id,
  client_id: z.string().optional()
})

export const githubPersonalUninstall = new Hono<{ Bindings: CloudEnv }>()

githubPersonalUninstall.post(
  "/api/machine/oauth-clients/github-plugin/uninstall-personal",
  bodyLimit({ maxSize: 8192 }),
  requireMachine,
  async (c) => {
    const input = request.safeParse(await c.req.json<unknown>().catch(() => undefined))
    if (!input.success) return c.json({ error: "Invalid GitHub sign-out request" }, 400)

    const {
      GITHUB_PLUGIN_CLIENT_ID: clientId,
      GITHUB_PLUGIN_CLIENT_SECRET: secret,
      GITHUB_PLUGIN_PRIVATE_KEY: key
    } = c.env
    if (!clientId || !secret || !key)
      return c.json({ error: "Personal GitHub uninstall isn't configured" }, 503)

    try {
      const api = github(c.env.OAUTH_CLIENT_FETCH ?? fetch)
      const owner = await verifyGrant(api, clientId, secret, input.data.accessToken)
      const jwt = await sign(clientId, key)
      const outcome = await uninstall(api, clientId, owner, jwt)
      return c.json({ outcome })
    } catch {
      return c.json({ error: "Couldn't confirm personal GitHub uninstall" }, 502)
    }
  }
)

const github = (send: FetchLike) => {
  const signal = AbortSignal.timeout(timeoutMs)
  return (method: string, path: string, authorization: string, body?: string) =>
    send("https://api.github.com" + path, {
      method,
      signal,
      redirect: "error",
      headers: {
        authorization,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "Codevisor-GitHub"
      },
      ...(body === undefined ? {} : { body })
    })
}
type GitHub = ReturnType<typeof github>

const verifyGrant = async (api: GitHub, clientId: string, secret: string, accessToken: string) => {
  const response = await api(
    "POST",
    `/applications/${encodeURIComponent(clientId)}/token`,
    "Basic " + btoa(`${clientId}:${secret}`),
    JSON.stringify({ access_token: accessToken })
  )
  if (!response.ok) throw new Error("Invalid GitHub grant")
  const verified = grant.parse(await response.json())
  if (verified.app.client_id !== clientId) throw new Error("Wrong GitHub app")
  return verified.user
}

const sign = async (clientId: string, key: string) => {
  const now = Math.floor(Date.now() / 1000)
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(clientId)
    .setIssuedAt(now - 60)
    .setExpirationTime("5m")
    .sign(createPrivateKey(key))
}

const uninstall = async (
  api: GitHub,
  clientId: string,
  owner: z.infer<typeof grant>["user"],
  jwt: string
) => {
  const auth = "Bearer " + jwt
  const response = await api("GET", `/users/${owner.login}/installation`, auth)
  if (response.status === 404) return "absent"
  if (!response.ok) throw new Error("GitHub installation lookup failed")
  const found = personal.parse(await response.json())
  if (
    found.account.id !== owner.id ||
    found.target_id !== owner.id ||
    (found.client_id !== undefined && found.client_id !== clientId)
  )
    throw new Error("Unexpected GitHub installation")

  const removed = await api("DELETE", `/app/installations/${found.id}`, auth)
  if (removed.status === 404) return "absent"
  if (removed.status !== 204) throw new Error("GitHub uninstall failed")
  return "uninstalled"
}
