import { PluginEventSubscription } from "@codevisor/api"
import { toBase64Url } from "@codevisor/cloud-crypto/chat-cipher"
import { runnerWorkspace } from "@codevisor/cloud-db/schema"
import { eq } from "drizzle-orm"
import { Schema } from "effect"
import { expect, it } from "vitest"

import { runManagedEvents } from "../src/chats/events/event-schedule.js"
import { parseStoredSandbox } from "../src/sandboxes/records.js"
import { sandboxServices } from "../src/sandboxes/services.js"
import { chatKey, finishTurn, nextCommand, sessionClient } from "./chat-command-test-support.js"
import { testEnv } from "./database-test-support.js"
import { testSandboxRuntime } from "./harness/sandbox-runtime.js"
import { setupRunnerAgents } from "./runner-agent-test-support.js"

const route = "plugin-events"
const reminder = { action: "subscribe", plugin: "clock", event: "after", arguments: { minutes: 5 } }

const managedChat = async () => {
  const { parent, machine, assignment, workspaceId } = await setupRunnerAgents()
  const { record, userId } = assignment
  const env = { ...testEnv(), sandboxRuntime: testSandboxRuntime }
  const { store } = sandboxServices(env)
  const sandbox = parseStoredSandbox(JSON.stringify({ ...record, platform: "linux" }))
  await store.putRecord(userId, record.id, sandbox)
  await env.DB.delete(runnerWorkspace).where(eq(runnerWorkspace.id, workspaceId))
  await store.workspaces.attach(userId, sandbox, chatKey)

  const tick = (now: number) =>
    runManagedEvents(
      {
        ...env,
        sandboxRuntime: {
          ...testSandboxRuntime,
          clock: { ...testSandboxRuntime.clock, now: () => now }
        }
      },
      new AbortController().signal
    )
  return { parent, machine, tick }
}

it("seals subscriptions for the owning chat and delivers a hidden reminder after its active turn", async () => {
  const { parent, machine, tick } = await managedChat()
  const { id, call } = parent
  await call("prompt", { text: "Start work" })
  await nextCommand(machine)

  const created = Schema.decodeUnknownSync(PluginEventSubscription)(
    await call(route, { ...reminder, sessionId: id, note: "Review the build" })
  )
  expect(created).toMatchObject({ sessionId: id, once: true, plugin: "codevisor.clock" })
  const due = Date.parse(created.firesAt!)
  await tick(due - 1)
  expect(await call("queue")).toEqual([])
  await tick(due)
  expect(await call("queue")).toMatchObject([
    { origin: "system", text: expect.stringContaining('note="Review the build"') }
  ])
  expect(await call(route, { action: "subscriptions" })).toEqual({ subscriptions: [] })

  expect((await finishTurn(machine, id)).ok).toBe(true)
  const { command } = await nextCommand(machine)
  expect(command).toMatchObject({
    type: "prompt",
    text: expect.stringContaining(`subscriptionId="${created.id}"`)
  })
  expect(await call("queue")).toEqual([])
})

it("denies cross-chat reads and changes even with the same runner and workspace key", async () => {
  const { parent, machine } = await managedChat()
  const other = sessionClient(machine)
  await other.call("open", {
    session: { ...parent.session, id: other.id },
    project: parent.project
  })
  const subscription = Schema.decodeUnknownSync(PluginEventSubscription)(
    await parent.call(route, reminder)
  )
  const invalid = { ...reminder, sessionId: parent.id }
  expect((await other.request(route, invalid)).status).toBe(403)
  const wrongKey = toBase64Url(new Uint8Array(32))
  expect((await parent.request(route, { action: "subscriptions" }, wrongKey)).status).toBe(403)
  expect(await other.call(route, { action: "subscriptions" })).toEqual({ subscriptions: [] })
  const remove = { action: "unsubscribe", subscriptionId: subscription.id }
  expect(await other.call(route, remove)).toEqual({ removed: false })
  expect(await parent.call(route, remove)).toEqual({ removed: true })
})
