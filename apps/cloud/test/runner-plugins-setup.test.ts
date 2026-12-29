import { SANDBOX_STATEMENT_VERSION } from "@codevisor/api"
import { SELF } from "cloudflare:test"
import { expect, it, onTestFinished } from "vitest"
import { z } from "zod"

import { assignedIntegrations } from "../src/sandboxes/environment-integrations.js"
import { machineEnvironment } from "../src/sandboxes/environment.js"
import { pluginAccounts } from "../src/sandboxes/runner-plugins-catalog.js"
import { sandboxServices } from "../src/sandboxes/services.js"
import { issueSandboxToken } from "../src/sandboxes/token-routes.js"
import { authed, BASE, connectMachine, disconnect, expectDefined } from "./cloud-test-support.js"
import { testEnv } from "./database-test-support.js"
import { testSandboxRuntime } from "./harness/sandbox-runtime.js"
import { signUpUser } from "./inbox-test-support.js"
import { readJson, SessionUserBody } from "./json-test-support.js"

const client = async () => {
  const token = await signUpUser()
  const request = (method: string, path: string, body?: unknown, headers = authed(token)) =>
    SELF.fetch(BASE + path, {
      method,
      headers: { ...headers, "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) })
    })
  const consent = async () => {
    const response = await request("PUT", "/api/sandbox-consent", {
      statementVersion: SANDBOX_STATEMENT_VERSION
    })
    expect(response.status).toBe(200)
  }
  const session = await readJson(await request("GET", "/api/auth/get-session"), SessionUserBody)
  const userId = expectDefined(session).user.id
  const env = { ...testEnv(), sandboxRuntime: testSandboxRuntime }
  const services = sandboxServices(env)
  const environment = machineEnvironment(services.store, userId)
  const stored = async () => {
    const entries = await environment.entries("plugin-accounts")
    const account = expectDefined(pluginAccounts(entries)[0])
    const { namespaces, grants } = await assignedIntegrations(environment, userId, "runner")
    const grant = expectDefined(grants.get(account.credential.id))
    const issue = () =>
      issueSandboxToken(env, services, userId, grant.reference, undefined, grant.validate)
    expect(JSON.stringify(namespaces)).not.toContain(account.credential.key)
    return { account, entries, issue, grant }
  }
  return { request, token, consent, stored }
}

const linear = "/api/sandbox-environment/plugins/Linear"
const accounts = linear + "/accounts"
const catalogId = "dev.codevisor/linear"
const input = { catalogId, accessToken: "private-linear-token", label: " Work " }

it("binds a token to the installed account, rotates it and revokes it even when disabled", async () => {
  const { request, consent, stored } = await client()
  await consent()
  expect((await request("PUT", linear, { catalogId })).status).toBe(200)
  const created = await readJson(
    await request("POST", accounts, input),
    z.strictObject({
      id: z.string(),
      plugin: z.literal(catalogId),
      label: z.literal("Work"),
      method: z.literal("oauth2"),
      status: z.literal("ok"),
      createdAt: z.string()
    })
  )
  expect(await (await request("GET", accounts)).json()).toEqual({ accounts: [created] })
  const first = await stored()
  expect(JSON.stringify(first.entries)).not.toContain(input.accessToken)
  const bundle = await first.issue()
  expect(first.grant.deliver(bundle).accessToken).toBe(input.accessToken)
  expect(() => first.grant.validate({ ...bundle, providerId: "dev.codevisor/github" })).toThrow()
  expect(() => first.grant.validate({ ...bundle, subject: "other-account" })).toThrow()
  expect((await request("POST", accounts, { ...input, label: "work" })).status).toBe(409)

  const member = accounts + "/" + created.id
  const replacement = { catalogId, accessToken: "replacement-linear-token" }
  expect(await (await request("PUT", member, replacement)).json()).toEqual(created)
  await expect(first.issue()).rejects.toMatchObject({ status: 409 })
  const second = await stored()
  expect((await second.issue()).accessToken).toBe(replacement.accessToken)
  expect((await request("PUT", linear, { catalogId, enabled: false })).status).toBe(200)
  expect((await request("POST", accounts, input)).status).toBe(409)
  expect((await request("DELETE", member)).status).toBe(204)
  await expect(second.issue()).rejects.toMatchObject({ status: 409 })
  expect(await (await request("GET", accounts)).json()).toEqual({ accounts: [] })
})

it("requires a consenting person and rejects mismatched destinations without echoing tokens", async () => {
  const { request, token, consent } = await client()
  expect((await request("POST", accounts, input)).status).toBe(409)
  await consent()
  expect((await request("POST", accounts, input)).status).toBe(404)
  expect((await request("PUT", linear, { url: "https://other.example/mcp" })).status).toBe(200)
  expect((await request("POST", accounts, input)).status).toBe(404)
  expect((await request("PUT", linear, { catalogId })).status).toBe(200)
  const machine = await connectMachine(token, "Mac")
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  const response = await request("POST", accounts, input, { "x-api-key": machine.apiKey })
  expect(response.status).toBe(403)
  for (const extra of [
    { catalogId: "dev.codevisor/github" },
    { url: "https://other.example/mcp" },
    { label: input.accessToken },
    { expiresAt: 1 },
    { refreshToken: "unsupported" }
  ]) {
    const rejected = await request("POST", accounts, { ...input, ...extra })
    expect(rejected.status).toBe(400)
    expect(await rejected.text()).not.toContain(input.accessToken)
  }
  expect(await (await request("GET", accounts)).json()).toEqual({ accounts: [] })
})

it("keeps Gmail app passwords out of account summaries and sync values", async () => {
  const { request, consent, stored } = await client()
  await consent()
  const plugin = "/api/sandbox-environment/plugins/Gmail"
  const path = plugin + "/accounts"
  const gmail = { catalogId: "dev.codevisor/gmail-imap" }
  const values = { email: "Dev@example.org", appPassword: "private-app-password" }
  expect((await request("PUT", plugin, gmail)).status).toBe(200)
  for (const body of [
    { values: { ...values, host: "other.example" } },
    { values: { email: values.email } },
    { accessToken: input.accessToken }
  ]) {
    const rejected = await request("POST", path, { ...gmail, ...body })
    expect(rejected.status).toBe(400)
    expect(await rejected.text()).not.toContain(values.appPassword)
  }
  const result = await (await request("POST", path, { ...gmail, values })).json()
  expect(result).toMatchObject({
    label: "dev@example.org",
    identity: "dev@example.org",
    method: "fields"
  })
  expect(JSON.stringify(result)).not.toMatch(/appPassword|private-app-password|credential/)
  const { entries, account, issue, grant } = await stored()
  expect(JSON.stringify(entries)).not.toContain(values.appPassword)
  expect(account.values).toEqual({ email: "dev@example.org" })
  expect(account.secretsSet).toEqual(["appPassword"])
  expect(grant.deliver(await issue())).toMatchObject({
    authMethod: "apiKey",
    credential: { secrets: { appPassword: values.appPassword } }
  })
})
