import { decode, PluginAccountOAuthStart, PluginAccountsResponse } from "@codevisor/api"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, test } from "vitest"

import { shaped } from "./reading.js"
import {
  fieldAccounts,
  joinCloud,
  joinsCloud,
  openProvider,
  startPluginMachine,
  type PluginMachine
} from "./stand-in-plugins.js"

const client = { clientId: "client-1", clientSecret: "client-secret" }

const listed = async ({ get, accounts }: PluginMachine) =>
  decode(PluginAccountsResponse)(await get(accounts)).accounts

const started = async (machine: PluginMachine, body: object, query = "") =>
  decode(PluginAccountOAuthStart)(
    (await machine.post(`${machine.accounts}/oauth/start${query}`, body)).body
  )

const usedBy = async (machine: PluginMachine, args = "{}") => {
  const { id: chat } = await machine.newChat("Accounts")
  const { result } = await machine.toolsOf(chat)
  const call = `async () => machines.current.tools["${machine.plugin.id}.whoami"](${args})`
  return shaped<{ account: object }>((await result(call)).result)
}

test("saves accounts, hands them to tools, changes them and removes them", async () => {
  const machine = await startPluginMachine({ accounts: fieldAccounts })

  const first = await machine.post(machine.accounts, {
    values: { name: "dana", token: "secret-1" }
  })
  expect(first.body).toEqual({
    id: expect.any(String),
    plugin: "test.example/mailbox",
    label: "Mail",
    identity: "dana@mailbox.example",
    method: "fields",
    values: { name: "dana" },
    secretsSet: ["token"],
    status: "ok",
    createdAt: expect.any(String)
  })
  const { id } = shaped<{ id: string }>(first.body)
  expect(await usedBy(machine)).toEqual({
    account: {
      id,
      label: "Mail",
      identity: "dana@mailbox.example",
      fields: { name: "dana", token: "secret-1" }
    }
  })

  const changed = await machine.put(`${machine.accounts}/${id}`, {
    label: " Work ",
    values: { name: "sam", token: " " }
  })
  await machine.post(machine.accounts, {
    label: "Home",
    values: { name: "kim", token: "secret-2" }
  })
  expect(changed.body).toMatchObject({ id, label: "Work", identity: "sam@mailbox.example" })
  expect((await listed(machine)).map(({ label }) => label)).toEqual(["Work", "Home"])
  expect(await usedBy(machine, '{ account: "Home" }')).toMatchObject({
    account: { fields: { name: "kim", token: "secret-2" } }
  })

  const removed = await machine.remove(`${machine.accounts}/${id}`)
  const again = await machine.remove(`${machine.accounts}/${id}`)
  expect(removed.body).toEqual({ removed: true })
  expect([again.status, again.body]).toEqual([404, { error: `Account not found: ${id}` }])
  expect((await listed(machine)).map(({ label }) => label)).toEqual(["Home"])
})

test("explains accounts it can't save", async () => {
  const machine = await startPluginMachine({ accounts: fieldAccounts })
  const save = async (values: object, id?: string) => {
    const { status, body } = await machine.post(machine.accounts, {
      values,
      ...(id === undefined ? {} : { id })
    })
    return [status, body]
  }

  expect(await save({ name: "dana" })).toEqual([400, { error: "Token is required" }])
  expect(await save({ name: "dana", token: "wrong" })).toEqual([
    400,
    { error: "That token isn't valid", code: "accountFieldInvalid", details: { key: "token" } }
  ])
  expect(await save({ name: "dana", token: "odd" })).toEqual([
    502,
    { error: "Mailbox couldn't check this account: The mailbox is closed" }
  ])
  expect(await save({ name: "dana", token: "fine" }, "mine")).toEqual([
    400,
    { error: "Account ids for guided setup must be UUIDs" }
  ])
  expect(await listed(machine)).toEqual([])
})

test("signs in through the browser on this machine and returns to the app", async () => {
  const provider = await openProvider()
  const machine = await startPluginMachine({ accounts: provider.accounts })

  const begun = await started(
    machine,
    { values: client, label: "Work mail" },
    "?app=codevisor-dev-0123456789"
  )
  const asked = Object.fromEntries(new URL(begun.authorizationUrl).searchParams)
  expect(asked).toMatchObject({
    client_id: "client-1",
    redirect_uri: expect.stringMatching(
      /^http:\/\/127\.0\.0\.1:\d+\/v1\/plugins\/oauth\/callback$/
    ),
    code_challenge_method: "S256",
    scope: "mail.read openid",
    access_type: "offline",
    prompt: "consent",
    state: expect.stringMatching(new RegExp(`^${begun.flowId}\\.local\\.`))
  })
  const page = await fetch(
    `${machine.server.url}/v1/plugins/oauth/callback?${provider.approve(begun.authorizationUrl)}`
  )
  expect(await page.text()).toContain(
    '<a href="codevisor-dev-0123456789://signed-in">Open Codevisor</a>'
  )

  const [account] = await listed(machine)
  expect(account).toMatchObject({
    label: "Work mail",
    identity: "dana@example.com",
    method: "oauth2",
    scopes: ["mail.read", "openid"],
    secretsSet: ["clientSecret"]
  })
  expect(JSON.stringify(account)).not.toMatch(/access-|refresh-|client-secret|box:/)
  expect(await usedBy(machine)).toEqual({
    account: {
      id: account!.id,
      label: "Work mail",
      identity: "dana@example.com",
      accessToken: "access-1",
      fields: client
    }
  })

  const again = await started(machine, { accountId: account!.id, values: { clientId: "client-1" } })
  const callbackUrl = `codevisor://plugin-oauth?${provider.approve(again.authorizationUrl)}`
  expect((await machine.post("/v1/plugins/oauth/complete", { callbackUrl })).body).toEqual({
    completed: true
  })
  expect((await machine.post("/v1/plugins/oauth/complete", { callbackUrl })).body).toEqual({
    error: "This sign-in link expired. Start again."
  })
  expect((await listed(machine)).map(({ id, label }) => [id, label])).toEqual([
    [account!.id, "Work mail"]
  ])
})

test("says why a sign-in can't start or finish", async () => {
  const provider = await openProvider()
  const machine = await startPluginMachine({ accounts: provider.accounts })
  const begun = await started(machine, { values: client })
  const state = new URL(begun.authorizationUrl).searchParams.get("state")!

  const remote = await machine.post(`${machine.accounts}/oauth/start?crossDevice=1`, {
    values: client
  })
  const cancelled = await jsonRequest(
    machine.server,
    `/v1/plugins/oauth/callback?state=${encodeURIComponent(state)}&error=access_denied`
  )
  const garbled = await machine.post("/v1/plugins/oauth/complete", { callbackUrl: "not a url" })

  expect([remote.status, remote.body]).toEqual([
    409,
    expect.objectContaining({ code: "signInNeedsMachine" })
  ])
  expect([cancelled.status, cancelled.body]).toEqual([
    400,
    { error: "Sign-in was cancelled (access_denied)" }
  ])
  expect([garbled.status, garbled.body]).toEqual([
    400,
    { error: "That isn't a sign-in callback URL" }
  ])
})

test("signs in through Codevisor Cloud with Codevisor's own client", async () => {
  joinsCloud()
  const provider = await openProvider()
  const accounts = {
    ...provider.accounts,
    fields: [],
    oauth: {
      ...provider.accounts.oauth!,
      client: "managed" as const,
      redirectUrl: "https://codevisor.dev/oauth/plugins/callback"
    }
  }
  const machine = await startPluginMachine({ accounts })
  const refused = await machine.post(`${machine.accounts}/oauth/start`, {})
  const { cloud } = await joinCloud(machine, [
    ({ path }) =>
      path === "/api/machine/oauth-clients/mailbox" ? { value: { clientId: "ours" } } : undefined,
    ({ path }) =>
      path === "/api/machine/oauth-flows"
        ? { value: { redirectUri: "https://codevisor.dev/oauth/plugins/callback" } }
        : undefined,
    ({ path }) =>
      path === "/api/machine/oauth-clients/mailbox/token"
        ? { value: { access_token: "access-cloud", token_type: "bearer" } }
        : undefined
  ])

  const begun = await started(machine, {}, "?app=codevisor")
  const callbackUrl = `codevisor://plugin-oauth?${provider.approve(begun.authorizationUrl)}`
  await machine.post("/v1/plugins/oauth/complete", { callbackUrl })

  expect([refused.status, refused.body]).toEqual([
    409,
    { error: "Sign in to Codevisor to connect this plugin" }
  ])
  expect(begun.callbackScheme).toBeUndefined()
  const registered = cloud.asked.find(({ path }) => path === "/api/machine/oauth-flows")
  expect(registered?.body).toEqual({
    flowId: expect.any(String),
    app: "codevisor",
    opensApp: true,
    redirectUris: ["https://codevisor.dev/oauth/plugins/callback"]
  })
  const exchanged = cloud.asked.find(({ path }) => path.endsWith("/token"))
  expect(exchanged?.body).toMatchObject({
    tokenUrl: `${provider.url}/token`,
    form: expect.stringContaining("client_id=ours")
  })
  expect(await listed(machine)).toMatchObject([{ identity: "dana@example.com", method: "oauth2" }])
})
