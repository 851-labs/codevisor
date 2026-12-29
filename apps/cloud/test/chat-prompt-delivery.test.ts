import { CHAT_KEY_HEADER, SessionDetail } from "@codevisor/api"
import { MAX_QUEUED_BYTES } from "@codevisor/realtime/src/device-queue.js"
import { SELF } from "cloudflare:test"
import { Schema } from "effect"
import { expect, it, onTestFinished } from "vitest"

import { chatKey, finishTurn, nextCommand, sessionClient } from "./chat-command-test-support.js"
import { authed, BASE, connectMachine, disconnect } from "./cloud-test-support.js"
import { machineIdentity, queuedCount, signUpUser, withHubSql } from "./inbox-test-support.js"

const fullInbox = async (token: string) => {
  await withHubSql(token, (sql) =>
    sql.exec(
      `INSERT INTO device_queue (device_id, item_id, frame, bytes, expires_at)
       VALUES ('filler', 'item', 'x', ?, ?)`,
      MAX_QUEUED_BYTES,
      Date.now() + 60_000
    )
  )
  return () =>
    withHubSql(token, (sql) => sql.exec("DELETE FROM device_queue WHERE device_id = 'filler'"))
}

const post = async (token: string, id: string, promptId: string, text: string, key = chatKey) => {
  const response = await SELF.fetch(`${BASE}/api/chats/${id}/prompts`, {
    method: "POST",
    headers: { ...authed(token), [CHAT_KEY_HEADER]: key, "content-type": "application/json" },
    body: JSON.stringify({ promptId, text })
  })
  expect(response.status).toBe(202)
  return response.json()
}

it("retains a rejected prompt and delivers it once before later work across concurrent retries", async () => {
  const token = await signUpUser()
  const machine = await connectMachine(token, "runner")
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  const { id, call, project, session } = sessionClient(machine)
  await call("open", { project, session })
  const release = await fullInbox(token)
  const promptId = crypto.randomUUID()
  const next = crypto.randomUUID()
  const send = () => post(token, id, promptId, "First")
  expect(await send()).toEqual({ promptId, delivered: "queued" })
  expect(await post(token, id, next, "Second")).toEqual({ promptId: next, delivered: "queued" })
  expect(await queuedCount(token, machine.deviceId)).toBe(0)

  await release()
  const sent = { promptId, delivered: "sent" }
  expect(await Promise.all([send(), send()])).toEqual([sent, sent])
  expect(await queuedCount(token, machine.deviceId)).toBe(1)
  expect((await nextCommand(machine)).command).toMatchObject({ promptId, text: "First" })
  expect(await call("queue")).toMatchObject([{ id: next, text: "Second" }])
  expect((await finishTurn(machine, id)).status).toBe(200)
  expect((await nextCommand(machine)).command).toMatchObject({ promptId: next, text: "Second" })
  expect(await send()).toEqual(sent)
  expect(await queuedCount(token, machine.deviceId)).toBe(2)
  const detail = Schema.decodeUnknownSync(SessionDetail)(await call("detail"))
  expect(detail.conversation.filter((item) => item.role === "user")).toMatchObject([
    { messageId: promptId, text: "First" },
    { messageId: next, text: "Second" }
  ])
})

it("retries the original prompt when its machine first registers with realtime", async () => {
  const token = await signUpUser()
  const identity = await machineIdentity(token)
  const id = crypto.randomUUID()
  const projectId = crypto.randomUUID()
  const opened = await SELF.fetch(`${BASE}/api/machine/sessions/${id}/open`, {
    method: "POST",
    headers: {
      "x-api-key": identity.apiKey,
      [CHAT_KEY_HEADER]: chatKey,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      session: { id, projectId, harnessId: "codex", origin: "codevisor", deferAgentSession: true },
      project: { id: projectId, folderPath: "/work", name: "Example" }
    })
  })
  expect(opened.status).toBe(200)
  const promptId = crypto.randomUUID()
  expect(await post(token, id, promptId, "Original")).toEqual({ promptId, delivered: "queued" })
  const machine = await connectMachine(token, "runner", identity.deviceId, identity)
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  const next = crypto.randomUUID()
  expect(await post(token, id, next, "Later")).toEqual({ promptId: next, delivered: "queued" })
  expect(await queuedCount(token, machine.deviceId)).toBe(1)
  expect((await nextCommand(machine)).command).toMatchObject({ promptId, text: "Original" })
  expect(await sessionClient(machine, id).call("queue")).toMatchObject([{ id: next }])
})

it("uses the original machine prompt on retry after the inbox fills", async () => {
  const token = await signUpUser()
  const machine = await connectMachine(token, "runner")
  onTestFinished(() => disconnect(token, machine.socket, "finished"))
  const { call, project, session } = sessionClient(machine)
  await call("open", { project, session })
  const release = await fullInbox(token)
  const messageId = crypto.randomUUID()
  expect(await call("prompt", { messageId, text: "Original" })).toMatchObject({
    delivered: "queued",
    queueItemId: messageId
  })
  await release()
  expect(await call("prompt", { messageId, text: "Retry" })).toMatchObject({ delivered: "sent" })
  expect((await nextCommand(machine)).command).toMatchObject({
    promptId: messageId,
    text: "Original"
  })
  expect(await call("prompt", { messageId, text: "Retry" })).toMatchObject({ delivered: "sent" })
  expect(await queuedCount(token, machine.deviceId)).toBe(1)
})
