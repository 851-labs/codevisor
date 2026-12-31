import { createHmac } from "node:crypto"

import { decode, PluginEventSubscription, PluginEventSubscriptionsResponse } from "@codevisor/api"
import { jsonRequest } from "@codevisor/server/src/test-support.js"
import { expect, test, vi } from "vitest"

import { shaped } from "./reading.js"
import {
  fieldAccounts,
  inboxKeeper,
  joinCloud,
  joinsCloud,
  startPluginMachine,
  type PluginMachine
} from "./stand-in-plugins.js"
import { PATIENCE } from "./tool-machine.js"

const SUBSCRIPTIONS = "/v1/plugins/events/subscriptions"

interface Call {
  readonly method: string
  readonly params: Record<string, unknown>
}

const openMailbox = async (machine: PluginMachine) => {
  const { id: chat } = await machine.newChat("Postman")
  const tools = await machine.toolsOf(chat)
  const call = async (name: string, args: object = {}) =>
    (
      await tools.result(
        `async () => machines.current.tools["${machine.plugin.id}.${name}"](${JSON.stringify(args)})`
      )
    ).result
  const deliver = (name: string, subject: string, more: object = {}) =>
    call("deliver", { name, subject, ...more })
  const calls = async (method: string) =>
    shaped<{ calls: ReadonlyArray<Call> }>(await call("diary")).calls.filter(
      (one) => one.method === method
    )
  const waitForCall = (method: string, count = 1) =>
    vi.waitFor(async () => {
      const found = await calls(method)
      expect(found.length).toBeGreaterThanOrEqual(count)
      return found.at(-1)!.params
    }, PATIENCE)
  return { deliver, calls, waitForCall }
}

const subscribe = async (
  machine: PluginMachine,
  sessionId: string,
  event: string,
  more: object = {}
) => {
  const { status, body } = await machine.post(SUBSCRIPTIONS, {
    sessionId,
    plugin: "Mailbox",
    event,
    ...more
  })
  expect([status, body]).toEqual([200, expect.any(Object)])
  return decode(PluginEventSubscription)(body)
}

const listed = async ({ get }: PluginMachine, chat: string) =>
  decode(PluginEventSubscriptionsResponse)(await get(`${SUBSCRIPTIONS}?sessionId=${chat}`))
    .subscriptions

const told = ({ agents }: PluginMachine, type = "plugin.event"): ReadonlyArray<string> =>
  agents.prompts
    .flatMap(([, input]) =>
      typeof input === "string" ? input.split(/\n\n(?=<codevisor-event )/) : []
    )
    .filter((text) => new RegExp(`^<codevisor-event [^>]*type="${type}"`).test(text))

const waitForTold = (machine: PluginMachine, count: number, type?: string) =>
  vi.waitFor(() => expect(told(machine, type)).toHaveLength(count), PATIENCE)

const hookedMail = (subject: string): string =>
  JSON.stringify({
    eventId: `hook-${subject}`,
    name: "mail.hooked",
    data: { subject },
    cursor: `after-${subject}`
  })

test("wakes a chat for matching polled events, and lists, previews, reads and removes subscriptions", async () => {
  const machine = await startPluginMachine({})
  const mailbox = await openMailbox(machine)
  const { id: chat } = await machine.newChat("Watcher")

  const { types } = shaped<{
    types: Array<object>
  }>(await machine.get("/v1/plugins/events/types?query=polled"))
  const subscription = await subscribe(machine, chat, "mail.polled", {
    filter: 'subject.contains("invoice")',
    note: "New invoices"
  })
  await mailbox.waitForCall("events/poll")
  await mailbox.deliver("mail.polled", "lunch")
  await mailbox.deliver("mail.polled", "an invoice", { size: 7 })
  await waitForTold(machine, 1)

  expect(types).toEqual([
    expect.objectContaining({
      plugin: machine.plugin.id,
      pluginName: "Mailbox",
      name: "mail.polled",
      delivery: ["poll"]
    })
  ])
  expect(subscription).toMatchObject({
    pluginName: "Mailbox",
    eventTitle: "Polled mail",
    explained: 'subject contains "invoice"'
  })
  expect(await listed(machine, chat)).toEqual([subscription])

  const preview = shaped<{ scanned: number; matched: ReadonlyArray<{ eventId: string }> }>(
    (
      await machine.post("/v1/plugins/events/preview", {
        plugin: "mailbox",
        event: "mail.polled",
        filter: "size > 5"
      })
    ).body
  )
  expect(preview).toMatchObject({
    explained: "size is greater than 5",
    scanned: 2,
    matched: [{ eventId: expect.any(String) }]
  })
  const eventId = preview.matched[0]?.eventId
  expect(told(machine)[0]).toContain(
    `plugin="Mailbox" pluginId="${machine.plugin.id}" event="mail.polled" eventTitle="Polled mail" subscriptionId="${subscription.id}" note="New invoices" eventId="${eventId}"`
  )
  expect(await machine.get(`/v1/plugins/events/${eventId}`)).toMatchObject({
    plugin: machine.plugin.id,
    event: "mail.polled",
    sourceEventId: "mail-2",
    data: { subject: "an invoice", size: 7 }
  })

  const remove = () => machine.remove(`${SUBSCRIPTIONS}/${subscription.id}`)
  expect([(await remove()).body, (await remove()).body]).toEqual([
    { removed: true },
    { removed: false }
  ])
  const missing = await jsonRequest(machine.server, "/v1/plugins/events/nothing")
  expect([missing.status, missing.body]).toEqual([404, { error: "Event not found: nothing" }])
})

test("follows a live stream, once per event, and ends a subscription that fires once", async () => {
  const machine = await startPluginMachine({})
  const mailbox = await openMailbox(machine)
  const { id: chat } = await machine.newChat("Watcher")

  const { id } = await subscribe(machine, chat, "mail.arrived")
  await subscribe(machine, chat, "mail.arrived", { once: true, note: "Only once" })
  await mailbox.waitForCall("events/stream")
  await mailbox.deliver("mail.arrived", "one")
  await mailbox.deliver("mail.arrived", "one", { eventId: "mail-1" })
  await waitForTold(machine, 2)
  await mailbox.deliver("mail.arrived", "two")
  await waitForTold(machine, 3)

  expect(await listed(machine, chat)).toMatchObject([{ id }])
  expect(told(machine).filter((text) => text.includes('note="Only once"'))).toHaveLength(1)
  expect((await mailbox.calls("events/stream")).map(({ params }) => params["cursor"])).toEqual([
    null
  ])
})

test("reminds a chat once after a delay", async () => {
  const machine = await startPluginMachine({})
  const { id: chat } = await machine.newChat("Sleeper")

  const subscription = await subscribe(machine, chat, "after", {
    plugin: "Clock",
    arguments: { seconds: 1 },
    note: "Check the build"
  })
  await waitForTold(machine, 1)

  expect(subscription).toMatchObject({
    pluginName: "Clock",
    symbolName: "clock",
    once: true,
    firesAt: expect.any(String)
  })
  expect(told(machine)[0]).toContain(
    'plugin="Clock" pluginId="codevisor.clock" event="after" eventTitle="After a delay" label="'
  )
  expect(told(machine)[0]).toContain('"missedRuns":0')
  await vi.waitFor(async () => expect(await listed(machine, chat)).toEqual([]), PATIENCE)
})

test("tells chats when the plugin they follow is turned off or removed", async () => {
  const machine = await startPluginMachine({})
  const { id: chat } = await machine.newChat("Watcher")
  const { id } = await subscribe(machine, chat, "mail.polled", { note: "Mail" })

  await machine.patch(`/v1/mcps/${machine.plugin.id}`, { enabled: false })
  await waitForTold(machine, 1, "plugin.disabled")
  expect(await listed(machine, chat)).toMatchObject([{ id, pausedReason: "Mailbox is turned off" }])
  await machine.patch(`/v1/mcps/${machine.plugin.id}`, { enabled: true })
  expect((await listed(machine, chat))[0]).not.toHaveProperty("pausedReason")

  await machine.remove(`/v1/mcps/${machine.plugin.id}`)
  await waitForTold(machine, 1, "plugin.removed")
  expect(await listed(machine, chat)).toEqual([])
  expect(told(machine, "plugin.removed")[0]).toContain('- mail.polled: "Mail"')
})

const signed = (
  secret: string,
  body: string,
  id: string,
  seconds = Math.floor(Date.now() / 1000)
) => {
  const key = Buffer.from(secret.slice("whsec_".length), "base64")
  const signature = createHmac("sha256", key).update(`${id}.${seconds}.${body}`).digest("base64")
  return {
    method: "POST",
    headers: {
      "Webhook-Id": id,
      "Webhook-Timestamp": String(seconds),
      "Webhook-Signature": `v1,${signature}`
    },
    body: Buffer.from(body).toString("base64"),
    receivedAt: new Date().toISOString()
  }
}

test("takes signed webhooks through the cloud and stops asking for them afterwards", async () => {
  joinsCloud()
  const machine = await startPluginMachine({ accounts: fieldAccounts })
  const inboxes = inboxKeeper()
  const { cloud, deviceId } = await joinCloud(machine, [inboxes.answer])
  await machine.post(machine.accounts, { values: { name: "dana", token: "secret-1" } })
  const mailbox = await openMailbox(machine)
  const { id: chat } = await machine.newChat("Watcher")

  const subscription = await subscribe(machine, chat, "mail.hooked")
  const { delivery } = shaped<{
    delivery: { mode: string; url: string; secret: string }
  }>(await mailbox.waitForCall("events/subscribe"))
  const inboxId = delivery.url.split("/").at(-1)!
  const drop = (subject: string, secret = delivery.secret, id = `message-${subject}`) =>
    cloud.drop(deviceId, "webhook", { inboxId, ...signed(secret, hookedMail(subject), id) })
  drop("forged", `whsec_${Buffer.from("other").toString("base64")}`)
  drop("first")
  drop("again", delivery.secret, "message-first")
  drop("second")
  await waitForTold(machine, 2)

  expect(delivery).toMatchObject({ mode: "webhook", secret: expect.stringMatching(/^whsec_/) })
  expect(told(machine).map((text) => /"subject":"(\w+)"/.exec(text)?.[1])).toEqual([
    "first",
    "second"
  ])
  expect(told(machine)[0]).toContain('account="Mail"')
  expect([...inboxes.listening].toSorted()).toEqual(["inbox-1", "inbox-2"])
  expect(inboxes.inboxes.get(inboxId)?.target["ingress"]).toMatch(
    new RegExp(`^events\\.${deviceId}\\.[0-9a-f]{16}$`)
  )

  await machine.remove(`${SUBSCRIPTIONS}/${subscription.id}`)
  await mailbox.waitForCall("events/unsubscribe")
  await vi.waitFor(() => expect([...inboxes.listening]).toEqual([]), PATIENCE)
})

test("hands an account's webhooks to its plugin and gives the inbox back with the account", async () => {
  joinsCloud()
  const machine = await startPluginMachine({ accounts: fieldAccounts })
  const inboxes = inboxKeeper()
  const { cloud, deviceId } = await joinCloud(machine, [inboxes.answer])
  const { id } = shaped<{
    id: string
  }>((await machine.post(machine.accounts, { values: { name: "dana", token: "secret-1" } })).body)
  const mailbox = await openMailbox(machine)

  const urls = await machine.get(`${machine.accounts}/${id}/ingress`)
  const request = {
    method: "POST",
    headers: { "x-from": "test" },
    body: "e30=",
    receivedAt: "2026-10-27T09:00:00.000Z"
  }
  cloud.drop(deviceId, "webhook", { inboxId: "inbox-unknown", ...request })
  cloud.drop(deviceId, "webhook", { inboxId: "inbox-1", ...request })
  const webhook = await mailbox.waitForCall("codevisor/webhook")

  expect(urls).toEqual({
    ingress: [{ name: "alerts", title: "Alerts", url: "https://in.example/i/inbox-1" }]
  })
  expect(webhook).toMatchObject({
    ingress: "alerts",
    request,
    _meta: { "dev.codevisor/account": { id } }
  })
  expect(await mailbox.calls("codevisor/webhook")).toHaveLength(1)

  await machine.remove(`${machine.accounts}/${id}`)
  await mailbox.waitForCall("codevisor/account/remove")
  await vi.waitFor(() => expect([...inboxes.inboxes.keys()]).toEqual([]), PATIENCE)
})
